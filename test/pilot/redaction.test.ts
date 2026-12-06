import { createHmac } from 'node:crypto';
import { isBuiltin } from 'node:module';
import type { Readable } from 'node:stream';
import { build } from 'esbuild';
import { fileURLToPath, URL } from 'node:url';
import { Miniflare } from 'miniflare';
import { describe, expect, it, vi } from 'vitest';
import worker from '../../src/worker.ts';

const origin = 'https://buddy.test';
const privateMarker = 'synthetic-private-diary-or-token';
const githubSecret = 'synthetic-github-test-secret';

function brokenDatabase() {
  const failure = new Error(privateMarker, { cause: { token: privateMarker } });
  failure.name = privateMarker;
  const prepare = vi.fn(() => {
    throw failure;
  });
  return { db: { prepare } as unknown as D1Database, prepare };
}

const integrationBindings = {
  TELEGRAM_BOT_TOKEN: '12345:synthetic-bot-token',
  BUDDY_INTEGRATIONS_ORIGIN: origin,
  BUDDY_TELEGRAM_MINI_APP: 'synthetic_bot/integrations',
  BUDDY_INTEGRATION_GRANT_KEY: Buffer.alloc(32, 7).toString('base64url'),
};

async function expectPrivateUnavailable(response: Response) {
  expect(response.status).toBe(503);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.text()).not.toContain(privateMarker);
}

async function expectPrivateFailure(pending: Promise<void>, message: string) {
  const result = await pending.catch((error: unknown) => error);
  expect(result).toBeInstanceOf(Error);
  if (!(result instanceof Error)) return;
  expect(result.message).toBe(message);
  expect(result.name).toBe('Error');
  expect(result.stack).not.toContain(privateMarker);
  expect(result.cause).toBeUndefined();
}

describe('pilot failure diagnostics', () => {
  it('handles a callback owner lookup failure without exposing the exception or query value', async () => {
    const { db, prepare } = brokenDatabase();
    const request = new Request(`${origin}/integrazioni/callback/github?code=${privateMarker}`);
    await expectPrivateUnavailable(
      await worker.fetch(request as unknown as Parameters<typeof worker.fetch>[0], {
        DB: db,
        ...integrationBindings,
      }),
    );
    expect(prepare).toHaveBeenCalledOnce();
  });

  it('responds with a retryable status to a signed webhook owner lookup failure', async () => {
    const { db, prepare } = brokenDatabase();
    const body = JSON.stringify({ action: 'opened', repository: { id: 1 }, installation: { id: 2 } });
    const digest = createHmac('sha256', githubSecret).update(body).digest('hex');
    const request = new Request(`${origin}/webhooks/integrazioni/github`, {
      method: 'POST',
      headers: {
        'x-hub-signature-256': `sha256=${digest}`,
        'x-github-delivery': 'bc212ac3-6eb3-4f4f-9f31-db8dacb17d25',
        'x-github-event': 'issues',
      },
      body,
    });
    await expectPrivateUnavailable(
      await worker.fetch(request as unknown as Parameters<typeof worker.fetch>[0], {
        DB: db,
        ...integrationBindings,
        BUDDY_GITHUB_WEBHOOK_SECRET: githubSecret,
      }),
    );
    expect(prepare).toHaveBeenCalledOnce();
  });

  it('redacts a genuine Workerd D1 owner lookup failure from an OAuth callback and native output', async () => {
    const bundle = await build({
      entryPoints: [fileURLToPath(new URL('../../src/worker.ts', import.meta.url))],
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      target: 'es2022',
      write: false,
      mainFields: ['module', 'main'],
      conditions: ['workerd', 'node'],
      plugins: [
        {
          name: 'workers-node-imports',
          setup(builder) {
            builder.onResolve({ filter: /^[^./]/ }, (args) => {
              if (isBuiltin(args.path)) {
                const path = args.path.startsWith('node:') ? args.path : 'node:' + args.path;
                return { path, external: true };
              }
            });
          },
        },
      ],
    });
    let stdout = '';
    let stderr = '';
    const runtime = new Miniflare({
      host: '127.0.0.1',
      modules: true,
      script: bundle.outputFiles[0].text,
      compatibilityDate: '2026-07-30',
      compatibilityFlags: ['nodejs_compat'],
      unsafeTriggerHandlers: true,
      d1Databases: { DB: 'buddy-pilot-redaction' },
      bindings: {
        ...integrationBindings,
        TELEGRAM_BOT_TOKEN: '12345:synthetic-bot-token',
        BUDDY_GITHUB_CLIENT_ID: 'synthetic-client',
        BUDDY_GITHUB_CLIENT_SECRET: 'synthetic-client-secret',
      },
      handleRuntimeStdio(out: Readable, err: Readable) {
        out.on('data', (chunk) => (stdout += String(chunk)));
        err.on('data', (chunk) => (stderr += String(chunk)));
      },
    });
    try {
      const database = await runtime.getD1Database('DB');
      await database.exec(
        `CREATE VIEW test_owners AS SELECT user_id FROM "missing_relation_${privateMarker}"`,
      );
      const directFailure = await database
        .prepare('SELECT user_id FROM test_owners WHERE channel=?')
        .bind('telegram')
        .first()
        .then(
          () => null,
          (error: unknown) => error,
        );
      expect(directFailure).toBeInstanceOf(Error);
      expect(String(directFailure)).toContain(privateMarker);

      const response = await runtime.dispatchFetch(
        `https://buddy.test/integrazioni/callback/github?code=${privateMarker}&state=synthetic-state`,
      );
      expect(response.status).toBe(503);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.text()).not.toContain(privateMarker);
    } finally {
      await runtime.dispose();
    }
    expect(stdout + stderr).not.toContain(privateMarker);
  });

  it.each([undefined, 'synthetic-owner'])(
    'reports a fixed cron failure during owner lookup or scheduled work (%s)',
    async (owner) => {
      const { db, prepare } = brokenDatabase();
      const env = { DB: db, ...(owner ? { TELEGRAM_USER: owner } : {}) };
      await expectPrivateFailure(
        worker.scheduled({} as Parameters<typeof worker.scheduled>[0], env),
        'Buddy scheduled work failed',
      );
      expect(prepare).toHaveBeenCalled();
    },
  );

  it('keeps queue setup failed without acknowledging a message prematurely', async () => {
    const { db, prepare } = brokenDatabase();
    const ack = vi.fn();
    const retry = vi.fn();
    const batch = { messages: [{ ack, retry }] } as unknown as Parameters<typeof worker.queue>[0];
    await expectPrivateFailure(
      worker.queue(batch, {
        DB: db,
        TELEGRAM_BOT_TOKEN: '12345:synthetic-bot-token',
        TELEGRAM_WEBHOOK_SECRET: 'synthetic-telegram-test-secret',
      }),
      'Buddy voice queue setup failed',
    );
    expect(prepare).toHaveBeenCalledOnce();
    expect(ack).not.toHaveBeenCalled();
    expect(retry).not.toHaveBeenCalled();
  });
});

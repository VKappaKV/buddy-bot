import { spawnSync } from 'node:child_process';
import { fileURLToPath, URL } from 'node:url';
import { describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../scripts/telegram-webhook.mjs', import.meta.url));

function run(
  args: string[],
  {
    username = 'faultfixturebot',
    initialUrl = '',
    faults = true,
    fetchFault = '',
    pendingCount = 0,
  }: {
    username?: string;
    initialUrl?: string | Record<string, unknown>;
    faults?: boolean;
    fetchFault?: string;
    pendingCount?: string | number;
  } = {},
) {
  const preload = `
    const calls = [];
    globalThis.fetch = async (url, options) => {
      if (${JSON.stringify(fetchFault)} === 'throw') throw new Error('SYNTHETIC_PROVIDER_MARKER');
      const method = String(url).split('/').pop();
      const body = options?.body ? JSON.parse(options.body) : {};
      calls.push({ method, body });
      if (${JSON.stringify(fetchFault)} === 'json' && method === 'getWebhookInfo')
        return new Response('SYNTHETIC_PROVIDER_MARKER', { status: 200 });
      if (${JSON.stringify(fetchFault)} === 'http' && method === 'getWebhookInfo')
        return new Response('SYNTHETIC_PROVIDER_MARKER', { status: 503 });
      let result;
      if (method === 'getMe') result = { username: ${JSON.stringify(username)} };
      else if (method === 'getWebhookInfo') result = { url: globalThis.__webhookUrl ?? ${JSON.stringify(initialUrl)}, pending_update_count: ${JSON.stringify(pendingCount)} };
      else if (method === 'setWebhook') { globalThis.__webhookUrl = body.url; result = true; }
      else if (method === 'deleteWebhook') { globalThis.__webhookUrl = ''; result = true; }
      else result = {};
      return new Response(JSON.stringify({ ok: true, result }), { status: 200 });
    };
    process.on('exit', () => process.stderr.write('\\nCALLS:' + JSON.stringify(calls)));
  `;
  const preloadUrl = `data:text/javascript,${encodeURIComponent(preload)}`;
  const stageArgs = faults ? ['--fault-stage'] : [];
  const result = spawnSync(process.execPath, ['--import', preloadUrl, script, ...stageArgs, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      TELEGRAM_BOT_TOKEN: 'synthetic-pilot-token',
      TELEGRAM_TOKEN: '',
      TELEGRAM_WEBHOOK_SECRET: '',
      BUDDY_FAULT_TELEGRAM_BOT_TOKEN: 'synthetic-fault-token',
      BUDDY_FAULT_TELEGRAM_WEBHOOK_SECRET: 'synthetic-webhook-secret',
      BUDDY_FAULT_TELEGRAM_BOT_NAME: 'faultfixturebot',
    },
  });
  const match = /\nCALLS:(.*)$/s.exec(result.stderr);
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr.replace(/\nCALLS:.*$/s, ''),
    calls: match ? (JSON.parse(match[1]) as { method: string; body: Record<string, unknown> }[]) : [],
  };
}

describe('fault-stage Telegram webhook CLI', () => {
  it.each([
    'https://some-worker.account.workers.dev',
    'https://buddy-pilot-faults-webhookish.account.workers.dev',
    'https://tunnel.trycloudflare.com',
  ])('rejects %s before making any Telegram request', (origin) => {
    for (const action of ['set', 'clear']) {
      const result = run([action, origin]);
      expect(result.status).not.toBe(0);
      expect(result.calls).toEqual([]);
    }
  });

  it('checks the dedicated bot username before any write', () => {
    const result = run(['set', 'https://buddy-pilot-faults-webhook.account.workers.dev'], {
      username: 'differentbot',
    });
    expect(result.status).not.toBe(0);
    expect(result.calls.map((call) => call.method)).toEqual(['getMe']);
    expect(result.stderr).toContain('expected fault-stage Telegram bot');
  });

  it('refuses the fault stage origin with the normal pilot token', () => {
    const result = run(['set', 'https://buddy-pilot-faults-webhook.account.workers.dev'], { faults: false });
    expect(result.status).toBe(1);
    expect(result.calls).toEqual([]);
    expect(result.stderr).toContain('Use --fault-stage');
  });

  it('sets the webhook for the dedicated bot and isolated hostname without printing secrets', () => {
    const result = run(['set', 'https://buddy-pilot-faults-webhook.account.workers.dev']);
    expect(result.status).toBe(0);
    expect(result.calls.map((call) => call.method)).toEqual([
      'getMe',
      'getWebhookInfo',
      'setWebhook',
      'getWebhookInfo',
    ]);
    expect(result.calls[2]?.body).toMatchObject({
      url: 'https://buddy-pilot-faults-webhook.account.workers.dev/webhooks/telegram',
      secret_token: 'synthetic-webhook-secret',
    });
    expect(result.stdout + result.stderr).not.toContain('synthetic-fault-token');
    expect(result.stdout + result.stderr).not.toContain('synthetic-webhook-secret');
  });

  it('clears only the webhook on the dedicated isolated hostname', () => {
    const origin = 'https://buddy-pilot-faults-webhook.account.workers.dev';
    const result = run(['clear', origin], { initialUrl: `${origin}/webhooks/telegram` });
    expect(result.status).toBe(0);
    expect(result.calls.map((call) => call.method)).toEqual([
      'getMe',
      'getWebhookInfo',
      'deleteWebhook',
      'getWebhookInfo',
    ]);
    expect(result.stdout + result.stderr).not.toContain('synthetic-webhook-secret');
  });

  it.each(['throw', 'json'])('does not print provider details for a %s failure', (fetchFault) => {
    const result = run(['info'], { fetchFault });
    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).not.toContain('SYNTHETIC_PROVIDER_MARKER');
    expect(result.stderr).toMatch(/getWebhookInfo (request failed|returned invalid JSON)/);
  });

  it('sanitizes malformed info fields to null', () => {
    const result = run(['info'], {
      username: 'SYNTHETIC_PROVIDER_MARKER!',
      pendingCount: 'SYNTHETIC_PROVIDER_MARKER',
    });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ username: null, pending: null });
    expect(result.stdout + result.stderr).not.toContain('SYNTHETIC_PROVIDER_MARKER');
  });

  it('keeps only safe webhook metadata when the provider returns unexpected types', () => {
    const result = run(['info'], {
      username: '3safe_fixture_bot',
      initialUrl: { marker: 'SYNTHETIC_PROVIDER_MARKER' },
      pendingCount: Number.MAX_SAFE_INTEGER + 1,
    });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      username: '3safe_fixture_bot',
      configured: false,
      pending: null,
    });
    expect(result.stdout + result.stderr).not.toContain('SYNTHETIC_PROVIDER_MARKER');
  });

  it('reports the HTTP status when the failed response body is unreadable', () => {
    const result = run(['info'], { fetchFault: 'http' });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr.trim()).toBe('getWebhookInfo rejected (503)');
  });
});

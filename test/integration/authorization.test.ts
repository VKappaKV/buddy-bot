import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import { afterEach, beforeEach, test } from 'vitest';
import { applyD1Migrations, createD1TestDatabase } from '../d1-fixture.ts';
import { createLaunchTokenStore, createLaunchToken } from '../../src/integration/launch.ts';
import {
  handleIntegrationAuthorization,
  type IntegrationAuthorizationInput,
  type IntegrationCodeInput,
} from '../../src/integration/authorization.ts';

const origin = 'https://buddy.test';
const botToken = '123456:fixture-token';
const ownerId = '9007199254740991';
const now = 1_800_000_000_000;
const seconds = now / 1_000;
const encoder = new TextEncoder();
let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare['getD1Database']>>;

async function signedInitData(token: string, authDate = seconds, userId = ownerId): Promise<string> {
  const fields = new Map([
    ['auth_date', String(authDate)],
    ['query_id', 'AAEAAAE'],
    ['start_param', token],
    ['user', JSON.stringify({ id: Number(userId), first_name: 'Test' })],
  ]);
  const data = [...fields.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
  const webAppKey = await crypto.subtle.importKey(
    'raw',
    encoder.encode('WebAppData'),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const secret = await crypto.subtle.sign('HMAC', webAppKey, encoder.encode(botToken));
  const key = await crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  const digest = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(data)));
  const hash = [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return new URLSearchParams([...fields, ['hash', hash]]).toString();
}

function beginRequest(initData: string, headers: Record<string, string> = {}): Request {
  return new Request(`${origin}/integrazioni/avvia`, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ initData }),
  });
}

function redeemRequest(
  handoff: string,
  confirmationCode: string,
  headers: Record<string, string> = {},
): Request {
  return new Request(`${origin}/integrazioni/browser`, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ handoff, confirmationCode }),
  });
}

function cookiePair(response: Response): string {
  const cookie = response.headers.get('Set-Cookie');
  assert.ok(cookie);
  return cookie.split(';', 1)[0]!;
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '');
}

async function sha256(value: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))));
}

beforeEach(async () => {
  const fixture = await createD1TestDatabase('integration-authorization-test');
  mf = fixture.miniflare;
  db = fixture.db;
  await applyD1Migrations(db, [
    '0007_integration_launch.sql',
    '0010_integration_connections.sql',
    '0011_integration_authorization.sql',
    '0015_integration_browser_handoffs.sql',
  ]);
});

afterEach(async () => mf.dispose());

test('rejects invalid UTF-8 before a POST body finishes arriving', async () => {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(Uint8Array.of(0xff));
    },
    cancel() {
      cancelled = true;
    },
  });
  const init = {
    method: 'POST',
    duplex: 'half',
    body,
    headers: { Origin: origin, 'Content-Type': 'application/json' },
  };
  const response = await handleIntegrationAuthorization(new Request(`${origin}/integrazioni/avvia`, init), {
    db,
    ownerId,
    botToken,
    origin,
    providers: {},
    saveAuthorization: async () => 'saved',
  });
  assert.equal(response.status, 403);
  assert.equal(cancelled, true);
});

test('requires a trusted Telegram owner and atomically consumes a launch token once under concurrent attempts', async () => {
  const launch = await createLaunchToken(createLaunchTokenStore(db), ownerId, 'github', 300, seconds - 1);
  const context = {
    db,
    ownerId,
    botToken,
    origin,
    providers: {},
    saveAuthorization: async () => 'saved' as const,
    now: () => now,
  };

  assert.equal(
    (
      await handleIntegrationAuthorization(beginRequest(await signedInitData(launch.token)), {
        ...context,
        ownerId: null,
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await handleIntegrationAuthorization(
        beginRequest(await signedInitData(launch.token, seconds, '42')),
        context,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await handleIntegrationAuthorization(
        beginRequest(await signedInitData(launch.token), { 'X-Forwarded-For': '203.0.113.1' }),
        { ...context, ownerId: '42' },
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await handleIntegrationAuthorization(
        beginRequest(await signedInitData(launch.token), { Origin: 'https://attacker.test' }),
        context,
      )
    ).status,
    403,
  );

  const adapter = {
    authorizationUrl: (_input: IntegrationAuthorizationInput) => 'https://github.test/authorize',
    complete: async () => {
      throw new Error('not called');
    },
  };
  const authorizedContext = { ...context, providers: { github: adapter } };
  const attempts = await Promise.all([
    handleIntegrationAuthorization(beginRequest(await signedInitData(launch.token)), authorizedContext),
    handleIntegrationAuthorization(beginRequest(await signedInitData(launch.token)), authorizedContext),
  ]);
  assert.deepEqual(attempts.map((response) => response.status).sort(), [200, 410]);
  const replay = await handleIntegrationAuthorization(
    beginRequest(await signedInitData(launch.token)),
    authorizedContext,
  );
  assert.equal(replay.status, 410);

  const expired = await createLaunchToken(createLaunchTokenStore(db), ownerId, 'github', 60, seconds - 61);
  assert.equal(
    (
      await handleIntegrationAuthorization(
        beginRequest(await signedInitData(expired.token, seconds)),
        authorizedContext,
      )
    ).status,
    410,
  );
});

test('binds provider callback to browser cookie and state, completes once with derived PKCE verifier, and saves the account', async () => {
  const launch = await createLaunchToken(createLaunchTokenStore(db), ownerId, 'linear', 300, seconds - 1);
  const authorizations: IntegrationAuthorizationInput[] = [];
  const completions: IntegrationCodeInput[] = [];
  const saves: unknown[] = [];
  const context = {
    db,
    ownerId,
    botToken,
    origin,
    now: () => now,
    providers: {
      github: {
        authorizationUrl() {
          return 'https://github.test/authorize';
        },
        async complete() {
          throw new Error('wrong provider must not complete');
        },
      },
      linear: {
        authorizationUrl(input: IntegrationAuthorizationInput) {
          authorizations.push(input);
          return 'https://linear.test/oauth/authorize';
        },
        async complete(input: IntegrationCodeInput) {
          completions.push(input);
          return {
            accountId: 'linear-user-1',
            accountName: 'Ada',
            credentials: { accessToken: 'access', refreshToken: 'refresh', expiresAt: now + 60_000 },
          };
        },
      },
    },
    async saveAuthorization(input: unknown) {
      saves.push(input);
      return 'saved' as const;
    },
  };
  await db
    .prepare(
      `INSERT INTO integration_connections (owner_id,provider,revision,account_id,account_name,status,credentials_ciphertext,credentials_iv,expires_at,updated_at)
     VALUES (?, 'linear', 3, 'existing-account', 'Existing', 'revoked', NULL, NULL, NULL, ?)`,
    )
    .bind(ownerId, now - 1)
    .run();
  const start = await handleIntegrationAuthorization(
    beginRequest(await signedInitData(launch.token)),
    context,
  );
  assert.equal(start.status, 200);
  assert.equal(start.headers.get('Set-Cookie'), null);
  const handoffResult = (await start.json()) as { handoffUrl: string; confirmationCode: string };
  assert.match(handoffResult.handoffUrl, /^https:\/\/buddy\.test\/integrazioni\/browser#[A-Za-z0-9_-]{43}$/u);
  assert.match(handoffResult.confirmationCode, /^\d{8}$/u);
  assert.deepEqual(
    await db
      .prepare(
        'SELECT owner_id,provider,connection_revision,expires_at,attempts FROM integration_browser_handoffs',
      )
      .first(),
    { owner_id: ownerId, provider: 'linear', connection_revision: 3, expires_at: now + 120_000, attempts: 0 },
  );
  const handoff = handoffResult.handoffUrl.split('#')[1]!;
  const missingCode = await handleIntegrationAuthorization(redeemRequest(handoff, ''), context);
  assert.equal(missingCode.status, 403);
  const wrongCode = await handleIntegrationAuthorization(redeemRequest(handoff, '11111111'), context);
  assert.equal(wrongCode.status, 403);
  assert.equal(
    (await db.prepare('SELECT attempts FROM integration_browser_handoffs').first<{ attempts: number }>())
      ?.attempts,
    1,
  );
  const redeemed = await handleIntegrationAuthorization(
    redeemRequest(handoff, handoffResult.confirmationCode),
    context,
  );
  assert.equal(redeemed.status, 200);
  assert.equal(
    ((await redeemed.json()) as { authorizationUrl: string }).authorizationUrl,
    'https://linear.test/oauth/authorize',
  );
  const authorization = authorizations[0];
  assert.ok(authorization);
  assert.equal(authorization.redirectUri, `${origin}/integrazioni/callback/linear`);
  const cookie = cookiePair(redeemed);
  const [cookieName, browser] = cookie.split('=');
  const state = authorization.state;
  assert.equal(cookieName, `__Host-buddy-connect-${state}`);
  assert.match(redeemed.headers.get('Set-Cookie')!, /HttpOnly; Secure; SameSite=Lax/u);
  const verifier = await sha256(`buddy-pkce:${browser}`);
  assert.equal(authorization.challenge, await sha256(verifier));

  const callback = (provider: string, cookieHeader = cookie, code = 'oauth-code') =>
    new Request(
      `${origin}/integrazioni/callback/${provider}?state=${encodeURIComponent(state)}&code=${encodeURIComponent(code)}`,
      { headers: { Cookie: cookieHeader } },
    );
  assert.equal(
    (await handleIntegrationAuthorization(callback('linear', `__Host-buddy-connect-${state}=wrong`), context))
      .status,
    403,
  );
  assert.equal((await handleIntegrationAuthorization(callback('github'), context)).status, 410);
  assert.equal(completions.length, 0);
  assert.equal(saves.length, 0);

  const result = await handleIntegrationAuthorization(callback('linear'), context);
  assert.equal(result.status, 200);
  assert.match(await result.text(), /Linear collegato come Ada/u);
  assert.equal(completions[0]?.code, 'oauth-code');
  assert.equal(completions[0]?.redirectUri, `${origin}/integrazioni/callback/linear`);
  assert.equal(completions[0]?.verifier, verifier);
  assert.deepEqual(saves, [
    {
      ownerId,
      provider: 'linear',
      accountId: 'linear-user-1',
      accountName: 'Ada',
      credentials: { accessToken: 'access', refreshToken: 'refresh', expiresAt: now + 60_000 },
      expectedRevision: 3,
      now,
    },
  ]);
  assert.match(result.headers.get('Set-Cookie')!, /Max-Age=0/u);
  assert.equal((await handleIntegrationAuthorization(callback('linear'), context)).status, 410);
  assert.equal(saves.length, 1);
});

test('caps incorrect confirmation attempts at five and allows only one concurrent redemption', async () => {
  const launch = await createLaunchToken(createLaunchTokenStore(db), ownerId, 'github', 300, seconds - 1);
  const adapter = {
    authorizationUrl: () => 'https://github.test/authorize',
    complete: async () => {
      throw new Error('not called');
    },
  };
  const context = {
    db,
    ownerId,
    botToken,
    origin,
    providers: { github: adapter },
    saveAuthorization: async () => 'saved' as const,
    now: () => now,
  };
  const started = await handleIntegrationAuthorization(
    beginRequest(await signedInitData(launch.token)),
    context,
  );
  const { handoffUrl, confirmationCode } = (await started.json()) as {
    handoffUrl: string;
    confirmationCode: string;
  };
  const handoff = handoffUrl.split('#')[1]!;
  const wrongCode = `${confirmationCode[0] === '0' ? '1' : '0'}${confirmationCode.slice(1)}`;
  for (let attempt = 0; attempt < 4; attempt++) {
    assert.equal(
      (await handleIntegrationAuthorization(redeemRequest(handoff, wrongCode), context)).status,
      403,
    );
  }
  assert.equal(
    (await handleIntegrationAuthorization(redeemRequest(handoff, wrongCode), context)).status,
    410,
  );
  assert.equal(
    (await db.prepare('SELECT attempts FROM integration_browser_handoffs').first<{ attempts: number }>())
      ?.attempts,
    5,
  );

  const freshLaunch = await createLaunchToken(
    createLaunchTokenStore(db),
    ownerId,
    'github',
    300,
    seconds - 1,
  );
  const fresh = await handleIntegrationAuthorization(
    beginRequest(await signedInitData(freshLaunch.token)),
    context,
  );
  const data = (await fresh.json()) as { handoffUrl: string; confirmationCode: string };
  const freshHandoff = data.handoffUrl.split('#')[1]!;
  const results = await Promise.all([
    handleIntegrationAuthorization(redeemRequest(freshHandoff, data.confirmationCode), context),
    handleIntegrationAuthorization(redeemRequest(freshHandoff, data.confirmationCode), context),
  ]);
  assert.deepEqual(results.map((result) => result.status).sort(), [200, 410]);
});

test('rejects expired browser handoffs and wrong browser origins', async () => {
  const launch = await createLaunchToken(createLaunchTokenStore(db), ownerId, 'github', 300, seconds - 1);
  const context = {
    db,
    ownerId,
    botToken,
    origin,
    providers: {
      github: {
        authorizationUrl: () => 'https://github.test/authorize',
        complete: async () => {
          throw new Error('not called');
        },
      },
    },
    saveAuthorization: async () => 'saved' as const,
    now: () => now,
  };
  const started = await handleIntegrationAuthorization(
    beginRequest(await signedInitData(launch.token)),
    context,
  );
  const data = (await started.json()) as { handoffUrl: string; confirmationCode: string };
  const handoff = data.handoffUrl.split('#')[1]!;
  assert.equal(
    (
      await handleIntegrationAuthorization(
        redeemRequest(handoff, data.confirmationCode, { Origin: 'https://attacker.test' }),
        context,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await handleIntegrationAuthorization(redeemRequest(handoff, data.confirmationCode), {
        ...context,
        now: () => now + 120_000,
      })
    ).status,
    410,
  );
});

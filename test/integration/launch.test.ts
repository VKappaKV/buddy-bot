import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { test } from 'vitest';
import { Miniflare } from 'miniflare';
import {
  consumeLaunchToken,
  createLaunchToken,
  createLaunchTokenStore,
  validateTelegramInitData,
} from '../../src/integration/launch.ts';

const botToken = '123456:fixture-token';
const ownerId = '9007199254740991';
const encoder = new TextEncoder();

async function signedInitData(authDate: number, userId = ownerId): Promise<string> {
  const fields = new Map([
    ['auth_date', String(authDate)],
    ['query_id', 'AAEAAAE'],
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

test('validates raw signed initData and rejects forwarded, duplicate, stale, future, or modified identity', async () => {
  const now = 1_800_000_000;
  const fixture = await signedInitData(now - 30);
  assert.equal(await validateTelegramInitData(fixture, botToken, ownerId, now, 300), true);
  assert.equal(await validateTelegramInitData(fixture, botToken, '42', now, 300), false);
  assert.equal(await validateTelegramInitData(fixture, botToken, ownerId, now, 20), false);
  assert.equal(
    await validateTelegramInitData(await signedInitData(now + 1), botToken, ownerId, now, 300),
    false,
  );
  assert.equal(
    await validateTelegramInitData(`${fixture}&auth_date=${now}`, botToken, ownerId, now, 300),
    false,
  );
  assert.equal(
    await validateTelegramInitData(
      fixture.replace('query_id=AAEAAAE', 'query_id=BBEAAAE'),
      botToken,
      ownerId,
      now,
      300,
    ),
    false,
  );
});

test('stores only token digests and atomically enforces owner binding, expiry, provider scope, and one use in D1', async () => {
  const migration = await readFile(
    new URL('../../migrations/0007_integration_launch.sql', import.meta.url),
    'utf8',
  );
  const miniflare = new Miniflare({
    modules: true,
    script: 'export default { fetch() { return new Response(null); } }',
    d1Databases: { DB: 'launch-test' },
  });
  try {
    const db = await miniflare.getD1Database('DB');
    for (const statement of migration
      .split(';')
      .map((sql) => sql.trim())
      .filter(Boolean))
      await db.prepare(statement).run();
    const store = createLaunchTokenStore(db);
    const launch = await createLaunchToken(store, ownerId, 'github', 60, 1000);
    const persisted = await db
      .prepare('SELECT token_hash FROM integration_launch_tokens')
      .first<{ token_hash: string }>();
    assert.ok(persisted);
    assert.notEqual(persisted.token_hash, launch.token);
    assert.equal(await consumeLaunchToken(store, '42', launch.token, 1001), null);
    assert.equal(await consumeLaunchToken(store, ownerId, launch.token, 1060), null);
    assert.equal(await consumeLaunchToken(store, ownerId, launch.token, 1001), 'github');
    assert.equal(await consumeLaunchToken(store, ownerId, launch.token, 1002), null);
  } finally {
    await miniflare.dispose();
  }
});

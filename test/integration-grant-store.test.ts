import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { Miniflare } from 'miniflare';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createIntegrationGrantStore, importIntegrationGrantKey } from '../src/integration-grant-store.ts';

describe('integration grant store with D1', () => {
  let mf: Miniflare;
  let db: Awaited<ReturnType<Miniflare['getD1Database']>>;
  let store: ReturnType<typeof createIntegrationGrantStore>;
  const ownerId = 'owner-one';
  const credentials = { accessToken: 'access-secret', refreshToken: 'refresh-secret', expiresAt: 9000 };

  beforeEach(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok") } }',
      d1Databases: { DB: 'integration-grants' },
    });
    db = await mf.getD1Database('DB');
    for (const name of ['0010_integration_connections.sql', '0012_linear_refresh.sql']) {
      const migration = await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8');
      for (const statement of migration
        .split(';')
        .map((sql) => sql.trim())
        .filter(Boolean))
        await db.prepare(statement).run();
    }
    const key = await importIntegrationGrantKey(Buffer.alloc(32, 7).toString('base64url'));
    if (!key) throw new Error('Fixture key could not be imported');
    store = createIntegrationGrantStore(db, key);
  });
  afterEach(async () => mf.dispose());

  it('encrypts credentials, scopes reads by owner, and enforces revision and same-account reconnect', async () => {
    expect(
      await store.saveAuthorization({
        ownerId,
        provider: 'github',
        accountId: 'acct-1',
        accountName: 'Ada',
        credentials,
        expectedRevision: 0,
        now: 1,
      }),
    ).toBe('saved');
    expect(await store.readStatus(ownerId, 'github')).toEqual({
      accountId: 'acct-1',
      accountName: 'Ada',
      status: 'connected',
      revision: 1,
      expiresAt: 9000,
    });
    expect(await store.readGrant('other-owner', 'github')).toBeNull();
    const raw = await db
      .prepare('SELECT credentials_ciphertext, credentials_iv FROM integration_connections WHERE owner_id=?')
      .bind(ownerId)
      .first<{ credentials_ciphertext: string; credentials_iv: string }>();
    expect(raw?.credentials_ciphertext).not.toContain('access-secret');
    expect(raw?.credentials_ciphertext).not.toContain('refresh-secret');
    expect(
      await store.saveAuthorization({
        ownerId,
        provider: 'github',
        accountId: 'different-account',
        accountName: 'Grace',
        credentials,
        expectedRevision: 1,
        now: 2,
      }),
    ).toBe('account-mismatch');
    expect(
      await store.saveAuthorization({
        ownerId,
        provider: 'github',
        accountId: 'acct-1',
        accountName: 'Ada',
        credentials,
        expectedRevision: 1,
        now: 3,
      }),
    ).toBe('saved');
    expect((await store.readStatus(ownerId, 'github'))?.revision).toBe(2);
    expect(
      await store.saveAuthorization({
        ownerId,
        provider: 'github',
        accountId: 'acct-1',
        accountName: 'Ada',
        credentials,
        expectedRevision: 1,
        now: 4,
      }),
    ).toBe('conflict');
  });

  it('allows same-account recovery from reauth and a new identity only after revocation', async () => {
    await store.saveAuthorization({
      ownerId,
      provider: 'linear',
      accountId: 'acct-1',
      accountName: 'Ada',
      credentials,
      expectedRevision: 0,
      now: 1,
    });
    expect(await store.markReauth(ownerId, 'linear', 1, 2)).toBe(true);
    expect(await store.readGrant(ownerId, 'linear')).toMatchObject({
      status: 'reauth',
      revision: 2,
      accountId: 'acct-1',
      credentials: null,
    });
    expect(
      await store.saveAuthorization({
        ownerId,
        provider: 'linear',
        accountId: 'acct-1',
        accountName: 'Ada',
        credentials,
        expectedRevision: 2,
        now: 3,
      }),
    ).toBe('saved');
    expect(await store.disconnect(ownerId, 'linear', 3, 4)).toBe(true);
    expect(
      await store.saveAuthorization({
        ownerId,
        provider: 'linear',
        accountId: 'acct-2',
        accountName: 'Grace',
        credentials,
        expectedRevision: 4,
        now: 5,
      }),
    ).toBe('saved');
    expect(await store.disconnect(ownerId, 'linear', 4, 6)).toBe(false);
    expect(await store.readStatus(ownerId, 'linear')).toMatchObject({
      status: 'connected',
      revision: 5,
      accountId: 'acct-2',
    });
  });

  it('authenticates encrypted data with owner and provider and imports only 32-byte base64url keys', async () => {
    expect(await importIntegrationGrantKey('invalid')).toBeNull();
    const encoded = btoa(String.fromCharCode(...new Uint8Array(32)))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replace(/=+$/u, '');
    expect(await importIntegrationGrantKey(encoded)).toBeInstanceOf(CryptoKey);
    await store.saveAuthorization({
      ownerId,
      provider: 'github',
      accountId: 'acct-1',
      accountName: 'Ada',
      credentials,
      expectedRevision: 0,
      now: 1,
    });
    await db
      .prepare(
        "INSERT INTO integration_connections (owner_id,provider,revision,account_id,account_name,status,credentials_ciphertext,credentials_iv,expires_at,updated_at) SELECT 'other-owner','github',1,account_id,account_name,'connected',credentials_ciphertext,credentials_iv,expires_at,1 FROM integration_connections WHERE owner_id=? AND provider='github'",
      )
      .bind(ownerId)
      .run();
    expect(await store.readGrant(ownerId, 'github')).toMatchObject({ credentials });
    expect(await store.readGrant('other-owner', 'github')).toMatchObject({
      status: 'connected',
      credentials: null,
    });
  });
});

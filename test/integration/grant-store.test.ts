import { Miniflare } from 'miniflare';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyD1Migrations, createD1TestDatabase } from '../d1-fixture.ts';
import {
  createIntegrationGrantStore,
  importIntegrationGrantKey,
  invalidateRestoredIntegrations,
} from '../../src/integration/grant-store.ts';

it('rejects malformed D1 changes when invalidating restored integrations', async () => {
  const statement = { bind: vi.fn().mockReturnThis() };
  const db = {
    prepare: vi.fn().mockReturnValue(statement),
    batch: vi.fn().mockResolvedValue([0, 0, 'invalid', 0, 0].map((changes) => ({ meta: { changes } }))),
  };

  await expect(invalidateRestoredIntegrations(db, 'owner-one', 1)).rejects.toThrow(
    'D1 batch returned an invalid changes count',
  );
});

describe('integration grant store with D1', () => {
  let mf: Miniflare;
  let db: Awaited<ReturnType<Miniflare['getD1Database']>>;
  let store: ReturnType<typeof createIntegrationGrantStore>;
  const ownerId = 'owner-one';
  const credentials = { accessToken: 'access-secret', refreshToken: 'refresh-secret', expiresAt: 9000 };

  beforeEach(async () => {
    const fixture = await createD1TestDatabase('integration-grants');
    mf = fixture.miniflare;
    db = fixture.db;
    await applyD1Migrations(db, ['0010_integration_connections.sql', '0012_linear_refresh.sql']);
    const key = await importIntegrationGrantKey(Buffer.alloc(32, 7).toString('base64url'));
    if (!key) throw new Error('Fixture key could not be imported');
    store = createIntegrationGrantStore(db, key);
  });
  afterEach(async () => mf.dispose());

  it('reads legacy credentials without a refresh token and rejects malformed authenticated plaintext', async () => {
    const key = await importIntegrationGrantKey(Buffer.alloc(32, 7).toString('base64url'));
    if (!key) throw new Error('Fixture key could not be imported');
    const encoder = new TextEncoder();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const aad = encoder.encode(`${ownerId}\0github`);
    const encrypt = async (value: unknown) =>
      Buffer.from(
        await crypto.subtle.encrypt(
          { name: 'AES-GCM', iv, additionalData: aad },
          key,
          encoder.encode(JSON.stringify(value)),
        ),
      ).toString('base64url');
    const legacy = { accessToken: 'legacy-access', expiresAt: null };
    await db
      .prepare(
        "INSERT INTO integration_connections (owner_id, provider, revision, account_id, account_name, status, credentials_ciphertext, credentials_iv, updated_at) VALUES (?, 'github', 1, 'acct-1', 'Ada', 'connected', ?, ?, 1)",
      )
      .bind(ownerId, await encrypt(legacy), Buffer.from(iv).toString('base64url'))
      .run();
    expect(await store.readGrant(ownerId, 'github')).toMatchObject({
      status: 'connected',
      credentials: legacy,
    });

    const nextIv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nextIv, additionalData: aad },
      key,
      encoder.encode(JSON.stringify({ accessToken: 42, expiresAt: null })),
    );
    await db
      .prepare(
        'UPDATE integration_connections SET credentials_ciphertext=?, credentials_iv=? WHERE owner_id=?',
      )
      .bind(Buffer.from(ciphertext).toString('base64url'), Buffer.from(nextIv).toString('base64url'), ownerId)
      .run();
    expect(await store.readGrant(ownerId, 'github')).toMatchObject({
      status: 'connected',
      credentials: null,
    });
  });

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

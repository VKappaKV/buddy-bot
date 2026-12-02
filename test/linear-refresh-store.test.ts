import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { Miniflare } from 'miniflare';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createIntegrationGrantStore, importIntegrationGrantKey } from '../src/integration-grant-store.ts';

describe('Linear refresh leases with D1', () => {
  let mf: Miniflare;
  let db: Awaited<ReturnType<Miniflare['getD1Database']>>;
  let store: ReturnType<typeof createIntegrationGrantStore>;
  const ownerId = 'linear-owner';
  const credentials = { accessToken: 'access-1', refreshToken: 'refresh-1', expiresAt: 10_000_000 };

  beforeEach(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok") } }',
      d1Databases: { DB: 'linear-refresh' },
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
    const key = await importIntegrationGrantKey(btoa(String.fromCharCode(...new Uint8Array(32).fill(7))));
    if (!key) throw new Error('test grant key must be 32 bytes');
    store = createIntegrationGrantStore(db, key);
    await store.saveAuthorization({
      ownerId,
      provider: 'linear',
      accountId: 'linear-acct',
      accountName: 'Ada',
      credentials,
      expectedRevision: 0,
      now: 1,
    });
  });
  afterEach(async () => mf.dispose());

  it('serializes overlapping claims and reclaims an expired lease while preserving the original attempt time', async () => {
    const results = await Promise.all([
      store.claimLinearRefresh(ownerId, 1, 'lease-a', 100, 1_000, 0),
      store.claimLinearRefresh(ownerId, 1, 'lease-b', 100, 1_000, 0),
    ]);
    expect(results.sort()).toEqual(['busy', 'claimed']);
    const lease = results[0] === 'claimed' ? 'lease-a' : 'lease-b';
    expect(await store.claimLinearRefresh(ownerId, 1, 'lease-c', 1_101, 1_000, 0)).toBe('claimed');
    expect(
      await db
        .prepare(
          'SELECT refresh_started_at,refresh_lease_token FROM integration_connections WHERE owner_id=?',
        )
        .bind(ownerId)
        .first(),
    ).toMatchObject({ refresh_started_at: 100, refresh_lease_token: 'lease-c' });
    expect(
      await store.commitLinearRefresh(ownerId, 1, lease, { ...credentials, accessToken: 'late' }, 1_102),
    ).toBe(false);
  });

  it('commits only a live matching lease and makes commits after revocation inert', async () => {
    expect(await store.claimLinearRefresh(ownerId, 1, 'lease-a', 100, 1_000, 0)).toBe('claimed');
    expect(
      await store.commitLinearRefresh(
        ownerId,
        1,
        'wrong-lease',
        { ...credentials, accessToken: 'wrong' },
        200,
      ),
    ).toBe(false);
    expect(
      await store.commitLinearRefresh(
        ownerId,
        1,
        'lease-a',
        { ...credentials, accessToken: 'new-access' },
        200,
      ),
    ).toBe(true);
    expect(await store.readGrant(ownerId, 'linear')).toMatchObject({
      revision: 2,
      credentials: { accessToken: 'new-access' },
    });
    expect(await store.claimLinearRefresh(ownerId, 2, 'lease-b', 300, 1_000, 0)).toBe('claimed');
    expect(await store.disconnect(ownerId, 'linear', 2, 400)).toBe(true);
    expect(await store.commitLinearRefresh(ownerId, 2, 'lease-b', credentials, 500)).toBe(false);
    expect(await store.readGrant(ownerId, 'linear')).toMatchObject({
      status: 'revoked',
      revision: 3,
      credentials: null,
    });
  });

  it('moves to reauth when the 30 minute attempt deadline cannot satisfy the requested remaining time', async () => {
    expect(await store.claimLinearRefresh(ownerId, 1, 'lease-a', 100, 1_000, 1_000)).toBe('claimed');
    expect(await store.claimLinearRefresh(ownerId, 1, 'lease-b', 1_800_100, 1_000, 1)).toBe('reauth');
    expect(await store.readGrant(ownerId, 'linear')).toMatchObject({
      status: 'reauth',
      revision: 2,
      credentials: null,
    });
    expect(await store.failLinearRefresh(ownerId, 1, 'lease-a', 1_800_101)).toBe(false);
  });

  it('terminal refresh failure transitions to reauth only for the current live lease', async () => {
    expect(await store.claimLinearRefresh(ownerId, 1, 'lease-a', 100, 1_000, 0)).toBe('claimed');
    expect(await store.failLinearRefresh(ownerId, 1, 'lease-wrong', 200)).toBe(false);
    expect(await store.failLinearRefresh(ownerId, 1, 'lease-a', 200)).toBe(true);
    expect(await store.readGrant(ownerId, 'linear')).toMatchObject({
      status: 'reauth',
      revision: 2,
      credentials: null,
    });
  });
});

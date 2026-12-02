import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { Miniflare } from 'miniflare';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createIntegrationGrantStore, importIntegrationGrantKey } from '../src/integration-grant-store.ts';
import { createIntegrationResourceStore } from '../src/integration-resource-store.ts';

describe('integration resource store with D1', () => {
  let mf: Miniflare;
  let db: Awaited<ReturnType<Miniflare['getD1Database']>>;
  let grants: ReturnType<typeof createIntegrationGrantStore>;
  let resources: ReturnType<typeof createIntegrationResourceStore>;
  const credentials = { accessToken: 'test-token', expiresAt: null };

  beforeEach(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok") } }',
      d1Databases: { DB: 'integration-resources' },
    });
    db = await mf.getD1Database('DB');
    for (const file of [
      '0010_integration_connections.sql',
      '0012_linear_refresh.sql',
      '0013_integration_resources.sql',
      '0014_integration_evidence.sql',
    ]) {
      const migration = await readFile(new URL(`../migrations/${file}`, import.meta.url), 'utf8');
      for (const statement of migration
        .split(';')
        .map((sql) => sql.trim())
        .filter(Boolean))
        await db.prepare(statement).run();
    }
    const key = await importIntegrationGrantKey(btoa(String.fromCharCode(...new Uint8Array(32).fill(7))));
    if (!key) throw new Error('test grant key must be 32 bytes');
    grants = createIntegrationGrantStore(db, key);
    resources = createIntegrationResourceStore(db);
  });
  afterEach(async () => mf.dispose());

  it('scopes selections by owner and connected generation and preserves GitHub installation IDs', async () => {
    await grants.saveAuthorization({
      ownerId: 'owner-a',
      provider: 'github',
      accountId: 'gh-a',
      accountName: 'Ada',
      credentials,
      expectedRevision: 0,
      now: 1,
    });
    await grants.saveAuthorization({
      ownerId: 'owner-b',
      provider: 'github',
      accountId: 'gh-b',
      accountName: 'Bea',
      credentials,
      expectedRevision: 0,
      now: 1,
    });
    expect(
      await resources.select({
        ownerId: 'owner-a',
        provider: 'github',
        kind: 'repository',
        remoteId: 'repo-1',
        commandId: 'owner-a-select-repo-1',
        parentId: 'installation-42',
        label: 'acme/widget',
        expectedRevision: 1,
        now: 2,
      }),
    ).toBe(true);
    expect(await resources.list('owner-a', 'github')).toEqual([
      {
        provider: 'github',
        kind: 'repository',
        remoteId: 'repo-1',
        parentId: 'installation-42',
        label: 'acme/widget',
        selectedAt: 2,
      },
    ]);
    expect(await resources.list('owner-b', 'github')).toEqual([]);
    expect(
      await resources.select({
        ownerId: 'owner-b',
        provider: 'github',
        kind: 'repository',
        remoteId: 'repo-1',
        commandId: 'owner-b-select-repo-1',
        parentId: 'installation-99',
        label: 'other/widget',
        expectedRevision: 1,
        now: 3,
      }),
    ).toBe(true);
    expect((await resources.list('owner-a', 'github'))[0]?.parentId).toBe('installation-42');
  });

  it('rejects stale revisions and wrong provider-kind combinations', async () => {
    await grants.saveAuthorization({
      ownerId: 'owner',
      provider: 'linear',
      accountId: 'lin-1',
      accountName: 'Ada',
      credentials,
      expectedRevision: 0,
      now: 1,
    });
    expect(
      await resources.select({
        ownerId: 'owner',
        provider: 'linear',
        kind: 'team',
        remoteId: 'team-1',
        commandId: 'stale-team-select',
        parentId: null,
        label: 'Platform',
        expectedRevision: 2,
        now: 2,
      }),
    ).toBe(false);
    expect(
      await resources.select({
        ownerId: 'owner',
        provider: 'github',
        kind: 'project',
        remoteId: 'p',
        commandId: 'wrong-kind-select',
        parentId: null,
        label: 'Bad',
        expectedRevision: 1,
        now: 2,
      }),
    ).toBe(false);
    expect(await resources.list('owner', 'linear')).toEqual([]);
  });

  it('retains selections through refresh/reconnect generation, and hides old selections after explicit disconnect', async () => {
    await grants.saveAuthorization({
      ownerId: 'owner',
      provider: 'github',
      accountId: 'gh',
      accountName: 'Ada',
      credentials,
      expectedRevision: 0,
      now: 1,
    });
    await resources.select({
      ownerId: 'owner',
      provider: 'github',
      kind: 'repository',
      remoteId: 'r',
      commandId: 'initial-select',
      parentId: 'inst',
      label: 'repo',
      expectedRevision: 1,
      now: 2,
    });
    await db
      .prepare(
        'UPDATE integration_connections SET revision=revision+1, credentials_ciphertext=?, credentials_iv=?, updated_at=? WHERE owner_id=? AND provider=?',
      )
      .bind('cipher', 'iv', 3, 'owner', 'github')
      .run();
    expect(await resources.list('owner', 'github')).toHaveLength(1);
    expect(
      await resources.select({
        ownerId: 'owner',
        provider: 'github',
        kind: 'repository',
        remoteId: 'after-rotation',
        commandId: 'select-after-rotation-stale',
        parentId: 'inst',
        label: 'stale repo',
        expectedRevision: 1,
        now: 3,
      }),
    ).toBe(false);
    expect(
      await resources.select({
        ownerId: 'owner',
        provider: 'github',
        kind: 'repository',
        remoteId: 'after-rotation',
        commandId: 'select-after-rotation',
        parentId: 'inst',
        label: 'fresh repo',
        expectedRevision: 2,
        now: 3,
      }),
    ).toBe(true);
    expect(await grants.disconnect('owner', 'github', 2, 4)).toBe(true);
    expect(
      await grants.saveAuthorization({
        ownerId: 'owner',
        provider: 'github',
        accountId: 'gh',
        accountName: 'Ada',
        credentials,
        expectedRevision: 3,
        now: 5,
      }),
    ).toBe('saved');
    expect(await resources.list('owner', 'github')).toEqual([]);
    expect(
      await resources.select({
        ownerId: 'owner',
        provider: 'github',
        kind: 'repository',
        remoteId: 'new',
        commandId: 'new-select',
        parentId: 'inst',
        label: 'new repo',
        expectedRevision: 2,
        now: 6,
      }),
    ).toBe(false);
    expect(
      await resources.select({
        ownerId: 'owner',
        provider: 'github',
        kind: 'repository',
        remoteId: 'new',
        commandId: 'new-select-current-grant',
        parentId: 'inst',
        label: 'new repo',
        expectedRevision: 4,
        now: 7,
      }),
    ).toBe(true);
  });

  it('tombstones a resource idempotently and keeps removal owner-scoped', async () => {
    await grants.saveAuthorization({
      ownerId: 'owner',
      provider: 'linear',
      accountId: 'lin',
      accountName: 'Ada',
      credentials,
      expectedRevision: 0,
      now: 1,
    });
    await resources.select({
      ownerId: 'owner',
      provider: 'linear',
      kind: 'project',
      remoteId: 'proj',
      commandId: 'select-project',
      parentId: 'team-1',
      label: 'Launch',
      expectedRevision: 1,
      now: 2,
    });
    expect(
      await resources.remove({
        ownerId: 'other',
        provider: 'linear',
        kind: 'project',
        remoteId: 'proj',
        commandId: 'remove-other-owner',
        now: 3,
      }),
    ).toBe(false);
    expect(
      await resources.remove({
        ownerId: 'owner',
        provider: 'linear',
        kind: 'project',
        remoteId: 'proj',
        commandId: 'remove-project',
        now: 4,
      }),
    ).toBe(true);
    expect(
      await resources.remove({
        ownerId: 'owner',
        provider: 'linear',
        kind: 'project',
        remoteId: 'proj',
        commandId: 'remove-project',
        now: 5,
      }),
    ).toBe(false);
    expect(await resources.list('owner', 'linear')).toEqual([]);
  });

  it('does not let replayed selections undo a later removal', async () => {
    await grants.saveAuthorization({
      ownerId: 'owner',
      provider: 'linear',
      accountId: 'lin',
      accountName: 'Ada',
      credentials,
      expectedRevision: 0,
      now: 1,
    });
    const select = {
      ownerId: 'owner',
      provider: 'linear' as const,
      kind: 'project' as const,
      remoteId: 'project-a',
      parentId: 'team',
      label: 'A',
      commandId: 'select-A',
      expectedRevision: 1,
      now: 2,
    };
    await resources.select(select);
    await resources.remove({
      ownerId: 'owner',
      provider: 'linear',
      kind: 'project',
      remoteId: 'project-a',
      commandId: 'remove-B',
      now: 3,
    });
    expect(await resources.select({ ...select, now: 4 })).toBe(false);
    expect(await resources.list('owner', 'linear')).toEqual([]);
  });

  it('keeps a missing-resource removal receipt so replay cannot remove a later selection', async () => {
    await grants.saveAuthorization({
      ownerId: 'owner',
      provider: 'linear',
      accountId: 'lin',
      accountName: 'Ada',
      credentials,
      expectedRevision: 0,
      now: 1,
    });
    const remove = {
      ownerId: 'owner',
      provider: 'linear' as const,
      kind: 'project' as const,
      remoteId: 'project-later',
      commandId: 'remove-early',
      now: 2,
    };
    expect(await resources.remove(remove)).toBe(false);
    await resources.select({
      ownerId: 'owner',
      provider: 'linear',
      kind: 'project',
      remoteId: 'project-later',
      parentId: 'team',
      label: 'Later',
      commandId: 'select-later',
      expectedRevision: 1,
      now: 3,
    });
    expect(await resources.remove({ ...remove, now: 4 })).toBe(false);
    expect(await resources.list('owner', 'linear')).toHaveLength(1);
  });
});

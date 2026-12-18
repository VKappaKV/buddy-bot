import { createGithubOAuthClient } from '../../../src/github/oauth.ts';
import { Miniflare } from 'miniflare';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyD1Migrations, createD1TestDatabase } from '../../d1-fixture.ts';
import {
  createIntegrationGrantStore,
  importIntegrationGrantKey,
} from '../../../src/integration/grant-store.ts';
import { createIntegrationResourceStore } from '../../../src/integration/resource/store.ts';
import { handleIntegrationResourceCommand } from '../../../src/integration/resource/command.ts';
import { createLinearOAuthClient } from '../../../src/linear/oauth.ts';

describe('resource commands through provider and D1 boundaries', () => {
  let mf: Miniflare;
  let grants: ReturnType<typeof createIntegrationGrantStore>;
  let resources: ReturnType<typeof createIntegrationResourceStore>;
  const ownerId = 'owner';
  const cursor = 'after +/=?%';

  beforeEach(async () => {
    const fixture = await createD1TestDatabase('integration-resource-commands');
    mf = fixture.miniflare;
    await applyD1Migrations(fixture.db, [
      '0010_integration_connections.sql',
      '0012_linear_refresh.sql',
      '0013_integration_resources.sql',
      '0014_integration_evidence.sql',
    ]);
    const key = await importIntegrationGrantKey(btoa(String.fromCharCode(...new Uint8Array(32).fill(7))));
    if (!key) throw new Error('test key invalid');
    grants = createIntegrationGrantStore(fixture.db, key);
    resources = createIntegrationResourceStore(fixture.db);
    await grants.saveAuthorization({
      ownerId,
      provider: 'linear',
      accountId: 'account',
      accountName: 'Ada',
      credentials: { accessToken: 'access', refreshToken: 'refresh', expiresAt: Date.now() + 3_600_000 },
      expectedRevision: 0,
      now: Date.now(),
    });
  });
  afterEach(async () => mf.dispose());

  function provider(beforeResponse?: () => Promise<void>) {
    const fetcher = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => {
      await beforeResponse?.();
      const after = JSON.parse(String(_init?.body)).variables?.after;
      return Response.json({
        data: {
          teams: {
            nodes: [{ id: 'team-a', name: 'Team A' }],
            pageInfo: { hasNextPage: !after, endCursor: after ? null : cursor },
          },
        },
      });
    });
    return { fetcher, linear: createLinearOAuthClient({ clientId: 'fixture', fetcher }) };
  }

  it('round trips opaque provider cursors and preserves selection receipt idempotency', async () => {
    const { linear, fetcher } = provider();
    const input = { ownerId, commandId: 'browse', grants, resources, linear };
    const browse = await handleIntegrationResourceCommand({
      ...input,
      action: 'browse',
      args: 'linear team',
    });
    expect(browse).toContain(`/risorse linear team ${encodeURIComponent(cursor)}`);
    const args = `linear team team-a ${encodeURIComponent(cursor)}`;
    const selected = await handleIntegrationResourceCommand({
      ...input,
      commandId: 'select',
      action: 'select',
      args,
    });
    expect(selected).toContain('aggiunto alle risorse seguite');
    const request = fetcher.mock.calls[1]?.[1];
    expect(JSON.parse(String(request?.body)).variables.after).toBe(cursor);
    const first = await resources.list(ownerId, 'linear');
    await handleIntegrationResourceCommand({ ...input, commandId: 'select', action: 'select', args });
    expect(await resources.list(ownerId, 'linear')).toEqual(first);
    expect(await resources.list('another-owner', 'linear')).toEqual([]);
  });

  it('rejects malformed cursors before provider access and surfaces malformed provider bodies', async () => {
    const { linear, fetcher } = provider();
    const input = { ownerId, commandId: 'browse', grants, resources, linear, action: 'browse' as const };
    expect(await handleIntegrationResourceCommand({ ...input, args: 'linear team %ZZ' })).toContain(
      'cursore non',
    );
    expect(await handleIntegrationResourceCommand({ ...input, args: 'linear team %0A' })).toContain(
      'cursore non',
    );
    expect(fetcher).not.toHaveBeenCalled();
    fetcher.mockResolvedValueOnce(Response.json({ data: { teams: { nodes: 'invalid' } } }));
    expect(await handleIntegrationResourceCommand({ ...input, args: 'linear team' })).toContain(
      'Non riesco a leggere',
    );
    expect(await resources.list(ownerId, 'linear')).toEqual([]);
  });

  it('fences a selection when the connection changes during the provider read', async () => {
    const { linear } = provider(async () => {
      await grants.disconnect(ownerId, 'linear', 1, Date.now());
    });
    const result = await handleIntegrationResourceCommand({
      ownerId,
      commandId: 'stale-select',
      grants,
      resources,
      linear,
      action: 'select',
      args: 'linear team team-a',
    });
    expect(result).toContain('collegamento');
    expect(await resources.list(ownerId, 'linear')).toEqual([]);
  });

  it('checks GitHub installation ownership before reading or selecting repositories', async () => {
    await grants.saveAuthorization({
      ownerId,
      provider: 'github',
      accountId: 'gh-account',
      accountName: 'Ada',
      credentials: { accessToken: 'github-access', expiresAt: null },
      expectedRevision: 0,
      now: Date.now(),
    });
    const fetcher = vi.fn(async (url: RequestInfo | URL) => {
      if (new URL(String(url)).pathname === '/user/installations') {
        return Response.json({ installations: [{ id: 42, account: { login: 'acme' } }] });
      }
      return Response.json(
        { repositories: [{ id: 7, name: 'widget', full_name: 'acme/widget' }] },
        {
          headers: {
            link: '<https://api.github.com/user/installations/42/repositories?page=3&per_page=16>; rel="next"',
          },
        },
      );
    });
    const github = createGithubOAuthClient({ clientId: 'fixture', clientSecret: 'fixture-secret', fetcher });
    const input = { ownerId, commandId: 'github', grants, resources, github };
    expect(
      await handleIntegrationResourceCommand({ ...input, action: 'browse', args: 'github 99' }),
    ).toContain('non');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(
      await handleIntegrationResourceCommand({ ...input, action: 'select', args: 'github 99 7' }),
    ).toContain('non');
    expect(fetcher).toHaveBeenCalledTimes(2);
    const browse = await handleIntegrationResourceCommand({
      ...input,
      action: 'browse',
      args: 'github 42 2',
    });
    expect(browse).toContain('/risorse github 42 3');
    expect(browse).toContain('/segui github 42 <repositoryId> 2');
    expect(String(fetcher.mock.calls.at(-1)?.[0])).toContain('page=2');
    expect(
      await handleIntegrationResourceCommand({
        ...input,
        commandId: 'github-select',
        action: 'select',
        args: 'github 42 7 2',
      }),
    ).toContain('aggiunto');
    expect((await resources.list(ownerId, 'github'))[0]?.parentId).toBe('42');
  });

  it('keeps the selected-resource page boundary and next-page command', async () => {
    for (let index = 0; index < 17; index += 1) {
      expect(
        await resources.select({
          ownerId,
          provider: 'linear',
          kind: 'team',
          remoteId: `team-${String(index).padStart(2, '0')}`,
          parentId: null,
          label: `Team ${index}`,
          commandId: `seed-${index}`,
          expectedRevision: 1,
          now: index,
        }),
      ).toBe(true);
    }
    const input = { ownerId, commandId: 'selected', grants, resources, action: 'browse' as const };
    const first = await handleIntegrationResourceCommand({ ...input, args: 'selezionate linear 1' });
    expect(first).toContain('pagina 1/2');
    expect(first.match(/ID team-/g)).toHaveLength(16);
    expect(first).toContain('/risorse selezionate linear 2');
    const last = await handleIntegrationResourceCommand({ ...input, args: 'selezionate linear 2' });
    expect(last.match(/ID team-/g)).toHaveLength(1);
    expect(last).not.toContain('Pagina successiva');
    expect(await handleIntegrationResourceCommand({ ...input, args: 'selezionate linear 3' })).toContain(
      'non esiste',
    );
  });
});

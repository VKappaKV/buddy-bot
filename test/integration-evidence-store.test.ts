import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { Miniflare } from 'miniflare';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createIntegrationEvidenceStore } from '../src/integration-evidence-store.ts';
import type { EvidenceSource } from '../src/integration-evidence.ts';
import { runNextEvidencePage } from '../src/integration-evidence-import.ts';
import { fetchGithubEvidencePage } from '../src/github-evidence.ts';

describe('integration evidence store with D1', () => {
  let mf: Miniflare;
  let db: Awaited<ReturnType<Miniflare['getD1Database']>>;
  let store: ReturnType<typeof createIntegrationEvidenceStore>;
  const source: EvidenceSource = {
    provider: 'github',
    kind: 'repository',
    remoteId: 'repo-1',
    parentId: 'install-1',
    label: 'acme/widget',
    accountId: 'acct-1',
    connectionRevision: 1,
    selectionGeneration: 1,
    selectionRevision: 1,
  };

  beforeEach(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok") } }',
      d1Databases: { DB: 'integration-evidence' },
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
    await db
      .prepare(`INSERT INTO integration_connections
      (owner_id,provider,revision,selection_generation,account_id,account_name,status,
       credentials_ciphertext,credentials_iv,updated_at)
      VALUES ('owner-a','github',1,1,'acct-1','Ada','connected','cipher','iv',1),
             ('owner-b','github',1,1,'acct-b','Bea','connected','cipher','iv',1)`)
      .run();
    await addSelection('owner-a', source);
    await addSelection('owner-b', { ...source, accountId: 'acct-b' });
    store = createIntegrationEvidenceStore(db);
  });
  afterEach(async () => mf.dispose());

  async function addSelection(ownerId: string, value: EvidenceSource) {
    await db
      .prepare(`INSERT INTO integration_resource_selections
      (owner_id,provider,kind,remote_id,selection_generation,parent_id,label,selected_at,removed_at)
      VALUES (?,?,?,?,?,?,?,?,NULL)`)
      .bind(
        ownerId,
        value.provider,
        value.kind,
        value.remoteId,
        value.selectionGeneration,
        value.parentId,
        value.label,
        1,
      )
      .run();
  }

  const event = (id: string, occurredAt: number, actorId: string | null = 'acct-1') => ({
    id,
    occurredAt,
    actorId,
    action: 'opened',
    objectId: `pr-${id}`,
    objectLabel: `Change ${id}`,
    url: `https://github.com/acme/widget/pull/${id}`,
  });

  it('commits partial and complete pages with compare-and-swap replay protection', async () => {
    expect(await store.readProgress('owner-a', source)).toEqual({
      version: 0,
      watermark: null,
      window: null,
      cursor: null,
      attemptedAt: null,
      failure: null,
    });
    const window = { from: 100, through: 200 };
    expect(
      await store.commitPage({
        ownerId: 'owner-a',
        source,
        expectedVersion: 0,
        window,
        page: { events: [event('late', 180), event('early', 120)], nextCursor: 'next' },
        now: 210,
      }),
    ).toBe(true);
    expect(await store.readProgress('owner-a', source)).toEqual({
      version: 1,
      watermark: null,
      window,
      cursor: 'next',
      attemptedAt: 210,
      failure: null,
    });
    expect(
      await store.commitPage({
        ownerId: 'owner-a',
        source,
        expectedVersion: 0,
        window,
        page: { events: [], nextCursor: null },
        now: 211,
      }),
    ).toBe(false);
    expect(
      await store.commitPage({
        ownerId: 'owner-a',
        source,
        expectedVersion: 1,
        window,
        page: { events: [event('final', 200)], nextCursor: null },
        now: 220,
      }),
    ).toBe(true);
    expect(await store.readProgress('owner-a', source)).toEqual({
      version: 2,
      watermark: 200,
      window: null,
      cursor: null,
      attemptedAt: 220,
      failure: null,
    });
    expect((await store.listEntries('owner-a', 10)).map((e) => e.id)).toEqual(['final', 'late', 'early']);
  });

  it('keeps failures and invalid pages from advancing the saved watermark', async () => {
    const window = { from: 1, through: 100 };
    expect(
      await store.commitPage({
        ownerId: 'owner-a',
        source,
        expectedVersion: 0,
        window,
        page: { events: [event('one', 90)], nextCursor: null },
        now: 101,
      }),
    ).toBe(true);
    expect(
      await store.failPage({
        ownerId: 'owner-a',
        source,
        expectedVersion: 1,
        failure: 'unavailable',
        now: 102,
      }),
    ).toBe(true);
    expect(await store.readProgress('owner-a', source)).toEqual({
      version: 2,
      watermark: 100,
      window: null,
      cursor: null,
      attemptedAt: 102,
      failure: 'unavailable',
    });
    expect(
      await store.commitPage({
        ownerId: 'owner-a',
        source,
        expectedVersion: 2,
        window,
        page: { events: [{ ...event('bad', 200), objectLabel: 'x'.repeat(1001) }], nextCursor: null },
        now: 103,
      }),
    ).toBe(false);
    expect(
      await store.commitPage({
        ownerId: 'owner-a',
        source,
        expectedVersion: 2,
        window,
        page: { events: [event('outside-window', 101)], nextCursor: null },
        now: 104,
      }),
    ).toBe(false);
    expect(await store.readProgress('owner-a', source)).toMatchObject({
      version: 2,
      watermark: 100,
      attemptedAt: 102,
    });
  });

  it('fences stale connection or selection revisions and keeps data owner-scoped', async () => {
    expect(await store.appendEvent('owner-a', source, event('private', 5), 6)).toBe(true);
    expect(await store.appendEvent('owner-a', source, event('private', 5), 7)).toBe(true);
    expect(
      await store.commitPage({
        ownerId: 'owner-a',
        source,
        expectedVersion: 0,
        window: { from: 0, through: 10 },
        page: { events: [], nextCursor: 'resume-me' },
        now: 8,
      }),
    ).toBe(true);
    expect(await store.listEntries('owner-b', 20)).toEqual([]);
    await db
      .prepare(`UPDATE integration_resource_selections SET selection_revision=selection_revision+1
      WHERE owner_id='owner-a' AND provider='github' AND remote_id='repo-1'`)
      .run();
    expect(await store.appendEvent('owner-a', source, event('stale-select', 7), 8)).toBe(false);
    expect(await store.readProgress('owner-a', (await store.listSources('owner-a', 'github'))[0]!)).toEqual({
      version: 0,
      watermark: null,
      window: null,
      cursor: null,
      attemptedAt: null,
      failure: null,
    });
    expect(
      await store.commitPage({
        ownerId: 'owner-a',
        source,
        expectedVersion: 0,
        window: { from: 0, through: 10 },
        page: { events: [], nextCursor: null },
        now: 9,
      }),
    ).toBe(false);
    expect((await store.listEntries('owner-a', 10)).map((e) => e.id)).toEqual(['private']);
    expect(await store.appendEvent('owner-b', source, event('wrong-account', 9), 10)).toBe(false);
  });

  it('accepts signed appends across credential renewal but rejects an old generation', async () => {
    await db
      .prepare(`UPDATE integration_connections SET revision=revision+1,
      credentials_ciphertext='new-cipher',credentials_iv='new-iv' WHERE owner_id='owner-a' AND provider='github'`)
      .run();
    expect(await store.appendEvent('owner-a', source, event('webhook-after-refresh', 25), 26)).toBe(true);
    expect(
      await store.commitPage({
        ownerId: 'owner-a',
        source,
        expectedVersion: 0,
        window: { from: 0, through: 30 },
        page: { events: [], nextCursor: null },
        now: 27,
      }),
    ).toBe(false);
    expect((await store.listEntries('owner-a', 10)).map((item) => item.id)).toEqual([
      'webhook-after-refresh',
    ]);

    await db
      .prepare(`UPDATE integration_connections SET selection_generation=2
      WHERE owner_id='owner-a' AND provider='github'`)
      .run();
    expect(await store.appendEvent('owner-a', source, event('old-generation', 28), 29)).toBe(false);
    expect(await store.listEntries('owner-a', 10)).toEqual([]);
  });

  it('orders sources by when their current poll interval expires', async () => {
    const second = { ...source, remoteId: 'repo-2', label: 'acme/second' };
    await addSelection('owner-a', second);
    const sources = await store.listSources('owner-a', 'github');
    const primary = sources.find((item) => item.remoteId === 'repo-1')!;
    const partial = sources.find((item) => item.remoteId === 'repo-2')!;
    const window = { from: 1, through: 100 };
    expect(
      await store.commitPage({
        ownerId: 'owner-a',
        source: primary,
        expectedVersion: 0,
        window,
        page: { events: [], nextCursor: null },
        now: 100_000,
      }),
    ).toBe(true);
    expect(
      await store.commitPage({
        ownerId: 'owner-a',
        source: partial,
        expectedVersion: 0,
        window,
        page: { events: [], nextCursor: 'continue' },
        now: 150_000,
      }),
    ).toBe(true);
    expect((await store.listSources('owner-a', 'github')).map((item) => item.remoteId)).toEqual([
      'repo-2',
      'repo-1',
    ]);
  });

  it('deduplicates a provider event shared by selected scopes and attributes only exact account actors', async () => {
    const second = { ...source, remoteId: 'repo-2', label: 'acme/second' };
    await addSelection('owner-a', second);
    const listed = await store.listSources('owner-a', 'github');
    const first = listed.find((s) => s.remoteId === 'repo-1');
    const other = listed.find((s) => s.remoteId === 'repo-2');
    expect(first).toBeDefined();
    expect(other).toBeDefined();
    expect(await store.appendEvent('owner-a', first!, event('shared', 30), 31)).toBe(true);
    expect(await store.appendEvent('owner-a', other!, event('shared', 30), 32)).toBe(true);
    expect(await store.appendEvent('owner-a', other!, event('context', 29, 'another-user'), 32)).toBe(true);
    const entries = await store.listEntries('owner-a', 10);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ id: 'shared', attribution: 'personal', sourceLabel: 'acme/second' });
    expect(entries[1]?.attribution).toBe('context');
  });

  it('resumes a numeric GitHub selection beyond the first membership page before importing evidence', async () => {
    const numericSource = {
      ...source,
      remoteId: '9001',
      parentId: '7001',
      label: 'stale-label/ignored',
    };
    await db
      .prepare(
        `UPDATE integration_connections SET account_id='4242' WHERE owner_id='owner-a' AND provider='github'`,
      )
      .run();
    await addSelection('owner-a', numericSource);

    const fixedNow = 10 * 86_400_000;
    const membership = '/user/installations/7001/repositories';
    const issuePath = '/repos/octo/widget/issues';
    const eventPath = '/repos/octo/widget/issues/7/events';
    let membershipPageOneCalls = 0;
    let membershipPageTwoCalls = 0;
    let issueCalls = 0;
    let eventCalls = 0;
    const fetcher: typeof fetch = async (input) => {
      const requestUrl = new URL(String(input));
      if (requestUrl.pathname === membership && requestUrl.searchParams.get('page') === '1') {
        membershipPageOneCalls += 1;
        return new Response(
          JSON.stringify({
            repositories: Array.from({ length: 100 }, (_, i) => ({
              id: 20_000 + i,
              full_name: `other/repo-${i}`,
            })),
          }),
          {
            headers: {
              'Content-Type': 'application/json',
              Link: `<https://api.github.com${membership}?per_page=100&page=2>; rel="next"`,
            },
          },
        );
      }
      if (requestUrl.pathname === membership && requestUrl.searchParams.get('page') === '2') {
        membershipPageTwoCalls += 1;
        return new Response(
          JSON.stringify({
            repositories: Array.from({ length: 6 }, (_, i) =>
              i === 4
                ? { id: 9001, full_name: 'octo/widget' }
                : { id: 30_000 + i, full_name: `other/second-${i}` },
            ),
          }),
          { headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (requestUrl.pathname === issuePath) {
        issueCalls += 1;
        return new Response(JSON.stringify([{ number: 7 }]), {
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (requestUrl.pathname === eventPath) {
        eventCalls += 1;
        return new Response(
          JSON.stringify([
            {
              id: 7654321,
              created_at: new Date(fixedNow - 1_000).toISOString(),
              event: 'closed',
              actor: { id: 4242 },
              html_url: 'https://github.com/octo/widget/issues/7#event-7654321',
            },
          ]),
          {
            headers: {
              'Content-Type': 'application/json',
              ...(requestUrl.searchParams.get('page') === '2'
                ? {}
                : { Link: `<https://api.github.com${eventPath}?per_page=16&page=2>; rel="next"` }),
            },
          },
        );
      }
      throw new Error(`Unexpected synthetic GitHub request: ${requestUrl.pathname}${requestUrl.search}`);
    };
    const run = async () =>
      runNextEvidencePage({
        ownerId: 'owner-a',
        provider: 'github',
        target: { remoteId: '9001', parentId: '7001' },
        store,
        getAccess: async () => ({
          status: 'ready',
          accessToken: 'synthetic',
          accountId: '4242',
          revision: 1,
        }),
        fetchPage: (input) => fetchGithubEvidencePage({ ...input, fetcher }),
        now: () => fixedNow,
        minIntervalMs: 0,
      });

    const first = await run();
    expect(first.status).toBe('partial');
    expect(first.status === 'partial' && first.progress).toMatchObject({
      watermark: null,
      window: { from: 3 * 86_400_000, through: fixedNow },
    });
    expect(membershipPageOneCalls).toBe(1);
    expect(membershipPageTwoCalls).toBe(0);

    store = createIntegrationEvidenceStore(db);
    const persisted = await store.readProgress(
      'owner-a',
      (await store.listSources('owner-a', 'github')).find((item) => item.remoteId === '9001')!,
    );
    expect(persisted).toMatchObject({ watermark: null, window: { from: 3 * 86_400_000, through: fixedNow } });
    expect(persisted.cursor).toBeTruthy();

    const laterStatuses: string[] = [];
    for (let i = 0; i < 4; i += 1) laterStatuses.push((await run()).status);
    expect(laterStatuses).toEqual(['partial', 'partial', 'partial', 'completed']);
    expect(membershipPageOneCalls).toBe(1);
    expect(membershipPageTwoCalls).toBe(4);
    expect(issueCalls).toBe(1);
    expect(eventCalls).toBe(2);
    const entries = await store.listEntries('owner-a', 10);
    expect(entries.filter((entry) => entry.provider === 'github')).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      id: 'github-event:7654321',
      actorId: '4242',
      attribution: 'personal',
      sourceLabel: 'stale-label/ignored',
    });
    const completed = await store.readProgress(
      'owner-a',
      (await store.listSources('owner-a', 'github')).find((item) => item.remoteId === '9001')!,
    );
    expect(completed).toMatchObject({ watermark: fixedNow, window: null, cursor: null });

    await db
      .prepare(
        `UPDATE integration_resource_selections SET removed_at=? WHERE owner_id='owner-a' AND provider='github' AND remote_id='9001'`,
      )
      .bind(fixedNow + 1)
      .run();
    const callsBeforeRemovalCheck = membershipPageOneCalls;
    expect((await run()).status).toBe('conflict');
    expect(membershipPageOneCalls).toBe(callsBeforeRemovalCheck);
  });
});

import assert from 'node:assert/strict';
import { test } from 'vitest';
import { fetchLinearEvidencePage, LinearEvidenceError } from '../../src/linear/evidence.ts';
import type { EvidenceSource } from '../../src/integration/evidence/model.ts';

const source: EvidenceSource = {
  provider: 'linear',
  kind: 'team',
  remoteId: 'team-1',
  parentId: null,
  label: 'Team',
  accountId: 'acct',
  connectionRevision: 1,
  selectionGeneration: 1,
  selectionRevision: 1,
};
const window = { from: Date.parse('2026-01-01T00:00:00Z'), through: Date.parse('2026-01-31T23:59:59Z') };
const issue = (overrides: Record<string, unknown> = {}) => ({
  id: 'issue-1',
  identifier: 'ENG-1',
  title: 'private issue title',
  description: 'private body',
  updatedAt: '2026-01-15T12:00:00Z',
  url: 'https://linear.app/acme/issue/ENG-1',
  team: { id: 'team-1' },
  project: null,
  creator: { id: 'creator' },
  assignee: { id: 'assignee' },
  ...overrides,
});
const response = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), { status });
const payload = (nodes: unknown[], hasNextPage = false, endCursor: string | null = null) => ({
  data: { issues: { nodes, pageInfo: { hasNextPage, endCursor } } },
});

test('queries only the selected team and fixed time range, and emits attribution-free metadata snapshots', async () => {
  let request: RequestInit | undefined;
  const result = await fetchLinearEvidencePage({
    source,
    accessToken: 'token',
    window,
    cursor: null,
    fetcher: async (_input, init) => {
      request = init;
      return response(payload([issue()]));
    },
  });
  assert.equal(request?.redirect, 'manual');
  const body = JSON.parse(String(request?.body));
  assert.match(body.query, /issues\(filter:/);
  assert.deepEqual(body.variables.filter, {
    team: { id: { eq: 'team-1' } },
    updatedAt: { gte: '2026-01-01T00:00:00.000Z', lte: '2026-01-31T23:59:59.000Z' },
  });
  assert.equal(body.variables.first, 16);
  assert.deepEqual(result, {
    events: [
      {
        id: 'issue-1:2026-01-15T12:00:00.000Z',
        occurredAt: Date.parse('2026-01-15T12:00:00Z'),
        actorId: null,
        action: 'snapshot',
        objectId: 'issue-1',
        objectLabel: 'ENG-1',
        url: 'https://linear.app/acme/issue/ENG-1',
      },
    ],
    nextCursor: null,
  });
  assert.equal(JSON.stringify(result).includes('private'), false);
  assert.equal(JSON.stringify(result).includes('creator'), false);
  assert.equal(JSON.stringify(result).includes('assignee'), false);
});

test('passes Relay cursors and rejects a repeated or missing next cursor', async () => {
  let variables: Record<string, unknown> | undefined;
  const page = await fetchLinearEvidencePage({
    source,
    accessToken: 'token',
    window,
    cursor: 'cursor-1',
    fetcher: async (_input, init) => {
      variables = JSON.parse(String(init?.body)).variables;
      return response(payload([issue()], true, 'cursor-2'));
    },
  });
  assert.equal(variables?.after, 'cursor-1');
  assert.equal(page.nextCursor, 'cursor-2');
  await assert.rejects(
    () =>
      fetchLinearEvidencePage({
        source,
        accessToken: 'token',
        window,
        cursor: 'cursor-1',
        fetcher: async () => response(payload([], true, 'cursor-1')),
      }),
    LinearEvidenceError,
  );
});

test('scopes project queries and verifies returned project membership', async () => {
  const projectSource = { ...source, kind: 'project' as const, remoteId: 'project-7' };
  let body: Record<string, unknown> | undefined;
  const result = await fetchLinearEvidencePage({
    source: projectSource,
    accessToken: 'token',
    window,
    cursor: null,
    fetcher: async (_input, init) => {
      body = JSON.parse(String(init?.body));
      return response(payload([issue({ project: { id: 'project-7' } })]));
    },
  });
  assert.ok(body);
  assert.deepEqual((body.variables as Record<string, unknown>).filter, {
    project: { id: { eq: 'project-7' } },
    updatedAt: { gte: '2026-01-01T00:00:00.000Z', lte: '2026-01-31T23:59:59.000Z' },
  });
  assert.equal(result.events.length, 1);
  await assert.rejects(
    () =>
      fetchLinearEvidencePage({
        source: projectSource,
        accessToken: 'token',
        window,
        cursor: null,
        fetcher: async () => response(payload([issue({ project: { id: 'foreign-project' } })])),
      }),
    LinearEvidenceError,
  );
});

test('rejects GraphQL partial errors and malformed pagination, filters outside-window snapshots, and drops unsafe URLs', async () => {
  await assert.rejects(
    () =>
      fetchLinearEvidencePage({
        source,
        accessToken: 'token',
        window,
        cursor: null,
        fetcher: async () => response({ ...payload([issue()]), errors: [{ message: 'partial' }] }),
      }),
    LinearEvidenceError,
  );
  await assert.rejects(
    () =>
      fetchLinearEvidencePage({
        source,
        accessToken: 'token',
        window,
        cursor: null,
        fetcher: async () =>
          response({ data: { issues: { nodes: [], pageInfo: { hasNextPage: true, endCursor: null } } } }),
      }),
    LinearEvidenceError,
  );
  const result = await fetchLinearEvidencePage({
    source,
    accessToken: 'token',
    window,
    cursor: null,
    fetcher: async () =>
      response(
        payload([
          issue({ updatedAt: '2026-02-01T00:00:00Z' }),
          issue({ id: 'issue-2', url: 'https://attacker.example/item' }),
        ]),
      ),
  });
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].url, null);
});

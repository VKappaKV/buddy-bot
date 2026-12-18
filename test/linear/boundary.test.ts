import { describe, expect, it } from 'vitest';
import { createLinearOAuthClient } from '../../src/linear/oauth.ts';
import { fetchLinearEvidencePage } from '../../src/linear/evidence.ts';
import type { EvidenceSource } from '../../src/integration/evidence/model.ts';

const client = (body: unknown) =>
  createLinearOAuthClient({ clientId: 'id', fetcher: async () => Response.json(body) });
const pageInfo = { hasNextPage: false, endCursor: null };
const source: EvidenceSource = {
  provider: 'linear',
  kind: 'team',
  remoteId: 'team',
  parentId: null,
  label: 'team',
  accountId: 'account',
  connectionRevision: 1,
  selectionGeneration: 1,
  selectionRevision: 1,
};
const window = { from: Date.parse('2026-01-01T00:00:00Z'), through: Date.parse('2026-01-31T23:59:59Z') };

describe('Linear external response boundaries', () => {
  it.each([
    null,
    [],
    { data: { viewer: { id: '', name: 'User' } } },
    { data: { viewer: { id: 'user', name: 'User' } }, errors: {} },
  ])('rejects malformed GraphQL payload %j', async (body) => {
    await expect(client(body).readIdentity('token')).rejects.toMatchObject({ kind: 'invalid-response' });
  });
  it('requires all fields in a project instead of asserting a generic response type', async () => {
    await expect(
      client({ data: { projects: { nodes: [{ id: 'project', name: 'Project' }], pageInfo } } }).listProjects(
        'token',
      ),
    ).rejects.toMatchObject({ kind: 'invalid-response' });
  });
  it.each([null, '', 'cursor'])(
    'rejects missing and repeated live Relay continuations %j',
    async (endCursor) => {
      await expect(
        client({ data: { teams: { nodes: [], pageInfo: { hasNextPage: true, endCursor } } } }).listTeams(
          'token',
          'cursor',
        ),
      ).rejects.toMatchObject({ kind: 'invalid-response' });
    },
  );
  it.each([
    [401, 'unauthorized'],
    [503, 'unavailable'],
  ] as const)('keeps HTTP %i classified when error JSON is malformed', async (status, kind) => {
    const oauth = createLinearOAuthClient({
      clientId: 'id',
      fetcher: async () => new Response('unreadable', { status }),
    });
    await expect(oauth.readIdentity('token')).rejects.toMatchObject({ kind });
  });
  it.each([
    ['UNAUTHENTICATED', 'unauthorized'],
    ['INTERNAL_SERVER_ERROR', 'unavailable'],
  ])('classifies GraphQL error %s before decoding partial data', async (code, kind) => {
    await expect(
      client({
        data: { viewer: { id: 'user', name: 'User' } },
        errors: [{ extensions: { code } }],
      }).readIdentity('token'),
    ).rejects.toMatchObject({ kind });
  });
  it.each([
    null,
    [],
    { data: { issues: { nodes: [], pageInfo } }, errors: {} },
    { data: { issues: { nodes: [null], pageInfo } } },
  ])('rejects malformed evidence envelopes and nodes %j', async (body) => {
    await expect(
      fetchLinearEvidencePage({
        source,
        accessToken: 'token',
        window,
        cursor: null,
        fetcher: async () => Response.json(body),
      }),
    ).rejects.toMatchObject({ code: 'invalid_response' });
  });
});

import { describe, expect, it } from 'vitest';
import { createGithubOAuthClient } from '../../src/github/oauth.ts';
import { fetchGithubEvidencePage } from '../../src/github/evidence.ts';
import type { EvidenceSource } from '../../src/integration/evidence/model.ts';

const response = (body: unknown) => Response.json(body);
const source: EvidenceSource = {
  provider: 'github',
  kind: 'repository',
  remoteId: '42',
  parentId: '7',
  label: 'repo',
  accountId: 'account',
  connectionRevision: 1,
  selectionGeneration: 1,
  selectionRevision: 1,
};
const window = { from: Date.parse('2026-01-01T00:00:00Z'), through: Date.parse('2026-01-31T23:59:59Z') };
const token = { access_token: 'access', token_type: 'bearer' };
const client = (body: unknown) =>
  createGithubOAuthClient({ clientId: 'id', clientSecret: 'secret', fetcher: async () => response(body) });

describe('GitHub external response boundaries', () => {
  it.each([
    null,
    [],
    { ...token, access_token: '' },
    { ...token, expires_in: -1 },
    { ...token, refresh_token: '' },
  ])('rejects malformed token payload %j', async (body) => {
    await expect(
      client(body).exchangeCode({
        code: 'code',
        redirectUri: 'https://app.test/callback',
        verifier: 'v'.repeat(43),
      }),
    ).rejects.toMatchObject({ code: 'invalid_response' });
  });
  it.each([
    null,
    [],
    { id: -1, login: 'user' },
    { id: 1.5, login: 'user' },
    { id: 'invalid', login: 'user' },
  ])('rejects malformed identity %j', async (body) => {
    await expect(client(body).readIdentity('token')).rejects.toMatchObject({ code: 'invalid_response' });
  });
  it.each([null, { installations: [null] }, { installations: [{ id: {}, account: { login: 'org' } }] }])(
    'rejects malformed installations %j',
    async (body) => {
      await expect(client(body).listInstallations('token')).rejects.toMatchObject({
        code: 'invalid_response',
      });
    },
  );
  it.each([null, { repositories: [null] }, { repositories: [{ id: 3, name: '' }] }])(
    'rejects malformed repositories %j',
    async (body) => {
      await expect(client(body).listRepositories('token', '7')).rejects.toMatchObject({
        code: 'invalid_response',
      });
    },
  );
  it('rejects invalid membership rows with a provider error instead of trusting a cast', async () => {
    await expect(
      fetchGithubEvidencePage({
        source,
        accessToken: 'token',
        window,
        cursor: null,
        fetcher: async () => response({ repositories: [null] }),
      }),
    ).rejects.toMatchObject({ code: 'provider' });
  });
  it.each([[null], [{ number: '9' }]])(
    'rejects malformed issue pages before advancing their cursor %j',
    async (issues) => {
      await expect(
        fetchGithubEvidencePage({
          source,
          accessToken: 'token',
          window,
          cursor: null,
          fetcher: async (url) =>
            String(url).includes('/repositories?')
              ? response({ repositories: [{ id: 42, full_name: 'org/repo' }] })
              : response(issues),
        }),
      ).rejects.toMatchObject({ code: 'provider' });
    },
  );
  it.each([
    [null],
    [{ id: 1, event: 'closed', created_at: 'invalid' }],
    [{ id: 1, created_at: '2026-01-05T00:00:00Z' }],
  ])('rejects malformed events instead of recording an empty successful page %j', async (events) => {
    const fetcher: typeof fetch = async (url) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith('/repositories'))
        return response({ repositories: [{ id: 42, full_name: 'org/repo' }] });
      if (path.endsWith('/events')) return response(events);
      return response([{ number: 9 }]);
    };
    const first = await fetchGithubEvidencePage({
      source,
      accessToken: 'token',
      window,
      cursor: null,
      fetcher,
    });
    await expect(
      fetchGithubEvidencePage({ source, accessToken: 'token', window, cursor: first.nextCursor, fetcher }),
    ).rejects.toMatchObject({ code: 'provider' });
  });
});

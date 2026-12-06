import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createLinearOAuthClient, LinearOAuthError, linearAuthorizationUrl } from '../../src/linear/oauth.ts';

const tokenPair = {
  access_token: 'access-secret',
  refresh_token: 'refresh-secret',
  expires_in: 3600,
};

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

test('builds a fixed Linear authorization URL with read-only PKCE and state', () => {
  const url = new URL(
    linearAuthorizationUrl({
      clientId: 'client',
      redirectUri: 'https://app.test/callback?x=1',
      state: 'csrf',
      challenge: 'pkce',
    }),
  );
  assert.equal(url.origin + url.pathname, 'https://linear.app/oauth/authorize');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('client_id'), 'client');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://app.test/callback?x=1');
  assert.equal(url.searchParams.get('state'), 'csrf');
  assert.equal(url.searchParams.get('scope'), 'read');
  assert.equal(url.searchParams.get('code_challenge'), 'pkce');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(
    [...url.searchParams.keys()].some((key) => /secret|token/i.test(key)),
    false,
  );
});

test('exchanges PKCE code and refreshes with URL encoded form bodies', async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const client = createLinearOAuthClient({
    clientId: 'client-id',
    clientSecret: 'client-secret',
    fetcher: async (url, init = {}) => {
      calls.push({ url: String(url), init });
      return response(tokenPair);
    },
  });
  const signal = new AbortController().signal;
  assert.deepEqual(
    await client.exchangeCode({ code: 'code', redirectUri: 'https://app/cb', verifier: 'verify' }, signal),
    {
      accessToken: 'access-secret',
      refreshToken: 'refresh-secret',
      expiresInSeconds: 3600,
    },
  );
  await client.refresh('old-refresh', signal);
  assert.equal(calls[0]?.url, 'https://api.linear.app/oauth/token');
  assert.equal(calls[0]?.init.signal, signal);
  assert.equal(calls[0]?.init.redirect, 'manual');
  assert.equal(
    calls[0]?.init.headers && new Headers(calls[0]?.init.headers).get('content-type'),
    'application/x-www-form-urlencoded',
  );
  const exchange = new URLSearchParams(String(calls[0]?.init.body));
  assert.equal(exchange.get('grant_type'), 'authorization_code');
  assert.equal(exchange.get('code'), 'code');
  assert.equal(exchange.get('redirect_uri'), 'https://app/cb');
  assert.equal(exchange.get('client_id'), 'client-id');
  assert.equal(exchange.get('client_secret'), 'client-secret');
  assert.equal(exchange.get('code_verifier'), 'verify');
  const refresh = new URLSearchParams(String(calls[1]?.init.body));
  assert.equal(refresh.get('grant_type'), 'refresh_token');
  assert.equal(refresh.get('refresh_token'), 'old-refresh');
});

test('reads viewer, teams and projects with bearer auth and Relay cursors', async () => {
  const calls: Array<{
    url: string;
    init: RequestInit;
    body: { query: string; variables: Record<string, unknown> };
  }> = [];
  const client = createLinearOAuthClient({
    clientId: 'id',
    fetcher: async (url, init = {}) => {
      const body = JSON.parse(String(init.body)) as { query: string; variables: Record<string, unknown> };
      calls.push({ url: String(url), init, body });
      if (body.query.includes('LinearOAuthViewer'))
        return response({ data: { viewer: { id: 'u1', name: 'Ada' } } });
      if (body.query.includes('LinearOAuthTeams'))
        return response({
          data: {
            teams: {
              nodes: [{ id: 't1', name: 'Core' }],
              pageInfo: { hasNextPage: true, endCursor: 'teams-next' },
            },
          },
        });
      return response({
        data: {
          projects: {
            nodes: [
              { id: 'p1', name: 'Roadmap', slug: 'roadmap', url: 'https://linear.app/x/project/roadmap' },
            ],
            pageInfo: { hasNextPage: false, endCursor: 'unused' },
          },
        },
      });
    },
  });
  assert.deepEqual(await client.readIdentity('bearer'), { id: 'u1', name: 'Ada' });
  assert.deepEqual(await client.listTeams('bearer', 'team-cursor'), {
    items: [{ id: 't1', name: 'Core' }],
    nextCursor: 'teams-next',
  });
  assert.deepEqual(await client.listProjects('bearer'), {
    items: [{ id: 'p1', name: 'Roadmap', slug: 'roadmap', url: 'https://linear.app/x/project/roadmap' }],
    nextCursor: null,
  });
  assert.equal(
    calls.every((call) => call.url === 'https://api.linear.app/graphql'),
    true,
  );
  assert.equal(new Headers(calls[0]?.init.headers).get('authorization'), 'Bearer bearer');
  assert.equal(calls[1]?.body.variables.after, 'team-cursor');
  assert.match(calls[2]?.body.query ?? '', /projects\(first: 16, after: \$after\)/);
});

test('revokes the refresh token using the generic token field', async () => {
  let call: { url: string; init: RequestInit } | undefined;
  const client = createLinearOAuthClient({
    clientId: 'id',
    fetcher: async (url, init = {}) => {
      call = { url: String(url), init };
      return new Response(null, { status: 200 });
    },
  });
  await client.revoke('refresh-token');
  assert.equal(call?.url, 'https://api.linear.app/oauth/revoke');
  const body = new URLSearchParams(String(call?.init.body));
  assert.equal(body.get('token'), 'refresh-token');
  assert.equal(body.get('token_type_hint'), 'refresh_token');
  assert.equal(body.has('refresh_token'), false);
});

test('maps provider and transport errors without exposing response secrets', async () => {
  const invalidGrant = createLinearOAuthClient({
    clientId: 'id',
    fetcher: async () => response({ error: 'invalid_grant', error_description: 'refresh-secret' }, 400),
  });
  await assert.rejects(invalidGrant.refresh('refresh-secret'), (error: unknown) => {
    assert.ok(error instanceof LinearOAuthError);
    assert.equal(error.kind, 'invalid-grant');
    assert.equal(error.message.includes('refresh-secret'), false);
    return true;
  });
  const unauthorized = createLinearOAuthClient({ clientId: 'id', fetcher: async () => response({}, 401) });
  await assert.rejects(
    unauthorized.readIdentity('access-secret'),
    (error: unknown) => error instanceof LinearOAuthError && error.kind === 'unauthorized',
  );
  const unavailable = createLinearOAuthClient({ clientId: 'id', fetcher: async () => response({}, 503) });
  await assert.rejects(
    unavailable.readIdentity('access-secret'),
    (error: unknown) => error instanceof LinearOAuthError && error.kind === 'unavailable',
  );
  const malformed = createLinearOAuthClient({
    clientId: 'id',
    fetcher: async () => response({ access_token: 'x' }),
  });
  await assert.rejects(
    malformed.refresh('x'),
    (error: unknown) => error instanceof LinearOAuthError && error.kind === 'invalid-response',
  );
});

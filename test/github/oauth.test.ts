import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createGithubOAuthClient, GithubOAuthError, githubAuthorizationUrl } from '../../src/github/oauth.ts';

const clientId = 'Iv1.fixture-client';
const clientSecret = 'fixture-secret-never-returned';
const accessToken = 'fixture-user-access-token';
const challenge = 'A'.repeat(43);
const verifier = 'v'.repeat(43);

function json(body: unknown, headers?: HeadersInit, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

test('builds a fixed GitHub authorization URL with PKCE and no OAuth App scopes', () => {
  const url = new URL(
    githubAuthorizationUrl({
      clientId,
      redirectUri: 'https://app.example/callback',
      state: 'random-state',
      challenge,
    }),
  );
  assert.equal(url.origin, 'https://github.com');
  assert.equal(url.pathname, '/login/oauth/authorize');
  assert.equal(url.searchParams.get('client_id'), clientId);
  assert.equal(url.searchParams.get('redirect_uri'), 'https://app.example/callback');
  assert.equal(url.searchParams.get('state'), 'random-state');
  assert.equal(url.searchParams.get('code_challenge'), challenge);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.has('scope'), false);
});

test('exchanges a code with the secret in the POST body and returns the documented token pair', async () => {
  let requestUrl = '';
  let requestBody: Record<string, unknown> = {};
  let requestHeaders = new Headers();
  let requestRedirect = '';
  const client = createGithubOAuthClient({
    clientId,
    clientSecret,
    fetcher: async (input, init) => {
      requestUrl = String(input);
      requestHeaders = new Headers(init?.headers);
      requestRedirect = String(init?.redirect);
      requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return json({
        access_token: accessToken,
        token_type: 'bearer',
        expires_in: 28800,
        refresh_token: 'fixture-refresh-token',
        refresh_token_expires_in: 15897600,
        scope: '',
      });
    },
  });
  const result = await client.exchangeCode({
    code: 'fixture-code',
    redirectUri: 'https://app.example/callback',
    verifier,
  });
  assert.equal(requestUrl, 'https://github.com/login/oauth/access_token');
  assert.equal(requestHeaders.get('Accept'), 'application/json');
  assert.equal(requestRedirect, 'manual');
  assert.equal(requestBody.client_id, clientId);
  assert.equal(requestBody.client_secret, clientSecret);
  assert.equal(requestBody.code, 'fixture-code');
  assert.equal(requestBody.redirect_uri, 'https://app.example/callback');
  assert.equal(requestBody.code_verifier, verifier);
  assert.deepEqual(result, {
    accessToken,
    tokenType: 'bearer',
    expiresIn: 28800,
    refreshToken: 'fixture-refresh-token',
    refreshTokenExpiresIn: 15897600,
    scope: '',
  });
  assert.equal(JSON.stringify(result).includes(clientSecret), false);
});

test('reads identity and verified user-visible installations and repositories with bounded pages', async () => {
  const calls: Array<{ url: URL; headers: Headers; redirect: RequestInit['redirect'] }> = [];
  const client = createGithubOAuthClient({
    clientId,
    clientSecret,
    fetcher: async (input, init) => {
      const url = new URL(String(input));
      const headers = new Headers(init?.headers);
      calls.push({ url, headers, redirect: init?.redirect });
      if (url.pathname === '/user') return json({ id: 12345, login: 'octocat', name: 'Octo Cat' });
      if (url.pathname === '/user/installations') {
        return json(
          { installations: [{ id: 77, target_type: 'Organization', account: { login: 'acme' } }] },
          {
            Link: '<https://api.github.com/user/installations?page=2&per_page=100>; rel="next"',
          },
        );
      }
      if (url.pathname === '/user/installations/77/repositories') {
        return json({
          repositories: [
            {
              id: 99,
              name: 'widget',
              full_name: 'acme/widget',
              private: true,
              html_url: 'https://github.com/acme/widget',
              default_branch: 'main',
            },
          ],
        });
      }
      throw new Error('unexpected mocked request');
    },
  });
  assert.deepEqual(await client.readIdentity(accessToken), { id: '12345', name: 'Octo Cat' });
  const installations = await client.listInstallations(accessToken);
  assert.deepEqual(installations.items, [
    { id: '77', name: 'acme', targetType: 'Organization', accountLogin: 'acme' },
  ]);
  assert.equal(installations.nextCursor, 'https://api.github.com/user/installations?page=2&per_page=16');
  const next = await client.listInstallations(accessToken, installations.nextCursor!);
  assert.deepEqual(next.items, installations.items);
  assert.equal(next.nextCursor, installations.nextCursor);
  const repositories = await client.listRepositories(accessToken, installations.items[0]!.id);
  assert.deepEqual(repositories, {
    items: [
      {
        id: '99',
        name: 'widget',
        fullName: 'acme/widget',
        private: true,
        url: 'https://github.com/acme/widget',
        defaultBranch: 'main',
      },
    ],
    nextCursor: null,
  });
  assert.deepEqual(
    calls.map(({ url }) => url.pathname),
    ['/user', '/user/installations', '/user/installations', '/user/installations/77/repositories'],
  );
  for (const call of calls) {
    assert.equal(call.url.origin, 'https://api.github.com');
    assert.equal(call.headers.get('Accept'), 'application/vnd.github+json');
    assert.equal(call.headers.get('Authorization'), `Bearer ${accessToken}`);
    assert.equal(call.redirect, 'manual');
    assert.equal(call.url.searchParams.get('per_page'), call.url.pathname === '/user' ? null : '16');
  }
});

test('rejects hostile provider pagination before sending the bearer token', async () => {
  let calls = 0;
  const client = createGithubOAuthClient({
    clientId,
    clientSecret,
    fetcher: async () => {
      calls += 1;
      return json({ installations: [] });
    },
  });
  await assert.rejects(
    () => client.listInstallations(accessToken, 'https://attacker.example/steal'),
    (error: unknown) => error instanceof GithubOAuthError && error.code === 'invalid_response',
  );
  assert.equal(calls, 0);
});

test('revoke uses GitHub App grant revocation and actionable errors never expose credentials', async () => {
  let requestUrl = '';
  let requestBody: Record<string, unknown> = {};
  let requestHeaders = new Headers();
  let requestRedirect = '';
  const client = createGithubOAuthClient({
    clientId,
    clientSecret,
    fetcher: async (input, init) => {
      requestUrl = String(input);
      requestHeaders = new Headers(init?.headers);
      requestRedirect = String(init?.redirect);
      requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(null, { status: 204 });
    },
  });
  await client.revoke(accessToken);
  assert.equal(requestUrl, `https://api.github.com/applications/${clientId}/grant`);
  assert.equal(requestHeaders.get('Accept'), 'application/vnd.github+json');
  assert.equal(requestHeaders.get('Authorization'), `Basic ${btoa(`${clientId}:${clientSecret}`)}`);
  assert.equal(requestHeaders.get('X-GitHub-Api-Version'), '2026-03-10');
  assert.equal(requestRedirect, 'manual');
  assert.equal(requestBody.access_token, accessToken);
  const failed = createGithubOAuthClient({
    clientId,
    clientSecret,
    fetcher: async () => json({ message: clientSecret }, {}, 401),
  });
  await assert.rejects(
    () => failed.readIdentity(accessToken),
    (error: unknown) => {
      assert.ok(error instanceof GithubOAuthError);
      assert.equal(error.code, 'unauthorized');
      assert.equal(error.message.includes(clientSecret), false);
      assert.equal(error.message.includes(accessToken), false);
      return true;
    },
  );
});

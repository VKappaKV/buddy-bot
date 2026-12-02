const GITHUB_WEB = 'https://github.com';
const GITHUB_API = 'https://api.github.com';
const API_VERSION = '2026-03-10';
const PAGE_SIZE = 16;

export type GithubTokenPair = {
  accessToken: string;
  tokenType: 'bearer';
  expiresIn?: number;
  refreshToken?: string;
  refreshTokenExpiresIn?: number;
  scope?: string;
};

export type GithubInstallation = {
  id: string;
  name: string;
  targetType?: string;
  accountLogin?: string;
};

export type GithubRepository = {
  id: string;
  name: string;
  fullName?: string;
  private?: boolean;
  url?: string;
  defaultBranch?: string;
};

export type GithubPage<T> = { items: T[]; nextCursor: string | null };

export class GithubOAuthError extends Error {
  readonly name = 'GithubOAuthError';
  constructor(
    message: string,
    readonly code:
      | 'invalid_request'
      | 'provider_error'
      | 'unauthorized'
      | 'forbidden'
      | 'rate_limited'
      | 'invalid_response',
    readonly status?: number,
  ) {
    super(message);
  }
}

export type GithubOAuthClient = ReturnType<typeof createGithubOAuthClient>;

function requiredString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new GithubOAuthError(`GitHub returned an invalid ${label}.`, 'invalid_response');
  }
  return value;
}

function optionalPositiveInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function endpoint(path: string): URL {
  return new URL(path, GITHUB_API);
}

function paginationUrl(cursor: string | undefined, expectedPath: string): URL {
  const url = cursor ? new URL(cursor) : endpoint(expectedPath);
  if (
    url.protocol !== 'https:' ||
    url.origin !== GITHUB_API ||
    url.pathname !== expectedPath ||
    url.username ||
    url.password ||
    url.hash
  ) {
    throw new GithubOAuthError('GitHub returned an unsafe pagination link.', 'invalid_response');
  }
  for (const [key, value] of url.searchParams) {
    if ((key !== 'page' && key !== 'per_page') || !/^\d+$/.test(value)) {
      throw new GithubOAuthError('GitHub returned an invalid pagination link.', 'invalid_response');
    }
  }
  if (url.searchParams.getAll('page').length > 1 || url.searchParams.getAll('per_page').length > 1) {
    throw new GithubOAuthError('GitHub returned an invalid pagination link.', 'invalid_response');
  }
  const page = Number(url.searchParams.get('page') ?? '1');
  if (!Number.isSafeInteger(page) || page < 1 || page > 1_000_000) {
    throw new GithubOAuthError('GitHub returned an invalid pagination link.', 'invalid_response');
  }
  url.searchParams.set('per_page', String(PAGE_SIZE));
  return url;
}

function nextLink(response: Response, expectedPath: string): string | null {
  const link = response.headers.get('Link');
  if (!link) return null;
  for (const part of link.split(',')) {
    const match = /^\s*<([^>]+)>\s*;\s*rel="?([^";]+)"?/.exec(part);
    if (match?.[2].split(/\s+/).includes('next')) {
      return paginationUrl(match[1], expectedPath).toString();
    }
  }
  return null;
}

async function responseError(response: Response, tokenEndpoint = false): Promise<GithubOAuthError> {
  const status = response.status;
  if (status === 401)
    return new GithubOAuthError(
      'GitHub rejected the authorization. Reconnect the account.',
      'unauthorized',
      status,
    );
  if (status === 403)
    return new GithubOAuthError(
      'GitHub denied access. Check the app permissions and account access.',
      'forbidden',
      status,
    );
  if (status === 429)
    return new GithubOAuthError('GitHub rate limit reached. Try again later.', 'rate_limited', status);
  return new GithubOAuthError(
    tokenEndpoint
      ? 'GitHub could not complete authorization. Check the code and callback, then try again.'
      : 'GitHub could not complete the request. Try again later.',
    'provider_error',
    status,
  );
}

async function jsonResponse(response: Response, tokenEndpoint = false): Promise<unknown> {
  if (!response.ok) throw await responseError(response, tokenEndpoint);
  try {
    return await response.json();
  } catch {
    throw new GithubOAuthError(
      'GitHub returned an unreadable response.',
      'invalid_response',
      response.status,
    );
  }
}

export function githubAuthorizationUrl(input: {
  clientId: string;
  redirectUri: string;
  state: string;
  challenge: string;
}): string {
  if (!input.clientId || !input.redirectUri || !input.state || !/^[A-Za-z0-9_-]{43}$/.test(input.challenge)) {
    throw new GithubOAuthError('GitHub authorization parameters are invalid.', 'invalid_request');
  }
  const url = new URL('/login/oauth/authorize', GITHUB_WEB);
  url.searchParams.set('client_id', input.clientId);
  url.searchParams.set('redirect_uri', input.redirectUri);
  url.searchParams.set('state', input.state);
  url.searchParams.set('code_challenge', input.challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

export function createGithubOAuthClient(options: {
  clientId: string;
  clientSecret: string;
  fetcher?: typeof fetch;
}) {
  const { clientId, clientSecret, fetcher = fetch } = options;
  if (!clientId || !clientSecret)
    throw new GithubOAuthError('GitHub app credentials are required.', 'invalid_request');

  async function apiGet(url: URL, accessToken: string, signal?: AbortSignal): Promise<Response> {
    if (url.origin !== GITHUB_API)
      throw new GithubOAuthError('GitHub API URL is invalid.', 'invalid_request');
    return fetcher(url, {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${accessToken}`,
        'X-GitHub-Api-Version': API_VERSION,
      },
      redirect: 'manual',
      signal,
    });
  }

  return {
    async exchangeCode(
      input: { code: string; redirectUri: string; verifier: string },
      signal?: AbortSignal,
    ): Promise<GithubTokenPair> {
      if (!input.code || !input.redirectUri || !/^[A-Za-z0-9._~-]{43,128}$/.test(input.verifier)) {
        throw new GithubOAuthError(
          'GitHub authorization code or PKCE verifier is invalid.',
          'invalid_request',
        );
      }
      const response = await fetcher(new URL('/login/oauth/access_token', GITHUB_WEB), {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_id: clientId,
          client_secret: clientSecret,
          code: input.code,
          redirect_uri: input.redirectUri,
          code_verifier: input.verifier,
        }),
        redirect: 'manual',
        signal,
      });
      const body = (await jsonResponse(response, true)) as Record<string, unknown>;
      if (typeof body.error === 'string') {
        throw new GithubOAuthError(
          'GitHub authorization failed. Start the connection again.',
          'provider_error',
        );
      }
      if (typeof body.access_token !== 'string' || body.token_type !== 'bearer') {
        throw new GithubOAuthError(
          'GitHub returned an invalid token response.',
          'invalid_response',
          response.status,
        );
      }
      return {
        accessToken: body.access_token,
        tokenType: 'bearer',
        ...(optionalPositiveInt(body.expires_in) ? { expiresIn: optionalPositiveInt(body.expires_in) } : {}),
        ...(typeof body.refresh_token === 'string' ? { refreshToken: body.refresh_token } : {}),
        ...(optionalPositiveInt(body.refresh_token_expires_in)
          ? { refreshTokenExpiresIn: optionalPositiveInt(body.refresh_token_expires_in) }
          : {}),
        ...(typeof body.scope === 'string' ? { scope: body.scope } : {}),
      };
    },

    async readIdentity(accessToken: string, signal?: AbortSignal): Promise<{ id: string; name: string }> {
      const response = await apiGet(endpoint('/user'), accessToken, signal);
      const body = (await jsonResponse(response)) as Record<string, unknown>;
      const id = body.id;
      const login = requiredString(body.login, 'user login');
      if ((typeof id !== 'number' && typeof id !== 'string') || String(id).length === 0) {
        throw new GithubOAuthError('GitHub returned an invalid user identity.', 'invalid_response');
      }
      return { id: String(id), name: typeof body.name === 'string' && body.name ? body.name : login };
    },

    async listInstallations(
      accessToken: string,
      cursor?: string,
      signal?: AbortSignal,
    ): Promise<GithubPage<GithubInstallation>> {
      const path = '/user/installations';
      const url = paginationUrl(cursor, path);
      const response = await apiGet(url, accessToken, signal);
      const body = (await jsonResponse(response)) as Record<string, unknown>;
      if (!Array.isArray(body.installations))
        throw new GithubOAuthError('GitHub returned an invalid installations list.', 'invalid_response');
      const items = body.installations.map((value: unknown) => {
        if (!value || typeof value !== 'object')
          throw new GithubOAuthError('GitHub returned an invalid installation.', 'invalid_response');
        const row = value as Record<string, unknown>;
        const account =
          row.account && typeof row.account === 'object'
            ? (row.account as Record<string, unknown>)
            : undefined;
        return {
          id: String(row.id ?? ''),
          name: requiredString(account?.login, 'installation account'),
          ...(typeof row.target_type === 'string' ? { targetType: row.target_type } : {}),
          ...(typeof account?.login === 'string' ? { accountLogin: account.login } : {}),
        };
      });
      if (items.some((item) => !/^\d+$/.test(item.id)))
        throw new GithubOAuthError('GitHub returned an invalid installation ID.', 'invalid_response');
      return { items, nextCursor: nextLink(response, path) };
    },

    async listRepositories(
      accessToken: string,
      installationId: string,
      cursor?: string,
      signal?: AbortSignal,
    ): Promise<GithubPage<GithubRepository>> {
      if (!/^\d+$/.test(installationId))
        throw new GithubOAuthError('Installation ID is invalid.', 'invalid_request');
      const path = `/user/installations/${installationId}/repositories`;
      const url = paginationUrl(cursor, path);
      const response = await apiGet(url, accessToken, signal);
      const body = (await jsonResponse(response)) as Record<string, unknown>;
      if (!Array.isArray(body.repositories))
        throw new GithubOAuthError('GitHub returned an invalid repository list.', 'invalid_response');
      const items = body.repositories.map((value: unknown) => {
        if (!value || typeof value !== 'object')
          throw new GithubOAuthError('GitHub returned an invalid repository.', 'invalid_response');
        const row = value as Record<string, unknown>;
        const id = row.id;
        if ((typeof id !== 'number' && typeof id !== 'string') || !/^\d+$/.test(String(id))) {
          throw new GithubOAuthError('GitHub returned an invalid repository ID.', 'invalid_response');
        }
        return {
          id: String(id),
          name: requiredString(row.name, 'repository name'),
          ...(typeof row.full_name === 'string' ? { fullName: row.full_name } : {}),
          ...(typeof row.private === 'boolean' ? { private: row.private } : {}),
          ...(typeof row.html_url === 'string' ? { url: row.html_url } : {}),
          ...(typeof row.default_branch === 'string' ? { defaultBranch: row.default_branch } : {}),
        };
      });
      return { items, nextCursor: nextLink(response, path) };
    },

    async revoke(accessToken: string, signal?: AbortSignal): Promise<void> {
      const response = await fetcher(
        new URL(`/applications/${encodeURIComponent(clientId)}/grant`, GITHUB_API),
        {
          method: 'DELETE',
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`,
            'X-GitHub-Api-Version': API_VERSION,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ access_token: accessToken }),
          redirect: 'manual',
          signal,
        },
      );
      if (!response.ok && response.status !== 404) throw await responseError(response);
    },
  };
}

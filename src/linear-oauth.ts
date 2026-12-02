export type LinearTokenPair = {
  accessToken: string;
  refreshToken: string;
  expiresInSeconds: number;
};

export type LinearOAuthErrorKind = 'invalid-grant' | 'unauthorized' | 'unavailable' | 'invalid-response';

export class LinearOAuthError extends Error {
  readonly kind: LinearOAuthErrorKind;

  constructor(kind: LinearOAuthErrorKind) {
    super(`Linear OAuth request failed (${kind})`);
    this.name = 'LinearOAuthError';
    this.kind = kind;
  }
}

type Fetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export function linearAuthorizationUrl(input: {
  clientId: string;
  redirectUri: string;
  state: string;
  challenge: string;
}): string {
  const url = new URL('https://linear.app/oauth/authorize');
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', input.clientId);
  url.searchParams.set('redirect_uri', input.redirectUri);
  url.searchParams.set('state', input.state);
  url.searchParams.set('scope', 'read');
  url.searchParams.set('code_challenge', input.challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

export function createLinearOAuthClient(options: {
  clientId: string;
  clientSecret?: string;
  fetcher?: Fetcher;
}) {
  const fetcher = options.fetcher ?? fetch;

  async function tokenRequest(body: URLSearchParams, signal?: AbortSignal): Promise<LinearTokenPair> {
    const response = await request('https://api.linear.app/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
      signal,
    });
    if (!response.ok) throw oauthHttpError(response.status, await safeJson(response));
    const data = await safeJson(response);
    if (
      !isRecord(data) ||
      typeof data.access_token !== 'string' ||
      !data.access_token ||
      typeof data.refresh_token !== 'string' ||
      !data.refresh_token ||
      typeof data.expires_in !== 'number' ||
      !Number.isSafeInteger(data.expires_in) ||
      data.expires_in <= 0
    ) {
      throw new LinearOAuthError('invalid-response');
    }
    const scopes = typeof data.scope === 'string' ? data.scope.split(/[\s,]+/u).filter(Boolean) : data.scope;
    if (
      scopes !== undefined &&
      (!Array.isArray(scopes) || scopes.length === 0 || scopes.some((scope) => scope !== 'read'))
    ) {
      throw new LinearOAuthError('invalid-response');
    }
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresInSeconds: data.expires_in,
    };
  }

  async function request(url: string, init: RequestInit): Promise<Response> {
    try {
      return await fetcher(url, { ...init, redirect: 'manual' });
    } catch {
      if (init.signal?.aborted) throw new DOMException('The operation was aborted', 'AbortError');
      throw new LinearOAuthError('unavailable');
    }
  }

  return {
    exchangeCode(input: { code: string; redirectUri: string; verifier: string }, signal?: AbortSignal) {
      const body = new URLSearchParams({
        grant_type: 'authorization_code',
        code: input.code,
        redirect_uri: input.redirectUri,
        client_id: options.clientId,
        code_verifier: input.verifier,
      });
      if (options.clientSecret) body.set('client_secret', options.clientSecret);
      return tokenRequest(body, signal);
    },

    refresh(refreshToken: string, signal?: AbortSignal) {
      const body = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        client_id: options.clientId,
      });
      if (options.clientSecret) body.set('client_secret', options.clientSecret);
      return tokenRequest(body, signal);
    },

    async readIdentity(accessToken: string, signal?: AbortSignal): Promise<{ id: string; name: string }> {
      const data = await graphql<{ viewer: { id: string; name: string } }>(
        'query LinearOAuthViewer { viewer { id name } }',
        accessToken,
        signal,
      );
      if (
        !data.viewer ||
        !isRecord(data.viewer) ||
        typeof data.viewer.id !== 'string' ||
        typeof data.viewer.name !== 'string'
      )
        throw new LinearOAuthError('invalid-response');
      return { id: data.viewer.id, name: data.viewer.name };
    },

    async listTeams(accessToken: string, cursor?: string, signal?: AbortSignal) {
      const data = await graphql<{ teams: Connection<{ id: string; name: string }> }>(
        'query LinearOAuthTeams($after: String) { teams(first: 16, after: $after) { nodes { id name } pageInfo { hasNextPage endCursor } } }',
        accessToken,
        signal,
        { after: cursor ?? null },
      );
      return connectionResult(data.teams);
    },

    async listProjects(accessToken: string, cursor?: string, signal?: AbortSignal) {
      const data = await graphql<{
        projects: Connection<{ id: string; name: string; slug: string; url: string }>;
      }>(
        'query LinearOAuthProjects($after: String) { projects(first: 16, after: $after) { nodes { id name slug url } pageInfo { hasNextPage endCursor } } }',
        accessToken,
        signal,
        { after: cursor ?? null },
      );
      return connectionResult(data.projects);
    },

    async revoke(refreshToken: string, signal?: AbortSignal): Promise<void> {
      const response = await request('https://api.linear.app/oauth/revoke', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: refreshToken, token_type_hint: 'refresh_token' }),
        signal,
      });
      if (!response.ok) throw oauthHttpError(response.status, await safeJson(response));
    },
  };

  async function graphql<T>(
    query: string,
    accessToken: string,
    signal?: AbortSignal,
    variables?: Record<string, unknown>,
  ): Promise<T> {
    const response = await request('https://api.linear.app/graphql', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${accessToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ query, variables }),
      signal,
    });
    if (!response.ok) throw oauthHttpError(response.status, await safeJson(response));
    const payload = await safeJson(response);
    if (!isRecord(payload) || !isRecord(payload.data) || Array.isArray(payload.errors)) {
      if (isRecord(payload) && Array.isArray(payload.errors)) {
        const codes = payload.errors.map((error) =>
          isRecord(error) && isRecord(error.extensions) ? error.extensions.code : undefined,
        );
        throw new LinearOAuthError(
          codes.some((code) => code === 'UNAUTHENTICATED') ? 'unauthorized' : 'unavailable',
        );
      }
      throw new LinearOAuthError('invalid-response');
    }
    return payload.data as T;
  }
}

type Connection<T> = {
  nodes: T[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
};

function connectionResult<T>(connection: Connection<T>): { items: T[]; nextCursor: string | null } {
  if (
    !isRecord(connection) ||
    !Array.isArray(connection.nodes) ||
    !isRecord(connection.pageInfo) ||
    typeof connection.pageInfo.hasNextPage !== 'boolean' ||
    (connection.pageInfo.endCursor !== null && typeof connection.pageInfo.endCursor !== 'string')
  ) {
    throw new LinearOAuthError('invalid-response');
  }
  if (
    connection.nodes.some(
      (node) => !isRecord(node) || typeof node.id !== 'string' || typeof node.name !== 'string',
    )
  )
    throw new LinearOAuthError('invalid-response');
  return {
    items: connection.nodes,
    nextCursor: connection.pageInfo.hasNextPage ? connection.pageInfo.endCursor : null,
  };
}

function oauthHttpError(status: number, body: unknown): LinearOAuthError {
  if (status === 401) return new LinearOAuthError('unauthorized');
  if (status === 400 && isRecord(body) && body.error === 'invalid_grant')
    return new LinearOAuthError('invalid-grant');
  if (status === 429 || status >= 500) return new LinearOAuthError('unavailable');
  return new LinearOAuthError('invalid-response');
}

async function safeJson(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown;
  } catch {
    throw new LinearOAuthError('invalid-response');
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

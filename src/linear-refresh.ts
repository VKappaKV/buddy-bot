import type { GrantCredentials, IntegrationGrantStore } from './integration-grant-store.ts';
import { LinearOAuthError } from './linear-oauth.ts';

const REFRESH_LEASE_MS = 30_000;
const REFRESH_TIMEOUT_MS = 15_000;
const MIN_REMAINING_MS = 15_000;

export type LinearRefreshOAuth = {
  refresh(
    refreshToken: string,
    signal?: AbortSignal,
  ): Promise<{
    accessToken: string;
    refreshToken: string;
    expiresInSeconds: number;
  }>;
};

type RefreshStore = Pick<
  IntegrationGrantStore,
  'readGrant' | 'claimLinearRefresh' | 'commitLinearRefresh' | 'failLinearRefresh'
>;

export type LinearAccessResult =
  | { status: 'ready'; accessToken: string; accountId: string; revision: number }
  | { status: 'reauth' | 'retry' | 'missing' };

export async function getLinearAccess(input: {
  ownerId: string;
  store: RefreshStore;
  oauth: LinearRefreshOAuth;
  now?: () => number;
  force?: boolean;
}): Promise<LinearAccessResult> {
  const now = input.now ?? Date.now;
  const startedAt = now();
  const grant = await input.store.readGrant(input.ownerId, 'linear');
  if (!grant) return { status: 'missing' };
  if (grant.status !== 'connected' || !grant.credentials?.accessToken || !grant.credentials.refreshToken)
    return { status: 'reauth' };

  const originalCredentials = grant.credentials;
  const originalRefreshToken = originalCredentials.refreshToken;
  if (!originalRefreshToken) return { status: 'reauth' };
  if (
    !input.force &&
    originalCredentials.expiresAt !== null &&
    originalCredentials.expiresAt - startedAt > MIN_REMAINING_MS
  ) {
    return {
      status: 'ready',
      accessToken: originalCredentials.accessToken,
      accountId: grant.accountId,
      revision: grant.revision,
    };
  }

  const leaseToken = crypto.randomUUID();
  const claim = await input.store.claimLinearRefresh(
    input.ownerId,
    grant.revision,
    leaseToken,
    startedAt,
    REFRESH_LEASE_MS,
    MIN_REMAINING_MS,
  );
  if (claim === 'busy' || claim === 'stale') return { status: 'retry' };
  if (claim === 'reauth') return { status: 'reauth' };

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const refresh = input.oauth.refresh(originalRefreshToken, controller.signal);
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error('Linear refresh timed out'));
      }, REFRESH_TIMEOUT_MS);
    });
    const pair = await Promise.race([refresh, timeout]);
    if (
      !pair ||
      typeof pair.accessToken !== 'string' ||
      !pair.accessToken ||
      typeof pair.refreshToken !== 'string' ||
      !pair.refreshToken ||
      !Number.isSafeInteger(pair.expiresInSeconds) ||
      pair.expiresInSeconds <= 0
    )
      return { status: 'retry' };
    const credentials: GrantCredentials = {
      accessToken: pair.accessToken,
      refreshToken: pair.refreshToken,
      expiresAt: startedAt + pair.expiresInSeconds * 1000,
    };
    const committed = await input.store.commitLinearRefresh(
      input.ownerId,
      grant.revision,
      leaseToken,
      credentials,
      now(),
    );
    return committed
      ? {
          status: 'ready',
          accessToken: credentials.accessToken,
          accountId: grant.accountId,
          revision: grant.revision + 1,
        }
      : { status: 'retry' };
  } catch (error) {
    if (error instanceof LinearOAuthError && error.kind === 'invalid-grant') {
      try {
        const failed = await input.store.failLinearRefresh(input.ownerId, grant.revision, leaseToken, now());
        return failed ? { status: 'reauth' } : { status: 'retry' };
      } catch {
        return { status: 'retry' };
      }
    }
    return { status: 'retry' };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

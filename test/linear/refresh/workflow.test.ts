import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { getLinearAccess } from '../../../src/linear/refresh.ts';
import type { GrantCredentials, IntegrationGrant } from '../../../src/integration/grant-store.ts';

const now = 1_000_000;
const original: GrantCredentials = { accessToken: 'old-access', refreshToken: 'old-refresh', expiresAt: now };

function fixture() {
  let grant: IntegrationGrant | null = {
    accountId: 'linear-account',
    accountName: 'Ada',
    status: 'connected',
    revision: 4,
    credentials: { ...original },
    expiresAt: now,
  };
  let lease: { revision: number; token: string; expiresAt: number } | null = null;
  let providerCalls = 0;
  const refreshedWith: string[] = [];
  const store = {
    async readGrant() {
      return grant;
    },
    async claimLinearRefresh(
      _owner: string,
      revision: number,
      token: string,
      time: number,
      leaseMs: number,
      _minRemainingMs: number,
    ) {
      if (!grant || grant.status !== 'connected' || !grant.credentials) return 'reauth' as const;
      if (grant.revision !== revision) return 'stale' as const;
      if (lease && lease.expiresAt > time) return 'busy' as const;
      lease = { revision, token, expiresAt: time + leaseMs };
      return 'claimed' as const;
    },
    async commitLinearRefresh(
      _owner: string,
      revision: number,
      token: string,
      credentials: GrantCredentials,
      time: number,
    ) {
      if (
        !grant ||
        !lease ||
        grant.status !== 'connected' ||
        grant.revision !== revision ||
        lease.revision !== revision ||
        lease.token !== token ||
        lease.expiresAt <= time
      )
        return false;
      grant = { ...grant, revision: revision + 1, credentials, expiresAt: credentials.expiresAt };
      lease = null;
      return true;
    },
    async failLinearRefresh(_owner: string, revision: number, token: string, _time: number) {
      if (
        !grant ||
        !lease ||
        grant.revision !== revision ||
        lease.revision !== revision ||
        lease.token !== token ||
        grant.status !== 'connected'
      )
        return false;
      grant = { ...grant, status: 'reauth', revision: revision + 1, credentials: null, expiresAt: null };
      lease = null;
      return true;
    },
    disconnect() {
      if (!grant) return;
      grant = {
        ...grant,
        status: 'revoked',
        revision: grant.revision + 1,
        credentials: null,
        expiresAt: null,
      };
      lease = null;
    },
  };
  const oauth = {
    async refresh(refreshToken: string) {
      providerCalls++;
      refreshedWith.push(refreshToken);
      return {
        accessToken: `new-access-${providerCalls}`,
        refreshToken: `new-refresh-${providerCalls}`,
        expiresInSeconds: 3600,
      };
    },
  };
  return { store, oauth, refreshedWith, calls: () => providerCalls, grant: () => grant };
}

test('returns a fresh access token without claiming a refresh lease', async () => {
  const f = fixture();
  const result = await getLinearAccess({
    ownerId: 'owner',
    store: f.store,
    oauth: f.oauth,
    now: () => now - 120_000,
  });
  assert.deepEqual(result, {
    status: 'ready',
    accessToken: 'old-access',
    accountId: 'linear-account',
    revision: 4,
  });
  assert.equal(f.calls(), 0);
});

test('a concurrent lease returns retry without contacting Linear', async () => {
  const f = fixture();
  const claimed = await f.store.claimLinearRefresh('owner', 4, 'in-flight', now, 30_000, 60_000);
  assert.equal(claimed, 'claimed');
  assert.deepEqual(
    await getLinearAccess({ ownerId: 'owner', store: f.store, oauth: f.oauth, now: () => now }),
    { status: 'retry' },
  );
  assert.equal(f.calls(), 0);
});

test('a lost refresh response keeps the original token for retry after lease expiry', async () => {
  const f = fixture();
  const broken = {
    refresh: async (token: string) => {
      f.refreshedWith.push(token);
      throw new Error('network dropped');
    },
  };
  assert.deepEqual(
    await getLinearAccess({ ownerId: 'owner', store: f.store, oauth: broken, now: () => now }),
    { status: 'retry' },
  );
  assert.deepEqual(
    await getLinearAccess({ ownerId: 'owner', store: f.store, oauth: f.oauth, now: () => now + 30_001 }),
    {
      status: 'ready',
      accessToken: 'new-access-1',
      accountId: 'linear-account',
      revision: 5,
    },
  );
  assert.deepEqual(f.refreshedWith, ['old-refresh', 'old-refresh']);
});

test('a response after revocation cannot restore the connection', async () => {
  const f = fixture();
  let release!: (value: { accessToken: string; refreshToken: string; expiresInSeconds: number }) => void;
  const pending = new Promise<{ accessToken: string; refreshToken: string; expiresInSeconds: number }>(
    (resolve) => {
      release = resolve;
    },
  );
  const lateOAuth = { refresh: () => pending };
  const work = getLinearAccess({ ownerId: 'owner', store: f.store, oauth: lateOAuth, now: () => now });
  await Promise.resolve();
  await Promise.resolve();
  f.store.disconnect();
  release({ accessToken: 'late-access', refreshToken: 'late-refresh', expiresInSeconds: 3600 });
  assert.deepEqual(await work, { status: 'retry' });
  assert.equal(f.grant()?.status, 'revoked');
  assert.equal(f.grant()?.credentials, null);
});

test('only documented invalid_grant marks the grant for reauthorization', async () => {
  const f = fixture();
  const oauth = {
    refresh: async () => {
      const { LinearOAuthError } = await import('../../../src/linear/oauth.ts');
      throw new LinearOAuthError('invalid-grant');
    },
  };
  assert.deepEqual(await getLinearAccess({ ownerId: 'owner', store: f.store, oauth, now: () => now }), {
    status: 'reauth',
  });
  assert.equal(f.grant()?.status, 'reauth');
  assert.equal(f.grant()?.credentials, null);
});

test('a late provider response cannot commit after its lease expires', async () => {
  const f = fixture();
  let time = now;
  let release!: (value: { accessToken: string; refreshToken: string; expiresInSeconds: number }) => void;
  const pending = new Promise<{ accessToken: string; refreshToken: string; expiresInSeconds: number }>(
    (resolve) => {
      release = resolve;
    },
  );
  const lateOAuth = { refresh: () => pending };
  const work = getLinearAccess({ ownerId: 'owner', store: f.store, oauth: lateOAuth, now: () => time });
  const leaseExpiresAt = now + 30_000;
  await Promise.resolve();
  await Promise.resolve();
  time = leaseExpiresAt + 1;
  release({ accessToken: 'late-access', refreshToken: 'late-refresh', expiresInSeconds: 3600 });
  assert.deepEqual(await work, { status: 'retry' });
  assert.equal(f.grant()?.revision, 4);
  assert.equal(f.grant()?.credentials?.accessToken, 'old-access');
});

test('refresh deadline aborts a stalled provider and ignores a late successful rotation', async () => {
  vi.useFakeTimers();
  try {
    const f = fixture();
    let signal: AbortSignal | undefined;
    let release!: (value: { accessToken: string; refreshToken: string; expiresInSeconds: number }) => void;
    const pending = new Promise<{ accessToken: string; refreshToken: string; expiresInSeconds: number }>(
      (resolve) => {
        release = resolve;
      },
    );
    const work = getLinearAccess({
      ownerId: 'owner',
      store: f.store,
      now: () => now,
      oauth: {
        refresh: (_token, receivedSignal) => {
          signal = receivedSignal;
          return pending;
        },
      },
    });
    await vi.advanceTimersByTimeAsync(15_000);
    assert.deepEqual(await work, { status: 'retry' });
    assert.equal(signal?.aborted, true);
    release({ accessToken: 'late-access', refreshToken: 'late-refresh', expiresInSeconds: 3600 });
    await Promise.resolve();
    assert.equal(f.grant()?.revision, 4);
    assert.equal(f.grant()?.credentials?.refreshToken, 'old-refresh');
  } finally {
    vi.useRealTimers();
  }
});

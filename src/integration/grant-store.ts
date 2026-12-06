import { Option, Schema } from 'effect';
import type { IntegrationProvider } from './launch.ts';

const revokeGrant = `UPDATE integration_connections SET revision=revision+1,selection_generation=selection_generation+1,status='revoked',credentials_ciphertext=NULL,credentials_iv=NULL,expires_at=NULL,refresh_started_at=NULL,refresh_lease_token=NULL,refresh_lease_expires_at=NULL,updated_at=? WHERE owner_id=? AND provider=? AND status<>'revoked'`;

/**
 * Invalidate OAuth state before attaching any Worker to a restored database.
 * A retry leaves revoked grants alone and clears any remaining transient OAuth rows.
 */
export async function invalidateRestoredIntegrations(
  db: Pick<D1Database, 'prepare' | 'batch'>,
  ownerId: string,
  now: number,
): Promise<{
  revoked: number;
  launchTokens: number;
  browserHandoffs: number;
  authorizationSessions: number;
}> {
  if (!ownerId.trim()) throw new TypeError('ownerId must be nonblank');

  const results = await db.batch([
    db.prepare(revokeGrant).bind(now, ownerId, 'github'),
    db.prepare(revokeGrant).bind(now, ownerId, 'linear'),
    db.prepare('DELETE FROM integration_launch_tokens WHERE owner_id=?').bind(ownerId),
    db.prepare('DELETE FROM integration_browser_handoffs WHERE owner_id=?').bind(ownerId),
    db.prepare('DELETE FROM integration_authorization_sessions WHERE owner_id=?').bind(ownerId),
  ]);
  if (results.length !== 5) throw new Error('D1 batch returned an unexpected number of results');

  const changes = results.map((result) => result?.meta?.changes);
  if (changes.some((count) => !Number.isInteger(count) || count < 0))
    throw new Error('D1 batch returned an invalid changes count');

  return {
    revoked: changes[0]! + changes[1]!,
    launchTokens: changes[2]!,
    browserHandoffs: changes[3]!,
    authorizationSessions: changes[4]!,
  };
}

export async function disconnectIntegrationCommand(
  db: Pick<D1Database, 'prepare' | 'batch'>,
  ownerId: string,
  provider: IntegrationProvider,
  commandId: string,
  now: number,
): Promise<'revoked' | 'replay' | 'missing'> {
  const [receipt, update] = await db.batch([
    db
      .prepare(
        "INSERT INTO integration_command_receipts (owner_id,command_id,provider,action,created_at) VALUES (?,?,?,'disconnect',?) ON CONFLICT(owner_id,command_id) DO NOTHING",
      )
      .bind(ownerId, commandId, provider, now),
    db.prepare(`${revokeGrant} AND changes()=1`).bind(now, ownerId, provider),
  ]);
  if (!receipt?.meta.changes) return 'replay';
  return update?.meta.changes ? 'revoked' : 'missing';
}
export type IntegrationStatus = 'connected' | 'reauth' | 'revoked';
const grantCredentials = Schema.Struct({
  accessToken: Schema.NonEmptyString,
  refreshToken: Schema.optional(Schema.NonEmptyString),
  expiresAt: Schema.NullOr(Schema.Finite),
});
export type GrantCredentials = typeof grantCredentials.Type;
const isGrantCredentials = Schema.is(grantCredentials);
const decodeGrantCredentials = Schema.decodeUnknownOption(Schema.fromJsonString(grantCredentials));
export type IntegrationGrantStatus = {
  accountId: string;
  accountName: string;
  status: IntegrationStatus;
  revision: number;
  expiresAt: number | null;
};
export type IntegrationGrant = Omit<IntegrationGrantStatus, 'status'> &
  (
    | { status: 'connected'; credentials: GrantCredentials | null }
    | { status: 'reauth' | 'revoked'; credentials: null }
  );

type Row = {
  account_id: string;
  account_name: string;
  status: IntegrationStatus;
  revision: number;
  credentials_ciphertext: string | null;
  credentials_iv: string | null;
  expires_at: number | null;
  refresh_started_at: number | null;
  refresh_lease_token: string | null;
  refresh_lease_expires_at: number | null;
};

export type IntegrationGrantStore = {
  readStatus(ownerId: string, provider: IntegrationProvider): Promise<IntegrationGrantStatus | null>;
  readGrant(ownerId: string, provider: IntegrationProvider): Promise<IntegrationGrant | null>;
  saveAuthorization(input: {
    ownerId: string;
    provider: IntegrationProvider;
    accountId: string;
    accountName: string;
    credentials: GrantCredentials;
    expectedRevision: number;
    now: number;
  }): Promise<'saved' | 'conflict' | 'account-mismatch'>;
  disconnect(
    ownerId: string,
    provider: IntegrationProvider,
    expectedRevision: number,
    now: number,
  ): Promise<boolean>;
  markReauth(
    ownerId: string,
    provider: IntegrationProvider,
    expectedRevision: number,
    now: number,
  ): Promise<boolean>;
  claimLinearRefresh(
    ownerId: string,
    revision: number,
    leaseToken: string,
    now: number,
    leaseMs: number,
    minRemainingMs: number,
  ): Promise<'claimed' | 'busy' | 'stale' | 'reauth'>;
  commitLinearRefresh(
    ownerId: string,
    revision: number,
    leaseToken: string,
    credentials: GrantCredentials,
    now: number,
  ): Promise<boolean>;
  failLinearRefresh(ownerId: string, revision: number, leaseToken: string, now: number): Promise<boolean>;
};

const encode = (bytes: Uint8Array): string => {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '');
};
const decode = (value: string): Uint8Array => {
  const base64 = value.replaceAll('-', '+').replaceAll('_', '/');
  const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
};

export async function importIntegrationGrantKey(value: string): Promise<CryptoKey | null> {
  try {
    const raw = decode(value);
    if (raw.byteLength !== 32) return null;
    return await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  } catch {
    return null;
  }
}

const aad = (ownerId: string, provider: IntegrationProvider) =>
  new TextEncoder().encode(`${ownerId}\0${provider}`);
const metadata = (row: Row): IntegrationGrantStatus => ({
  accountId: row.account_id,
  accountName: row.account_name,
  status: row.status,
  revision: row.revision,
  expiresAt: row.expires_at,
});

export function createIntegrationGrantStore(
  db: Pick<D1Database, 'prepare'>,
  key: CryptoKey,
): IntegrationGrantStore {
  const get = (ownerId: string, provider: IntegrationProvider) =>
    db
      .prepare(
        'SELECT account_id, account_name, status, revision, credentials_ciphertext, credentials_iv, expires_at, refresh_started_at, refresh_lease_token, refresh_lease_expires_at FROM integration_connections WHERE owner_id=? AND provider=?',
      )
      .bind(ownerId, provider)
      .first<Row>();

  async function encrypt(ownerId: string, provider: IntegrationProvider, credentials: GrantCredentials) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: aad(ownerId, provider) },
      key,
      new TextEncoder().encode(JSON.stringify(credentials)),
    );
    return { iv: encode(iv), ciphertext: encode(new Uint8Array(ciphertext)) };
  }

  return {
    async readStatus(ownerId, provider) {
      const row = await get(ownerId, provider);
      return row ? metadata(row) : null;
    },
    async readGrant(ownerId, provider) {
      const row = await get(ownerId, provider);
      if (!row) return null;
      const current = metadata(row);
      if (row.status !== 'connected') return { ...current, status: row.status, credentials: null };
      let credentials: GrantCredentials | null = null;
      if (row.credentials_ciphertext && row.credentials_iv) {
        try {
          const plaintext = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: decode(row.credentials_iv), additionalData: aad(ownerId, provider) },
            key,
            decode(row.credentials_ciphertext),
          );
          credentials = Option.getOrNull(decodeGrantCredentials(new TextDecoder().decode(plaintext)));
        } catch {
          credentials = null;
        }
      }
      return { ...current, status: row.status, credentials };
    },
    async saveAuthorization(input) {
      const { ownerId, provider, accountId, accountName, credentials, expectedRevision, now } = input;
      if (
        !ownerId ||
        !accountId ||
        !accountName ||
        !isGrantCredentials(credentials) ||
        !Number.isInteger(expectedRevision) ||
        expectedRevision < 0
      )
        return 'conflict';
      const encrypted = await encrypt(ownerId, provider, credentials);
      if (expectedRevision === 0) {
        const inserted = await db
          .prepare(
            "INSERT INTO integration_connections (owner_id,provider,revision,account_id,account_name,status,credentials_ciphertext,credentials_iv,expires_at,updated_at) VALUES (?,?,1,?,?,'connected',?,?,?,?) ON CONFLICT(owner_id,provider) DO NOTHING",
          )
          .bind(
            ownerId,
            provider,
            accountId,
            accountName,
            encrypted.ciphertext,
            encrypted.iv,
            credentials.expiresAt,
            now,
          )
          .run();
        if ((inserted.meta?.changes ?? 0) > 0) return 'saved';
      } else {
        const updated = await db
          .prepare(
            "UPDATE integration_connections SET revision=revision+1, account_id=?, account_name=?, status='connected', credentials_ciphertext=?, credentials_iv=?, expires_at=?, refresh_started_at=NULL,refresh_lease_token=NULL,refresh_lease_expires_at=NULL,updated_at=? WHERE owner_id=? AND provider=? AND revision=? AND (status='revoked' OR account_id=?)",
          )
          .bind(
            accountId,
            accountName,
            encrypted.ciphertext,
            encrypted.iv,
            credentials.expiresAt,
            now,
            ownerId,
            provider,
            expectedRevision,
            accountId,
          )
          .run();
        if ((updated.meta?.changes ?? 0) > 0) return 'saved';
      }
      const current = await get(ownerId, provider);
      return current &&
        current.revision === expectedRevision &&
        current.status !== 'revoked' &&
        current.account_id !== accountId
        ? 'account-mismatch'
        : 'conflict';
    },
    async disconnect(ownerId, provider, expectedRevision, now) {
      const result = await db
        .prepare(`${revokeGrant} AND revision=?`)
        .bind(now, ownerId, provider, expectedRevision)
        .run();
      return (result.meta?.changes ?? 0) > 0;
    },
    async markReauth(ownerId, provider, expectedRevision, now) {
      const result = await db
        .prepare(
          "UPDATE integration_connections SET revision=revision+1,status='reauth',credentials_ciphertext=NULL,credentials_iv=NULL,expires_at=NULL,refresh_started_at=NULL,refresh_lease_token=NULL,refresh_lease_expires_at=NULL,updated_at=? WHERE owner_id=? AND provider=? AND revision=? AND status<>'revoked'",
        )
        .bind(now, ownerId, provider, expectedRevision)
        .run();
      return (result.meta?.changes ?? 0) > 0;
    },
    async claimLinearRefresh(ownerId, revision, leaseToken, now, leaseMs, minRemainingMs) {
      if (!Number.isFinite(leaseMs) || leaseMs <= 0 || !Number.isFinite(minRemainingMs) || minRemainingMs < 0)
        return 'stale';
      const claim = await db
        .prepare(
          "UPDATE integration_connections SET refresh_started_at=COALESCE(refresh_started_at,?),refresh_lease_token=?,refresh_lease_expires_at=? WHERE owner_id=? AND provider='linear' AND status='connected' AND revision=? AND (refresh_lease_expires_at IS NULL OR refresh_lease_expires_at<=?) AND COALESCE(refresh_started_at,?)+1800000-?>=?",
        )
        .bind(now, leaseToken, now + leaseMs, ownerId, revision, now, now, minRemainingMs, now)
        .run();
      if ((claim.meta?.changes ?? 0) > 0) return 'claimed';
      const exhausted = await db
        .prepare(
          "UPDATE integration_connections SET revision=revision+1,status='reauth',credentials_ciphertext=NULL,credentials_iv=NULL,expires_at=NULL,refresh_started_at=NULL,refresh_lease_token=NULL,refresh_lease_expires_at=NULL,updated_at=? WHERE owner_id=? AND provider='linear' AND status='connected' AND revision=? AND (refresh_lease_expires_at IS NULL OR refresh_lease_expires_at<=?) AND COALESCE(refresh_started_at,?)+1800000-?<?",
        )
        .bind(now, ownerId, revision, now, now, minRemainingMs, now)
        .run();
      if ((exhausted.meta?.changes ?? 0) > 0) return 'reauth';
      const row = await get(ownerId, 'linear');
      if (!row || row.status !== 'connected' || row.revision !== revision) return 'stale';
      return row.refresh_lease_expires_at !== null && row.refresh_lease_expires_at > now ? 'busy' : 'stale';
    },
    async commitLinearRefresh(ownerId, revision, leaseToken, credentials, now) {
      if (!isGrantCredentials(credentials)) return false;
      const encrypted = await encrypt(ownerId, 'linear', credentials);
      const result = await db
        .prepare(
          "UPDATE integration_connections SET revision=revision+1,credentials_ciphertext=?,credentials_iv=?,expires_at=?,refresh_started_at=NULL,refresh_lease_token=NULL,refresh_lease_expires_at=NULL,updated_at=? WHERE owner_id=? AND provider='linear' AND status='connected' AND revision=? AND refresh_lease_token=? AND refresh_lease_expires_at>?",
        )
        .bind(
          encrypted.ciphertext,
          encrypted.iv,
          credentials.expiresAt,
          now,
          ownerId,
          revision,
          leaseToken,
          now,
        )
        .run();
      return (result.meta?.changes ?? 0) > 0;
    },
    async failLinearRefresh(ownerId, revision, leaseToken, now) {
      const result = await db
        .prepare(
          "UPDATE integration_connections SET revision=revision+1,status='reauth',credentials_ciphertext=NULL,credentials_iv=NULL,expires_at=NULL,refresh_started_at=NULL,refresh_lease_token=NULL,refresh_lease_expires_at=NULL,updated_at=? WHERE owner_id=? AND provider='linear' AND status='connected' AND revision=? AND refresh_lease_token=? AND refresh_lease_expires_at>?",
        )
        .bind(now, ownerId, revision, leaseToken, now)
        .run();
      return (result.meta?.changes ?? 0) > 0;
    },
  };
}

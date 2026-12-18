import { decodeSha256Hex, sha256Hex, timingSafeEqual } from '../crypto.ts';
import { encodeBase64Url } from '../encoding.ts';

const encoder = new TextEncoder();

export type IntegrationProvider = 'github' | 'linear';

export const providerName = (provider: IntegrationProvider): string =>
  provider === 'github' ? 'GitHub' : 'Linear';

export type LaunchToken = { token: string; expiresAt: number };

export type LaunchTokenStore = {
  issue(
    ownerId: string,
    provider: IntegrationProvider,
    tokenHash: string,
    expiresAt: number,
    createdAt: number,
  ): Promise<void>;
  consume(ownerId: string, tokenHash: string, now: number): Promise<IntegrationProvider | null>;
};

/** Validates the raw Telegram.WebApp.initData string. Never accept initDataUnsafe here. */
export async function validateTelegramInitData(
  rawInitData: string,
  botToken: string,
  expectedOwnerId: string,
  nowSeconds: number,
  maxAgeSeconds: number,
): Promise<boolean> {
  if (
    !rawInitData ||
    !botToken ||
    !expectedOwnerId ||
    !Number.isSafeInteger(nowSeconds) ||
    !Number.isSafeInteger(maxAgeSeconds) ||
    maxAgeSeconds <= 0
  )
    return false;

  const fields = new Map<string, string>();
  for (const [key, value] of new URLSearchParams(rawInitData)) {
    if (!key || fields.has(key)) return false;
    fields.set(key, value);
  }
  const suppliedHash = fields.get('hash');
  const authDateText = fields.get('auth_date');
  const userText = fields.get('user');
  if (!suppliedHash || !authDateText || !userText) return false;
  const expectedHash = decodeSha256Hex(suppliedHash);
  if (!expectedHash) return false;

  const authDate = Number(authDateText);
  if (
    !/^\d+$/.test(authDateText) ||
    !Number.isSafeInteger(authDate) ||
    authDate <= 0 ||
    authDate > nowSeconds ||
    nowSeconds - authDate > maxAgeSeconds
  )
    return false;
  let user: unknown;
  try {
    user = JSON.parse(userText);
  } catch {
    return false;
  }
  if (
    !user ||
    typeof user !== 'object' ||
    !('id' in user) ||
    typeof user.id !== 'number' ||
    !Number.isSafeInteger(user.id) ||
    String(user.id) !== expectedOwnerId
  )
    return false;

  const dataCheckString = [...fields.entries()]
    .filter(([key]) => key !== 'hash')
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
  const secretKey = await crypto.subtle.sign(
    'HMAC',
    await crypto.subtle.importKey(
      'raw',
      encoder.encode('WebAppData'),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    ),
    encoder.encode(botToken),
  );
  const signingKey = await crypto.subtle.importKey(
    'raw',
    secretKey,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const actualHash = new Uint8Array(
    await crypto.subtle.sign('HMAC', signingKey, encoder.encode(dataCheckString)),
  );
  return timingSafeEqual(actualHash, expectedHash);
}

export async function hashLaunchToken(token: string): Promise<string> {
  return sha256Hex(token);
}

/** Creates an opaque token. Only its SHA-256 digest is persisted. */
export async function createLaunchToken(
  store: LaunchTokenStore,
  ownerId: string,
  provider: IntegrationProvider,
  ttlSeconds: number,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<LaunchToken> {
  if (!ownerId || !Number.isSafeInteger(ttlSeconds) || ttlSeconds <= 0 || !Number.isSafeInteger(nowSeconds)) {
    throw new Error('Invalid launch token parameters');
  }
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const token = encodeBase64Url(bytes);
  const expiresAt = nowSeconds + ttlSeconds;
  await store.issue(ownerId, provider, await hashLaunchToken(token), expiresAt, nowSeconds);
  return { token, expiresAt };
}

/** Atomically consumes an owner-scoped token before any provider authorization begins. */
export async function consumeLaunchToken(
  store: LaunchTokenStore,
  ownerId: string,
  token: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<IntegrationProvider | null> {
  if (!ownerId || !token || !Number.isSafeInteger(nowSeconds)) return null;
  return store.consume(ownerId, await hashLaunchToken(token), nowSeconds);
}

/** D1-backed, owner-bound, one-use integration launch records. */
export function createLaunchTokenStore(db: Pick<D1Database, 'prepare'>): LaunchTokenStore {
  return {
    async issue(ownerId, provider, tokenHash, expiresAt, createdAt) {
      await db
        .prepare(
          'INSERT INTO integration_launch_tokens (token_hash, owner_id, provider, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
        )
        .bind(tokenHash, ownerId, provider, expiresAt, createdAt)
        .run();
    },
    async consume(ownerId, tokenHash, now) {
      const row = await db
        .prepare(
          'UPDATE integration_launch_tokens SET consumed_at=? WHERE token_hash=? AND owner_id=? AND expires_at>? AND consumed_at IS NULL RETURNING provider',
        )
        .bind(now, tokenHash, ownerId, now)
        .first<{ provider: IntegrationProvider }>();
      return row?.provider ?? null;
    },
  };
}

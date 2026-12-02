const encoder = new TextEncoder();

export type IntegrationProvider = 'github' | 'linear';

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

function fromHex(value: string): Uint8Array | null {
  if (!/^[0-9a-f]{64}$/i.test(value)) return null;
  const bytes = new Uint8Array(32);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = Number.parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  let difference = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) difference |= (a[i % a.length] ?? 0) ^ (b[i % b.length] ?? 0);
  return difference === 0;
}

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
  const expectedHash = fromHex(suppliedHash);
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
  return constantTimeEqual(actualHash, expectedHash);
}

export async function hashLaunchToken(token: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(token)));
  return [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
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
  const token = btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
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

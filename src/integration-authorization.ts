import type { GrantCredentials } from './integration-grant-store.ts';
import { hashLaunchToken, validateTelegramInitData, type IntegrationProvider } from './integration-launch.ts';

export const integrationProviders = ['github', 'linear'] as const;
export const launchTokenTtlSeconds = 5 * 60;
const authorizationTtlSeconds = 10 * 60;
const handoffTtlSeconds = 120;
const noncePattern = /^[A-Za-z0-9_-]{43}$/u;
const confirmationPattern = /^\d{8}$/u;
const maxLaunchBodyBytes = 16_384;

export type IntegrationAuthorizationInput = { redirectUri: string; state: string; challenge: string };
export type IntegrationCodeInput = { code: string; redirectUri: string; verifier: string };
export type IntegrationOAuthProvider = {
  authorizationUrl(input: IntegrationAuthorizationInput): string;
  complete(
    input: IntegrationCodeInput,
    signal: AbortSignal,
  ): Promise<{
    accountId: string;
    accountName: string;
    credentials: GrantCredentials;
  }>;
};

type Context = {
  db: Pick<D1Database, 'prepare' | 'batch'>;
  ownerId: string | null;
  botToken: string;
  origin: string;
  providers: Partial<Record<IntegrationProvider, IntegrationOAuthProvider>>;
  saveAuthorization(input: {
    ownerId: string;
    provider: IntegrationProvider;
    accountId: string;
    accountName: string;
    credentials: GrantCredentials;
    expectedRevision: number;
    now: number;
  }): Promise<'saved' | 'conflict' | 'account-mismatch'>;
  now?: () => number;
};

export function integrationOrigin(input: string | undefined): string | undefined {
  if (!input) return undefined;
  try {
    const url = new URL(input);
    return url.protocol === 'https:' && url.origin === input ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

export function integrationProvider(input: string): IntegrationProvider | undefined {
  return integrationProviders.find((provider) => provider === input);
}

const label = (provider: IntegrationProvider) => (provider === 'github' ? 'GitHub' : 'Linear');

function encode(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '');
}

const nonce = () => encode(crypto.getRandomValues(new Uint8Array(32)));

async function digest(input: string): Promise<string> {
  return encode(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input))));
}

const cookieName = (state: string) => `__Host-buddy-connect-${state}`;

function browserCookie(state: string, value: string, maxAge: number): string {
  return `${cookieName(state)}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

function readCookie(request: Request, state: string): string | undefined {
  const name = `${cookieName(state)}=`;
  const cookies = (request.headers.get('Cookie') ?? '').split(';').map((part) => part.trim());
  const values = cookies.filter((part) => part.startsWith(name)).map((part) => part.slice(name.length));
  return values.length === 1 && noncePattern.test(values[0]!) ? values[0] : undefined;
}

function response(message: string, status: number, cookie?: string): Response {
  const headers = new Headers({
    'Cache-Control': 'no-store',
    'Content-Type': 'text/plain; charset=utf-8',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  });
  if (cookie) headers.set('Set-Cookie', cookie);
  return new Response(message, { status, headers });
}

async function readJson(request: Request): Promise<Record<string, unknown> | undefined> {
  if (!/^application\/json(?:;|$)/iu.test(request.headers.get('Content-Type') ?? '')) return undefined;
  const reader = request.body?.getReader();
  if (!reader) return undefined;
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });
  let bytes = 0;
  let body = '';
  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      bytes += chunk.value.byteLength;
      if (bytes > maxLaunchBodyBytes) {
        await reader.cancel();
        return undefined;
      }
      body += decoder.decode(chunk.value, { stream: true });
    }
    const payload: unknown = JSON.parse(body + decoder.decode());
    return payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : undefined;
  } catch {
    await reader.cancel().catch(() => undefined);
    return undefined;
  } finally {
    reader.releaseLock();
  }
}

function callbackUrl(origin: string, provider: IntegrationProvider): string {
  return `${origin}/integrazioni/callback/${provider}`;
}

async function begin(request: Request, context: Context): Promise<Response> {
  if (request.method !== 'POST') return response('Metodo non consentito.', 405);
  const { db, origin, ownerId, providers } = context;
  if (!ownerId || !context.botToken || request.headers.get('Origin') !== origin) {
    return response('Apri il collegamento dalla tua chat con Buddy.', 403);
  }
  const payload = await readJson(request);
  const initData = typeof payload?.initData === 'string' ? payload.initData : '';
  const token = new URLSearchParams(initData).get('start_param');
  const now = (context.now ?? Date.now)();
  const seconds = Math.floor(now / 1_000);
  if (
    !token ||
    !noncePattern.test(token) ||
    !(await validateTelegramInitData(initData, context.botToken, ownerId, seconds, launchTokenTtlSeconds))
  ) {
    return response('Sessione Telegram non valida. Chiedi un nuovo link a Buddy.', 403);
  }

  const launchHash = await hashLaunchToken(token);
  const launch = await db
    .prepare(
      'SELECT provider FROM integration_launch_tokens WHERE owner_id=? AND token_hash=? AND expires_at>? AND consumed_at IS NULL',
    )
    .bind(ownerId, launchHash, seconds)
    .first<{ provider: IntegrationProvider }>();
  if (!launch) return response('Link scaduto o già utilizzato. Chiedine uno nuovo in Telegram.', 410);
  const adapter = providers[launch.provider];
  if (!adapter) return response('Collegamento momentaneamente indisponibile.', 503);

  const handoff = nonce();
  const confirmationCode = String(crypto.getRandomValues(new Uint32Array(1))[0]! % 100_000_000).padStart(
    8,
    '0',
  );
  const [handoffHash, confirmationHash] = await Promise.all([
    hashLaunchToken(handoff),
    digest(`${handoff}:${confirmationCode}`),
  ]);
  const [created, consumed] = await db.batch([
    db
      .prepare(
        `INSERT INTO integration_browser_handoffs (handoff_hash,confirmation_hash,owner_id,provider,connection_revision,expires_at)
       SELECT ?,?,t.owner_id,t.provider,COALESCE((SELECT c.revision FROM integration_connections c WHERE c.owner_id=t.owner_id AND c.provider=t.provider),0),?
       FROM integration_launch_tokens t WHERE t.owner_id=? AND t.token_hash=? AND t.provider=? AND t.expires_at>? AND t.consumed_at IS NULL`,
      )
      .bind(
        handoffHash,
        confirmationHash,
        now + handoffTtlSeconds * 1_000,
        ownerId,
        launchHash,
        launch.provider,
        seconds,
      ),
    db
      .prepare(
        'UPDATE integration_launch_tokens SET consumed_at=? WHERE owner_id=? AND token_hash=? AND changes()=1',
      )
      .bind(seconds, ownerId, launchHash),
    db
      .prepare(
        'DELETE FROM integration_authorization_sessions WHERE state_hash IN (SELECT state_hash FROM integration_authorization_sessions WHERE expires_at<=? ORDER BY expires_at LIMIT 50)',
      )
      .bind(now),
  ]);
  if (created?.meta.changes !== 1 || consumed?.meta.changes !== 1) {
    return response('Link scaduto o già utilizzato. Chiedine uno nuovo in Telegram.', 410);
  }
  return Response.json(
    { handoffUrl: `${origin}/integrazioni/browser#${handoff}`, confirmationCode },
    {
      headers: {
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
      },
    },
  );
}

async function redeem(request: Request, context: Context): Promise<Response> {
  if (request.method !== 'POST') return response('Metodo non consentito.', 405);
  if (request.headers.get('Origin') !== context.origin) return response('Origine non valida.', 403);
  const payload = await readJson(request);
  const handoff = typeof payload?.handoff === 'string' ? payload.handoff : '';
  const confirmationCode = typeof payload?.confirmationCode === 'string' ? payload.confirmationCode : '';
  if (!noncePattern.test(handoff) || !confirmationPattern.test(confirmationCode)) {
    return response('Codice non valido o collegamento scaduto.', 403);
  }
  const now = (context.now ?? Date.now)();
  const handoffHash = await hashLaunchToken(handoff);
  const confirmationHash = await digest(`${handoff}:${confirmationCode}`);
  const match = await context.db
    .prepare(
      'SELECT provider FROM integration_browser_handoffs WHERE handoff_hash=? AND confirmation_hash=? AND expires_at>? AND attempts<5 AND consumed_at IS NULL',
    )
    .bind(handoffHash, confirmationHash, now)
    .first<{ provider: IntegrationProvider }>();
  if (!match) {
    const attempt = await context.db
      .prepare(
        'UPDATE integration_browser_handoffs SET attempts=attempts+1 WHERE handoff_hash=? AND confirmation_hash<>? AND expires_at>? AND attempts<5 AND consumed_at IS NULL',
      )
      .bind(handoffHash, confirmationHash, now)
      .run();
    if (attempt.meta.changes === 1) {
      const count = await context.db
        .prepare('SELECT attempts FROM integration_browser_handoffs WHERE handoff_hash=?')
        .bind(handoffHash)
        .first<{ attempts: number }>();
      return response('Codice non valido o collegamento scaduto.', count && count.attempts >= 5 ? 410 : 403);
    }
    return response('Codice non valido o collegamento scaduto.', 410);
  }

  const adapter = context.providers[match.provider];
  if (!adapter || !context.ownerId) return response('Collegamento momentaneamente indisponibile.', 503);
  const state = nonce();
  const browser = nonce();
  const verifier = await digest(`buddy-pkce:${browser}`);
  const authorizationUrl = adapter.authorizationUrl({
    redirectUri: callbackUrl(context.origin, match.provider),
    state,
    challenge: await digest(verifier),
  });
  const [stateHash, browserHash] = await Promise.all([hashLaunchToken(state), hashLaunchToken(browser)]);
  const [session, consumed] = await context.db.batch([
    context.db
      .prepare(`INSERT INTO integration_authorization_sessions (state_hash,browser_hash,owner_id,provider,connection_revision,expires_at)
      SELECT ?,?,owner_id,provider,connection_revision,? FROM integration_browser_handoffs
      WHERE handoff_hash=? AND confirmation_hash=? AND expires_at>? AND attempts<5 AND consumed_at IS NULL`)
      .bind(
        stateHash,
        browserHash,
        now + authorizationTtlSeconds * 1_000,
        handoffHash,
        confirmationHash,
        now,
      ),
    context.db
      .prepare(
        'UPDATE integration_browser_handoffs SET consumed_at=? WHERE handoff_hash=? AND confirmation_hash=? AND expires_at>? AND attempts<5 AND consumed_at IS NULL AND changes()=1',
      )
      .bind(now, handoffHash, confirmationHash, now),
  ]);
  if (session?.meta.changes !== 1 || consumed?.meta.changes !== 1) {
    return response('Codice non valido o collegamento scaduto.', 410);
  }
  return Response.json(
    { authorizationUrl },
    {
      headers: {
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'Set-Cookie': browserCookie(state, browser, authorizationTtlSeconds),
      },
    },
  );
}

async function callback(
  request: Request,
  context: Context,
  provider: IntegrationProvider,
): Promise<Response> {
  if (request.method !== 'GET') return response('Metodo non consentito.', 405);
  const adapter = context.providers[provider];
  if (!adapter) return response('Collegamento momentaneamente indisponibile.', 503);
  const query = new URL(request.url).searchParams;
  const states = query.getAll('state');
  const codes = query.getAll('code');
  const errors = query.getAll('error');
  const state = states[0];
  const code = codes[0];
  if (
    states.length !== 1 ||
    !state ||
    !noncePattern.test(state) ||
    !(
      (codes.length === 1 && code && code.length <= 2048 && errors.length === 0) ||
      (codes.length === 0 && errors.length === 1 && Boolean(errors[0]))
    )
  ) {
    return response('Risposta di autorizzazione non valida. Riparti da Telegram.', 400);
  }
  const browser = readCookie(request, state);
  if (!browser || !context.ownerId) {
    return response('Riprendi il collegamento nello stesso browser oppure riparti da Telegram.', 403);
  }

  const [stateHash, browserHash] = await Promise.all([hashLaunchToken(state), hashLaunchToken(browser)]);
  const now = context.now ?? Date.now;
  const currentTime = now();
  const session = await context.db
    .prepare(
      `UPDATE integration_authorization_sessions SET consumed_at=?
       WHERE state_hash=? AND browser_hash=? AND provider=? AND owner_id=? AND expires_at>? AND consumed_at IS NULL
       RETURNING connection_revision`,
    )
    .bind(currentTime, stateHash, browserHash, provider, context.ownerId, currentTime)
    .first<{ connection_revision: number }>();
  if (!session) return response('Sessione scaduta, errata o già usata. Riparti da Telegram.', 410);
  const clearCookie = browserCookie(state, '', 0);
  if (!code) return response('Collegamento annullato. Puoi riprovare da Telegram.', 200, clearCookie);

  try {
    const identity = await adapter.complete(
      {
        code,
        redirectUri: callbackUrl(context.origin, provider),
        verifier: await digest(`buddy-pkce:${browser}`),
      },
      AbortSignal.timeout(15_000),
    );
    const status = await context.saveAuthorization({
      ...identity,
      ownerId: context.ownerId,
      provider,
      expectedRevision: session.connection_revision,
      now: now(),
    });
    if (status === 'account-mismatch') {
      return response(
        'L’account autorizzato è diverso da quello già collegato. Torna a Telegram.',
        409,
        clearCookie,
      );
    }
    if (status === 'conflict') {
      return response(
        'Il collegamento è cambiato durante l’autorizzazione. Riaprilo da Telegram.',
        409,
        clearCookie,
      );
    }
    return response(
      `${label(provider)} collegato come ${identity.accountName}. Vedi lo stato in Telegram con /integrazioni.`,
      200,
      clearCookie,
    );
  } catch {
    return response('Collegamento non riuscito. Riprova con un nuovo link in Telegram.', 502, clearCookie);
  }
}

export async function handleIntegrationAuthorization(request: Request, context: Context): Promise<Response> {
  const url = new URL(request.url);
  if (url.origin !== context.origin) return response('Pagina non trovata.', 404);
  if (url.pathname === '/integrazioni/avvia') return begin(request, context);
  if (url.pathname === '/integrazioni/browser') return redeem(request, context);
  const provider = integrationProvider(url.pathname.slice('/integrazioni/callback/'.length));
  if (provider && url.pathname === `/integrazioni/callback/${provider}`)
    return callback(request, context, provider);
  return response('Pagina non trovata.', 404);
}

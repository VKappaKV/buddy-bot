import { createGithubOAuthClient, githubAuthorizationUrl } from './github-oauth.ts';
import { fetchGithubEvidencePage, GithubEvidenceError } from './github-evidence.ts';
import {
  handleIntegrationAuthorization,
  integrationOrigin,
  integrationProvider,
  integrationProviders,
  launchTokenTtlSeconds,
  type IntegrationOAuthProvider,
} from './integration-authorization.ts';
import {
  createIntegrationGrantStore,
  disconnectIntegrationCommand,
  importIntegrationGrantKey,
} from './integration-grant-store.ts';
import { createLaunchToken, createLaunchTokenStore, type IntegrationProvider } from './integration-launch.ts';
import { runNextEvidencePage } from './integration-evidence-import.ts';
import { createIntegrationEvidenceStore } from './integration-evidence-store.ts';
import { decodeEvidenceWebhook } from './integration-evidence-webhook.ts';
import {
  integrationBrowserPage,
  integrationBrowserScript,
  integrationMiniAppPage,
  integrationMiniAppScript,
} from './integration-mini-app.ts';
import { handleIntegrationResourceCommand } from './integration-resource-command.ts';
import { createIntegrationResourceStore } from './integration-resource-store.ts';
import { createLinearOAuthClient, linearAuthorizationUrl } from './linear-oauth.ts';
import { fetchLinearEvidencePage, LinearEvidenceError } from './linear-evidence.ts';
import { getLinearAccess } from './linear-refresh.ts';

export type IntegrationEnv = {
  DB: D1Database;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_TOKEN?: string;
  BUDDY_INTEGRATIONS_ORIGIN?: string;
  BUDDY_TELEGRAM_MINI_APP?: string;
  BUDDY_INTEGRATION_GRANT_KEY?: string;
  BUDDY_GITHUB_CLIENT_ID?: string;
  BUDDY_GITHUB_CLIENT_SECRET?: string;
  BUDDY_GITHUB_APP_SLUG?: string;
  BUDDY_GITHUB_WEBHOOK_SECRET?: string;
  BUDDY_LINEAR_CLIENT_ID?: string;
  BUDDY_LINEAR_CLIENT_SECRET?: string;
  BUDDY_LINEAR_WEBHOOK_SECRET?: string;
};

const providerName = (provider: IntegrationProvider) => (provider === 'github' ? 'GitHub' : 'Linear');

type EvidenceTarget = { remoteId: string; parentId: string | null };

async function connectors(env: IntegrationEnv) {
  const origin = integrationOrigin(env.BUDDY_INTEGRATIONS_ORIGIN);
  const botToken = env.TELEGRAM_BOT_TOKEN || env.TELEGRAM_TOKEN;
  const app = env.BUDDY_TELEGRAM_MINI_APP;
  const validApp = app && /^[a-z0-9_]{5,32}(?:\/[a-z0-9_]{3,30})?$/iu.test(app) ? app : undefined;
  const key =
    env.BUDDY_INTEGRATION_GRANT_KEY && (await importIntegrationGrantKey(env.BUDDY_INTEGRATION_GRANT_KEY));
  if (!origin || !botToken || !validApp || !key) return null;

  const grants = createIntegrationGrantStore(env.DB, key);
  const providers: Partial<Record<IntegrationProvider, IntegrationOAuthProvider>> = {};
  const githubId = env.BUDDY_GITHUB_CLIENT_ID;
  const githubSecret = env.BUDDY_GITHUB_CLIENT_SECRET;
  const github =
    githubId && githubSecret
      ? createGithubOAuthClient({ clientId: githubId, clientSecret: githubSecret })
      : undefined;
  if (github && githubId) {
    providers.github = {
      authorizationUrl: (input) => githubAuthorizationUrl({ ...input, clientId: githubId }),
      async complete(input, signal) {
        const token = await github.exchangeCode(input, signal);
        const expiresAt = token.expiresIn === undefined ? null : Date.now() + token.expiresIn * 1_000;
        const identity = await github.readIdentity(token.accessToken, signal);
        return {
          accountId: identity.id,
          accountName: identity.name,
          credentials: { accessToken: token.accessToken, refreshToken: token.refreshToken, expiresAt },
        };
      },
    };
  }
  const linearId = env.BUDDY_LINEAR_CLIENT_ID;
  const linear = linearId
    ? createLinearOAuthClient({ clientId: linearId, clientSecret: env.BUDDY_LINEAR_CLIENT_SECRET })
    : undefined;
  if (linear && linearId) {
    providers.linear = {
      authorizationUrl: (input) => linearAuthorizationUrl({ ...input, clientId: linearId }),
      async complete(input, signal) {
        const token = await linear.exchangeCode(input, signal);
        const expiresAt = Date.now() + token.expiresInSeconds * 1_000;
        const identity = await linear.readIdentity(token.accessToken, signal);
        return {
          accountId: identity.id,
          accountName: identity.name,
          credentials: { accessToken: token.accessToken, refreshToken: token.refreshToken, expiresAt },
        };
      },
    };
  }
  return { origin, botToken, app: validApp, grants, providers, github, linear };
}

export async function showIntegrations(env: IntegrationEnv, ownerId: string): Promise<string> {
  const configuration = await connectors(env);
  const providers = await Promise.all(
    integrationProviders.map(async (provider) => {
      const name = providerName(provider);
      if (!configuration?.providers[provider]) return `${name} · supportato, al momento indisponibile`;
      const status = await configuration.grants.readStatus(ownerId, provider);
      if (
        status?.status === 'reauth' ||
        (provider === 'github' && status?.expiresAt != null && status.expiresAt <= Date.now())
      )
        return `${name} · ricollega con /collega ${provider}`;
      if (status?.status === 'connected')
        return `${name} · collegato come ${status.accountName} · /risorse ${provider}`;
      return `${name} · supportato · /collega ${provider}`;
    }),
  );
  return ['Integrazioni', ...providers, 'Obsidian · non supportato nel pilota'].join('\n');
}

export async function launchIntegration(env: IntegrationEnv, ownerId: string, args: string): Promise<string> {
  const provider = integrationProvider(args.trim().toLowerCase());
  if (!provider) return 'Usa /collega github o /collega linear. Puoi vedere lo stato con /integrazioni.';
  const configuration = await connectors(env);
  if (!configuration?.providers[provider]) return `${providerName(provider)} è al momento indisponibile.`;
  const launch = await createLaunchToken(
    createLaunchTokenStore(env.DB),
    ownerId,
    provider,
    launchTokenTtlSeconds,
  );
  const link = new URL(`https://t.me/${configuration.app}`);
  link.searchParams.set('startapp', launch.token);
  return `Apri questo link entro cinque minuti per collegare ${providerName(provider)}.\n\n${link.href}`;
}

export async function integrationResources(
  env: IntegrationEnv,
  input: {
    action: 'browse' | 'select' | 'remove';
    ownerId: string;
    commandId: string;
    args: string;
  },
): Promise<string> {
  const configuration = await connectors(env);
  if (!configuration)
    return 'Le integrazioni sono al momento indisponibili. Usa /integrazioni per vedere lo stato.';
  return handleIntegrationResourceCommand({
    ...input,
    grants: configuration.grants,
    resources: createIntegrationResourceStore(env.DB),
    github: configuration.github,
    linear: configuration.linear,
    githubAppSlug: env.BUDDY_GITHUB_APP_SLUG,
  });
}

export async function disconnectIntegration(
  env: IntegrationEnv,
  input: {
    ownerId: string;
    commandId: string;
    args: string;
  },
): Promise<string> {
  const provider = integrationProvider(input.args.trim().toLowerCase());
  if (!provider) return 'Usa /scollega github oppure /scollega linear.';
  const result = await disconnectIntegrationCommand(
    env.DB,
    input.ownerId,
    provider,
    input.commandId,
    Date.now(),
  );
  if (result === 'replay') return 'Comando già elaborato.';
  if (result === 'missing') return `${providerName(provider)} è già scollegato da Buddy.`;
  return `${providerName(provider)} scollegato da Buddy. Puoi ritirare l’autorizzazione dalle impostazioni di ${providerName(provider)}.`;
}

async function pollEvidence(
  env: IntegrationEnv,
  config: NonNullable<Awaited<ReturnType<typeof connectors>>>,
  ownerId: string,
  provider: IntegrationProvider,
  target?: EvidenceTarget,
): Promise<void> {
  if (!config.providers[provider]) return;
  await runNextEvidencePage({
    ownerId,
    provider,
    target,
    store: createIntegrationEvidenceStore(env.DB),
    minIntervalMs: target ? 60_000 : undefined,
    async getAccess() {
      if (provider === 'linear' && config.linear) {
        const access = await getLinearAccess({ ownerId, store: config.grants, oauth: config.linear });
        return access.status === 'ready'
          ? access
          : { status: access.status === 'retry' ? 'retry' : 'reauth' };
      }
      const grant = await config.grants.readGrant(ownerId, 'github');
      if (!grant || grant.status !== 'connected' || !grant.credentials) return { status: 'reauth' };
      if (grant.expiresAt !== null && grant.expiresAt <= Date.now()) {
        await config.grants.markReauth(ownerId, provider, grant.revision, Date.now());
        return { status: 'reauth' };
      }
      return {
        status: 'ready',
        accessToken: grant.credentials.accessToken,
        accountId: grant.accountId,
        revision: grant.revision,
      };
    },
    fetchPage: provider === 'github' ? fetchGithubEvidencePage : fetchLinearEvidencePage,
    async classifyFailure(error, source) {
      if (
        !(error instanceof GithubEvidenceError || error instanceof LinearEvidenceError) ||
        error.code !== 'unauthorized'
      ) {
        return 'unavailable';
      }
      if (provider === 'linear' && config.linear) {
        const access = await getLinearAccess({
          ownerId,
          store: config.grants,
          oauth: config.linear,
          force: true,
        });
        return access.status === 'reauth' ? 'reauth' : 'unavailable';
      }
      await config.grants.markReauth(ownerId, provider, source.connectionRevision, Date.now());
      return 'reauth';
    },
  });
}

export async function runIntegrationEvidence(env: IntegrationEnv, ownerId: string): Promise<void> {
  const config = await connectors(env);
  if (!config) return;
  const outcomes = await Promise.allSettled(
    integrationProviders.map((provider) => pollEvidence(env, config, ownerId, provider)),
  );
  const failure = outcomes.find((outcome) => outcome.status === 'rejected');
  if (failure) throw failure.reason;
}

export async function serveIntegrationEvidenceWebhook(
  request: Request,
  env: IntegrationEnv,
  provider: IntegrationProvider,
  readOwner: () => Promise<string | null>,
  waitUntil?: (task: Promise<unknown>) => void,
): Promise<Response> {
  const secret = provider === 'github' ? env.BUDDY_GITHUB_WEBHOOK_SECRET : env.BUDDY_LINEAR_WEBHOOK_SECRET;
  if (!secret) return new Response(null, { status: 404 });
  const acknowledged = provider === 'linear' ? 200 : 204;
  const hook = await decodeEvidenceWebhook(request, provider, secret, Date.now());
  if (hook.status === 'rejected') return new Response(null, { status: hook.httpStatus });
  if (hook.status === 'ignored') return new Response(null, { status: acknowledged });
  const [config, ownerId] = await Promise.all([connectors(env), readOwner()]);
  if (!config?.providers[provider] || !ownerId) return new Response(null, { status: acknowledged });
  if (hook.status === 'github') {
    const wake = pollEvidence(env, config, ownerId, provider, {
      remoteId: hook.repositoryId,
      parentId: hook.installationId,
    }).catch(() => undefined);
    if (waitUntil) waitUntil(wake);
    else await wake;
    return new Response(null, { status: 202 });
  }
  try {
    const store = createIntegrationEvidenceStore(env.DB);
    const sources = await store.listSources(ownerId, provider);
    for (const source of sources) {
      if (
        (source.kind === 'team' && source.remoteId === hook.teamId) ||
        (source.kind === 'project' && source.remoteId === hook.projectId)
      ) {
        await store.appendEvent(ownerId, source, hook.event, Date.now());
      }
    }
    return new Response(null, { status: acknowledged });
  } catch {
    return new Response(null, { status: 503 });
  }
}

function displayEvidenceText(value: string): string {
  return value
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .trim()
    .slice(0, 100);
}

export async function showIntegrationEvidence(
  env: IntegrationEnv,
  ownerId: string,
  args: string,
): Promise<string> {
  const text = args.trim();
  const page = text === '' ? 1 : Number(text);
  if (!Number.isSafeInteger(page) || page < 1 || page > 34 || (text && !/^\d+$/u.test(text)))
    return 'Usa /evidenze [pagina].';
  const store = createIntegrationEvidenceStore(env.DB);
  const config = await connectors(env);
  const [entries, sourcesByProvider, states] = await Promise.all([
    store.listEntries(ownerId, 100),
    Promise.all(
      integrationProviders.map((provider) => store.listSources(ownerId, provider, { order: 'display' })),
    ),
    Promise.all(integrationProviders.map((provider) => config?.grants.readStatus(ownerId, provider))),
  ]);
  const sources = sourcesByProvider.flat();
  const start = (page - 1) * 6;
  const rows = entries.slice(start, start + 6);
  const coverage = await Promise.all(
    sources.slice(start, start + 6).map(async (source) => {
      const progress = await store.readProgress(ownerId, source);
      const label = `${providerName(source.provider)} · ${displayEvidenceText(source.label)}`;
      if (progress.failure === 'reauth') return `${label} · ricollega il servizio`;
      if (progress.failure || progress.cursor) return `${label} · copertura parziale`;
      if (progress.watermark === null) return `${label} · import in attesa`;
      return `${label} · letture fino al ${new Date(progress.watermark).toISOString().slice(0, 10)} UTC`;
    }),
  );
  const linked = integrationProviders.flatMap((provider, index) =>
    states[index]?.status === 'reauth'
      ? [`${providerName(provider)} · ricollega con /collega ${provider}`]
      : [],
  );
  return [
    'Evidenze delle risorse seguite',
    ...rows.map(
      (entry) =>
        `${entry.attribution === 'personal' ? 'Attività personale' : 'Contesto'} · ${providerName(entry.provider)} · ${displayEvidenceText(entry.objectLabel)} · ${displayEvidenceText(entry.action)} · ${displayEvidenceText(entry.sourceLabel)} · ${new Date(entry.occurredAt).toISOString().slice(0, 10)} UTC`,
    ),
    ...(rows.length === 0 ? ['Nessuna evidenza in questa pagina.'] : []),
    ...(coverage.length ? ['Copertura indicativa delle letture', ...coverage] : []),
    ...linked,
    ...(entries.length > start + 6 || sources.length > start + 6
      ? [`Continua con /evidenze ${page + 1}`]
      : []),
  ].join('\n');
}

export async function serveIntegration(
  request: Request,
  env: IntegrationEnv,
  readOwner: () => Promise<string | null>,
): Promise<Response> {
  const url = new URL(request.url);
  const origin = integrationOrigin(env.BUDDY_INTEGRATIONS_ORIGIN);
  if (!origin || url.origin !== origin) return new Response('Pagina non trovata.', { status: 404 });
  if (url.pathname === '/integrazioni' || url.pathname === '/integrazioni/app.js') {
    if (request.method !== 'GET') return new Response(null, { status: 405, headers: { Allow: 'GET' } });
    return url.pathname === '/integrazioni' ? integrationMiniAppPage() : integrationMiniAppScript();
  }
  if (request.method === 'GET' && url.pathname === '/integrazioni/browser') return integrationBrowserPage();
  if (request.method === 'GET' && url.pathname === '/integrazioni/browser.js')
    return integrationBrowserScript();
  const configuration = await connectors(env);
  if (!configuration) return new Response('Collegamento momentaneamente indisponibile.', { status: 503 });
  return handleIntegrationAuthorization(request, {
    db: env.DB,
    ownerId: await readOwner(),
    botToken: configuration.botToken,
    origin,
    providers: configuration.providers,
    saveAuthorization: configuration.grants.saveAuthorization,
  });
}

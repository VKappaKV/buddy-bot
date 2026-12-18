import { integrationProvider, integrationProviders, launchTokenTtlSeconds } from './authorization.ts';
import { disconnectIntegrationCommand } from './grant-store.ts';
import { createLaunchToken, createLaunchTokenStore, providerName } from './launch.ts';
import { handleIntegrationResourceCommand } from './resource/command.ts';
import { createIntegrationResourceStore } from './resource/store.ts';
import { connectors, type IntegrationEnv } from './connectors.ts';

export { serveIntegration } from './ingress.ts';
export type { IntegrationEnv } from './connectors.ts';
export { runIntegrationEvidence } from './evidence/poll.ts';
export { serveIntegrationEvidenceWebhook } from './evidence/ingress.ts';
export { showIntegrationEvidence } from './evidence/view.ts';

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

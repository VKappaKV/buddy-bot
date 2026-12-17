import {
  safeLabel,
  githubInstallationsView,
  githubRepositoriesView,
  linearResourcesView,
  selectedResourcesView,
} from './view.ts';
import { providerName, type IntegrationProvider } from '../launch.ts';
import { GithubOAuthError, type GithubOAuthClient } from '../../github/oauth.ts';
import { LinearOAuthError, type createLinearOAuthClient } from '../../linear/oauth.ts';
import type { IntegrationGrantStore } from '../grant-store.ts';
import type { createIntegrationResourceStore, IntegrationResourceKind } from './store.ts';
import {
  connectedGrant,
  githubInstallations,
  githubRepositoryPage,
  linearResourcePage,
  linearWithAccess,
} from './provider-access.ts';
import { tokens, pageNumber, isProvider, validId, linearCursor } from './pagination.ts';

export type HandlerInput = {
  action: 'browse' | 'select' | 'remove';
  args: string;
  ownerId: string;
  commandId: string;
  grants: IntegrationGrantStore;
  resources: ReturnType<typeof createIntegrationResourceStore>;
  github?: GithubOAuthClient;
  linear?: ReturnType<typeof createLinearOAuthClient>;
  githubAppSlug?: string;
};

async function browseGithub(input: HandlerInput, args: string[], signal: AbortSignal): Promise<string> {
  if (!input.github) return 'La consultazione GitHub non è disponibile al momento.';
  if (args.length > 2)
    return 'Usa /risorse github [installationId [pagina]] oppure /risorse github pagina <numero>.';
  const grant = await connectedGrant(input, 'github');
  if (!grant) return 'Collega GitHub con /collega github prima di consultare le risorse.';
  const installationId = args[0];
  if (installationId === undefined || installationId === 'pagina') {
    const page = pageNumber(installationId === 'pagina' ? args[1] : undefined);
    if (page === null)
      return 'La pagina deve essere un numero positivo. Usa /risorse github pagina <numero>.';
    const result = await githubInstallations(input.github, grant.credentials.accessToken, page, signal);
    return githubInstallationsView(result, page, input.githubAppSlug);
  }
  if (!/^\d{1,30}$/u.test(installationId)) return 'L’ID installazione non è valido.';
  const page = pageNumber(args[1]);
  if (page === null)
    return 'La pagina deve essere un numero positivo. Usa /risorse github <installationId> [pagina].';
  const result = await githubRepositoryPage(
    input.github,
    grant.credentials.accessToken,
    installationId,
    page,
    signal,
  );
  if (result.status === 'forbidden')
    return 'Questa installazione non è disponibile per il collegamento GitHub corrente.';
  return githubRepositoriesView(result, installationId, page);
}

async function browseLinear(input: HandlerInput, args: string[], signal: AbortSignal): Promise<string> {
  if (args.length > 2) return 'Usa /risorse linear [team|project [cursore]].';
  const kind = args[0] ?? 'team';
  if (kind !== 'team' && kind !== 'project')
    return 'Scegli team o project: /risorse linear [team|project [cursore]].';
  const cursor = linearCursor(args[1]);
  if (cursor === null)
    return 'Il cursore non è valido. Usa /risorse linear team oppure /risorse linear project.';
  const result = await linearWithAccess(input, (access, linear) =>
    linearResourcePage(linear, access.accessToken, kind, cursor, signal),
  );
  if (result.status === 'unavailable') return result.message;
  return linearResourcesView(result.value, kind, cursor);
}

async function listSelected(
  input: HandlerInput,
  provider: IntegrationProvider,
  page: number,
): Promise<string> {
  const grant = await input.grants.readStatus(input.ownerId, provider);
  if (!grant || grant.status !== 'connected')
    return `Collega ${providerName(provider)} con /collega ${provider} per vedere le risorse seguite.`;
  const selected = await input.resources.list(input.ownerId, provider);
  return selectedResourcesView(selected, provider, page);
}

async function selectResource(input: HandlerInput, args: string[], signal: AbortSignal): Promise<string> {
  const [provider, kind, id, extra] = args;
  if (!isProvider(provider))
    return 'Usa /segui github <installationId> <repositoryId> [pagina] oppure /segui linear <team|project> <id> [cursore].';
  if (provider === 'github') {
    if (
      args.length < 3 ||
      args.length > 4 ||
      kind === undefined ||
      !/^\d{1,30}$/u.test(kind) ||
      !/^\d{1,30}$/u.test(id ?? '')
    ) {
      return 'Usa /segui github <installationId> <repositoryId> [pagina].';
    }
    const page = pageNumber(extra);
    if (page === null) return 'La pagina deve essere un numero positivo.';
    const grant = await connectedGrant(input, provider);
    if (!grant) return 'Collega GitHub con /collega github prima di seguire un repository.';
    if (!input.github) return 'La selezione GitHub non è disponibile al momento.';
    const result = await githubRepositoryPage(
      input.github,
      grant.credentials.accessToken,
      kind,
      page,
      signal,
    );
    if (result.status === 'forbidden')
      return 'Questa installazione non è disponibile per il collegamento GitHub corrente.';
    const repository = result.items.find((item) => item.id === id);
    if (!repository)
      return 'Il repository non compare nella pagina indicata. Consulta /risorse github e riprova.';
    const saved = await input.resources.select({
      ownerId: input.ownerId,
      provider,
      kind: 'repository',
      remoteId: repository.id,
      parentId: kind,
      label: repository.fullName ?? repository.name,
      expectedRevision: grant.revision,
      now: Date.now(),
      commandId: input.commandId,
    });
    return saved
      ? `Repository ${safeLabel(repository.fullName ?? repository.name)} aggiunto alle risorse seguite.`
      : 'Il collegamento è cambiato mentre salvavo. Riprova a consultare le risorse.';
  }
  if (args.length < 3 || args.length > 4 || (kind !== 'team' && kind !== 'project') || !validId(id)) {
    return 'Usa /segui linear <team|project> <id> [cursore].';
  }
  const cursor = linearCursor(extra);
  if (cursor === null) return 'Il cursore non è valido. Consulta di nuovo /risorse linear.';
  const outcome = await linearWithAccess(input, async (access, linear) => {
    const result = await linearResourcePage(linear, access.accessToken, kind, cursor, signal);
    const resource = result.items.find((item) => item.id === id);
    if (!resource)
      return { message: 'La risorsa non compare nella pagina indicata. Consulta /risorse linear e riprova.' };
    const saved = await input.resources.select({
      ownerId: input.ownerId,
      provider: 'linear',
      kind,
      remoteId: resource.id,
      parentId: null,
      label: resource.name,
      expectedRevision: access.revision,
      now: Date.now(),
      commandId: input.commandId,
    });
    return {
      message: saved
        ? `${kind === 'team' ? 'Team' : 'Progetto'} ${safeLabel(resource.name)} aggiunto alle risorse seguite.`
        : 'Il collegamento è cambiato mentre salvavo. Riprova a consultare le risorse.',
    };
  });
  return outcome.status === 'unavailable' ? outcome.message : outcome.value.message;
}

async function removeResource(input: HandlerInput, args: string[]): Promise<string> {
  const [provider, kind, id] = args;
  if (
    args.length !== 3 ||
    !isProvider(provider) ||
    !validId(id) ||
    (provider === 'github' && kind !== 'repository') ||
    (provider === 'linear' && kind !== 'team' && kind !== 'project')
  ) {
    return 'Usa /rimuovirisorsa github repository <id> oppure /rimuovirisorsa linear <team|project> <id>.';
  }
  const removed = await input.resources.remove({
    ownerId: input.ownerId,
    provider,
    kind: kind as IntegrationResourceKind,
    remoteId: id,
    now: Date.now(),
    commandId: input.commandId,
  });
  return removed ? 'Risorsa rimossa dalle tue selezioni.' : 'La risorsa non risulta tra quelle seguite.';
}

export async function handleIntegrationResourceCommand(input: HandlerInput): Promise<string> {
  try {
    const signal = AbortSignal.timeout(15_000);
    const args = tokens(input.args);
    if (input.action === 'browse') {
      if (args[0] === 'selezionate') {
        if ((args.length !== 2 && args.length !== 3) || !isProvider(args[1]))
          return 'Usa /risorse selezionate <provider> [pagina].';
        const page = pageNumber(args[2]);
        if (page === null)
          return 'La pagina deve essere un numero positivo. Usa /risorse selezionate <provider> [pagina].';
        return await listSelected(input, args[1], page);
      }
      if (args[0] !== 'github' && args[0] !== 'linear')
        return 'Usa /risorse github, /risorse linear oppure /risorse selezionate <provider>.';
      return args[0] === 'github'
        ? await browseGithub(input, args.slice(1), signal)
        : await browseLinear(input, args.slice(1), signal);
    }
    if (input.action === 'select') return await selectResource(input, args, signal);
    return await removeResource(input, args);
  } catch (error) {
    if (error instanceof GithubOAuthError && error.code === 'unauthorized')
      return 'Il collegamento GitHub non è più valido. Usa /collega github per ricollegarlo.';
    if (error instanceof LinearOAuthError && error.kind === 'unauthorized')
      return 'Il collegamento Linear non è più valido. Usa /collega linear per ricollegarlo.';
    return 'Non riesco a completare questa operazione sulle risorse. Riprova più tardi.';
  }
}

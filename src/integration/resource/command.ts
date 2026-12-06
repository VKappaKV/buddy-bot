import type { IntegrationProvider } from '../launch.ts';
import type { IntegrationGrantStore } from '../grant-store.ts';
import { GithubOAuthError, type GithubOAuthClient } from '../../github/oauth.ts';
import { createIntegrationResourceStore } from './store.ts';
import { getLinearAccess } from '../../linear/refresh.ts';
import { createLinearOAuthClient, LinearOAuthError } from '../../linear/oauth.ts';

type ResourceStore = ReturnType<typeof createIntegrationResourceStore>;
type ResourceKind = 'repository' | 'team' | 'project';
type LinearClient = ReturnType<typeof createLinearOAuthClient>;

type HandlerInput = {
  action: 'browse' | 'select' | 'remove';
  args: string;
  ownerId: string;
  commandId: string;
  grants: IntegrationGrantStore;
  resources: ResourceStore;
  github?: GithubOAuthClient;
  linear?: LinearClient;
  githubAppSlug?: string;
};

const PAGE_SIZE = 16;
const DISPLAY_LIMIT = 16;
const MAX_REPLY_LENGTH = 3_500;
const providerName = (provider: IntegrationProvider) => (provider === 'github' ? 'GitHub' : 'Linear');

function tokens(args: string): string[] {
  return args.trim().split(/\s+/u).filter(Boolean);
}

function pageNumber(value: string | undefined): number | null {
  if (value === undefined) return 1;
  if (!/^\d{1,6}$/u.test(value)) return null;
  const page = Number(value);
  return Number.isSafeInteger(page) && page >= 1 ? page : null;
}

function githubCursor(path: string, page: number): string {
  const url = new URL(path, 'https://api.github.com');
  url.searchParams.set('page', String(page));
  url.searchParams.set('per_page', String(PAGE_SIZE));
  return url.toString();
}

function githubNextPage(cursor: string | null, expectedPath: string): number | null {
  if (!cursor) return null;
  try {
    const url = new URL(cursor);
    if (url.protocol !== 'https:' || url.origin !== 'https://api.github.com' || url.pathname !== expectedPath)
      return null;
    if ([...url.searchParams.keys()].some((key) => key !== 'page' && key !== 'per_page')) return null;
    if (url.searchParams.getAll('page').length !== 1 || url.searchParams.getAll('per_page').length > 1)
      return null;
    const next = pageNumber(url.searchParams.get('page') ?? undefined);
    return next;
  } catch {
    return null;
  }
}

function githubAppInstallLink(slug: string | undefined): string | null {
  if (!slug || !/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/iu.test(slug)) return null;
  return `https://github.com/apps/${encodeURIComponent(slug)}/installations/new`;
}

function safeLabel(value: string): string {
  return (
    value
      .replace(/\p{Cc}/gu, ' ')
      .replace(/\s+/gu, ' ')
      .trim()
      .slice(0, 180) || 'Senza nome'
  );
}

function bounded(lines: string[]): string {
  const text = lines.join('\n');
  if (text.length <= MAX_REPLY_LENGTH) return text;
  return `${text.slice(0, MAX_REPLY_LENGTH - 40).trimEnd()}\n… elenco abbreviato.`;
}

function isProvider(value: string | undefined): value is IntegrationProvider {
  return value === 'github' || value === 'linear';
}

function validId(value: string | undefined): value is string {
  return !!value && value.length <= 500 && !/\p{Cc}/u.test(value);
}

function linearCursor(value: string | undefined): string | undefined | null {
  if (value === undefined) return undefined;
  try {
    const decoded = decodeURIComponent(value);
    if (!decoded || decoded.length > 500 || /\p{Cc}/u.test(decoded)) return null;
    return decoded;
  } catch {
    return null;
  }
}

function encodedCursor(value: string): string {
  return encodeURIComponent(value);
}

async function connectedGrant(input: HandlerInput, provider: IntegrationProvider) {
  const grant = await input.grants.readGrant(input.ownerId, provider);
  if (!grant || grant.status !== 'connected' || !grant.credentials?.accessToken) return null;
  return { ...grant, credentials: grant.credentials };
}

async function githubInstallations(
  input: HandlerInput,
  token: string,
  firstPage: number,
  signal: AbortSignal,
) {
  const path = '/user/installations';
  return input.github!.listInstallations(token, githubCursor(path, firstPage), signal);
}

async function installationBelongsToOwner(
  input: HandlerInput,
  token: string,
  installationId: string,
  signal: AbortSignal,
): Promise<boolean> {
  let cursor: string | undefined;
  const visited = new Set<string>();
  for (let page = 0; page < 50; page += 1) {
    const result = await input.github!.listInstallations(token, cursor, signal);
    if (result.items.some((item) => item.id === installationId)) return true;
    if (!result.nextCursor || visited.has(result.nextCursor)) return false;
    visited.add(result.nextCursor);
    cursor = result.nextCursor;
  }
  return false;
}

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
    const result = await githubInstallations(input, grant.credentials.accessToken, page, signal);
    const lines = [`Installazioni ${providerName('github')} (pagina ${page})`];
    for (const installation of result.items.slice(0, DISPLAY_LIMIT)) {
      lines.push(`• ${safeLabel(installation.name)} · ID ${installation.id}`);
    }
    if (result.items.length === 0) {
      lines.push('Non risultano installazioni accessibili con questo collegamento.');
      const link = githubAppInstallLink(input.githubAppSlug);
      if (link) lines.push(`Installa l’app GitHub: ${link}`);
    } else {
      lines.push(`Per vedere i repository: /risorse github <installationId> [pagina]`);
    }
    const next = githubNextPage(result.nextCursor, '/user/installations');
    if (next !== null) lines.push(`Pagina successiva: /risorse github pagina ${next}`);
    return bounded(lines);
  }
  if (!/^\d{1,30}$/u.test(installationId)) return 'L’ID installazione non è valido.';
  const page = pageNumber(args[1]);
  if (page === null)
    return 'La pagina deve essere un numero positivo. Usa /risorse github <installationId> [pagina].';
  if (!(await installationBelongsToOwner(input, grant.credentials.accessToken, installationId, signal))) {
    return 'Questa installazione non è disponibile per il collegamento GitHub corrente.';
  }
  const path = `/user/installations/${installationId}/repositories`;
  const result = await input.github.listRepositories(
    grant.credentials.accessToken,
    installationId,
    githubCursor(path, page),
    signal,
  );
  const lines = [`Repository GitHub (installazione ${installationId}, pagina ${page})`];
  for (const repository of result.items.slice(0, DISPLAY_LIMIT)) {
    const label = safeLabel(repository.fullName ?? repository.name);
    lines.push(`• ${label} · ID ${repository.id}`);
  }
  if (result.items.length === 0) lines.push('Nessun repository accessibile in questa pagina.');
  else lines.push(`Per seguire un repository: /segui github ${installationId} <repositoryId> ${page}`);
  const next = githubNextPage(result.nextCursor, path);
  if (next !== null) lines.push(`Pagina successiva: /risorse github ${installationId} ${next}`);
  return bounded(lines);
}

type LinearAccess = { accessToken: string; revision: number };

async function linearWithAccess<T>(
  input: HandlerInput,
  work: (access: LinearAccess) => Promise<T>,
): Promise<T | string> {
  if (!input.linear) return 'La consultazione Linear non è disponibile al momento.';
  let access = await getLinearAccess({ ownerId: input.ownerId, store: input.grants, oauth: input.linear });
  if (access.status !== 'ready') {
    if (access.status === 'missing')
      return 'Collega Linear con /collega linear prima di consultare le risorse.';
    if (access.status === 'reauth')
      return 'Il collegamento Linear richiede di nuovo l’autorizzazione. Usa /collega linear.';
    return 'Il collegamento Linear è in aggiornamento. Riprova tra poco.';
  }
  try {
    return await work({ accessToken: access.accessToken, revision: access.revision });
  } catch (error) {
    if (!(error instanceof LinearOAuthError) || error.kind !== 'unauthorized') {
      return 'Non riesco a leggere le risorse Linear al momento. Riprova più tardi.';
    }
  }
  access = await getLinearAccess({
    ownerId: input.ownerId,
    store: input.grants,
    oauth: input.linear,
    force: true,
  });
  if (access.status !== 'ready') {
    if (access.status === 'reauth')
      return 'Il collegamento Linear richiede di nuovo l’autorizzazione. Usa /collega linear.';
    return 'Il collegamento Linear è in aggiornamento. Riprova tra poco.';
  }
  try {
    return await work({ accessToken: access.accessToken, revision: access.revision });
  } catch {
    return 'Non riesco a leggere le risorse Linear al momento. Riprova più tardi.';
  }
}

type LinearPage = {
  items: Array<{ id: string; name: string; slug?: string; url?: string }>;
  nextCursor: string | null;
};

async function browseLinear(input: HandlerInput, args: string[], signal: AbortSignal): Promise<string> {
  if (args.length > 2) return 'Usa /risorse linear [team|project [cursore]].';
  const kind = args[0] ?? 'team';
  if (kind !== 'team' && kind !== 'project')
    return 'Scegli team o project: /risorse linear [team|project [cursore]].';
  const cursor = linearCursor(args[1]);
  if (cursor === null)
    return 'Il cursore non è valido. Usa /risorse linear team oppure /risorse linear project.';
  const result = await linearWithAccess(input, (access) =>
    kind === 'team'
      ? input.linear!.listTeams(access.accessToken, cursor ?? undefined, signal)
      : input.linear!.listProjects(access.accessToken, cursor ?? undefined, signal),
  );
  if (typeof result === 'string') return result;
  const items = (result as LinearPage).items;
  const lines = [`${kind === 'team' ? 'Team' : 'Progetti'} Linear`];
  for (const item of items.slice(0, DISPLAY_LIMIT)) lines.push(`• ${safeLabel(item.name)} · ID ${item.id}`);
  if (items.length === 0) lines.push('Non risultano risorse in questa pagina.');
  else
    lines.push(
      `Per seguire un elemento: /segui linear ${kind} <id>${cursor ? ` ${encodedCursor(cursor)}` : ''}`,
    );
  if (result.nextCursor) {
    lines.push(`Pagina successiva: /risorse linear ${kind} ${encodedCursor(result.nextCursor)}`);
  }
  return bounded(lines);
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
  const pageCount = Math.max(1, Math.ceil(selected.length / DISPLAY_LIMIT));
  if (page > pageCount) return `La pagina richiesta non esiste. Sono disponibili ${pageCount} pagine.`;
  const pageItems = selected.slice((page - 1) * DISPLAY_LIMIT, page * DISPLAY_LIMIT);
  const lines = [`Risorse ${providerName(provider)} seguite (pagina ${page}/${pageCount})`];
  for (const item of pageItems) {
    lines.push(`• ${item.kind}: ${safeLabel(item.label)} · ID ${item.remoteId}`);
  }
  if (selected.length === 0) lines.push('Non hai ancora scelto risorse.');
  else
    lines.push(
      `Per rimuoverne una: /rimuovirisorsa ${provider} <${provider === 'github' ? 'repository' : 'team|project'}> <id>`,
    );
  if (selected.length > DISPLAY_LIMIT) lines.push(`Mostrate ${pageItems.length} di ${selected.length}.`);
  if (page < pageCount) lines.push(`Pagina successiva: /risorse selezionate ${provider} ${page + 1}`);
  return bounded(lines);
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
    if (!(await installationBelongsToOwner(input, grant.credentials.accessToken, kind, signal)))
      return 'Questa installazione non è disponibile per il collegamento GitHub corrente.';
    const path = `/user/installations/${kind}/repositories`;
    const result = await input.github.listRepositories(
      grant.credentials.accessToken,
      kind,
      githubCursor(path, page),
      signal,
    );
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
  const outcome = await linearWithAccess(input, async (access) => {
    const result =
      kind === 'team'
        ? await input.linear!.listTeams(access.accessToken, cursor, signal)
        : await input.linear!.listProjects(access.accessToken, cursor, signal);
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
  return typeof outcome === 'string' ? outcome : outcome.message;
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
    kind: kind as ResourceKind,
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

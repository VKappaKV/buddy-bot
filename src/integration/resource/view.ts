import type { GithubOAuthClient } from '../../github/oauth.ts';
import { providerName, type IntegrationProvider } from '../launch.ts';
import type { createLinearOAuthClient } from '../../linear/oauth.ts';
import type { SelectedIntegrationResource } from './store.ts';
import { DISPLAY_LIMIT, githubNextPage, githubAppInstallLink, encodedCursor } from './pagination.ts';

const MAX_REPLY_LENGTH = 3_500;

export function safeLabel(value: string): string {
  return (
    value
      .replace(/\p{Cc}/gu, ' ')
      .replace(/\s+/gu, ' ')
      .trim()
      .slice(0, 180) || 'Senza nome'
  );
}

export function bounded(lines: string[]): string {
  const text = lines.join('\n');
  if (text.length <= MAX_REPLY_LENGTH) return text;
  return `${text.slice(0, MAX_REPLY_LENGTH - 40).trimEnd()}\n… elenco abbreviato.`;
}
export function githubInstallationsView(
  result: Awaited<ReturnType<GithubOAuthClient['listInstallations']>>,
  page: number,
  appSlug: string | undefined,
): string {
  const lines = [`Installazioni ${providerName('github')} (pagina ${page})`];
  for (const installation of result.items.slice(0, DISPLAY_LIMIT)) {
    lines.push(`• ${safeLabel(installation.name)} · ID ${installation.id}`);
  }
  if (result.items.length === 0) {
    lines.push('Non risultano installazioni accessibili con questo collegamento.');
    const link = githubAppInstallLink(appSlug);
    if (link) lines.push(`Installa l’app GitHub: ${link}`);
  } else {
    lines.push(`Per vedere i repository: /risorse github <installationId> [pagina]`);
  }
  const next = githubNextPage(result.nextCursor, '/user/installations');
  if (next !== null) lines.push(`Pagina successiva: /risorse github pagina ${next}`);
  return bounded(lines);
}

export function githubRepositoriesView(
  result: Awaited<ReturnType<GithubOAuthClient['listRepositories']>>,
  installationId: string,
  page: number,
): string {
  const path = `/user/installations/${installationId}/repositories`;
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

export function linearResourcesView(
  result: Awaited<ReturnType<ReturnType<typeof createLinearOAuthClient>['listTeams']>>,
  kind: 'team' | 'project',
  cursor: string | undefined,
): string {
  const { items, nextCursor } = result;
  const lines = [`${kind === 'team' ? 'Team' : 'Progetti'} Linear`];
  for (const item of items.slice(0, DISPLAY_LIMIT)) lines.push(`• ${safeLabel(item.name)} · ID ${item.id}`);
  if (items.length === 0) lines.push('Non risultano risorse in questa pagina.');
  else
    lines.push(
      `Per seguire un elemento: /segui linear ${kind} <id>${cursor ? ` ${encodedCursor(cursor)}` : ''}`,
    );
  if (nextCursor) {
    lines.push(`Pagina successiva: /risorse linear ${kind} ${encodedCursor(nextCursor)}`);
  }
  return bounded(lines);
}

export function selectedResourcesView(
  selected: SelectedIntegrationResource[],
  provider: IntegrationProvider,
  page: number,
): string {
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

import type { GithubOAuthClient } from '../../github/oauth.ts';
import { getLinearAccess } from '../../linear/refresh.ts';
import { LinearOAuthError } from '../../linear/oauth.ts';
import type { IntegrationProvider } from '../launch.ts';
import type { HandlerInput } from './command.ts';
import { githubCursor } from './pagination.ts';

export async function connectedGrant(input: HandlerInput, provider: IntegrationProvider) {
  const grant = await input.grants.readGrant(input.ownerId, provider);
  if (!grant || grant.status !== 'connected' || !grant.credentials?.accessToken) return null;
  return { ...grant, credentials: grant.credentials };
}

export async function githubInstallations(
  github: GithubOAuthClient,
  token: string,
  firstPage: number,
  signal: AbortSignal,
) {
  const path = '/user/installations';
  return github.listInstallations(token, githubCursor(path, firstPage), signal);
}

async function installationBelongsToOwner(
  github: GithubOAuthClient,
  token: string,
  installationId: string,
  signal: AbortSignal,
): Promise<boolean> {
  let cursor: string | undefined;
  const visited = new Set<string>();
  for (let page = 0; page < 50; page += 1) {
    const result = await github.listInstallations(token, cursor, signal);
    if (result.items.some((item) => item.id === installationId)) return true;
    if (!result.nextCursor || visited.has(result.nextCursor)) return false;
    visited.add(result.nextCursor);
    cursor = result.nextCursor;
  }
  return false;
}

type LinearAccess = { accessToken: string; revision: number };

export async function linearWithAccess<T>(
  input: HandlerInput,
  work: (access: LinearAccess, linear: NonNullable<HandlerInput['linear']>) => Promise<T>,
): Promise<{ status: 'ready'; value: T } | { status: 'unavailable'; message: string }> {
  if (!input.linear)
    return { status: 'unavailable', message: 'La consultazione Linear non è disponibile al momento.' };
  let access = await getLinearAccess({ ownerId: input.ownerId, store: input.grants, oauth: input.linear });
  if (access.status !== 'ready') {
    if (access.status === 'missing')
      return {
        status: 'unavailable',
        message: 'Collega Linear con /collega linear prima di consultare le risorse.',
      };
    if (access.status === 'reauth')
      return {
        status: 'unavailable',
        message: 'Il collegamento Linear richiede di nuovo l’autorizzazione. Usa /collega linear.',
      };
    return { status: 'unavailable', message: 'Il collegamento Linear è in aggiornamento. Riprova tra poco.' };
  }
  try {
    return {
      status: 'ready',
      value: await work({ accessToken: access.accessToken, revision: access.revision }, input.linear),
    };
  } catch (error) {
    if (!(error instanceof LinearOAuthError) || error.kind !== 'unauthorized') {
      return {
        status: 'unavailable',
        message: 'Non riesco a leggere le risorse Linear al momento. Riprova più tardi.',
      };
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
      return {
        status: 'unavailable',
        message: 'Il collegamento Linear richiede di nuovo l’autorizzazione. Usa /collega linear.',
      };
    return { status: 'unavailable', message: 'Il collegamento Linear è in aggiornamento. Riprova tra poco.' };
  }
  try {
    return {
      status: 'ready',
      value: await work({ accessToken: access.accessToken, revision: access.revision }, input.linear),
    };
  } catch {
    return {
      status: 'unavailable',
      message: 'Non riesco a leggere le risorse Linear al momento. Riprova più tardi.',
    };
  }
}
export async function githubRepositoryPage(
  github: GithubOAuthClient,
  token: string,
  installationId: string,
  page: number,
  signal: AbortSignal,
) {
  if (!(await installationBelongsToOwner(github, token, installationId, signal)))
    return { status: 'forbidden' as const };
  const path = `/user/installations/${installationId}/repositories`;
  const result = await github.listRepositories(token, installationId, githubCursor(path, page), signal);
  return { status: 'ready' as const, ...result };
}

export function linearResourcePage(
  linear: NonNullable<HandlerInput['linear']>,
  token: string,
  kind: 'team' | 'project',
  cursor: string | undefined,
  signal: AbortSignal,
) {
  return kind === 'team'
    ? linear.listTeams(token, cursor, signal)
    : linear.listProjects(token, cursor, signal);
}

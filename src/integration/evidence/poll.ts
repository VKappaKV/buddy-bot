import { fetchGithubEvidencePage, GithubEvidenceError } from '../../github/evidence.ts';
import { fetchLinearEvidencePage, LinearEvidenceError } from '../../linear/evidence.ts';
import { getLinearAccess } from '../../linear/refresh.ts';
import { integrationProviders } from '../authorization.ts';
import { connectors, type IntegrationEnv } from '../connectors.ts';
import type { IntegrationProvider } from '../launch.ts';
import { runNextEvidencePage } from './import.ts';
import { createIntegrationEvidenceStore } from './store.ts';

type EvidenceTarget = { remoteId: string; parentId: string | null };

export async function pollEvidence(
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

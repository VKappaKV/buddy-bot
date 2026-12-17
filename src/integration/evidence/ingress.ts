import { connectors, type IntegrationEnv } from '../connectors.ts';
import type { IntegrationProvider } from '../launch.ts';
import { pollEvidence } from './poll.ts';
import { createIntegrationEvidenceStore } from './store.ts';
import { decodeEvidenceWebhook } from './webhook.ts';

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

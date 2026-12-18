import { handleIntegrationAuthorization, integrationOrigin } from './authorization.ts';
import { connectors, type IntegrationEnv } from './connectors.ts';
import {
  integrationBrowserPage,
  integrationBrowserScript,
  integrationMiniAppPage,
  integrationMiniAppScript,
} from './mini-app.ts';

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

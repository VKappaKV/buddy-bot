import { readUtf8Body } from '../provider-body.ts';
import { executionsPath } from '../executions.ts';
import { recentExecutions } from '../execution-log.ts';
import { fetchCatalog } from './catalog.ts';
import {
  aiAdminPath,
  aiStrategies,
  aiUses,
  isAiUse,
  parseRoute,
  readAiRoute,
  saveAiRoute,
  type AiUse,
  type AiAdminState,
} from './routes.ts';

export { aiAdminPath };
const headers = {
  'Cache-Control': 'no-store',
  Vary: 'Accept',
  'Content-Security-Policy':
    "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

function html(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export async function serveAiAdmin(
  request: Request,
  db: D1Database,
  password: string | undefined,
  hasApiKey: boolean,
) {
  const reply = (message: string, status: number) => new Response(message, { status, headers });
  const url = new URL(request.url);
  const json = request.headers.get('accept') === 'application/json';
  if (!password || (url.protocol !== 'https:' && url.hostname !== '127.0.0.1'))
    return reply('Pagina non trovata.', 404);
  const encoder = new TextEncoder();
  const provided = encoder.encode(request.headers.get('authorization') ?? '');
  const expected = encoder.encode('Basic ' + btoa('admin:' + password));
  if (provided.length !== expected.length || !crypto.subtle.timingSafeEqual(provided, expected))
    return new Response('Accedi come admin.', {
      status: 401,
      headers: { ...headers, 'WWW-Authenticate': 'Basic realm="Buddy AI", charset="UTF-8"' },
    });

  if (url.pathname === executionsPath) {
    if (request.method !== 'GET') return reply('Metodo non consentito.', 405);
    return Response.json(await recentExecutions(db), { headers });
  }
  if (request.method === 'POST') {
    if (request.headers.get('origin') !== url.origin) return reply('Origine non valida.', 403);
    if (request.headers.get('content-type')?.split(';')[0] !== 'application/x-www-form-urlencoded')
      return reply('Formato non supportato.', 415);
    const body = await readUtf8Body(request.body, 2048);
    if (body === null) return reply('Modulo troppo grande.', 413);
    const form = new URLSearchParams(body);
    const use = form.get('use') ?? '';
    const action = form.get('action');
    if (!isAiUse(use)) return reply('Funzione non valida.', 400);
    if (action === 'restore') {
      await saveAiRoute(db, use, null);
    } else {
      if (form.has('provider') && form.get('provider') !== 'openrouter')
        return reply('Provider non valido.', 400);
      if (action !== 'save' || !hasApiKey) return reply('OpenRouter non configurato.', 400);
      const route = parseRoute(
        form.get('model')?.trim() ?? '',
        form.get('fallback')?.trim() ?? '',
        form.get('strategy') ?? '',
      );
      if (!route) return reply('Controlla gli ID dei modelli e la strategia.', 400);
      let ids: Set<string>;
      try {
        ids = new Set((await fetchCatalog()).map(({ id }) => id));
      } catch {
        return reply('Catalogo OpenRouter non disponibile. Riprova tra poco.', 503);
      }
      if (!ids.has(route.model) || (route.fallback_model && !ids.has(route.fallback_model)))
        return reply(
          'Scegli un modello testuale con output strutturato e disponibilità ZDR dal catalogo della CLI.',
          400,
        );
      await saveAiRoute(db, use, route);
    }
    if (json) return new Response(null, { status: 204, headers });
    return new Response(null, { status: 303, headers: { ...headers, Location: aiAdminPath + '?saved=1' } });
  }
  if (request.method !== 'GET') return reply('Metodo non consentito.', 405);

  const uses = Object.keys(aiUses) as AiUse[];
  const entries = await Promise.all(uses.map(async (use) => [use, await readAiRoute(db, use)] as const));
  if (json) {
    const data: AiAdminState = { hasApiKey, routes: Object.fromEntries(entries) as AiAdminState['routes'] };
    return Response.json(data, { headers });
  }
  const forms = entries.map(([use, route]) => {
    const label = aiUses[use];
    const strategy = Object.entries(aiStrategies)
      .map(
        ([id, name]) => `<option value="${id}"${route?.strategy === id ? ' selected' : ''}>${name}</option>`,
      )
      .join('');
    return `<form method="post" action="${aiAdminPath}">
      <fieldset><legend>${label}${use === 'diary-intent' ? ' · Interpretazione dei messaggi' : ''}</legend>
      <p>Instradamento configurato: ${route && hasApiKey ? 'OpenRouter' : 'Percorso predefinito'}</p>
      <input type="hidden" name="use" value="${use}">
      <p><label>Modello principale <input name="model" maxlength="160" value="${html(route?.model ?? '')}"></label></p>
      <p><label>Modello di riserva (facoltativo) <input name="fallback" maxlength="160" value="${html(route?.fallback_model ?? '')}"></label></p>
      <p><label>Preferenza per il provider <select name="strategy">${strategy}</select></label></p>
      <button name="action" value="save"${hasApiKey ? '' : ' disabled'}>Usa OpenRouter</button>
      <button name="action" value="restore"${route ? '' : ' disabled'}>Ripristina percorso predefinito</button>
      </fieldset>
      </form>`;
  });
  return new Response(
    `<!doctype html>
    <html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Pipeline AI · Buddy</title></head><body><main>
    <h1>Pipeline AI</h1>
    ${url.searchParams.get('saved') === '1' ? '<p role="status">Impostazione salvata.</p>' : ''}
    ${hasApiKey ? '' : '<p>Configura il segreto OpenRouter nel Worker per attivare i modelli.</p>'}
    <p>Per confrontare i modelli esegui <code>pnpm ai:models</code>. Il modello di riserva viene provato quando OpenRouter può ripetere una richiesta fallita.</p>
    ${forms.join('')}
    </main></body></html>`,
    { headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } },
  );
}

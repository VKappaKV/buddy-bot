type PilotFaultMode = 'unavailable' | 'voice-quota' | 'healthy';

interface Env {
  PILOT_FAULT_MODE?: unknown;
}

const validModes = new Set<PilotFaultMode>(['unavailable', 'voice-quota', 'healthy']);

function isPilotFaultMode(value: unknown): value is PilotFaultMode {
  return typeof value === 'string' && validModes.has(value as PilotFaultMode);
}

function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

const worker = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const mode = env?.PILOT_FAULT_MODE;
    if (!isPilotFaultMode(mode)) return new Response(null, { status: 503 });
    if (request.method !== 'POST') return new Response(null, { status: 404 });

    const path = new URL(request.url).pathname;
    if (path !== '/voice' && path !== '/daily' && path !== '/classify')
      return new Response(null, { status: 404 });

    if (mode === 'unavailable') return new Response(null, { status: 503 });

    if (path === '/classify') return jsonResponse({ intent: 'save' });

    if (path === '/voice') {
      if (mode === 'voice-quota') return jsonResponse({ errors: [{ code: 3036 }] }, 429);
      return jsonResponse({ success: true, result: { text: 'Trascrizione di collaudo.' } });
    }

    return jsonResponse({ text: 'Considerazioni di collaudo.' });
  },
};

export default worker;

import { describe, expect, it } from 'vitest';
import worker from '../src/pilot-fault-provider.ts';

const request = (path: string, method = 'POST', body = 'private request payload') =>
  new Request(`https://fixture.test${path}`, { method, body: method === 'GET' ? undefined : body });

async function responseBody(response: Response) {
  return response.status === 200 || response.status === 429 ? response.json() : null;
}

describe('isolated pilot fault provider', () => {
  it('serves deterministic voice and daily responses in healthy mode', async () => {
    const env = { PILOT_FAULT_MODE: 'healthy' };
    const voice = await worker.fetch(request('/voice'), env);
    expect(voice.status).toBe(200);
    expect(await voice.json()).toEqual({
      success: true,
      result: { text: 'Trascrizione di collaudo.' },
    });

    const daily = await worker.fetch(request('/daily'), env);
    expect(daily.status).toBe(200);
    expect(await daily.json()).toEqual({ text: 'Considerazioni di collaudo.' });
  });

  it('returns the configured unavailable response for both supported paths', async () => {
    const env = { PILOT_FAULT_MODE: 'unavailable' };
    expect((await worker.fetch(request('/voice'), env)).status).toBe(503);
    expect((await worker.fetch(request('/daily'), env)).status).toBe(503);
  });

  it('simulates quota exhaustion only for voice and serves daily normally', async () => {
    const env = { PILOT_FAULT_MODE: 'voice-quota' };
    const voice = await worker.fetch(request('/voice'), env);
    expect(voice.status).toBe(429);
    expect(await voice.json()).toEqual({ errors: [{ code: 3036 }] });

    const daily = await worker.fetch(request('/daily'), env);
    expect(daily.status).toBe(200);
    expect(await daily.json()).toEqual({ text: 'Considerazioni di collaudo.' });
  });

  it.each([undefined, '', 'invalid', 'Healthy', null, 3])(
    'fails closed for missing or invalid mode %s',
    async (mode) => {
      const response = await worker.fetch(request('/voice'), { PILOT_FAULT_MODE: mode });
      expect(response.status).toBe(503);
      expect(await responseBody(response)).toBeNull();
    },
  );

  it('accepts only POST and the two exact paths', async () => {
    const env = { PILOT_FAULT_MODE: 'healthy' };
    expect((await worker.fetch(request('/voice', 'GET'), env)).status).toBe(404);
    expect((await worker.fetch(request('/daily', 'PUT'), env)).status).toBe(404);
    expect((await worker.fetch(request('/voice/'), env)).status).toBe(404);
    expect((await worker.fetch(request('/other'), env)).status).toBe(404);
  });

  it('does not read or echo request contents', async () => {
    const body = 'secret body content that must not appear in output';
    const response = await worker.fetch(request('/voice', 'POST', body), {
      PILOT_FAULT_MODE: 'healthy',
    });
    const output = await response.text();
    expect(output).not.toContain(body);
    expect(output).not.toContain('secret body content');
    expect(output).toContain('Trascrizione di collaudo.');
  });
});

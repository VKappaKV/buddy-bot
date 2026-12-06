import { describe, expect, it } from 'vitest';
import worker from '../../../src/pilot/fault/provider.ts';

const request = (path: string, method = 'POST', body = 'private request payload') =>
  new Request(`https://fixture.test${path}`, { method, body: method === 'GET' ? undefined : body });

describe('isolated pilot fault provider', () => {
  it('returns the configured unavailable response for every supported path', async () => {
    const env = { PILOT_FAULT_MODE: 'unavailable' };
    expect((await worker.fetch(request('/voice'), env)).status).toBe(503);
    expect((await worker.fetch(request('/daily'), env)).status).toBe(503);
    expect((await worker.fetch(request('/classify'), env)).status).toBe(503);
  });

  it('simulates quota exhaustion only for voice and serves daily normally', async () => {
    const env = { PILOT_FAULT_MODE: 'voice-quota' };
    const voice = await worker.fetch(request('/voice'), env);
    expect(voice.status).toBe(429);
    expect(await voice.json()).toEqual({ errors: [{ code: 3036 }] });

    const daily = await worker.fetch(request('/daily'), env);
    expect(daily.status).toBe(200);
    expect(await daily.json()).toEqual({ text: 'Considerazioni di collaudo.' });
    expect(await (await worker.fetch(request('/classify'), env)).json()).toEqual({ intent: 'save' });
  });

  it.each([undefined, '', 'invalid', 'Healthy', null, 3])(
    'fails closed for missing or invalid mode %s',
    async (mode) => {
      const response = await worker.fetch(request('/voice'), { PILOT_FAULT_MODE: mode });
      expect(response.status).toBe(503);
    },
  );

  it('accepts only POST on exact paths', async () => {
    const env = { PILOT_FAULT_MODE: 'healthy' };
    expect((await worker.fetch(request('/voice', 'GET'), env)).status).toBe(404);
    expect((await worker.fetch(request('/daily', 'PUT'), env)).status).toBe(404);
    expect((await worker.fetch(request('/voice/'), env)).status).toBe(404);
    expect((await worker.fetch(request('/other'), env)).status).toBe(404);
    expect((await worker.fetch(request('/classify/'), env)).status).toBe(404);
    expect((await worker.fetch(request('/classify', 'GET'), env)).status).toBe(404);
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
    const classifyBody = 'classifier text must remain private';
    const classify = await worker.fetch(request('/classify', 'POST', classifyBody), {
      PILOT_FAULT_MODE: 'healthy',
    });
    const classifyOutput = await classify.text();
    expect(classifyOutput).not.toContain(classifyBody);
    expect(classifyOutput).toBe('{"intent":"save"}');
  });
});

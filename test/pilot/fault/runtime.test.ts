import { readFile } from 'node:fs/promises';
import { transform } from 'esbuild';
import { Miniflare } from 'miniflare';
import { afterEach, expect, it } from 'vitest';
import { fileURLToPath, URL } from 'node:url';
import { WorkersAIQuotaExhausted, transcribeVoice } from '../../../src/voice/transcription.ts';
import { classifyDiaryIntent } from '../../../src/diary/intent.ts';

const providerPath = fileURLToPath(new URL('../../../src/pilot/fault/provider.ts', import.meta.url));

let runtimes: Miniflare[] = [];

afterEach(async () => {
  await Promise.all(runtimes.map((runtime) => runtime.dispose()));
  runtimes = [];
});

async function bindPrivateProvider(mode: 'unavailable' | 'voice-quota' | 'healthy') {
  const providerSource = await readFile(providerPath, 'utf8');
  const provider = await transform(providerSource, { loader: 'ts', format: 'esm', target: 'es2022' });
  const runtime = new Miniflare({
    workers: [
      {
        modules: true,
        script: `export default { fetch(request, env) { return env.PILOT_FAULT_PROVIDER.fetch(request); } }`,
        serviceBindings: { PILOT_FAULT_PROVIDER: 'pilot-fault-provider' },
      },
      {
        name: 'pilot-fault-provider',
        modules: true,
        script: provider.code,
        bindings: { PILOT_FAULT_MODE: mode },
      },
    ],
  });
  runtimes.push(runtime);
  const privateServiceBinding = await runtime.getWorker();
  // Miniflare's Fetcher is runtime-compatible, but its host Request types differ
  // from the Cloudflare Fetcher types used by the production boundary.
  return privateServiceBinding as unknown as Fetcher;
}

async function runProvider(mode: 'unavailable' | 'voice-quota' | 'healthy') {
  return transcribeVoice(new Uint8Array([1, 2, 3]), undefined, undefined, await bindPrivateProvider(mode));
}

it('runs the private Miniflare provider through transcribeVoice and classifies quota before healthy recovery', async () => {
  await expect(runProvider('voice-quota')).rejects.toBeInstanceOf(WorkersAIQuotaExhausted);
  await expect(runProvider('healthy')).resolves.toBe('Trascrizione di collaudo.');
});

it('keeps provider unavailability as an ordinary retryable transcription error', async () => {
  await expect(runProvider('unavailable')).rejects.toMatchObject({
    message: 'Workers AI returned HTTP 503',
  });
});

it('runs the private Miniflare provider through the production diary intent decoder', async () => {
  await expect(classifyDiaryIntent('Nota di collaudo', await bindPrivateProvider('healthy'))).resolves.toBe(
    'save',
  );
  await expect(
    classifyDiaryIntent('Nota di collaudo', await bindPrivateProvider('unavailable')),
  ).resolves.toBe('clarify');
});

import { admitAi, AiPaused } from '../ai/budget.ts';
import { WorkersAIQuotaExhausted } from './job.ts';
export { WorkersAIQuotaExhausted } from './job.ts';
import type { Env } from '../runtime/env.ts';
import type { ExecutionTrace } from '../execution-log.ts';
import { Schema } from 'effect';
import { cancelBody, readProviderBody } from '../provider-body.ts';

const MAX_ERROR_BODY_BYTES = 64 * 1024;

async function hasDailyQuotaError(response: Response): Promise<boolean> {
  const body = await readProviderBody(response.body, MAX_ERROR_BODY_BYTES);
  if (!body) return false;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(body));
    if (typeof parsed !== 'object' || parsed === null || !('errors' in parsed)) return false;
    const errors = parsed.errors;
    if (!Array.isArray(errors)) return false;
    return errors.some((entry: unknown) => {
      if (typeof entry !== 'object' || entry === null || !('code' in entry)) return false;
      return entry.code === 3036 || entry.code === '3036';
    });
  } catch {
    return false;
  }
}

const TranscriptResponse = Schema.Struct({
  success: Schema.Literal(true),
  result: Schema.Struct({ text: Schema.String }),
});

type VoiceFetcher = Pick<Fetcher, 'fetch'>;

export async function transcribeVoice(
  bytes: Uint8Array,
  accountId: string | undefined,
  token: string | undefined,
  fixture?: VoiceFetcher,
) {
  if (!fixture && (!accountId || !/^[a-f0-9]{32}$/i.test(accountId) || !token)) {
    throw new Error('Workers AI credentials are missing or invalid');
  }

  const audio = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  const url = fixture
    ? 'https://pilot-fault.internal/voice'
    : `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/@cf/openai/whisper-large-v3-turbo`;
  const init: RequestInit = {
    method: 'POST',
    headers: {
      ...(fixture ? {} : { authorization: `Bearer ${token}` }),
      'content-type': 'application/json',
    },
    body: JSON.stringify({ audio, task: 'transcribe' }),
    redirect: 'manual',
    signal: AbortSignal.timeout(15_000),
  };
  const response = fixture ? await fixture.fetch(url, init) : await fetch(url, init);
  if (!response.ok) {
    if (response.status === 429 && (await hasDailyQuotaError(response))) {
      throw new WorkersAIQuotaExhausted();
    }
    if (response.status !== 429) cancelBody(response.body);
    throw new Error(`Workers AI returned HTTP ${response.status}`);
  }
  const { result } = Schema.decodeUnknownSync(TranscriptResponse)(await response.json());
  return result.text;
}

export function transcribeWithTrace(env: Env, trace: ExecutionTrace, bytes: Uint8Array) {
  return trace.measure('Trascrizione', async (step) => {
    if (!(await admitAi(env.DB, env))) throw new AiPaused();
    if (!env.PILOT_VOICE_TRANSCRIBER) step.model = 'openai/whisper-large-v3-turbo';
    const transcript = await transcribeVoice(
      bytes,
      env.BUDDY_STT_ACCOUNT_ID,
      env.BUDDY_STT_API_TOKEN,
      env.PILOT_VOICE_TRANSCRIBER,
    );
    if (!transcript.trim()) trace.status = 'skipped';
    return transcript;
  });
}

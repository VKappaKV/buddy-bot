import { Schema } from 'effect';

const MAX_ERROR_BODY_BYTES = 64 * 1024;

export class WorkersAIQuotaExhausted extends Error {
  constructor() {
    super('Workers AI daily free quota is exhausted');
    this.name = 'WorkersAIQuotaExhausted';
  }
}

async function hasDailyQuotaError(response: Response): Promise<boolean> {
  const reader = response.body?.getReader();
  if (!reader) return false;

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_ERROR_BODY_BYTES) {
        await reader.cancel();
        return false;
      }
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }

  const body = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }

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

  let binary = '';
  const chunkSize = 16_384;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  const url = fixture
    ? 'https://pilot-fault.internal/voice'
    : `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/@cf/openai/whisper-large-v3-turbo`;
  const init: RequestInit = {
    method: 'POST',
    headers: {
      ...(fixture ? {} : { authorization: `Bearer ${token}` }),
      'content-type': 'application/json',
    },
    body: JSON.stringify({ audio: btoa(binary), task: 'transcribe' }),
    redirect: 'manual',
    signal: AbortSignal.timeout(15_000),
  };
  const response = fixture ? await fixture.fetch(url, init) : await fetch(url, init);
  if (!response.ok) {
    if (response.status === 429 && (await hasDailyQuotaError(response))) {
      throw new WorkersAIQuotaExhausted();
    }
    if (response.status !== 429) await response.body?.cancel().catch(() => undefined);
    throw new Error(`Workers AI returned HTTP ${response.status}`);
  }
  const { result } = Schema.decodeUnknownSync(TranscriptResponse)(await response.json());
  return result.text;
}

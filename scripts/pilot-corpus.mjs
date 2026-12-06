import { createHash } from 'node:crypto';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPilotAudio, wordErrors } from './pilot-corpus/audio.mjs';
import { compareAudioReports } from './pilot-corpus/comparison.mjs';
import { prepareAudioEntryInputs } from './pilot-corpus/entry-inputs.mjs';
import { createWhisperCppSubmit } from './pilot-corpus/whispercpp.mjs';

const corpusFile = new URL('../test/fixtures/italian-pilot-corpus.json', import.meta.url);
const audioDirectory = fileURLToPath(new URL('../.alchemy/t07-audio/', import.meta.url));
const sttModel = '@cf/openai/whisper-large-v3-turbo';
const prompt =
  'Riscrivi questa voce del diario in italiano, in una o due frasi. Conserva nomi, date, negazioni e incertezze. Mantieni correzioni e precisazioni. Usa soltanto i fatti della fonte.';

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const caseId = (kind, index) => `IT-${kind}${String(index + 1).padStart(2, '0')}`;

function populatedStrings(value) {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((part) => typeof part === 'string' && part.trim().length > 0)
  );
}

async function loadCorpus() {
  const raw = await readFile(corpusFile);
  const corpus = JSON.parse(raw.toString('utf8'));
  if (
    corpus.schema_version !== 1 ||
    corpus.locale !== 'it-IT' ||
    corpus.text_cases?.length !== 30 ||
    corpus.audio_scripts?.length !== 20 ||
    !corpus.text_cases.every(
      (item, index) =>
        item.id === caseId('T', index) &&
        populatedStrings([item.input]) &&
        populatedStrings(item.expected_source_facts) &&
        populatedStrings(item.must_not_invent),
    ) ||
    !corpus.audio_scripts.every(
      (item, index) =>
        item.id === caseId('A', index) &&
        populatedStrings([item.reference_transcript]) &&
        populatedStrings(item.grading_dimensions),
    )
  ) {
    throw new Error('Il corpus italiano deve contenere i 30 casi di testo e i 20 copioni attesi, in ordine.');
  }
  return { corpus, corpusSha256: digest(raw) };
}

async function measureCases(cases, execute) {
  const results = [];
  let canContinue = true;
  for (const item of cases) {
    if (!canContinue) {
      results.push({ caseId: item.id, status: 'not-attempted' });
      continue;
    }
    const started = performance.now();
    try {
      const observation = await execute(item);
      results.push({
        caseId: item.id,
        status: 'completed',
        latencyMs: Math.round(performance.now() - started),
        ...observation,
      });
    } catch (error) {
      results.push({
        caseId: item.id,
        status: 'failed',
        latencyMs: Math.round(performance.now() - started),
        reason: error?.name === 'WorkersAIQuotaExhausted' ? 'daily-quota' : 'request-or-output',
      });
      canContinue = false;
    }
  }
  return results;
}

function usableText(value) {
  if (typeof value !== 'string' || value.length > 16_000) {
    throw new Error('Invalid or oversized model output');
  }
  return value.trim();
}

function assertTextModel(model) {
  if (typeof model !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,127}$/iu.test(model)) {
    throw new Error('Indicare l’ID di un modello.');
  }
}

async function requestEntry(submit, source) {
  const reply = await submit(`${prompt}\n\nFonte: ${JSON.stringify(source)}`);
  const usage = reply?.usage;
  const validUsage =
    Number.isSafeInteger(usage?.inputTokens) &&
    usage.inputTokens >= 0 &&
    Number.isSafeInteger(usage.outputTokens) &&
    usage.outputTokens >= 0;
  return {
    text: usableText(reply?.text),
    usage: validUsage ? { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens } : null,
  };
}

export async function runTextCorpus({ model, submit }) {
  assertTextModel(model);
  const { corpus, corpusSha256 } = await loadCorpus();
  const startedAt = new Date().toISOString();
  const results = await measureCases(corpus.text_cases, ({ input }) => requestEntry(submit, input));
  return {
    schemaVersion: 1,
    mode: 'text',
    model,
    corpusSha256,
    promptSha256: digest(prompt),
    startedAt,
    results,
  };
}

function recordingsMetadata(recordings) {
  return new Map(
    [...recordings].map(([id, recording]) => [
      id,
      { durationSeconds: recording.durationSeconds, audioSha256: digest(recording.bytes) },
    ]),
  );
}

export async function prepareAudioEntryCorpus({ left, right, directory = audioDirectory }) {
  const { corpus, corpusSha256 } = await loadCorpus();
  const recordings = await loadPilotAudio(corpus.audio_scripts, directory);
  return {
    ...prepareAudioEntryInputs({ left, right, corpusSha256, recordings: recordingsMetadata(recordings) }),
    corpusSha256,
  };
}

export async function runAudioEntryCorpus({ model, prepared, submit }) {
  assertTextModel(model);
  const startedAt = new Date().toISOString();
  const measured = await measureCases(prepared.cases, async ({ transcript }) => {
    return transcript === '' ? {} : requestEntry(submit, transcript);
  });
  const results = measured.map((result, index) => {
    const { sourceIndex, audioSha256, transcript } = prepared.cases[index];
    if (transcript === '') {
      return { caseId: result.caseId, sourceIndex, audioSha256, status: 'empty-source' };
    }
    return { ...result, sourceIndex, audioSha256 };
  });
  return {
    schemaVersion: 1,
    mode: 'audio-entry',
    model,
    corpusSha256: prepared.corpusSha256,
    promptSha256: digest(prompt),
    sources: prepared.sources,
    startedAt,
    results,
  };
}

export async function runAudioCorpus({ provider, model, submit, directory = audioDirectory }) {
  if (typeof model !== 'string' || !/^@?[a-z0-9][a-z0-9._/-]{0,127}$/iu.test(model)) {
    throw new Error('Indicare l’ID di un modello.');
  }
  if (
    provider !== undefined &&
    (typeof provider !== 'string' || !/^[a-z0-9][a-z0-9.-]{0,63}$/iu.test(provider))
  ) {
    throw new Error('Indicare un identificativo del provider.');
  }
  const { corpus, corpusSha256 } = await loadCorpus();
  const recordings = await loadPilotAudio(corpus.audio_scripts, directory);
  const audioMetadata = recordingsMetadata(recordings);
  const startedAt = new Date().toISOString();
  const measured = await measureCases(corpus.audio_scripts, async (item) => {
    const text = usableText(await submit(recordings.get(item.id).bytes));
    return { text, ...wordErrors(item.reference_transcript, text) };
  });
  const results = measured.map((result) => ({ ...result, ...audioMetadata.get(result.caseId) }));
  return { schemaVersion: 1, mode: 'stt', provider, model, corpusSha256, startedAt, results };
}

export async function assertCorpusReportDestination(file) {
  if (typeof file !== 'string' || !file.endsWith('.local.json')) {
    throw new Error('Indicare un nuovo file di uscita con estensione .local.json.');
  }
  if (!(await stat(dirname(file))).isDirectory()) throw new Error('La directory di uscita non esiste.');
  try {
    await stat(file);
    throw new Error('Il file di uscita esiste già.');
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
}

export async function writeCorpusReport(file, report) {
  await assertCorpusReportDestination(file);
  await writeFile(file, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
}

async function runWorkersAiCorpus() {
  const account = process.env.BUDDY_STT_ACCOUNT_ID?.trim();
  const token = process.env.BUDDY_STT_API_TOKEN?.trim();
  if (!account || !/^[a-f0-9]{32}$/iu.test(account) || !token) {
    throw new Error('Configurare l’account Workers AI autorizzato e il token STT prima della misura.');
  }
  const { transcribeVoice } = await import('../src/voice/transcription.ts');
  return runAudioCorpus({
    provider: 'cloudflare-workers-ai',
    model: sttModel,
    submit: (bytes) => transcribeVoice(bytes, account, token),
  });
}

async function runLocalWhisperCorpus(executable, modelFile, model) {
  const { submit, modelSha256 } = await createWhisperCppSubmit({ executable, modelFile });
  const report = await runAudioCorpus({ provider: 'whisper.cpp', model, submit });
  return { ...report, modelSha256 };
}

export async function readComparisonReport(file, label) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    throw new Error(`${label} rapporto STT illeggibile o JSON non valido.`);
  }
}

async function main(args) {
  if (args.length === 0 || (args.length === 1 && args[0] === '--plan')) {
    const { corpus, corpusSha256 } = await loadCorpus();
    const audio = await loadPilotAudio(corpus.audio_scripts, audioDirectory);
    console.log(
      JSON.stringify({
        corpusSha256,
        textCases: corpus.text_cases.length,
        audioCases: audio.size,
        audioSeconds: Math.round([...audio.values()].reduce((sum, item) => sum + item.durationSeconds, 0)),
      }),
    );
    return;
  }

  const [mode, file, ...extra] = args;
  if (mode === '--compare-audio' && extra.length === 1) {
    const reports = await Promise.all([
      readComparisonReport(file, 'Primo'),
      readComparisonReport(extra[0], 'Secondo'),
    ]);
    const comparison = compareAudioReports(...reports);
    console.log(JSON.stringify(comparison, null, 2));
    if (!comparison.complete) process.exitCode = 1;
    return;
  }
  const workersAi = mode === '--audio' && extra.length === 0;
  const localWhisper = mode === '--audio-local' && extra.length === 3;
  if (!workersAi && !localWhisper) {
    throw new Error(
      'Uso: --plan | --audio OUTPUT.local.json | --audio-local OUTPUT.local.json CLI MODEL_FILE MODEL_ID | --compare-audio FIRST SECOND',
    );
  }
  await assertCorpusReportDestination(file);
  const report = workersAi ? await runWorkersAiCorpus() : await runLocalWhisperCorpus(...extra);
  await writeCorpusReport(file, report);
  const completed = report.results.filter((item) => item.status === 'completed').length;
  console.log(`Casi audio completati: ${completed}/${report.results.length}.`);
  if (completed !== report.results.length) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : 'Misura del corpus interrotta.');
    process.exitCode = 1;
  });
}

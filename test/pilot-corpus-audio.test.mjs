import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadPilotAudio, wordErrors } from '../scripts/pilot-corpus-audio.mjs';
import { prepareAudioEntryCorpus, runAudioCorpus, runAudioEntryCorpus } from '../scripts/pilot-corpus.mjs';
import { compareAudioReports } from '../scripts/pilot-corpus-comparison.mjs';

const cases = Array.from({ length: 20 }, (_, index) => ({
  id: `IT-A${String(index + 1).padStart(2, '0')}`,
  reference_transcript: 'Ciao mondo.',
}));
const dirs = [];
let firstCorpusReference;

function corpusReference() {
  return firstCorpusReference;
}

function wav({ dataSize = 320, rate = 16000, format = 1, dataChunk = true } = {}) {
  const fmt = Buffer.alloc(24);
  fmt.write('fmt ', 0);
  fmt.writeUInt32LE(16, 4);
  fmt.writeUInt16LE(format, 8);
  fmt.writeUInt16LE(1, 10);
  fmt.writeUInt32LE(rate, 12);
  fmt.writeUInt32LE(rate * 2, 16);
  fmt.writeUInt16LE(2, 20);
  fmt.writeUInt16LE(16, 22);
  const paddedDataSize = dataSize + (dataSize % 2);
  const data = Buffer.alloc(dataChunk ? 8 + paddedDataSize : 0);
  if (dataChunk) {
    data.write('data');
    data.writeUInt32LE(dataSize, 4);
  }
  const body = Buffer.concat([fmt, data]);
  const header = Buffer.alloc(12);
  header.write('RIFF');
  header.writeUInt32LE(body.length + 4, 4);
  header.write('WAVE', 8);
  return Buffer.concat([header, body]);
}

function reportWithRows(template, overrides = {}) {
  return {
    schemaVersion: 1,
    mode: 'stt',
    provider: 'offline-fake',
    model: 'fake/model',
    corpusSha256: 'a'.repeat(64),
    results: cases.map((item, index) => ({
      caseId: item.id,
      status: 'not-attempted',
      audioSha256: 'b'.repeat(64),
      durationSeconds: 0.01,
      ...template,
      ...overrides[index],
    })),
  };
}

async function fixture() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pilot-audio-'));
  dirs.push(dir);
  for (const item of cases) await writeFile(path.join(dir, `${item.id}.wav`), wav());
  return dir;
}

async function completeSourceReport(directory, model, scripts) {
  let index = 0;
  const report = await runAudioCorpus({
    provider: 'offline-fake',
    model,
    directory,
    submit: async () => scripts[index++],
  });
  assert.equal(
    report.results.every(({ status }) => status === 'completed'),
    true,
  );
  return report;
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('offline pilot audio corpus', () => {
  it('loads all expected PCM WAV samples and computes duration', async () => {
    const audio = await loadPilotAudio(cases, await fixture());
    assert.equal(audio.size, 20);
    assert.equal(audio.get('IT-A01').durationSeconds, 0.01);
    assert.ok(audio.get('IT-A01').bytes instanceof Uint8Array);
  });

  it('passes recordings through a fake provider and reports audio metrics', async () => {
    const dir = await fixture();
    const expected = await loadPilotAudio(cases, dir);
    const corpus = JSON.parse(
      await readFile(new URL('./fixtures/italian-pilot-corpus.json', import.meta.url)),
    );
    const reference = corpus.audio_scripts[0].reference_transcript;
    const transcription = 'Ciao mondo.';
    const seen = [];
    const report = await runAudioCorpus({
      model: 'vendor/fake-whisper-compatible',
      directory: dir,
      submit: async (bytes) => {
        seen.push(bytes);
        return transcription;
      },
    });
    assert.equal(report.mode, 'stt');
    assert.equal(report.model, 'vendor/fake-whisper-compatible');
    assert.equal(seen.length, 20);
    assert.deepEqual([...seen[0]], [...expected.get('IT-A01').bytes]);
    assert.equal(report.results[0].audioSha256.length, 64);
    assert.equal(report.results[0].durationSeconds, 0.01);
    assert.deepEqual(
      { errors: report.results[0].errors, referenceWords: report.results[0].referenceWords },
      wordErrors(reference, transcription),
    );
  });

  it('compares only paired completions with weighted WER and the even latency median', async () => {
    const dir = await fixture();
    const left = await runAudioCorpus({
      provider: 'offline-fake',
      model: 'fake/left',
      directory: dir,
      submit: async () => 'Ciao mondo.',
    });
    const right = await runAudioCorpus({
      provider: 'offline-fake',
      model: 'fake/right',
      directory: dir,
      submit: async () => 'Ciao mondo.',
    });
    // Keep only two common completions and add one unpaired completion on either side.
    left.results = left.results.map((row, i) => ({
      ...row,
      status: i < 3 ? 'completed' : 'not-attempted',
      ...(i === 0 ? { errors: 1, referenceWords: 2, latencyMs: 10 } : {}),
      ...(i === 1 ? { errors: 2, referenceWords: 4, latencyMs: 30 } : {}),
    }));
    right.results = right.results.map((row, i) => ({
      ...row,
      status: i === 0 || i === 1 || i === 3 ? 'completed' : 'not-attempted',
      ...(i === 0 ? { errors: 0, referenceWords: 2, latencyMs: 20 } : {}),
      ...(i === 1 ? { errors: 1, referenceWords: 4, latencyMs: 40 } : {}),
    }));

    const comparison = compareAudioReports(left, right);
    assert.equal(comparison.caseCount, 20);
    assert.equal(comparison.pairedCases, 2);
    assert.equal(comparison.complete, false);
    assert.deepEqual(
      comparison.runs.map(({ provider, model }) => ({ provider, model })),
      [
        { provider: 'offline-fake', model: 'fake/left' },
        { provider: 'offline-fake', model: 'fake/right' },
      ],
    );
    assert.deepEqual(
      comparison.runs.map(({ completed, failed, notAttempted }) => ({
        completed,
        failed,
        notAttempted,
      })),
      [
        { completed: 3, failed: 0, notAttempted: 17 },
        { completed: 3, failed: 0, notAttempted: 17 },
      ],
    );
    assert.deepEqual(comparison.runs[0].paired, {
      errors: 3,
      referenceWords: 6,
      wordErrorRate: 0.5,
      medianLatencyMs: 20,
    });
    assert.deepEqual(comparison.runs[1].paired, {
      errors: 1,
      referenceWords: 6,
      wordErrorRate: 1 / 6,
      medianLatencyMs: 30,
    });
  });

  it('rejects audio identity mismatches even for not-attempted rows', () => {
    const left = reportWithRows({});
    const right = reportWithRows({});
    right.model = 'fake/other';
    right.results[19].durationSeconds = 0.02;
    assert.throws(() => compareAudioReports(left, right), /durata/u);
  });

  it('distinguishes local model files by hash even when their labels do not establish identity', () => {
    const left = { ...reportWithRows({}), modelSha256: 'c'.repeat(64) };
    const right = { ...left, model: 'fake/same-weights' };
    assert.throws(() => compareAudioReports(left, right), /distinte/u);
    const distinct = { ...left, modelSha256: 'd'.repeat(64) };
    assert.equal(compareAudioReports(left, distinct).runs[1].modelSha256, distinct.modelSha256);
  });

  it('reports null paired metrics when there is zero shared coverage', () => {
    const left = reportWithRows(
      { status: 'not-attempted' },
      {
        0: { status: 'completed', errors: 0, referenceWords: 2, latencyMs: 10 },
      },
    );
    const right = reportWithRows(
      { status: 'not-attempted' },
      {
        1: { status: 'completed', errors: 1, referenceWords: 2, latencyMs: 10 },
      },
    );
    right.model = 'fake/other';
    const comparison = compareAudioReports(left, right);
    assert.equal(comparison.pairedCases, 0);
    assert.deepEqual(
      comparison.runs.map(({ paired }) => paired),
      [
        { errors: 0, referenceWords: 0, wordErrorRate: null, medianLatencyMs: null },
        { errors: 0, referenceWords: 0, wordErrorRate: null, medianLatencyMs: null },
      ],
    );
  });

  it('compares saved reports without printing transcripts and signals an incomplete pair', async () => {
    const dir = await fixture();
    const initialReport = await runAudioCorpus({
      provider: 'offline-fake',
      model: 'fake/fully-completed',
      directory: dir,
      submit: async () => 'Trascrizione da tenere privata',
    });
    let attempts = 0;
    const partialReport = await runAudioCorpus({
      provider: 'offline-fake',
      model: 'fake/partial',
      directory: dir,
      submit: async () => {
        attempts += 1;
        if (attempts === 2) throw new Error('Messaggio del provider da tenere privato');
        return '';
      },
    });
    assert.equal(attempts, 2);
    assert.deepEqual(
      partialReport.results.map(({ audioSha256, durationSeconds }) => [audioSha256, durationSeconds]),
      initialReport.results.map(({ audioSha256, durationSeconds }) => [audioSha256, durationSeconds]),
    );
    const files = [path.join(dir, 'first.local.json'), path.join(dir, 'second.local.json')];
    await writeFile(files[0], JSON.stringify(initialReport));
    await writeFile(files[1], JSON.stringify(partialReport));
    const script = fileURLToPath(new URL('../scripts/pilot-corpus.mjs', import.meta.url));
    const { status, stdout, stderr } = spawnSync(process.execPath, [script, '--compare-audio', ...files], {
      encoding: 'utf8',
    });
    assert.equal(stderr, '');
    assert.equal(status, 1);
    assert.doesNotMatch(stdout, /tenere privat[oa]/u);
    const comparison = JSON.parse(stdout);
    assert.equal(comparison.complete, false);
    assert.equal(comparison.pairedCases, 1);
    const { completed, failed, notAttempted } = comparison.runs[1];
    assert.deepEqual({ completed, failed, notAttempted }, { completed: 1, failed: 1, notAttempted: 18 });

    partialReport.results[1].caseId = 'trascrizione-privata-italiana';
    await writeFile(files[1], JSON.stringify(partialReport));
    const invalidRow = spawnSync(process.execPath, [script, '--compare-audio', ...files], {
      encoding: 'utf8',
    });
    assert.equal(invalidRow.status, 1);
    assert.match(invalidRow.stderr, /ID caso inatteso/u);
    assert.doesNotMatch(invalidRow.stderr, /trascrizione-privata/u);

    await writeFile(files[1], 'trascrizione-privata-italiana');
    const invalidJson = spawnSync(process.execPath, [script, '--compare-audio', ...files], {
      encoding: 'utf8',
    });
    assert.equal(invalidJson.status, 1);
    assert.match(invalidJson.stderr, /Secondo rapporto STT illeggibile/u);
    assert.doesNotMatch(invalidJson.stderr, /trascrizione-privata/u);
  });

  it('accepts the production Workers AI Whisper model ID with offline WAV fixtures', async () => {
    const dir = await fixture();
    const seen = [];
    const model = '@cf/openai/whisper-large-v3-turbo';
    const report = await runAudioCorpus({
      model,
      directory: dir,
      submit: async (bytes) => {
        seen.push(bytes);
        return 'Ciao mondo.';
      },
    });

    assert.equal(report.model, model);
    assert.equal(report.results.length, 20);
    assert.equal(seen.length, 20);
    assert.equal(
      report.results.every(({ status }) => status === 'completed'),
      true,
    );
  });

  it('alternates two complete STT sources through the same diary prompt and preserves accents', async () => {
    const dir = await fixture();
    const corpus = JSON.parse(
      await readFile(new URL('./fixtures/italian-pilot-corpus.json', import.meta.url)),
    );
    const leftText = corpus.audio_scripts.map(({ script }, index) =>
      index === 0 ? 'Giulia ha preso il caffè lunedì.' : script,
    );
    const rightText = corpus.audio_scripts.map(({ script }, index) =>
      index === 1 ? 'È arrivata a Città di Castello mercoledì.' : script,
    );
    const left = await completeSourceReport(dir, 'fake/source-left', leftText);
    const right = await completeSourceReport(dir, 'fake/source-right', rightText);
    const prepared = await prepareAudioEntryCorpus({ left, right, directory: dir });
    const calls = [];
    const report = await runAudioEntryCorpus({
      model: 'fake.diary',
      prepared,
      submit: async (prompt) => {
        calls.push(prompt);
        return { text: 'Voce sintetica del diario.' };
      },
    });

    assert.deepEqual(
      prepared.cases.slice(0, 4).map(({ sourceIndex }) => sourceIndex),
      [0, 1, 1, 0],
    );
    assert.equal(prepared.cases[0].transcript, leftText[0]);
    assert.equal(prepared.cases[1].transcript, rightText[0]);
    assert.match(prepared.cases[0].transcript, /lunedì/u);
    assert.match(prepared.cases[2].transcript, /È arrivata/u);
    assert.equal(calls.length, 40);
    assert.equal(report.mode, 'audio-entry');
    assert.equal(report.results.length, 40);
    assert.equal(report.results[0].status, 'completed');
    assert.equal(report.results[0].sourceIndex, 0);
    assert.equal(report.results[1].sourceIndex, 1);
    // The source is the only changing part of each request.
    const sharedPrefix = calls[0].slice(0, calls[0].indexOf(leftText[0]));
    assert.ok(sharedPrefix.length > 0);
    assert.ok(calls.every((prompt) => prompt.startsWith(sharedPrefix)));
    assert.equal(report.corpusSha256, prepared.corpusSha256);
  });

  it('does not submit blank sources and distinguishes a failed case from skipped cases', async () => {
    const dir = await fixture();
    const corpus = JSON.parse(
      await readFile(new URL('./fixtures/italian-pilot-corpus.json', import.meta.url)),
    );
    const texts = corpus.audio_scripts.map(({ script }) => script);
    const left = await completeSourceReport(dir, 'fake/source-left', texts);
    const right = await completeSourceReport(dir, 'fake/source-right', texts);
    left.results[0].text = '  ';
    left.results[1].text = '  ';
    const prepared = await prepareAudioEntryCorpus({ left, right, directory: dir });
    let attempts = 0;
    const report = await runAudioEntryCorpus({
      model: 'fake.diary',
      prepared,
      submit: async () => {
        attempts += 1;
        if (attempts === 2) throw new Error('private provider details');
        return { text: 'Voce sintetica.' };
      },
    });

    assert.equal(attempts, 2);
    assert.equal(report.results[0].status, 'empty-source');
    assert.equal(report.results[1].status, 'completed');
    assert.equal(report.results[2].status, 'failed');
    assert.equal(report.results[3].status, 'empty-source');
    assert.equal(report.results[4].status, 'not-attempted');
    assert.equal(report.results[2].reason, 'request-or-output');
    assert.equal(report.results[4].reason, undefined);
    assert.doesNotMatch(JSON.stringify(report), /private provider details/u);
  });

  it('rejects partial and invalid uploaded STT reports before submitting entry cases', async () => {
    const dir = await fixture();
    const corpus = JSON.parse(
      await readFile(new URL('./fixtures/italian-pilot-corpus.json', import.meta.url)),
    );
    const texts = corpus.audio_scripts.map(({ script }) => script);
    const left = await completeSourceReport(dir, 'fake/source-left', texts);
    const right = await completeSourceReport(dir, 'fake/source-right', texts);
    let submissions = 0;

    const malformedReports = [
      {
        report: structuredClone(left),
        update(report) {
          report.results[0].status = 'not-attempted';
          delete report.results[0].text;
          delete report.results[0].latencyMs;
          delete report.results[0].errors;
          delete report.results[0].referenceWords;
        },
        expected: /completati/u,
      },
      {
        report: structuredClone(left),
        update(report) {
          report.results[0].text = 'x'.repeat(16_001);
        },
        expected: /trascrizione.*valida|supera il limite/u,
      },
    ];

    for (const { report, update, expected } of malformedReports) {
      update(report);
      assert.equal(report.corpusSha256, left.corpusSha256);
      assert.equal(report.corpusSha256, right.corpusSha256);
      await assert.rejects(async () => {
        const prepared = await prepareAudioEntryCorpus({ left: report, right, directory: dir });
        await runAudioEntryCorpus({
          model: 'fake.diary',
          prepared,
          submit: async () => {
            submissions += 1;
            return 'Voce sintetica.';
          },
        });
      }, expected);
      assert.equal(submissions, 0);
    }
  });

  it('rejects tampered audio and a corpus mismatch even when both source reports agree', async () => {
    const dir = await fixture();
    const corpus = JSON.parse(
      await readFile(new URL('./fixtures/italian-pilot-corpus.json', import.meta.url)),
    );
    const texts = corpus.audio_scripts.map(({ script }) => script);
    const left = await completeSourceReport(dir, 'fake/source-left', texts);
    const right = await completeSourceReport(dir, 'fake/source-right', texts);

    await writeFile(path.join(dir, 'IT-A01.wav'), wav({ dataSize: 322 }));
    await assert.rejects(
      prepareAudioEntryCorpus({ left, right, directory: dir }),
      /audio|corpus|identità|hash/u,
    );
    await writeFile(path.join(dir, 'IT-A01.wav'), wav());
    left.corpusSha256 = 'f'.repeat(64);
    right.corpusSha256 = left.corpusSha256;
    await assert.rejects(prepareAudioEntryCorpus({ left, right, directory: dir }), /corpus|hash|identità/u);
  });

  it('rejects malformed audio model labels', async () => {
    await assert.rejects(
      runAudioCorpus({ model: '@cf/vendor/with spaces', submit: async () => 'ok' }),
      /modello/u,
    );
  });

  it('records blank audio as a completed deletion result and continues all 20 cases', async () => {
    const dir = await fixture();
    const corpus = JSON.parse(
      await readFile(new URL('./fixtures/italian-pilot-corpus.json', import.meta.url)),
    );
    firstCorpusReference = corpus.audio_scripts[0].reference_transcript;
    let calls = 0;
    const report = await runAudioCorpus({
      model: '@vendor/other-stt',
      directory: dir,
      submit: async () => {
        calls += 1;
        return calls === 1 ? '   ' : 'Ciao mondo.';
      },
    });

    assert.equal(calls, 20);
    assert.equal(report.model, '@vendor/other-stt');
    assert.equal(report.results[0].status, 'completed');
    assert.equal(report.results[0].text, '');
    assert.deepEqual(
      { errors: report.results[0].errors, referenceWords: report.results[0].referenceWords },
      wordErrors(corpusReference(), ''),
    );
    assert.deepEqual(
      report.results.map(({ status }) => status),
      Array(20).fill('completed'),
    );
  });

  it('requires an explicit audio model label', async () => {
    const dir = await fixture();
    await assert.rejects(runAudioCorpus({ directory: dir, submit: async () => 'ok' }), /modello/u);
  });

  it('rejects unexpected cases, bad headers, malformed chunks, and non-PCM', async () => {
    const dir = await fixture();
    await assert.rejects(loadPilotAudio(cases.slice(1), dir), /exactly 20/);
    await writeFile(path.join(dir, 'IT-A07.wav'), Buffer.from('not wave'));
    await assert.rejects(loadPilotAudio(cases, dir), /RIFF\/WAVE/);
    await writeFile(path.join(dir, 'IT-A07.wav'), wav({ format: 3 }));
    await assert.rejects(loadPilotAudio(cases, dir), /PCM/);
    await writeFile(path.join(dir, 'IT-A07.wav'), wav({ dataSize: 321 }));
    await assert.rejects(loadPilotAudio(cases, dir), /inconsistent/);
  });

  it('enforces bounded files and rejects missing samples', async () => {
    const dir = await fixture();
    const tooBig = Buffer.alloc(1024 * 1024 + 1);
    await writeFile(path.join(dir, 'IT-A03.wav'), tooBig);
    await assert.rejects(loadPilotAudio(cases, dir), /exceeds 1 MiB/);
    await writeFile(path.join(dir, 'IT-A03.wav'), wav());
    await rm(path.join(dir, 'IT-A04.wav'));
    await assert.rejects(loadPilotAudio(cases, dir), /ENOENT/);
  });

  it('normalizes Italian word case, punctuation, and accents for edit distance', () => {
    assert.deepEqual(wordErrors('CITTÀ, lunedì 12!', 'città lunedi 12'), { errors: 1, referenceWords: 3 });
    assert.deepEqual(wordErrors('Ciao mondo', 'Ciao mondo'), { errors: 0, referenceWords: 2 });
    assert.deepEqual(wordErrors('uno due tre', 'uno tre'), { errors: 1, referenceWords: 3 });
  });
});

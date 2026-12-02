import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { runTextCorpus, writeCorpusReport } from '../scripts/pilot-corpus.mjs';

const temporaryDirectories = [];

async function temporaryDirectory() {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'pilot-corpus-'));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe('offline pilot text corpus', () => {
  it('submits the 30 synthetic inputs in order and reports stable hashes and valid usage', async () => {
    const calls = [];
    const submit = async (request) => {
      calls.push(request);
      return { text: `  Risposta ${calls.length}.  `, usage: { inputTokens: 10, outputTokens: 3 } };
    };

    const report = await runTextCorpus({ model: 'cf.test.model', submit });
    const fixture = JSON.parse(
      await readFile(new URL('./fixtures/italian-pilot-corpus.json', import.meta.url)),
    );

    assert.deepEqual(
      report.results.map(({ caseId }) => caseId),
      Array.from({ length: 30 }, (_, index) => `IT-T${String(index + 1).padStart(2, '0')}`),
    );
    assert.equal(calls.length, 30);
    for (const [index, request] of calls.entries()) {
      assert.equal(
        request,
        `Riscrivi questa voce del diario in italiano, in una o due frasi. Conserva nomi, date, negazioni e incertezze. Mantieni correzioni e precisazioni. Usa soltanto i fatti della fonte.\n\nFonte: ${JSON.stringify(fixture.text_cases[index].input)}`,
      );
      assert.equal(request.includes('expected_source_facts'), false);
      assert.equal(request.includes('must_not_invent'), false);
    }
    assert.equal(report.results[0].caseId, 'IT-T01');
    assert.equal(report.results[0].status, 'completed');
    assert.ok(Number.isFinite(report.results[0].latencyMs));
    assert.equal(report.results[0].text, 'Risposta 1.');
    assert.deepEqual(report.results[0].usage, { inputTokens: 10, outputTokens: 3 });
    assert.match(report.corpusSha256, /^[a-f0-9]{64}$/u);
    assert.match(report.promptSha256, /^[a-f0-9]{64}$/u);
    const second = await runTextCorpus({ model: 'cf.test.model', submit: async () => ({ text: 'ok' }) });
    assert.equal(report.corpusSha256, second.corpusSha256);
    assert.equal(report.promptSha256, second.promptSha256);
    assert.equal(second.results[0].usage, null);
    assert.ok(Number.isFinite(Date.parse(report.startedAt)));
  });

  it('stops after a provider error, retains the failed and unattempted cases, and redacts its message', async () => {
    let calls = 0;
    const report = await runTextCorpus({
      model: 'cf.test.model',
      submit: async () => {
        calls += 1;
        if (calls === 4) throw new Error('secret-token raw-provider-detail');
        return { text: 'ok' };
      },
    });

    assert.equal(calls, 4);
    assert.deepEqual(
      report.results.slice(0, 5).map(({ status }) => status),
      ['completed', 'completed', 'completed', 'failed', 'not-attempted'],
    );
    assert.equal(report.results[3].reason, 'request-or-output');
    assert.equal(JSON.stringify(report).includes('secret-token'), false);
    assert.equal(report.results.length, 30);
    assert.equal(report.results.at(-1).caseId, 'IT-T30');
    assert.equal(report.results.at(-1).status, 'not-attempted');
  });

  it('records blank trimmed strings as completed results and continues all cases', async () => {
    let calls = 0;
    const report = await runTextCorpus({
      model: 'cf.test.model',
      submit: async () => {
        calls += 1;
        return { text: calls === 1 ? '   ' : 'ok' };
      },
    });

    assert.equal(calls, 30);
    assert.equal(report.results[0].status, 'completed');
    assert.equal(report.results[0].text, '');
    assert.deepEqual(
      report.results.map(({ status }) => status),
      Array(30).fill('completed'),
    );
  });
});

describe('pilot corpus report writer', () => {
  it('writes a new local report and refuses to overwrite an existing report', async () => {
    const directory = await temporaryDirectory();
    const output = path.join(directory, 'report.local.json');
    const report = { mode: 'text', results: [] };

    await writeCorpusReport(output, report);
    assert.deepEqual(JSON.parse(await readFile(output, 'utf8')), report);
    await assert.rejects(writeCorpusReport(output, { mode: 'different' }), /esiste già/u);
    assert.deepEqual(JSON.parse(await readFile(output, 'utf8')), report);
  });

  it('validates the output destination before attempting to write', async () => {
    const directory = await temporaryDirectory();
    const existing = path.join(directory, 'existing.local.json');
    await writeFile(existing, 'preserve');

    await assert.rejects(writeCorpusReport(path.join(directory, 'bad.json'), {}), /\.local\.json/u);
    await assert.rejects(
      writeCorpusReport(path.join(directory, 'missing', 'out.local.json'), {}),
      /directory/u,
    );
    await assert.rejects(writeCorpusReport(existing, {}), /esiste già/u);
    assert.equal(await readFile(existing, 'utf8'), 'preserve');
    assert.deepEqual(await readdir(directory), ['existing.local.json']);
  });
});

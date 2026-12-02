import { compareAudioReports } from './pilot-corpus-comparison.mjs';

const CASE_IDS = Array.from({ length: 20 }, (_, index) => `IT-A${String(index + 1).padStart(2, '0')}`);
const SHA256 = /^[a-f0-9]{64}$/iu;

function invalid(message) {
  throw new TypeError(`Input per l’annotazione audio non validi: ${message}`);
}

/** Prepare anonymous, canonical audio/transcript entries from two complete STT reports. */
export function prepareAudioEntryInputs({ left, right, corpusSha256, recordings }) {
  const comparison = compareAudioReports(left, right);
  if (!comparison.complete) invalid('entrambi i rapporti devono contenere tutti i casi completati.');

  if (typeof corpusSha256 !== 'string' || !SHA256.test(corpusSha256)) {
    invalid('hash del corpus corrente non valido.');
  }
  if (
    left.corpusSha256.toLowerCase() !== corpusSha256.toLowerCase() ||
    right.corpusSha256.toLowerCase() !== corpusSha256.toLowerCase()
  ) {
    invalid('i rapporti non corrispondono al corpus sintetico corrente.');
  }
  if (!(recordings instanceof Map) || recordings.size !== CASE_IDS.length) {
    invalid('registrazioni WAV correnti non valide.');
  }

  const reports = [left, right];
  const rowsBySource = reports.map((report) => new Map(report.results.map((row) => [row.caseId, row])));
  const transcripts = [];

  // Validate every completed transcript before building any downstream input.
  for (const id of CASE_IDS) {
    for (const rows of rowsBySource) {
      const row = rows.get(id);
      if (row.status !== 'completed')
        invalid('entrambi i rapporti devono contenere tutti i casi completati.');
      if (typeof row.text !== 'string' || row.text.length > 16_000) {
        invalid('una trascrizione completata non è valida o supera il limite consentito.');
      }
      transcripts.push(row.text.trim());
    }
  }

  for (const id of CASE_IDS) {
    const current = recordings.get(id);
    if (
      !current ||
      typeof current !== 'object' ||
      typeof current.audioSha256 !== 'string' ||
      !SHA256.test(current.audioSha256) ||
      typeof current.durationSeconds !== 'number' ||
      !Number.isFinite(current.durationSeconds) ||
      current.durationSeconds <= 0
    ) {
      invalid('metadati delle registrazioni WAV correnti non validi.');
    }
    for (const rows of rowsBySource) {
      const row = rows.get(id);
      if (
        row.audioSha256.toLowerCase() !== current.audioSha256.toLowerCase() ||
        row.durationSeconds !== current.durationSeconds
      ) {
        invalid('i rapporti non corrispondono ai file WAV correnti.');
      }
    }
  }

  const sources = reports.map(({ provider, model, modelSha256 }) => ({
    provider,
    model,
    ...(modelSha256 === undefined ? {} : { modelSha256 }),
  }));
  const cases = [];
  for (const [index, id] of CASE_IDS.entries()) {
    const firstSource = index % 2 === 0 ? 0 : 1;
    const current = recordings.get(id);
    cases.push(
      {
        id,
        sourceIndex: firstSource,
        audioSha256: current.audioSha256,
        transcript: transcripts[index * 2 + firstSource],
      },
      {
        id,
        sourceIndex: 1 - firstSource,
        audioSha256: current.audioSha256,
        transcript: transcripts[index * 2 + 1 - firstSource],
      },
    );
  }
  return { sources, cases };
}

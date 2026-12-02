const CASE_IDS = Array.from({ length: 20 }, (_, index) => `IT-A${String(index + 1).padStart(2, '0')}`);
const SHA256 = /^[a-f0-9]{64}$/iu;
const PROVIDER = /^[a-z0-9][a-z0-9.-]{0,63}$/iu;
const MODEL = /^@?[a-z0-9][a-z0-9._/-]{0,127}$/iu;

function invalid(message) {
  throw new TypeError(`Rapporto STT non valido: ${message}`);
}

function assertNonNegative(value, field, { positive = false, integer = false } = {}) {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    (integer && !Number.isSafeInteger(value)) ||
    (positive ? value <= 0 : value < 0)
  ) {
    invalid(`${field} deve essere ${positive ? 'positivo' : 'non negativo'}${integer ? ' e intero' : ''}.`);
  }
}

function validateReport(report, label) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) invalid(`${label}: oggetto mancante.`);
  if (report.schemaVersion !== 1 || report.mode !== 'stt') {
    invalid(`${label}: formato STT non supportato; rigenerare il rapporto con la versione corrente.`);
  }
  if (typeof report.provider !== 'string' || !PROVIDER.test(report.provider)) {
    invalid(`${label}.provider non valido; rigenerare il rapporto con il formato corrente.`);
  }
  if (typeof report.model !== 'string' || !MODEL.test(report.model)) {
    invalid(`${label}.model non valido; rigenerare il rapporto con il formato corrente.`);
  }
  if (
    report.modelSha256 !== undefined &&
    (typeof report.modelSha256 !== 'string' || !SHA256.test(report.modelSha256))
  ) {
    invalid(`${label}.modelSha256 deve contenere un SHA-256 valido.`);
  }
  if (typeof report.corpusSha256 !== 'string' || !SHA256.test(report.corpusSha256)) {
    invalid(`${label}.corpusSha256 deve contenere un SHA-256 valido.`);
  }
  if (!Array.isArray(report.results) || report.results.length !== CASE_IDS.length) {
    invalid(
      `${label}: servono esattamente 20 casi; rigenerare il rapporto se è precedente al formato corrente.`,
    );
  }

  const byId = new Map();
  for (const [index, row] of report.results.entries()) {
    if (!row || typeof row !== 'object' || Array.isArray(row))
      invalid(`${label}: riga ${index + 1} non valida.`);
    if (typeof row.caseId !== 'string' || byId.has(row.caseId))
      invalid(`${label}: ID caso mancante o duplicato.`);
    if (!CASE_IDS.includes(row.caseId)) invalid(`${label}: ID caso inatteso alla riga ${index + 1}.`);
    if (!['completed', 'failed', 'not-attempted'].includes(row.status)) {
      invalid(`${label} ${row.caseId}: stato non riconosciuto.`);
    }
    if (typeof row.audioSha256 !== 'string' || !SHA256.test(row.audioSha256)) {
      invalid(
        `${label} ${row.caseId}: audioSha256 mancante; rigenerare il rapporto con il formato corrente.`,
      );
    }
    assertNonNegative(row.durationSeconds, `${label} ${row.caseId}.durationSeconds`, { positive: true });
    if (row.status !== 'not-attempted') {
      assertNonNegative(row.latencyMs, `${label} ${row.caseId}.latencyMs`, { integer: true });
    }
    if (row.status === 'completed') {
      assertNonNegative(row.errors, `${label} ${row.caseId}.errors`, { integer: true });
      assertNonNegative(row.referenceWords, `${label} ${row.caseId}.referenceWords`, {
        positive: true,
        integer: true,
      });
    }
    byId.set(row.caseId, row);
  }
  if (CASE_IDS.some((id) => !byId.has(id))) invalid(`${label}: i casi devono essere IT-A01–IT-A20.`);
  return byId;
}

function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Confronta due rapporti STT sullo stesso audio e restituisce soli aggregati. */
export function compareAudioReports(left, right) {
  const leftRows = validateReport(left, 'Primo rapporto');
  const rightRows = validateReport(right, 'Secondo rapporto');
  if (left.corpusSha256.toLowerCase() !== right.corpusSha256.toLowerCase()) {
    invalid('i rapporti usano corpus diversi.');
  }
  const sameProvider = left.provider.toLowerCase() === right.provider.toLowerCase();
  const sameModel =
    left.modelSha256 && right.modelSha256
      ? left.modelSha256.toLowerCase() === right.modelSha256.toLowerCase()
      : left.model.toLowerCase() === right.model.toLowerCase();
  if (sameProvider && sameModel) {
    invalid('provider e modello devono identificare due configurazioni distinte.');
  }

  for (const id of CASE_IDS) {
    const first = leftRows.get(id);
    const second = rightRows.get(id);
    if (first.audioSha256.toLowerCase() !== second.audioSha256.toLowerCase()) {
      invalid(`${id}: i rapporti non usano lo stesso file WAV.`);
    }
    if (first.durationSeconds !== second.durationSeconds) invalid(`${id}: la durata WAV non coincide.`);
  }

  const runs = [left, right].map((report, index) => {
    const rows = index === 0 ? leftRows : rightRows;
    let completed = 0;
    let failed = 0;
    let notAttempted = 0;
    for (const row of rows.values()) {
      if (row.status === 'completed') completed += 1;
      else if (row.status === 'failed') failed += 1;
      else notAttempted += 1;
    }
    return {
      provider: report.provider,
      model: report.model,
      ...(report.modelSha256 === undefined ? {} : { modelSha256: report.modelSha256 }),
      completed,
      failed,
      notAttempted,
      paired: { errors: 0, referenceWords: 0, wordErrorRate: null, medianLatencyMs: null },
    };
  });

  let pairedCases = 0;
  const latencies = [[], []];
  for (const id of CASE_IDS) {
    const first = leftRows.get(id);
    const second = rightRows.get(id);
    if (first.status !== 'completed' || second.status !== 'completed') continue;
    if (first.referenceWords !== second.referenceWords) {
      invalid('il numero di parole di riferimento non coincide nei casi completati in coppia.');
    }
    pairedCases += 1;
    for (const [index, row] of [first, second].entries()) {
      runs[index].paired.errors += row.errors;
      runs[index].paired.referenceWords += row.referenceWords;
      latencies[index].push(row.latencyMs);
    }
  }
  for (const [index, run] of runs.entries()) {
    run.paired.wordErrorRate =
      run.paired.referenceWords === 0 ? null : run.paired.errors / run.paired.referenceWords;
    run.paired.medianLatencyMs = median(latencies[index]);
  }

  const complete = runs.every((run) => run.completed === CASE_IDS.length);
  return {
    caseCount: CASE_IDS.length,
    pairedCases,
    complete,
    runs,
  };
}

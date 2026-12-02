import type {
  PeriodCadence,
  PeriodRange,
  PeriodReport,
  PeriodReportDay,
  PeriodReportStore,
} from './period-report-store.ts';

export type PeriodReportRefreshResult =
  | { status: 'current'; report: PeriodReport }
  | {
      status: 'pending';
      report: PeriodReport | null;
      reason: 'blocked' | 'invalid-considerations' | 'write-conflict';
    }
  | { status: 'empty'; report: PeriodReport | null };

const dayMs = 86_400_000;
const validDay = (day: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(day)) return false;
  const parsed = new Date(`${day}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day;
};
const dayDate = (day: string) => new Date(`${day}T00:00:00.000Z`);
const isoDay = (date: Date) => date.toISOString().slice(0, 10);

export function periodRangeForDay(cadence: PeriodCadence, day: string): PeriodRange {
  const start = dayDate(day);
  if (cadence === 'week') {
    const mondayOffset = (start.getUTCDay() + 6) % 7;
    start.setUTCDate(start.getUTCDate() - mondayOffset);
    const end = new Date(start.getTime() + 7 * dayMs);
    return { cadence, startDay: isoDay(start), endDayExclusive: isoDay(end) };
  }
  start.setUTCDate(1);
  const end = new Date(start.getTime());
  end.setUTCMonth(end.getUTCMonth() + 1);
  return { cadence, startDay: isoDay(start), endDayExclusive: isoDay(end) };
}

function defaultRange(cadence: PeriodCadence, today: string): PeriodRange {
  const current = periodRangeForDay(cadence, today);
  if (cadence === 'week') {
    const start = new Date(`${current.startDay}T00:00:00.000Z`);
    start.setUTCDate(start.getUTCDate() - 7);
    return periodRangeForDay(cadence, isoDay(start));
  }
  const end = dayDate(current.startDay);
  end.setUTCDate(end.getUTCDate() - 1);
  return periodRangeForDay(cadence, isoDay(end));
}

function textOf(day: PeriodReportDay): string | null {
  const body = day.body;
  if (!body || typeof body !== 'object' || !('text' in body)) return null;
  return typeof body.text === 'string' ? body.text : null;
}

function reportContent(days: PeriodReportDay[]) {
  const entries = days.map((day) => ({
    day: day.localDay,
    version: day.finalVersion,
    text: textOf(day)!,
    references: Array.isArray(day.references)
      ? day.references.flatMap((source: unknown) =>
          source &&
          typeof source === 'object' &&
          'messageId' in source &&
          typeof source.messageId === 'string'
            ? [source.messageId]
            : [],
        )
      : [],
  }));
  const text = entries
    .map(
      ({ day, version, text, references }) =>
        `${day} · revisione ${version}\n${text}\n${references.length === 1 ? '1 annotazione' : `${references.length} annotazioni`}`,
    )
    .join('\n\n');
  return {
    body: { text, days: entries.map(({ day, version, text }) => ({ day, version, text })) },
    references: entries.map(({ day, version, references }) => ({ day, version, sources: references })),
  };
}

/** Refreshes and reads the immutable report for this exact source version. */
export async function refreshPeriodReport(input: {
  store: PeriodReportStore;
  ownerId: string;
  range: PeriodRange;
  today: string;
  now?: number;
}): Promise<PeriodReportRefreshResult> {
  const { store, ownerId, range, today } = input;
  if (!validDay(today) || range.endDayExclusive > today) {
    return { status: 'pending', report: await store.readLatest(ownerId, range), reason: 'blocked' };
  }
  const sources = await store.readSources(ownerId, range);
  const latest = await store.readLatest(ownerId, range);
  if (sources.status === 'empty') return { status: 'empty', report: latest };
  if (sources.status === 'blocked' || !sources.sourceKey)
    return { status: 'pending', report: latest, reason: 'blocked' };

  if (latest && !latest.stale && latest.sourceKey === sources.sourceKey)
    return { status: 'current', report: latest };

  if (sources.days.some((day) => textOf(day) === null))
    return { status: 'pending', report: latest, reason: 'invalid-considerations' };

  const { body, references } = reportContent(sources.days);
  const generatedAt = input.now ?? Date.now();
  await store.write({
    ownerId,
    range,
    sourceKey: sources.sourceKey,
    generatedAt,
    body,
    references,
  });
  const refreshed = await store.readLatest(ownerId, range);
  if (refreshed && !refreshed.stale && refreshed.sourceKey === sources.sourceKey)
    return { status: 'current', report: refreshed };

  // A concurrent finalization can invalidate the captured source key. The store
  // intentionally refuses that write; the caller must identify the old report as stale.
  return {
    status: 'pending',
    report: refreshed,
    reason: 'write-conflict',
  };
}

const pageLimit = 3500;
function paginate(text: string): string[] {
  if (text.length <= pageLimit) return [text];
  const pages: string[] = [];
  let rest = text;
  while (rest.length > pageLimit) {
    let splitAt = rest.lastIndexOf('\n\n', pageLimit);
    if (splitAt < pageLimit / 2) splitAt = rest.lastIndexOf('\n', pageLimit);
    if (splitAt < pageLimit / 2) splitAt = pageLimit;
    pages.push(rest.slice(0, splitAt).trimEnd());
    rest = rest.slice(splitAt).trimStart();
  }
  if (rest) pages.push(rest);
  return pages;
}

function parseArgs(args: string | string[]) {
  const parts = (Array.isArray(args) ? args.join(' ') : args).trim().split(/\s+/u).filter(Boolean);
  if (parts.length > 2) return null;
  let day: string | undefined;
  let page = 1;
  if (parts[0]) {
    if (/^\d{4}-\d{2}-\d{2}$/u.test(parts[0])) day = parts[0];
    else if (/^[1-9]\d*$/u.test(parts[0]) && parts.length === 1) page = Number(parts[0]);
    else return null;
  }
  if (parts[1]) {
    if (!day || !/^[1-9]\d*$/u.test(parts[1])) return null;
    page = Number(parts[1]);
  }
  if (!Number.isSafeInteger(page) || !validDay(day ?? '2000-01-01')) return null;
  return { day, page };
}

/** Italian Telegram command handler for /settimana and /mese. */
export async function handlePeriodReport(input: {
  store: PeriodReportStore;
  ownerId: string;
  cadence: PeriodCadence;
  today: string;
  args: string | string[];
  now?: number;
}): Promise<string> {
  const { cadence, today } = input;
  const usage =
    cadence === 'week'
      ? 'Usa /settimana [AAAA-MM-GG] [pagina] per leggere la settimana chiusa.'
      : 'Usa /mese [AAAA-MM-GG] [pagina] per leggere il mese chiuso.';
  if (!validDay(today)) return usage;
  const parsed = parseArgs(input.args);
  if (!parsed) return usage;
  const range = parsed.day ? periodRangeForDay(cadence, parsed.day) : defaultRange(cadence, today);
  if (range.endDayExclusive > today) return 'Posso mostrare solo periodi di calendario già conclusi.';

  const result = await refreshPeriodReport({ ...input, range });
  const cadenceName = cadence === 'week' ? 'settimana' : 'mese';
  const inclusiveEnd = isoDay(new Date(dayDate(range.endDayExclusive).getTime() - dayMs));
  const title = `${cadenceName} ${range.startDay}–${inclusiveEnd}`;
  const commandName = cadence === 'week' ? '/settimana' : '/mese';
  const commandPage = (page: number) => `${commandName} ${range.startDay} ${page}`;

  if (result.status === 'empty') {
    if (!result.report) return `Nessuna nota giornaliera chiusa per la ${title}.`;
    const pages = paginate(reportText(result.report));
    const page = Math.min(parsed.page, pages.length);
    return [
      `Report precedente non aggiornato per la ${title}.`,
      pages[page - 1],
      page < pages.length ? `Pagina ${page}/${pages.length} · continua con ${commandPage(page + 1)}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  if (result.status === 'pending') {
    if (!result.report)
      return `La ${title} è in attesa: le note giornaliere non sono ancora tutte chiuse. Riprova più tardi.`;
    const pages = paginate(reportText(result.report));
    if (parsed.page > pages.length) return `Usa ${commandPage(1)} con una pagina da 1 a ${pages.length}.`;
    return [
      `Report precedente non aggiornato per la ${title}; i dati potrebbero essere cambiati.`,
      pages[parsed.page - 1],
      parsed.page < pages.length
        ? `Pagina ${parsed.page}/${pages.length} · continua con ${commandPage(parsed.page + 1)}`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  const pages = paginate(reportText(result.report));
  if (parsed.page > pages.length) return `Usa ${commandPage(1)} con una pagina da 1 a ${pages.length}.`;
  return [
    `Report ${title} · ${pages.length > 1 ? `pagina ${parsed.page}/${pages.length}` : 'aggiornato'}`,
    pages[parsed.page - 1],
    parsed.page < pages.length ? `Continua con ${commandPage(parsed.page + 1)}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

function reportText(report: PeriodReport): string {
  const body = report.body;
  if (body && typeof body === 'object' && 'text' in body && typeof body.text === 'string') return body.text;
  return '';
}

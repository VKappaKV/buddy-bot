import { dayMs, isCalendarDay, isoDay, utcDate as dayDate } from '../calendar.ts';
import type { DailyNoteFact } from '../diary/facts.ts';
import type {
  PeriodCadence,
  PeriodRange,
  PeriodReport,
  PeriodReportDay,
  PeriodReportStore,
} from './store.ts';

export type PeriodReportRefreshResult =
  | { status: 'current'; report: PeriodReport }
  | {
      status: 'pending';
      report: PeriodReport | null;
      reason: 'blocked' | 'invalid-considerations' | 'write-conflict';
    }
  | { status: 'empty'; report: PeriodReport | null };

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
  const { startDay } = periodRangeForDay(cadence, today);
  const lastDay = new Date(dayDate(startDay).getTime() - dayMs);
  return periodRangeForDay(cadence, isoDay(lastDay));
}

function textOf(body: unknown): string | null {
  if (!body || typeof body !== 'object' || !('text' in body)) return null;
  return typeof body.text === 'string' ? body.text : null;
}

/** Reusable, deterministic aggregation for STATUS T26 and period report rendering. */
export function aggregatePeriodFacts(days: Pick<PeriodReportDay, 'localDay' | 'facts'>[]) {
  const facts: (DailyNoteFact & { day: string })[] = [];
  const recurringAreas = new Map<string, Set<string>>();
  const counts = { activity: 0, progress: 0, commitment: 0, reflection: 0 };
  const factDays = new Set<string>();
  for (const { localDay, facts: dayFacts } of days) {
    for (const fact of dayFacts) {
      facts.push({ ...fact, day: localDay });
      counts[fact.type] += 1;
      factDays.add(localDay);
      if (!fact.area) continue;
      const area = fact.area.trim().toLocaleLowerCase();
      const dates = recurringAreas.get(area) ?? new Set<string>();
      dates.add(localDay);
      recurringAreas.set(area, dates);
    }
  }
  return {
    facts,
    counts,
    recurringAreas: [...recurringAreas.entries()]
      .filter(([, dates]) => dates.size >= 2)
      .map(([area, dates]) => ({ area, days: [...dates].sort() })),
    dayCount: factDays.size,
    enoughFacts: facts.length >= 2 && factDays.size >= 2,
  };
}

function reportContent(days: PeriodReportDay[]) {
  const entries = days.map((day) => ({
    day: day.localDay,
    version: day.finalVersion,
    text: textOf(day.body)!,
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
  const aggregated = aggregatePeriodFacts(days);
  const { facts } = aggregated;
  const factLabel: Record<DailyNoteFact['type'], string> = {
    activity: 'Attività',
    progress: 'Progresso',
    commitment: 'Impegno',
    reflection: 'Riflessione',
  };
  const factLines = facts.map(
    (fact) =>
      `- ${fact.day} · ${factLabel[fact.type]}${fact.area ? ` · ${fact.area}` : ''}: ${fact.description} (appunto ${fact.sourceNoteId})`,
  );
  const analysis = [
    'Sintesi dei fatti classificati',
    `Statistiche: ${facts.length} fatti in ${aggregated.dayCount} giornate; ${Object.entries(
      aggregated.counts,
    )
      .map(([type, count]) => `${factLabel[type as DailyNoteFact['type']].toLowerCase()} ${count}`)
      .join(', ')}.`,
    aggregated.recurringAreas.length
      ? `Temi ricorrenti (almeno 2 giornate): ${aggregated.recurringAreas.map(({ area, days: dates }) => `${area} (${dates.join(', ')})`).join('; ')}.`
      : 'Temi ricorrenti: nessuna area compare in almeno 2 giornate.',
    facts.length
      ? `Fatti con provenienza:\n${factLines.join('\n')}`
      : 'Non ci sono fatti classificati disponibili per questo periodo.',
    aggregated.enoughFacts
      ? 'Impegni e suggerimenti: sono riportati separatamente sopra come fatti di tipo «impegno»; non vengono inventati suggerimenti.'
      : 'Dati insufficienti per conclusioni affidabili: servono fatti classificati in almeno 2 giornate. Le voci disponibili sono solo esempi puntuali.',
  ].join('\n');
  return {
    body: {
      text: `${text}\n\n${analysis}`,
      days: entries.map(({ day, version, text }) => ({ day, version, text })),
      facts,
    },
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
  if (!isCalendarDay(today) || range.endDayExclusive > today) {
    return { status: 'pending', report: await store.readLatest(ownerId, range), reason: 'blocked' };
  }
  const latest = await store.readLatest(ownerId, range);
  if (latest && !latest.stale) return { status: 'current', report: latest };

  const sources = await store.readSources(ownerId, range);
  if (sources.status === 'empty') return { status: 'empty', report: latest };
  if (sources.status !== 'ready') return { status: 'pending', report: latest, reason: 'blocked' };

  if (sources.days.some(({ body }) => textOf(body) === null))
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
  if (!Number.isSafeInteger(page) || !isCalendarDay(day ?? '2000-01-01')) return null;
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
  if (!isCalendarDay(today)) return usage;
  const parsed = parseArgs(input.args);
  if (!parsed) return usage;
  const range = parsed.day ? periodRangeForDay(cadence, parsed.day) : defaultRange(cadence, today);
  if (range.endDayExclusive > today) return 'Posso mostrare solo periodi di calendario già conclusi.';

  const result = await refreshPeriodReport({ ...input, range });
  const cadenceName = cadence === 'week' ? 'settimana' : 'mese';
  const inclusiveEnd = isoDay(new Date(dayDate(range.endDayExclusive).getTime() - dayMs));
  const title = `${cadenceName} ${range.startDay}–${inclusiveEnd}`;
  const commandPage = (page: number) => `/${cadenceName} ${range.startDay} ${page}`;

  const { status, report } = result;
  if (!report) {
    return status === 'empty'
      ? `Nessuna nota giornaliera chiusa per la ${title}.`
      : `La ${title} è in attesa: le note giornaliere non sono ancora tutte chiuse. Riprova più tardi.`;
  }
  const pages = paginate(textOf(report.body) ?? '');
  const page = status === 'empty' ? Math.min(parsed.page, pages.length) : parsed.page;
  if (page > pages.length) return `Usa ${commandPage(1)} con una pagina da 1 a ${pages.length}.`;

  const pageLabel = `${page}/${pages.length}`;
  const header =
    status === 'current'
      ? `Report ${title} · ${pages.length > 1 ? `pagina ${pageLabel}` : 'aggiornato'}`
      : `Report precedente non aggiornato per la ${title}${status === 'pending' ? '; i dati potrebbero essere cambiati.' : '.'}`;
  const continuation = status === 'current' ? 'Continua' : `Pagina ${pageLabel} · continua`;
  return [header, pages[page - 1], page < pages.length ? `${continuation} con ${commandPage(page + 1)}` : '']
    .filter(Boolean)
    .join('\n\n');
}

import { isCalendarDay } from '../calendar.ts';
import { dailyFactTypes, isDailyNoteFact, type DailyNoteFact } from '../diary/facts.ts';

export type PeriodCadence = 'week' | 'month';
export type PeriodRange = { cadence: PeriodCadence; startDay: string; endDayExclusive: string };
export type PeriodReportDay = {
  localDay: string;
  finalVersion: number;
  finalizedAt: number;
  body: unknown;
  references: unknown;
  facts: DailyNoteFact[];
};
export type PeriodReportSources =
  | { status: 'ready'; sourceKey: string; days: PeriodReportDay[] }
  | { status: 'empty' | 'blocked'; sourceKey: null; days: [] };
export type PeriodReport = {
  ownerId: string;
  cadence: PeriodCadence;
  startDay: string;
  endDayExclusive: string;
  sourceKey: string;
  generatedAt: number;
  body: unknown;
  references: unknown;
  stale: boolean;
};
export type PeriodReportStore = {
  readSources(ownerId: string, range: PeriodRange): Promise<PeriodReportSources>;
  /** Commits only if the captured day/version set is still the exact clean current set. */
  write(input: {
    ownerId: string;
    range: PeriodRange;
    sourceKey: string;
    generatedAt: number;
    body: unknown;
    references: unknown;
  }): Promise<boolean>;
  readLatest(ownerId: string, range: PeriodRange): Promise<PeriodReport | null>;
};

const validRange = (range: PeriodRange) => {
  if (!range || (range.cadence !== 'week' && range.cadence !== 'month')) return false;
  if (!isCalendarDay(range.startDay) || !isCalendarDay(range.endDayExclusive)) return false;
  const start = new Date(`${range.startDay}T00:00:00.000Z`);
  if (range.cadence === 'week') {
    if (start.getUTCDay() !== 1) return false;
    start.setUTCDate(start.getUTCDate() + 7);
  } else {
    if (start.getUTCDate() !== 1) return false;
    start.setUTCMonth(start.getUTCMonth() + 1);
  }
  return start.toISOString().slice(0, 10) === range.endDayExclusive;
};

type DayRow = {
  local_day: string;
  input_version: number;
  final_version: number;
  finalized_at: number | null;
  considerations_json: string | null;
  source_snapshot_json: string | null;
  facts_json: string | null;
};
const sourceKey = (days: Pick<PeriodReportDay, 'localDay' | 'finalVersion'>[]) =>
  `facts-v1:${JSON.stringify(days.map(({ localDay, finalVersion }) => [localDay, finalVersion]))}`;
const factTypesJson = JSON.stringify(dailyFactTypes);
const json = (value: unknown) => {
  try {
    return JSON.stringify(value);
  } catch {
    return undefined;
  }
};

/** Durable immutable weekly/monthly reports. All reads and writes stay scoped to one owner and range. */
export function createPeriodReportStore(db: Pick<D1Database, 'prepare' | 'batch'>): PeriodReportStore {
  const readSources = async (ownerId: string, range: PeriodRange): Promise<PeriodReportSources> => {
    if (!ownerId || !validRange(range)) return { status: 'empty', sourceKey: null, days: [] };
    const result = await db
      .prepare(
        'SELECT d.local_day, d.input_version, d.final_version, r.finalized_at, r.considerations_json, r.source_snapshot_json, r.facts_json FROM daily_note_days d LEFT JOIN daily_note_revisions r ON r.owner_id=d.owner_id AND r.local_day=d.local_day AND r.input_version=d.final_version WHERE d.owner_id=? AND d.local_day>=? AND d.local_day<? ORDER BY d.local_day LIMIT 32',
      )
      .bind(ownerId, range.startDay, range.endDayExclusive)
      .all<DayRow>();
    const rows = result.results ?? [];
    if (rows.length > 31) return { status: 'blocked', sourceKey: null, days: [] };
    if (
      rows.some(
        (row) =>
          row.input_version !== row.final_version ||
          row.final_version < 1 ||
          row.finalized_at === null ||
          row.considerations_json === null ||
          row.source_snapshot_json === null,
      )
    )
      return { status: 'blocked', sourceKey: null, days: [] };
    if (rows.length === 0) return { status: 'empty', sourceKey: null, days: [] };
    try {
      const days = rows.map((row) => {
        const facts: unknown = JSON.parse(row.facts_json ?? '[]');
        if (!Array.isArray(facts) || !facts.every(isDailyNoteFact))
          throw new TypeError('Expected a daily fact list');
        return {
          localDay: row.local_day,
          finalVersion: row.final_version,
          finalizedAt: row.finalized_at!,
          body: JSON.parse(row.considerations_json!) as unknown,
          references: JSON.parse(row.source_snapshot_json!) as unknown,
          facts,
        };
      });
      return { status: 'ready', sourceKey: sourceKey(days), days };
    } catch {
      return { status: 'blocked', sourceKey: null, days: [] };
    }
  };

  return {
    readSources,
    async write(input) {
      const { ownerId, range, sourceKey: key, generatedAt } = input;
      if (
        !ownerId ||
        !validRange(range) ||
        !Number.isSafeInteger(generatedAt) ||
        generatedAt < 0 ||
        !key ||
        key.length > 4096
      )
        return false;
      const bodyJson = json(input.body);
      const referencesJson = json(input.references);
      if (bodyJson === undefined || referencesJson === undefined) return false;
      const observed = await readSources(ownerId, range);
      if (observed.status !== 'ready' || observed.sourceKey !== key) return false;
      const expectedJson = JSON.stringify(
        observed.days.map(({ localDay, finalVersion }) => ({ localDay, finalVersion })),
      );
      const statement = db
        .prepare(
          `INSERT INTO period_report_revisions (owner_id,cadence,start_day,end_day_exclusive,source_key,generated_at,body_json,references_json)
         SELECT ?,?,?,?,?,?,?,? WHERE
         (SELECT COUNT(*) FROM daily_note_days d WHERE d.owner_id=? AND d.local_day>=? AND d.local_day<?)=json_array_length(?) AND
         NOT EXISTS (SELECT 1 FROM json_each(?) e LEFT JOIN daily_note_days d ON d.owner_id=? AND d.local_day=json_extract(e.value,'$.localDay') WHERE d.local_day IS NULL OR d.input_version<>d.final_version OR d.final_version<1 OR d.final_version<>json_extract(e.value,'$.finalVersion') OR NOT EXISTS (SELECT 1 FROM daily_note_revisions r WHERE r.owner_id=d.owner_id AND r.local_day=d.local_day AND r.input_version=d.final_version))
         ON CONFLICT(owner_id,cadence,start_day,source_key) DO NOTHING`,
        )
        .bind(
          ownerId,
          range.cadence,
          range.startDay,
          range.endDayExclusive,
          key,
          generatedAt,
          bodyJson,
          referencesJson,
          ownerId,
          range.startDay,
          range.endDayExclusive,
          expectedJson,
          expectedJson,
          ownerId,
        );
      const writes = await db.batch([statement]);
      return Boolean(writes[0]?.meta?.changes);
    },
    async readLatest(ownerId, range) {
      if (!ownerId || !validRange(range)) return null;
      const row = await db
        .prepare(
          `WITH current_days AS (
             SELECT d.local_day,d.input_version,d.final_version,r.finalized_at,r.considerations_json,r.source_snapshot_json,r.facts_json
             FROM daily_note_days d LEFT JOIN daily_note_revisions r
               ON r.owner_id=d.owner_id AND r.local_day=d.local_day AND r.input_version=d.final_version
             WHERE d.owner_id=? AND d.local_day>=? AND d.local_day<?
           ), current_state AS (
             SELECT COUNT(*) AS day_count,
               CASE WHEN COUNT(*) BETWEEN 1 AND 31
                 AND SUM(CASE WHEN input_version=final_version AND final_version>=1
                   AND finalized_at IS NOT NULL AND json_valid(considerations_json)
                   AND json_valid(source_snapshot_json)
                   THEN CASE
                     WHEN facts_json IS NULL THEN 0
                     WHEN NOT json_valid(facts_json) THEN 1
                     WHEN json_type(facts_json)<>'array' THEN 1
                     ELSE EXISTS (
                       SELECT 1 FROM json_each(facts_json) AS fact WHERE CASE WHEN fact.type<>'object' THEN 1
                         ELSE COALESCE(json_extract(fact.value,'$.type'),'') NOT IN (SELECT value FROM json_each(?))
                           OR COALESCE(json_type(fact.value,'$.description'),'')<>'text'
                           OR COALESCE(json_type(fact.value,'$.sourceNoteId'),'')<>'text'
                           OR COALESCE(json_type(fact.value,'$.area'),'text')<>'text' END) END
                   ELSE 1 END)=0
                 THEN 'facts-v1:' || (SELECT json_group_array(json_array(local_day,final_version))
                       FROM (SELECT local_day,final_version FROM current_days ORDER BY local_day))
                 ELSE NULL END AS source_key
             FROM current_days
           )
           SELECT p.source_key,p.generated_at,p.body_json,p.references_json,
             CASE WHEN s.source_key IS NOT NULL AND p.source_key=s.source_key THEN 0 ELSE 1 END AS stale
           FROM period_report_revisions p CROSS JOIN current_state s
           WHERE p.owner_id=? AND p.cadence=? AND p.start_day=? AND p.end_day_exclusive=?
           ORDER BY CASE WHEN s.source_key IS NOT NULL AND p.source_key=s.source_key THEN 0 ELSE 1 END,
             p.rowid DESC LIMIT 1`,
        )
        .bind(
          ownerId,
          range.startDay,
          range.endDayExclusive,
          factTypesJson,
          ownerId,
          range.cadence,
          range.startDay,
          range.endDayExclusive,
        )
        .first<{
          source_key: string;
          generated_at: number;
          body_json: string;
          references_json: string;
          stale: number;
        }>();
      if (!row) return null;
      let body: unknown;
      let references: unknown;
      try {
        body = JSON.parse(row.body_json);
        references = JSON.parse(row.references_json);
      } catch {
        return null;
      }
      return {
        ownerId,
        cadence: range.cadence,
        startDay: range.startDay,
        endDayExclusive: range.endDayExclusive,
        sourceKey: row.source_key,
        generatedAt: row.generated_at,
        body,
        references,
        stale: row.stale !== 0,
      };
    },
  };
}

import { Option, Schema } from 'effect';
import { decodeRevision } from '../daily/note/revision.ts';
import { isCalendarDay } from '../calendar.ts';
import { DailyNoteFactSchema, type DailyNoteFact } from '../diary/facts.ts';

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

const json = (value: unknown) => {
  try {
    return JSON.stringify(value);
  } catch {
    return undefined;
  }
};

const decodeRows = (ownerId: string, rows: DayRow[]) =>
  new Map(
    rows.map((row) => [
      row.local_day,
      decodeRevision(
        { ...row, current_version: row.input_version, input_version: row.final_version },
        ownerId,
        row.local_day,
      ),
    ]),
  );

function decodeSources(
  ownerId: string,
  rows: DayRow[],
  revisions = decodeRows(ownerId, rows),
): PeriodReportSources {
  if (rows.length === 0) return { status: 'empty', sourceKey: null, days: [] };
  if (rows.length > 31) return { status: 'blocked', sourceKey: null, days: [] };
  const days: PeriodReportDay[] = [];
  for (const row of rows) {
    const revision = revisions.get(row.local_day);
    if (!isCalendarDay(row.local_day) || !revision || revision.stale)
      return { status: 'blocked', sourceKey: null, days: [] };
    days.push({
      localDay: row.local_day,
      finalVersion: revision.version,
      finalizedAt: revision.finalizedAt,
      body: revision.considerations,
      references: revision.sourceSnapshot,
      facts: [...revision.facts],
    });
  }
  return { status: 'ready', sourceKey: sourceKey(days), days };
}

const reportDay = Schema.String.check(Schema.makeFilter(isCalendarDay));
const reportVersion = Schema.Int.check(Schema.isGreaterThan(0));
const decodeReportEvidence = Schema.decodeUnknownOption(
  Schema.Struct({
    facts: Schema.Array(Schema.Struct({ ...DailyNoteFactSchema.fields, day: reportDay })),
    references: Schema.Array(
      Schema.Struct({ day: reportDay, version: reportVersion, sources: Schema.Array(Schema.String) }),
    ),
    versions: Schema.fromJsonString(
      Schema.Array(Schema.Tuple([reportDay, reportVersion])).check(Schema.isMaxLength(31)),
    ),
  }),
);

/** Older reports may contain facts accepted before source validation was shared. */
async function hasGroundedReportFacts(
  body: unknown,
  references: unknown,
  key: string,
  rows: DayRow[],
  revisions: ReturnType<typeof decodeRows>,
  context: { db: Pick<D1Database, 'prepare'>; ownerId: string; range: PeriodRange },
): Promise<boolean> {
  if (!body || typeof body !== 'object' || !('facts' in body)) return true;
  if (!key.startsWith('facts-v1:')) return false;
  const parsed = decodeReportEvidence({
    facts: body.facts,
    references,
    versions: key.slice('facts-v1:'.length),
  });
  if (Option.isNone(parsed)) return false;
  const evidence = parsed.value;
  const versions = new Map(evidence.versions);
  if (versions.size !== evidence.versions.length) return false;
  const rowsByDay = new Map(rows.map((row) => [row.local_day, row]));
  const { db, ownerId, range } = context;
  const factDays = new Set(evidence.facts.map(({ day }) => day));
  const historicalVersions = [...versions].filter(
    ([day, version]) => factDays.has(day) && (rowsByDay.get(day)?.final_version ?? 0) > version,
  );
  let historical: ReturnType<typeof decodeRows> = new Map();
  if (historicalVersions.length) {
    // These revisions are immutable. Read only the exact older versions needed
    // by this report; current cache hits need no further database request.
    const result = await db
      .prepare(
        "SELECT r.local_day,r.input_version,r.input_version AS final_version,r.finalized_at,r.source_snapshot_json,r.considerations_json,r.facts_json FROM json_each(?) e JOIN daily_note_revisions r ON r.owner_id=? AND r.local_day=json_extract(e.value,'$[0]') AND r.input_version=json_extract(e.value,'$[1]') WHERE r.local_day>=? AND r.local_day<? LIMIT 31",
      )
      .bind(JSON.stringify(historicalVersions), ownerId, range.startDay, range.endDayExclusive)
      .all<DayRow>();
    historical = decodeRows(ownerId, result.results ?? []);
  }
  return evidence.facts.every((fact) =>
    evidence.references.some((entry) => {
      if (
        entry.day !== fact.day ||
        entry.version !== versions.get(fact.day) ||
        !entry.sources.includes(fact.sourceNoteId)
      )
        return false;
      const corresponding = rowsByDay.get(fact.day);
      if (!corresponding || corresponding.final_version < entry.version) return false;
      const revision =
        corresponding.final_version > entry.version
          ? historical.get(corresponding.local_day)
          : revisions.get(corresponding.local_day);
      return (
        revision != null &&
        revision.version === entry.version &&
        revision.facts.some(
          (sourceFact) =>
            sourceFact.sourceNoteId === fact.sourceNoteId &&
            sourceFact.type === fact.type &&
            sourceFact.description === fact.description &&
            sourceFact.area === fact.area,
        )
      );
    }),
  );
}

/** Durable immutable weekly/monthly reports. All reads and writes stay scoped to one owner and range. */
export function createPeriodReportStore(db: Pick<D1Database, 'prepare' | 'batch'>): PeriodReportStore {
  const sourceStatement = (ownerId: string, range: PeriodRange) =>
    db
      .prepare(
        'SELECT d.local_day, d.input_version, d.final_version, r.finalized_at, r.considerations_json, r.source_snapshot_json, r.facts_json FROM daily_note_days d LEFT JOIN daily_note_revisions r ON r.owner_id=d.owner_id AND r.local_day=d.local_day AND r.input_version=d.final_version WHERE d.owner_id=? AND d.local_day>=? AND d.local_day<? ORDER BY d.local_day LIMIT 32',
      )
      .bind(ownerId, range.startDay, range.endDayExclusive);
  const readSources = async (ownerId: string, range: PeriodRange): Promise<PeriodReportSources> => {
    if (!ownerId || !validRange(range)) return { status: 'empty', sourceKey: null, days: [] };
    const result = await sourceStatement(ownerId, range).all<DayRow>();
    const rows = result.results ?? [];
    return decodeSources(ownerId, rows);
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
      const reportStatement = db
        .prepare(
          `WITH current_days AS (
             SELECT d.local_day,d.input_version,d.final_version
             FROM daily_note_days d
             WHERE d.owner_id=? AND d.local_day>=? AND d.local_day<?
           ), current_state AS (
             SELECT CASE WHEN COUNT(*) BETWEEN 1 AND 31
               AND SUM(CASE WHEN input_version=final_version AND final_version>=1 THEN 0 ELSE 1 END)=0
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
          ownerId,
          range.cadence,
          range.startDay,
          range.endDayExclusive,
        );
      // D1 batches execute sequentially in one transaction. Keep source payloads in
      // separate rows instead of aggregating a month's note texts into one SQL value.
      const [reports, sources] = await db.batch([reportStatement, sourceStatement(ownerId, range)]);
      const row = reports?.results[0] as
        | {
            source_key: string;
            generated_at: number;
            body_json: string;
            references_json: string;
            stale: number;
          }
        | undefined;
      if (!row) return null;
      const rows = (sources?.results ?? []) as DayRow[];
      const revisions = decodeRows(ownerId, rows);
      const currentSources = decodeSources(ownerId, rows, revisions);
      let body: unknown;
      let references: unknown;
      try {
        body = JSON.parse(row.body_json);
        references = JSON.parse(row.references_json);
      } catch {
        return null;
      }
      if (
        !(await hasGroundedReportFacts(body, references, row.source_key, rows, revisions, {
          db,
          ownerId,
          range,
        }))
      )
        return null;
      return {
        ownerId,
        cadence: range.cadence,
        startDay: range.startDay,
        endDayExclusive: range.endDayExclusive,
        sourceKey: row.source_key,
        generatedAt: row.generated_at,
        body,
        references,
        // The report and its source rows were read in the same transaction.
        stale: row.stale !== 0 || currentSources.status !== 'ready',
      };
    },
  };
}

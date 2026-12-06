import { dayMs, isCalendarDay, isoDay, utcDate } from '../calendar.ts';
import { parseDailyNoteFacts, type DailyNoteFact } from './facts.ts';
import { createTaskStore, type Task } from '../task/store.ts';

const maxDays = 84;
const norm = (value: string) => value.trim().replace(/\s+/gu, ' ').toLocaleLowerCase();

type StatusDay = { localDay: string; facts: DailyNoteFact[] };
type StatusTask = Pick<Task, 'id' | 'title' | 'dueDate'> & { area: string };
export type StatusDependencies = {
  readCurrentDays(ownerId: string, startDay: string, endDayExclusive: string): Promise<StatusDay[]>;
  listOpenTasks(ownerId: string, area: string, limit: number): Promise<StatusTask[]>;
};

async function readCurrentDays(
  db: Pick<D1Database, 'prepare'>,
  ownerId: string,
  startDay: string,
  endDayExclusive: string,
): Promise<StatusDay[]> {
  const rows = await db
    .prepare(
      "SELECT d.local_day, r.source_snapshot_json, r.facts_json FROM daily_note_days d JOIN daily_note_revisions r ON r.owner_id=d.owner_id AND r.local_day=d.local_day AND r.input_version=d.final_version WHERE d.owner_id=? AND d.local_day>=? AND d.local_day<? AND d.input_version=d.final_version AND d.final_version>0 AND r.finalized_at IS NOT NULL AND r.considerations_json IS NOT NULL AND r.source_snapshot_json IS NOT NULL AND r.facts_json <> '[]' ORDER BY d.local_day DESC LIMIT 84",
    )
    .bind(ownerId, startDay, endDayExclusive)
    .all<{ local_day: string; source_snapshot_json: string; facts_json: string | null }>();
  const output: StatusDay[] = [];
  for (const row of rows.results ?? []) {
    try {
      const source = JSON.parse(row.source_snapshot_json) as unknown;
      const sourceIds = new Set(
        Array.isArray(source)
          ? source.flatMap((item) =>
              item && typeof item === 'object' && 'messageId' in item && typeof item.messageId === 'string'
                ? [item.messageId]
                : [],
            )
          : [],
      );
      const facts = parseDailyNoteFacts(JSON.parse(row.facts_json ?? '[]'), sourceIds);
      output.push({ localDay: row.local_day, facts });
    } catch {
      /* malformed revision is not evidence */
    }
  }
  return output;
}

const defaultDependencies = (db: Pick<D1Database, 'prepare'>): StatusDependencies => ({
  readCurrentDays: (ownerId, start, end) => readCurrentDays(db, ownerId, start, end),
  async listOpenTasks(ownerId, area, limit) {
    const tasks = await createTaskStore(db).list(ownerId, { status: 'open', area, limit });
    return tasks.flatMap((task) => (task.area ? [{ ...task, area: task.area }] : []));
  },
});

export async function showStatus(input: {
  db: Pick<D1Database, 'prepare'>;
  ownerId: string;
  area: string;
  localDay: string;
  dependencies?: StatusDependencies;
}): Promise<string> {
  const ownerId = input.ownerId.trim();
  const area = input.area.trim().replace(/\s+/gu, ' ');
  if (!ownerId || ownerId.length > 200 || !area || area.length > 80 || !isCalendarDay(input.localDay))
    return 'Usa /status <area> con un’area valida.';

  const end = utcDate(input.localDay).getTime() + dayMs;
  const endDay = isoDay(new Date(end));
  const startDay = isoDay(new Date(end - maxDays * dayMs));
  const deps = input.dependencies ?? defaultDependencies(input.db);
  const [days, tasks] = await Promise.all([
    deps.readCurrentDays(ownerId, startDay, endDay),
    deps.listOpenTasks(ownerId, area, 20),
  ]);
  const areaKey = norm(area);
  const recentFrom = isoDay(new Date(end - 28 * dayMs));
  const earlierFrom = isoDay(new Date(end - 56 * dayMs));
  const progressDays = new Set<string>();
  let evidence: (DailyNoteFact & { day: string }) | undefined;
  let recentCount = 0;
  let earlierCount = 0;
  for (const { localDay: day, facts } of days) {
    for (const fact of facts) {
      if (!fact.area || norm(fact.area) !== areaKey) continue;
      if ((fact.type === 'progress' || fact.type === 'activity') && (!evidence || day > evidence.day))
        evidence = { ...fact, day };
      if (fact.type !== 'progress' || day < earlierFrom) continue;
      if (day >= recentFrom) recentCount++;
      else earlierCount++;
      if (day < endDay) progressDays.add(day);
    }
  }
  const trend =
    progressDays.size < 2
      ? 'Tendenza: dati insufficienti; servono fatti in almeno 2 giornate.'
      : `Tendenza recente: ${recentCount > earlierCount ? 'più' : recentCount < earlierCount ? 'meno' : 'pari'} evidenze di progresso nelle ultime 4 settimane (${recentCount}) rispetto alle 4 precedenti (${earlierCount}).`;
  const suggestion = evidence
    ? `Prossimo suggerimento: riprendi il filo da «${evidence.description}» e scegli un passo concreto.`
    : 'Prossimo suggerimento: registra un piccolo passo osservabile per quest’area.';
  return [
    `Stato · ${area} · ${startDay}–${input.localDay}`,
    evidence
      ? `Ultima evidenza di progresso: ${evidence.day} · ${evidence.description} (fonte appunto ${evidence.sourceNoteId}).`
      : 'Ultima evidenza di progresso: nessuna nei dati disponibili.',
    `Impegni aperti registrati: ${tasks.map((task) => `${task.title}${task.dueDate ? ` (scadenza ${task.dueDate})` : ''}`).join('; ') || 'nessuno.'}`,
    suggestion,
    trend,
  ].join('\n');
}

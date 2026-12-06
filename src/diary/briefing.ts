import { dayMs, isLocalMinute, isoDay, localDateTime, utcDate } from '../calendar.ts';
import type { DailyNoteFact } from './facts.ts';
import { createTaskStore, type Task } from '../task/store.ts';

export type DiaryBriefingSlot = 'morning' | 'evening';
export type EveningRecap = {
  text: string;
  facts: readonly DailyNoteFact[];
  version: number | null;
};
export type DiaryBriefingInput = {
  db: Pick<D1Database, 'prepare'>;
  ownerId: string;
  now: Date;
  timeZone: string;
  slots?: Partial<Record<DiaryBriefingSlot, string>>;
  send(text: string): Promise<unknown>;
  eveningRecap(localDay: string): Promise<EveningRecap | null>;
};

const recoveryWindowMinutes = 15;

function slotIsDue(value: string | undefined, minute: string): boolean {
  if (!isLocalMinute(value)) return false;
  const toMinutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
  const elapsed = toMinutes(minute) - toMinutes(value);
  return elapsed >= 0 && elapsed < recoveryWindowMinutes;
}

function escapeSource(value: string): string {
  return value
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
}

function factKind(type: DailyNoteFact['type']): string {
  return type === 'commitment' ? 'Impegno riportato nella nota' : 'Fatto dalla nota';
}

function showTasks(tasks: Task[], heading: string): string {
  return (
    heading +
    '\n' +
    (tasks
      .map(
        ({ id, title, dueDate }) =>
          '• ' + escapeSource(title) + (dueDate ? ' — scadenza ' + dueDate : '') + ' [attività ' + id + ']',
      )
      .join('\n') || 'Nessuna attività registrata.')
  );
}

async function buildMorning(
  db: DiaryBriefingInput['db'],
  ownerId: string,
  localDay: string,
): Promise<string> {
  const tasks = await createTaskStore(db).list(ownerId, {
    status: 'open',
    due: { day: localDay, includeEarlierOrUndated: true },
    limit: 8,
  });
  return [
    'Buongiorno — ' + localDay + '.',
    showTasks(tasks, 'Attività aperte e scadenze registrate'),
    tasks[0]
      ? 'Suggerimento: inizia da «' + escapeSource(tasks[0].title) + '».'
      : 'Suggerimento: indica una priorità per oggi.',
  ].join('\n\n');
}

async function buildEvening(
  db: DiaryBriefingInput['db'],
  ownerId: string,
  localDay: string,
  recap: EveningRecap,
): Promise<string> {
  const tomorrow = isoDay(new Date(utcDate(localDay).getTime() + dayMs));
  const tasks = await createTaskStore(db).list(ownerId, {
    status: 'open',
    due: { day: tomorrow },
    limit: 5,
  });
  const sourced = recap.facts
    .slice(0, 5)
    .map(
      (fact) =>
        '• ' +
        factKind(fact.type) +
        ': ' +
        escapeSource(fact.description) +
        ' [nota ' +
        fact.sourceNoteId +
        ']',
    );
  const recapText = recap.text.trim()
    ? (sourced.length ? 'Recap: ' : 'Sintesi senza fatti classificati: ') + escapeSource(recap.text)
    : '';
  return [
    'Buona sera — ' + localDay + '.',
    recapText,
    sourced.length ? 'Dalle note:\n' + sourced.join('\n') : 'Nessun appunto classificato disponibile.',
    showTasks(tasks, 'Attività già previste per domani'),
    tasks[0]
      ? 'Suggerimento: prepara il primo passo per «' + escapeSource(tasks[0].title) + '».'
      : 'Suggerimento: annota un prossimo passo per domani.',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** Send at most once per owner, local calendar day, and configured slot. */
export async function dispatchDiaryBriefing(input: DiaryBriefingInput): Promise<void> {
  const { db, ownerId, now, timeZone, slots, send, eveningRecap } = input;
  if (!ownerId.trim() || Number.isNaN(now.getTime()))
    throw new RangeError('ownerId and valid now are required');
  let local: ReturnType<typeof localDateTime>;
  try {
    local = localDateTime(now, timeZone);
  } catch {
    throw new RangeError('timeZone must be valid');
  }
  const { day: localDay, minute } = local;
  for (const slot of ['morning', 'evening'] as const) {
    if (!slotIsDue(slots?.[slot], minute)) continue;
    const key = [ownerId, localDay, slot] as const;
    if (
      await db
        .prepare('SELECT 1 FROM diary_briefing_claims WHERE owner_id=? AND local_day=? AND slot=?')
        .bind(...key)
        .first()
    )
      continue;

    const recap = slot === 'evening' ? await eveningRecap(localDay) : null;
    if (slot === 'evening' && !recap) continue;
    const text = recap
      ? await buildEvening(db, ownerId, localDay, recap)
      : await buildMorning(db, ownerId, localDay);
    const claimSql =
      slot === 'evening'
        ? recap?.version === null
          ? "INSERT INTO diary_briefing_claims(owner_id, local_day, slot, claimed_at, outcome) SELECT ?, ?, ?, ?, 'sending' WHERE NOT EXISTS (SELECT 1 FROM daily_note_days WHERE owner_id=? AND local_day=?) ON CONFLICT(owner_id, local_day, slot) DO NOTHING"
          : "INSERT INTO diary_briefing_claims(owner_id, local_day, slot, claimed_at, outcome) SELECT ?, ?, ?, ?, 'sending' WHERE EXISTS (SELECT 1 FROM daily_note_days WHERE owner_id=? AND local_day=? AND input_version=?) ON CONFLICT(owner_id, local_day, slot) DO NOTHING"
        : "INSERT INTO diary_briefing_claims(owner_id, local_day, slot, claimed_at, outcome) VALUES(?,?,?,?, 'sending') ON CONFLICT(owner_id, local_day, slot) DO NOTHING";
    const claim = await db
      .prepare(claimSql)
      .bind(
        ...key,
        now.toISOString(),
        ...(slot === 'evening'
          ? recap?.version === null
            ? [ownerId, localDay]
            : [ownerId, localDay, recap?.version]
          : []),
      )
      .run();
    if (!(claim.meta?.changes ?? 0)) continue;
    let outcome = 'sent';
    try {
      await send(text);
    } catch {
      // The remote side may have accepted the send before failing locally.
      outcome = 'unknown';
    }
    await db
      .prepare(
        "UPDATE diary_briefing_claims SET outcome=?, recorded_at=CURRENT_TIMESTAMP WHERE owner_id=? AND local_day=? AND slot=? AND outcome='sending'",
      )
      .bind(outcome, ...key)
      .run();
  }
}

import { localDay as diaryDayAt } from '../calendar.ts';
import { finalizeClosedDays, prepareEveningRecap } from '../daily/finalization.ts';
import { createDailyNoteStore } from '../daily/note/store.ts';
import { dispatchDiaryBriefing } from '../diary/briefing.ts';
import { periodRangeForDay, refreshPeriodReport } from '../period-report/command.ts';
import { createPeriodReportStore } from '../period-report/store.ts';
import { defaultDiaryTimeZone } from '../runtime/env.ts';
import type { Env } from '../runtime/env.ts';
import { createTelegramSummarizer } from './ai.ts';
import { telegramAdapter } from './adapter.ts';

export async function finalizeTelegramDiary(
  env: Env,
  ownerId: string,
  tick: Date,
  ctx?: ExecutionContext,
): Promise<void> {
  const provider = await createTelegramSummarizer(env, ctx);
  const today = diaryDayAt(tick.getTime(), env.BUDDY_DIARY_TIME_ZONE || defaultDiaryTimeZone);
  const closed = await finalizeClosedDays({
    store: createDailyNoteStore(env.DB),
    ownerId,
    beforeLocalDay: today,
    now: Date.now,
    limit: 1,
    sourceLimit: 500,
    leaseMs: 60_000,
    provider,
  });
  const finalized = closed.find((outcome) => outcome.status === 'finalized');
  if (!finalized) return;
  const store = createPeriodReportStore(env.DB);
  for (const cadence of ['week', 'month'] as const) {
    const range = periodRangeForDay(cadence, finalized.localDay);
    if (range.endDayExclusive <= today) await refreshPeriodReport({ store, ownerId, range, today });
  }
}

export async function sendDiaryBriefings(
  env: Env,
  ownerId: string,
  tick: Date,
  ctx?: ExecutionContext,
): Promise<void> {
  if (!env.BUDDY_BRIEFING_MORNING && !env.BUDDY_BRIEFING_EVENING) return;
  await dispatchDiaryBriefing({
    db: env.DB,
    ownerId,
    now: tick,
    timeZone: env.BUDDY_DIARY_TIME_ZONE || defaultDiaryTimeZone,
    slots: { morning: env.BUDDY_BRIEFING_MORNING, evening: env.BUDDY_BRIEFING_EVENING },
    async send(reply) {
      const adapter = telegramAdapter(env);
      await adapter.postMessage(await adapter.openDM(ownerId), reply);
    },
    async eveningRecap(localDay) {
      const version = await env.DB.prepare(
        'SELECT input_version FROM daily_note_days WHERE owner_id=? AND local_day=?',
      )
        .bind(ownerId, localDay)
        .first<number>('input_version');
      if (version === null) return { text: '', facts: [], version };
      const recap = await prepareEveningRecap({
        store: createDailyNoteStore(env.DB),
        ownerId,
        localDay,
        version,
        now: Date.now,
        provider: await createTelegramSummarizer(env, ctx),
        leaseMs: 60_000,
        sourceLimit: 500,
      });
      return recap && { ...recap, version };
    },
  });
}

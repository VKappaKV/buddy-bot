import { localDay } from '../calendar.ts';
import { checkReminderEligibility, type ReminderOccurrence } from './policy.ts';
import type { ReminderStore } from './store.ts';

type DispatchInput = {
  store: ReminderStore;
  ownerId: string;
  now: Date;
  send(occurrence: ReminderOccurrence): Promise<unknown>;
};

/** Dispatch only occurrences due in the current minute. A durable claim happens immediately before send. */
export async function dispatchReminders({ store, ownerId, now, send }: DispatchInput): Promise<void> {
  if (Number.isNaN(now.getTime())) throw new RangeError('now must be a valid Date');
  const stored = await store.read(ownerId);
  if (!stored || stored.settings.paused) return;
  const { settings } = stored;
  const candidates: Array<{ occurrence: ReminderOccurrence; generation: number }> = [];
  const minute = Math.floor(now.getTime() / 60_000) * 60_000;

  for (const deferred of settings.deferreds ?? (settings.deferred ? [settings.deferred] : [])) {
    // A postponed reminder is eligible for exactly its rounded-up UTC cron minute.
    if (Date.parse(deferred.dueAt) !== minute) continue;
    const override = settings.todayOverride;
    if (override?.slots.length === 0 && override.localDate === localDay(minute, settings.policy.timeZone))
      continue;
    candidates.push({ occurrence: deferred.occurrence, generation: deferred.generation });
  }

  // Evaluate the recurring schedule independently so a due snooze never hides a same-minute slot.
  const recurring = checkReminderEligibility({
    now,
    policy: settings.policy,
    todayOverride: settings.todayOverride,
  });
  if (recurring.eligible) candidates.push({ occurrence: recurring.occurrence, generation: 1 });

  for (const candidate of candidates) {
    const claimed = await store.claim(
      ownerId,
      stored.version,
      candidate.occurrence,
      candidate.generation,
      now.toISOString(),
    );
    if (!claimed) continue;
    try {
      await send(candidate.occurrence);
      await store.record(ownerId, candidate.occurrence.id, candidate.generation, 'sent');
    } catch {
      // The remote side may have accepted the send before failing locally. Persist that ambiguity and never retry it.
      await store.record(ownerId, candidate.occurrence.id, candidate.generation, 'unknown');
    }
  }
}

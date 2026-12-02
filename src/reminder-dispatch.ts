import { checkReminderEligibility, type ReminderOccurrence } from './reminders.ts';
import type { ReminderStore } from './reminder-store.ts';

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

  for (const deferred of settings.deferreds ?? (settings.deferred ? [settings.deferred] : [])) {
    const dueAt = Date.parse(deferred.dueAt);
    if (!Number.isFinite(dueAt)) continue;
    // A postponed reminder is eligible for exactly its rounded-up UTC cron minute.
    const minute = Math.floor(now.getTime() / 60_000) * 60_000;
    const dateParts = new Intl.DateTimeFormat('en', {
      timeZone: settings.policy.timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date(dueAt));
    const part = (type: Intl.DateTimeFormatPartTypes) =>
      dateParts.find((item) => item.type === type)?.value ?? '';
    const dueDate = `${part('year')}-${part('month')}-${part('day')}`;
    const removedToday =
      settings.todayOverride?.localDate === dueDate && settings.todayOverride.slots.length === 0;
    if (minute === dueAt && !removedToday) {
      candidates.push({ occurrence: deferred.occurrence, generation: deferred.generation });
    }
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

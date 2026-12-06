import { Schema } from 'effect';
import { isLocalMinute, isTimeZone, localDateTime, utcDate } from '../calendar.ts';

const owner = Schema.String.check(Schema.makeFilter((value) => value.trim().length > 0));
export const reminderLocalDate = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u));
const slot = Schema.String.check(Schema.makeFilter(isLocalMinute));
export const reminderSlots = Schema.Array(slot).check(
  Schema.makeFilter((slots) => new Set(slots).size === slots.length),
);
export const reminderPolicy = Schema.Struct({
  owner,
  timeZone: Schema.String.check(Schema.makeFilter(isTimeZone)),
  weekdays: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 6 }))).check(
    Schema.makeFilter((days) => new Set(days).size === days.length),
  ),
  slots: reminderSlots,
});
export type ReminderPolicy = typeof reminderPolicy.Type;

export const reminderOccurrence = Schema.Struct({
  id: Schema.NonEmptyString,
  owner,
  localDate: reminderLocalDate,
  slot,
  instant: Schema.String.check(Schema.makeFilter((value) => Number.isFinite(Date.parse(value)))),
}).check(Schema.makeFilter((item) => item.id === `${item.owner}:${item.localDate}:${item.slot}`));
export type ReminderOccurrence = typeof reminderOccurrence.Type;

export type EligibilityInput = {
  now: Date;
  policy: ReminderPolicy;
  paused?: boolean;
  /** Replaces the recurring schedule for this owner's local date. */
  todayOverride?: { localDate: string; slots: readonly string[] };
  /** One postponed occurrence, retained by the caller until it is claimed/completed. */
  deferredOccurrence?: { occurrence: ReminderOccurrence; dueAt: Date };
  /** Occurrence IDs already claimed/sent by the caller's durable state. */
  completedOccurrenceIds?: ReadonlySet<string>;
};

export type EligibilityResult =
  | { eligible: true; occurrence: ReminderOccurrence }
  | {
      eligible: false;
      reason: 'paused' | 'snoozed' | 'not-scheduled' | 'already-completed';
      occurrenceId?: string;
    };

function validate(input: EligibilityInput): void {
  const { policy, now, todayOverride, deferredOccurrence } = input;
  if (!policy.owner.trim()) throw new RangeError('owner must not be empty');
  if (Number.isNaN(now.getTime())) throw new RangeError('now must be a valid Date');
  if (deferredOccurrence) {
    const { occurrence, dueAt } = deferredOccurrence;
    if (Number.isNaN(dueAt.getTime())) throw new RangeError('deferred dueAt must be a valid Date');
    if (
      occurrence.id !== `${occurrence.owner}:${occurrence.localDate}:${occurrence.slot}` ||
      !occurrence.owner.trim() ||
      !/^\d{4}-\d{2}-\d{2}$/.test(occurrence.localDate) ||
      !isLocalMinute(occurrence.slot) ||
      Number.isNaN(Date.parse(occurrence.instant))
    ) {
      throw new RangeError('deferred occurrence must have a valid stable identity');
    }
  }
  if (!isTimeZone(policy.timeZone)) {
    throw new RangeError(`Invalid time zone: ${policy.timeZone}`);
  }
  if (
    policy.weekdays.some((day) => !Number.isInteger(day) || day < 0 || day > 6) ||
    new Set(policy.weekdays).size !== policy.weekdays.length
  ) {
    throw new RangeError('weekdays must contain unique integers from 0 to 6');
  }
  validateSlots(policy.slots);
  if (todayOverride) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(todayOverride.localDate)) {
      throw new RangeError('todayOverride.localDate must be YYYY-MM-DD');
    }
    validateSlots(todayOverride.slots);
  }
}

function validateSlots(slots: readonly string[]): void {
  if (slots.some((slot) => !isLocalMinute(slot)) || new Set(slots).size !== slots.length) {
    throw new RangeError('slots must contain unique 24-hour HH:mm values');
  }
}

/** Pure check for a slot occurring in the local minute containing `now`. */
export function checkReminderEligibility(input: EligibilityInput): EligibilityResult {
  validate(input);
  const { now, policy } = input;
  if (input.paused) return { eligible: false, reason: 'paused' };

  const deferred = input.deferredOccurrence;
  const nowMinute = Math.floor(now.getTime() / 60_000) * 60_000;
  const dueMinute = deferred ? Math.floor(deferred.dueAt.getTime() / 60_000) * 60_000 : -1;
  const completedDeferredId =
    deferred && nowMinute === dueMinute && input.completedOccurrenceIds?.has(deferred.occurrence.id)
      ? deferred.occurrence.id
      : undefined;
  if (deferred && nowMinute === dueMinute) {
    if (completedDeferredId === undefined) {
      return { eligible: true, occurrence: deferred.occurrence };
    }
  }

  const { day, minute: slot } = localDateTime(now, policy.timeZone);
  const todayOverride = input.todayOverride;
  const scheduled =
    todayOverride?.localDate === day
      ? todayOverride.slots
      : policy.weekdays.includes(utcDate(day).getUTCDay())
        ? policy.slots
        : [];
  if (!scheduled.includes(slot)) {
    return completedDeferredId !== undefined
      ? {
          eligible: false,
          reason: 'already-completed',
          occurrenceId: completedDeferredId,
        }
      : { eligible: false, reason: 'not-scheduled' };
  }

  const id = `${policy.owner}:${day}:${slot}`;
  if (input.deferredOccurrence?.occurrence.id === id && nowMinute < dueMinute) {
    return { eligible: false, reason: 'not-scheduled', occurrenceId: id };
  }
  if (input.completedOccurrenceIds?.has(id)) {
    return { eligible: false, reason: 'already-completed', occurrenceId: id };
  }
  return {
    eligible: true,
    occurrence: {
      id,
      owner: policy.owner,
      localDate: day,
      slot,
      instant: now.toISOString(),
    },
  };
}

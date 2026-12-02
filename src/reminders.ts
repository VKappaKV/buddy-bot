export type ReminderPolicy = {
  owner: string;
  timeZone: string;
  weekdays: readonly number[];
  slots: readonly string[];
};

export type ReminderOccurrence = {
  id: string;
  owner: string;
  localDate: string;
  slot: string;
  instant: string;
};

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

const SLOT = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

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
      !SLOT.test(occurrence.slot) ||
      Number.isNaN(Date.parse(occurrence.instant))
    ) {
      throw new RangeError('deferred occurrence must have a valid stable identity');
    }
  }
  try {
    new Intl.DateTimeFormat('en', { timeZone: policy.timeZone }).format(now);
  } catch {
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
  if (slots.some((slot) => !SLOT.test(slot)) || new Set(slots).size !== slots.length) {
    throw new RangeError('slots must contain unique 24-hour HH:mm values');
  }
}

function localParts(instant: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant);
  const value = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? '';
  const date = `${value('year')}-${value('month')}-${value('day')}`;
  const hour = value('hour');
  const minute = value('minute');
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
  return { date, slot: `${hour}:${minute}`, weekday };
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

  const local = localParts(now, policy.timeZone);
  const todayOverride = input.todayOverride;
  const scheduled =
    todayOverride?.localDate === local.date
      ? todayOverride.slots
      : policy.weekdays.includes(local.weekday)
        ? policy.slots
        : [];
  if (!scheduled.includes(local.slot)) {
    return completedDeferredId !== undefined
      ? {
          eligible: false,
          reason: 'already-completed',
          occurrenceId: completedDeferredId,
        }
      : { eligible: false, reason: 'not-scheduled' };
  }

  const id = `${policy.owner}:${local.date}:${local.slot}`;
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
      localDate: local.date,
      slot: local.slot,
      instant: now.toISOString(),
    },
  };
}

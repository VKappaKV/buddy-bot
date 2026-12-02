import { expect, it } from '@effect/vitest';
import { checkReminderEligibility, type ReminderPolicy } from '../src/reminders.ts';

const policy: ReminderPolicy = {
  owner: 'owner-1',
  timeZone: 'Europe/Rome',
  weekdays: [1, 2, 3, 4, 5],
  slots: ['09:00', '18:30'],
};

it('excludes pause, non-scheduled weekdays, and slots already completed', () => {
  const now = new Date('2026-11-30T08:00:00Z'); // Monday, 09:00 in Rome
  expect(checkReminderEligibility({ now, policy, paused: true })).toEqual({
    eligible: false,
    reason: 'paused',
  });
  expect(checkReminderEligibility({ now: new Date('2026-11-29T08:00:00Z'), policy })).toEqual({
    eligible: false,
    reason: 'not-scheduled',
  });
  expect(
    checkReminderEligibility({
      now,
      policy,
      completedOccurrenceIds: new Set(['owner-1:2026-11-30:09:00']),
    }),
  ).toEqual({
    eligible: false,
    reason: 'already-completed',
    occurrenceId: 'owner-1:2026-11-30:09:00',
  });
});

it('lets a today-only override replace the recurring weekday schedule', () => {
  const now = new Date('2026-11-29T07:15:00Z'); // Sunday, 08:15 in Rome
  expect(
    checkReminderEligibility({
      now,
      policy,
      todayOverride: { localDate: '2026-11-29', slots: ['08:15'] },
    }),
  ).toMatchObject({
    eligible: true,
    occurrence: { id: 'owner-1:2026-11-29:08:15', localDate: '2026-11-29' },
  });
  expect(
    checkReminderEligibility({
      now,
      policy,
      todayOverride: { localDate: '2026-11-28', slots: ['08:15'] },
    }),
  ).toEqual({ eligible: false, reason: 'not-scheduled' });
});

it('skips nonexistent spring-forward slots and deduplicates the repeated fall-back slot', () => {
  const dstPolicy: ReminderPolicy = {
    owner: 'owner-1',
    timeZone: 'Europe/Rome',
    weekdays: [0],
    slots: ['02:30'],
  };
  expect(checkReminderEligibility({ now: new Date('2026-03-29T01:30:00Z'), policy: dstPolicy })).toEqual({
    eligible: false,
    reason: 'not-scheduled',
  });

  const first = checkReminderEligibility({
    now: new Date('2026-10-25T00:30:00Z'),
    policy: dstPolicy,
  });
  expect(first).toMatchObject({ eligible: true, occurrence: { id: 'owner-1:2026-10-25:02:30' } });
  expect(
    checkReminderEligibility({
      now: new Date('2026-10-25T01:30:00Z'),
      policy: dstPolicy,
      completedOccurrenceIds: new Set(['owner-1:2026-10-25:02:30']),
    }),
  ).toEqual({
    eligible: false,
    reason: 'already-completed',
    occurrenceId: 'owner-1:2026-10-25:02:30',
  });
});

it('does not catch up an overdue recurring slot after restart', () => {
  const later = new Date('2026-11-30T17:31:00Z'); // 18:31 in Rome
  expect(checkReminderEligibility({ now: later, policy })).toEqual({
    eligible: false,
    reason: 'not-scheduled',
  });
});

it('delivers a deferred occurrence only in its exact due minute with its original identity', () => {
  const original = {
    id: 'owner-1:2026-11-30:09:00',
    owner: 'owner-1',
    localDate: '2026-11-30',
    slot: '09:00',
    instant: '2026-11-30T08:00:00.000Z',
  };
  const deferredOccurrence = { occurrence: original, dueAt: new Date('2026-11-30T08:20:00Z') };
  expect(
    checkReminderEligibility({
      now: new Date('2026-11-30T08:00:00Z'),
      policy,
      deferredOccurrence,
    }),
  ).toEqual({ eligible: false, reason: 'not-scheduled', occurrenceId: original.id });
  const result = checkReminderEligibility({
    now: new Date('2026-11-30T08:20:00Z'),
    policy,
    deferredOccurrence,
  });
  expect(result).toEqual({ eligible: true, occurrence: original });
  expect(
    checkReminderEligibility({
      now: new Date('2026-11-30T08:20:00Z'),
      policy,
      paused: true,
      deferredOccurrence,
    }),
  ).toEqual({ eligible: false, reason: 'paused' });
  expect(
    checkReminderEligibility({
      now: new Date('2026-11-30T17:30:00Z'),
      policy,
      deferredOccurrence,
      completedOccurrenceIds: new Set([original.id]),
    }),
  ).toMatchObject({ eligible: true, occurrence: { id: 'owner-1:2026-11-30:18:30' } });
  expect(
    checkReminderEligibility({
      now: new Date('2026-11-30T08:20:00Z'),
      policy,
      deferredOccurrence,
      completedOccurrenceIds: new Set([original.id]),
    }),
  ).toEqual({ eligible: false, reason: 'already-completed', occurrenceId: original.id });
  expect(
    checkReminderEligibility({
      now: new Date('2026-11-30T08:20:00Z'),
      policy: { ...policy, slots: [...policy.slots, '09:20'] },
      deferredOccurrence,
      completedOccurrenceIds: new Set([original.id]),
    }),
  ).toMatchObject({
    eligible: true,
    occurrence: { id: 'owner-1:2026-11-30:09:20' },
  });
  expect(
    checkReminderEligibility({
      now: new Date('2026-11-30T17:00:00Z'),
      policy,
      deferredOccurrence,
    }),
  ).toEqual({ eligible: false, reason: 'not-scheduled' });
});

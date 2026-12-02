#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { buildPilotDecisionReport } from './pilot-decision.mjs';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const FRICTION = new Set(['none', 'low', 'high']);

function invalid(message) {
  throw new TypeError(`Invalid pilot ledger: ${message}`);
}

function isCalendarDay(value) {
  if (typeof value !== 'string' || !DAY.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function assertCount(value, field, entry) {
  if (!Number.isSafeInteger(value) || value < 0)
    invalid(`${field} in ${entry} must be a non-negative integer`);
}

function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Score a local pilot ledger. The returned object contains aggregates only. */
export function scorePilot(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('expected an object');
  if (typeof input.timeZone !== 'string' || !input.timeZone.trim()) invalid('timeZone is required');
  try {
    new Intl.DateTimeFormat('en', { timeZone: input.timeZone });
  } catch {
    invalid('timeZone must be a valid IANA time zone');
  }
  if (!Array.isArray(input.days)) invalid('days must be an array');

  let declaredStart;
  let declaredEnd;
  if (input.window !== undefined) {
    if (!input.window || typeof input.window !== 'object' || Array.isArray(input.window))
      invalid('window must be an object');
    ({ startDay: declaredStart, endDay: declaredEnd } = input.window);
    if (!isCalendarDay(declaredStart) || !isCalendarDay(declaredEnd))
      invalid('window startDay and endDay must be real YYYY-MM-DD calendar dates');
    if (declaredStart > declaredEnd) invalid('window startDay must not be after endDay');
  }

  const seen = new Set();
  const dates = [];
  for (const [index, row] of input.days.entries()) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) invalid('each day must be an object');
    if (!isCalendarDay(row.day)) invalid('day must be a real YYYY-MM-DD calendar date');
    if (seen.has(row.day)) invalid('each calendar day may appear only once');
    const entry = `entry ${index + 1}`;
    seen.add(row.day);
    dates.push(row.day);
    if (row.status !== 'active' && row.status !== 'absent') invalid(`invalid status in ${entry}`);
    if (row.status === 'absent' && (typeof row.reason !== 'string' || !row.reason.trim()))
      invalid(`absent day in ${entry} requires a reason`);
    if (
      row.status === 'absent' &&
      (row.reportUseful !== null ||
        row.minutes !== null ||
        row.factsChecked !== 0 ||
        row.factsSupported !== 0 ||
        row.criticalFalseCompletions !== 0 ||
        row.friction !== undefined)
    )
      invalid(`absent day in ${entry} cannot carry usage evidence`);
    if (row.status === 'active' && row.reason !== undefined)
      invalid(`active day in ${entry} cannot have an absence reason`);
    if (row.reportUseful !== null && typeof row.reportUseful !== 'boolean')
      invalid(`reportUseful in ${entry} must be boolean or null`);
    if (
      row.minutes !== null &&
      (typeof row.minutes !== 'number' || !Number.isFinite(row.minutes) || row.minutes < 0)
    )
      invalid(`minutes in ${entry} must be non-negative or null`);
    assertCount(row.factsChecked, 'factsChecked', entry);
    assertCount(row.factsSupported, 'factsSupported', entry);
    if (row.factsSupported > row.factsChecked) invalid(`factsSupported exceeds factsChecked in ${entry}`);
    if (row.criticalFalseCompletions !== null)
      assertCount(row.criticalFalseCompletions, 'criticalFalseCompletions', entry);
    if (row.friction !== undefined && !FRICTION.has(row.friction)) invalid(`invalid friction in ${entry}`);
    if (declaredStart && (row.day < declaredStart || row.day > declaredEnd))
      invalid(`day in ${entry} is outside the declared window`);
  }

  const active = input.days.filter((row) => row.status === 'active');
  const absentDays = input.days.length - active.length;
  const reportObservedDays = active.filter((row) => row.reportUseful !== null).length;
  const timeObservedDays = active.filter((row) => row.minutes !== null).length;
  const criticalObservedDays = active.filter((row) => row.criticalFalseCompletions !== null).length;
  const measuredActive = active.filter((row) => row.reportUseful !== null && row.minutes !== null);
  const minutes = active.filter((row) => row.minutes !== null).map((row) => row.minutes);
  const usefulDays = active.filter((row) => row.reportUseful === true).length;
  const factsChecked = active.reduce((sum, row) => sum + row.factsChecked, 0);
  const factsSupported = active.reduce((sum, row) => sum + row.factsSupported, 0);
  const criticalFalseCompletions = active.reduce((sum, row) => sum + (row.criticalFalseCompletions ?? 0), 0);
  if (
    !Number.isSafeInteger(factsChecked) ||
    !Number.isSafeInteger(factsSupported) ||
    !Number.isSafeInteger(criticalFalseCompletions)
  )
    invalid('aggregate counts exceed the safe integer range');
  const factSupportRate = factsChecked === 0 ? null : factsSupported / factsChecked;
  const dateBounds = declaredStart ? [declaredStart, declaredEnd] : dates.sort();
  let missingCalendarDays = 0;
  if (dateBounds.length > 1) {
    const first = Date.parse(`${dateBounds[0]}T00:00:00Z`);
    const last = Date.parse(`${dateBounds[dateBounds.length - 1]}T00:00:00Z`);
    missingCalendarDays = Math.max(0, Math.round((last - first) / 86400000) + 1 - seen.size);
  }
  const frictionCounts = { none: 0, low: 0, high: 0 };
  let frictionUnknownDays = 0;
  for (const row of active) {
    if (row.friction === undefined) frictionUnknownDays += 1;
    else frictionCounts[row.friction] += 1;
  }
  const tenMeasuredActiveDays =
    active.length === 10 && measuredActive.length === 10 && missingCalendarDays === 0;
  const usualCriteriaMeasured = tenMeasuredActiveDays && factsChecked > 0;
  const criticalCriterionMeasured = tenMeasuredActiveDays && criticalObservedDays === 10;
  const complete = usualCriteriaMeasured && criticalCriterionMeasured;

  return {
    complete,
    activeDays: active.length,
    measuredActiveDays: measuredActive.length,
    reportObservedDays,
    timeObservedDays,
    absentDays,
    missingCalendarDays,
    medianMinutes: median(minutes),
    medianMinutesMet: usualCriteriaMeasured ? median(minutes) <= 5 : null,
    usefulDays,
    frictionCounts,
    frictionUnknownDays,
    usefulnessMet: usualCriteriaMeasured ? usefulDays >= 7 : null,
    factsChecked,
    factsSupported,
    factSupportRate,
    factSupportKnown: factsChecked > 0,
    factSupportMet: usualCriteriaMeasured
      ? 100n * BigInt(factsSupported) >= 95n * BigInt(factsChecked)
      : null,
    criticalFalseCompletions,
    criticalObservedDays,
    criticalFalseCompletionsMet:
      criticalFalseCompletions > 0 ? false : criticalCriterionMeasured ? true : null,
  };
}

export async function run(path, { decisionReport = false } = {}) {
  if (!path) throw new Error('Usage: node scripts/pilot-score.mjs [--decision] <path>');
  let ledger;
  try {
    ledger = JSON.parse(await readFile(path, 'utf8'));
  } catch {
    throw new Error('Pilot ledger could not be read as JSON');
  }
  const score = scorePilot(ledger);
  return decisionReport ? buildPilotDecisionReport(ledger, score) : score;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const decisionReport = process.argv[2] === '--decision';
  run(process.argv[decisionReport ? 3 : 2], { decisionReport })
    .then((result) => process.stdout.write(`${JSON.stringify(result)}\n`))
    .catch((error) => {
      process.stderr.write(`${error.message}\n`);
      process.exitCode = 1;
    });
}

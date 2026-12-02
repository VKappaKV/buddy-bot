const DAY = /^\d{4}-\d{2}-\d{2}$/;
const OUTCOMES = new Set(['continue', 'correct', 'stop']);

function isCalendarDay(value) {
  if (typeof value !== 'string' || !DAY.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function invalid(message) {
  throw new TypeError(`Invalid pilot decision input: ${message}`);
}

/** Build a decision report from the original ledger and its already-computed score. */
export function buildPilotDecisionReport(input, score) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('expected a ledger');
  const { window, t21, decision } = input;
  if (
    !window ||
    !isCalendarDay(window.startDay) ||
    !isCalendarDay(window.endDay) ||
    window.startDay > window.endDay
  )
    invalid('a valid observation window is required');

  if (
    !t21 ||
    !isCalendarDay(t21.acceptedOn) ||
    t21.acceptedOn > window.startDay ||
    typeof t21.evidenceRef !== 'string' ||
    !t21.evidenceRef.trim()
  )
    invalid('record the T21 acceptance day and private evidence reference before scoring a decision');
  if (
    !decision ||
    !OUTCOMES.has(decision.outcome) ||
    typeof decision.reason !== 'string' ||
    !decision.reason.trim()
  )
    invalid('record an explicit decision and its rationale');

  if (!score || typeof score !== 'object' || Array.isArray(score))
    invalid('computed observations are required');
  if (
    decision.outcome === 'continue' &&
    (score.complete !== true ||
      score.usefulnessMet !== true ||
      score.medianMinutesMet !== true ||
      score.factSupportMet !== true ||
      score.criticalFalseCompletionsMet !== true)
  )
    invalid('continue requires complete evidence and all four criteria passing');

  return { schemaVersion: 1, decision: decision.outcome, observations: score };
}

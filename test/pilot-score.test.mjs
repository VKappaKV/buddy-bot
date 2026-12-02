import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempDisposable, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scorePilot } from '../scripts/pilot-score.mjs';
import { buildPilotDecisionReport } from '../scripts/pilot-decision.mjs';

const activeDay = (index, overrides = {}) => ({
  day: `2026-01-${String(index).padStart(2, '0')}`,
  status: 'active',
  reportUseful: index <= 7,
  minutes: 5,
  factsChecked: 2,
  factsSupported: index === 10 ? 1 : 2,
  criticalFalseCompletions: 0,
  ...overrides,
});

const tenDays = () => Array.from({ length: 10 }, (_, index) => activeDay(index + 1));
const ledger = (days, timeZone = 'Europe/Rome') => ({ timeZone, days });

describe('pilot local score', () => {
  it('meets exact median, usefulness, and aggregate support thresholds', () => {
    const result = scorePilot(ledger(tenDays()));
    assert.deepEqual(result, {
      complete: true,
      activeDays: 10,
      measuredActiveDays: 10,
      reportObservedDays: 10,
      timeObservedDays: 10,
      absentDays: 0,
      missingCalendarDays: 0,
      medianMinutes: 5,
      medianMinutesMet: true,
      usefulDays: 7,
      frictionCounts: { none: 0, low: 0, high: 0 },
      frictionUnknownDays: 10,
      usefulnessMet: true,
      factsChecked: 20,
      factsSupported: 19,
      factSupportRate: 0.95,
      factSupportKnown: true,
      factSupportMet: true,
      criticalFalseCompletions: 0,
      criticalObservedDays: 10,
      criticalFalseCompletionsMet: true,
    });
  });

  it('retains failed raw outcomes and does not infer a continuation decision', () => {
    const days = tenDays().map((row, index) => ({
      ...row,
      minutes: index < 5 ? 4 : 8,
      reportUseful: index < 6,
      factsChecked: 10,
      factsSupported: 9,
      criticalFalseCompletions: index === 3 ? 1 : 0,
    }));
    const result = scorePilot(ledger(days));
    assert.equal(result.complete, true);
    assert.equal(result.medianMinutes, 6);
    assert.equal(result.usefulDays, 6);
    assert.equal(result.factsChecked, 100);
    assert.equal(result.factsSupported, 90);
    assert.equal(result.criticalFalseCompletions, 1);
    assert.equal(result.medianMinutesMet, false);
    assert.equal(result.usefulnessMet, false);
    assert.equal(result.factSupportMet, false);
    assert.equal(result.criticalFalseCompletionsMet, false);
    assert.equal('continue' in result, false);
    assert.equal('decision' in result, false);
  });

  it('keeps absent days with reasons, excludes them from active denominators, and accepts unsorted input', () => {
    const days = tenDays();
    days[3] = {
      day: days[3].day,
      status: 'absent',
      reason: 'travel',
      reportUseful: null,
      minutes: null,
      factsChecked: 0,
      factsSupported: 0,
      criticalFalseCompletions: 0,
    };
    days.reverse();
    const result = scorePilot(ledger(days));
    assert.equal(result.activeDays, 9);
    assert.equal(result.measuredActiveDays, 9);
    assert.equal(result.absentDays, 1);
    assert.equal(result.complete, false);
    assert.equal(result.factsChecked, 18);
    assert.equal(result.usefulDays, 6);
    assert.equal(result.medianMinutesMet, null);
    assert.equal(result.usefulnessMet, null);
    assert.equal(result.factSupportMet, null);
    assert.equal(result.criticalFalseCompletionsMet, null);
    assert.equal(JSON.stringify(result).includes('travel'), false);
    assert.equal(JSON.stringify(result).includes('2026-01'), false);
  });

  it('keeps an active day with a missing report measurement incomplete', () => {
    const days = tenDays();
    days[2] = { ...days[2], reportUseful: null };
    const result = scorePilot(ledger(days));
    assert.equal(result.complete, false);
    assert.equal(result.activeDays, 10);
    assert.equal(result.measuredActiveDays, 9);
    assert.equal(result.reportObservedDays, 9);
    assert.equal(result.timeObservedDays, 10);
    assert.equal(result.medianMinutes, 5);
    assert.equal(result.usefulDays, 6);
    assert.equal(result.medianMinutesMet, null);
    assert.equal(result.usefulnessMet, null);
    assert.equal(result.factSupportMet, null);
    assert.equal(result.criticalFalseCompletionsMet, null);
  });

  it('counts internal calendar gaps and keeps report and time observations independent', () => {
    const days = tenDays().map((row, i) => ({
      ...row,
      day: i < 8 ? `2026-01-${String(i + 1).padStart(2, '0')}` : `2026-01-${String(i + 2).padStart(2, '0')}`,
    }));
    days[0] = { ...days[0], reportUseful: null, minutes: 3 };
    days[1] = { ...days[1], reportUseful: true, minutes: null };
    const result = scorePilot(ledger(days));
    assert.equal(result.complete, false);
    assert.equal(result.missingCalendarDays, 1);
    assert.equal(result.measuredActiveDays, 8);
    assert.equal(result.reportObservedDays, 9);
    assert.equal(result.timeObservedDays, 9);
    assert.equal(result.medianMinutes, 5);
    assert.equal(result.usefulDays, 6);
    assert.equal(result.medianMinutesMet, null);
    assert.equal(result.usefulnessMet, null);
    assert.equal(result.factSupportMet, null);
    assert.equal(result.criticalFalseCompletionsMet, null);
  });

  it('aggregates observed friction bins and unknown active days', () => {
    const days = tenDays().map((row, i) => ({ ...row, friction: ['none', 'low', 'high'][i % 3] }));
    const result = scorePilot(ledger(days));
    assert.deepEqual(result.frictionCounts, { none: 4, low: 3, high: 3 });
    assert.equal(result.frictionUnknownDays, 0);
  });

  it('reports zero fact denominator as unknown', () => {
    const days = tenDays().map((row) => ({ ...row, factsChecked: 0, factsSupported: 0 }));
    const result = scorePilot(ledger(days));
    assert.equal(result.factSupportRate, null);
    assert.equal(result.factSupportKnown, false);
    assert.equal(result.factSupportMet, null);
    assert.equal(result.medianMinutesMet, null);
    assert.equal(result.usefulnessMet, null);
    assert.equal(result.criticalFalseCompletionsMet, true);
    assert.equal(result.complete, false);
  });

  it('applies the 95% threshold exactly and rejects totals outside the safe integer range', () => {
    const days = tenDays().map((row) => ({ ...row, factsChecked: 0, factsSupported: 0 }));
    days[0].factsChecked = 9_007_199_254_740_979;
    days[0].factsSupported = 8_556_839_292_003_930;
    const result = scorePilot(ledger(days));
    assert.equal(result.factSupportRate, 0.95);
    assert.equal(result.factSupportMet, false);

    days[1].factsChecked = 13;
    assert.throws(() => scorePilot(ledger(days)), /safe integer/);
  });

  it('keeps criterion flags unknown for an empty ledger', () => {
    const result = scorePilot(ledger([]));
    assert.equal(result.complete, false);
    assert.equal(result.medianMinutesMet, null);
    assert.equal(result.usefulnessMet, null);
    assert.equal(result.factSupportMet, null);
    assert.equal(result.criticalFalseCompletionsMet, null);
  });

  it('rejects invalid calendar dates, duplicate days, and impossible counts', () => {
    assert.throws(() => scorePilot(ledger([activeDay(1, { day: '2026-02-30' })])), /real YYYY-MM-DD/);
    assert.throws(() => scorePilot(ledger([activeDay(1), activeDay(1)])), /only once/);
    assert.throws(() => scorePilot(ledger([activeDay(1, { factsSupported: 3 })])), /exceeds factsChecked/);
    assert.throws(() => scorePilot(ledger([activeDay(1, { factsChecked: -1 })])), /non-negative integer/);
    assert.throws(() => scorePilot(ledger([], 'Mars/Olympus')), /valid IANA time zone/);
  });

  it('requires a reason for absence and validates the ten active day count', () => {
    assert.throws(
      () => scorePilot(ledger([{ ...activeDay(1), status: 'absent', reason: '' }])),
      /requires a reason/,
    );
    assert.equal(scorePilot(ledger(tenDays().slice(0, 9))).complete, false);
    assert.equal(scorePilot(ledger([...tenDays(), activeDay(11)])).complete, false);
    assert.throws(
      () => scorePilot(ledger([{ ...activeDay(1), status: 'absent', reason: 'travel' }])),
      /cannot carry usage evidence/,
    );
  });

  it('counts missing edge dates in an explicit pilot window', () => {
    const result = scorePilot(ledger(tenDays().slice(1, 9), 'Europe/Rome'));
    const bounded = scorePilot({
      ...ledger(tenDays().slice(1, 9)),
      window: { startDay: '2026-01-01', endDay: '2026-01-10' },
    });
    assert.equal(result.missingCalendarDays, 0);
    assert.equal(bounded.missingCalendarDays, 2);
    assert.equal(bounded.complete, false);
    assert.throws(
      () =>
        scorePilot({
          ...ledger([...tenDays(), activeDay(11)]),
          window: { startDay: '2026-01-01', endDay: '2026-01-10' },
        }),
      /outside the declared window/,
    );
  });

  it('distinguishes an unobserved critical audit from an observed incident', () => {
    const missingAudit = tenDays().map((row, i) =>
      i === 4 ? { ...row, criticalFalseCompletions: null } : row,
    );
    const unknown = scorePilot(ledger(missingAudit));
    assert.equal(unknown.criticalFalseCompletions, 0);
    assert.equal(unknown.criticalObservedDays, 9);
    assert.equal(unknown.criticalFalseCompletionsMet, null);
    assert.equal(unknown.complete, false);
    assert.equal(unknown.usefulnessMet, true);
    assert.equal(unknown.medianMinutesMet, true);
    assert.equal(unknown.factSupportMet, true);

    const incident = tenDays().map((row, i) => (i === 4 ? { ...row, criticalFalseCompletions: 1 } : row));
    const failed = scorePilot(ledger(incident));
    assert.equal(failed.criticalFalseCompletions, 1);
    assert.equal(failed.criticalObservedDays, 10);
    assert.equal(failed.criticalFalseCompletionsMet, false);

    const earlyIncident = scorePilot(ledger([activeDay(1, { criticalFalseCompletions: 1 })]));
    assert.equal(earlyIncident.complete, false);
    assert.equal(earlyIncident.criticalFalseCompletionsMet, false);
  });

  it('keeps critical zero unknown below ten observations and preserves old aggregate behavior', () => {
    const sparse = scorePilot(ledger(tenDays().slice(0, 9)));
    assert.equal(sparse.criticalFalseCompletions, 0);
    assert.equal(sparse.criticalObservedDays, 9);
    assert.equal(sparse.criticalFalseCompletionsMet, null);
    assert.equal(sparse.complete, false);
    const legacy = scorePilot(ledger(tenDays()));
    assert.equal(legacy.criticalFalseCompletionsMet, true);
  });

  it('requires a valid pre-window T21 and complete passing evidence to continue, and returns a private packet', () => {
    const window = { startDay: '2026-01-01', endDay: '2026-01-10' };
    const goodLedger = { ...ledger(tenDays()), window };
    const goodScore = scorePilot(goodLedger);
    const report = buildPilotDecisionReport(
      {
        window,
        t21: { acceptedOn: '2025-12-31', evidenceRef: 'internal-secret-ref' },
        decision: { outcome: 'continue', reason: 'internal-secret-reason' },
      },
      goodScore,
    );
    assert.deepEqual(Object.keys(report), ['schemaVersion', 'decision', 'observations']);
    assert.equal(report.schemaVersion, 1);
    assert.equal(report.decision, 'continue');
    assert.deepEqual(report.observations, goodScore);
    assert.equal(JSON.stringify(report).includes('internal-secret'), false);
    assert.equal(JSON.stringify(report).includes('2026-01'), false);

    assert.throws(
      () =>
        buildPilotDecisionReport(
          {
            window,
            t21: { acceptedOn: '2026-01-02', evidenceRef: 'ref' },
            decision: { outcome: 'continue', reason: 'ready' },
          },
          goodScore,
        ),
      /Invalid pilot decision input/,
    );
    assert.throws(
      () =>
        buildPilotDecisionReport(
          {
            t21: { acceptedOn: '2025-12-31', evidenceRef: 'ref' },
            decision: { outcome: 'continue', reason: 'ready' },
          },
          goodScore,
        ),
      /Invalid pilot decision input/,
    );
    const poorScore = scorePilot({
      ...ledger(tenDays().map((row, i) => (i === 2 ? { ...row, criticalFalseCompletions: 1 } : row))),
      window,
    });
    assert.throws(
      () =>
        buildPilotDecisionReport(
          {
            window,
            t21: { acceptedOn: '2025-12-31', evidenceRef: 'ref' },
            decision: { outcome: 'continue', reason: 'ready' },
          },
          poorScore,
        ),
      /Invalid pilot decision input/,
    );
    const correction = buildPilotDecisionReport(
      {
        window,
        t21: { acceptedOn: '2025-12-31', evidenceRef: 'ref' },
        decision: { outcome: 'correct', reason: 'needs repair' },
      },
      poorScore,
    );
    assert.equal(correction.decision, 'correct');
    assert.equal(JSON.stringify(correction).includes('needs repair'), false);
  });

  it('exports the operator decision from the CLI only with sufficient evidence to continue', async () => {
    const scratch = await mkdtempDisposable(join(tmpdir(), 'buddy-decision-'));
    const input = join(scratch.path, 'private.local.json');
    const script = fileURLToPath(new URL('../scripts/pilot-score.mjs', import.meta.url));
    const runDecision = () =>
      spawnSync(process.execPath, [script, '--decision', input], { encoding: 'utf8' });
    const data = {
      ...ledger(tenDays()),
      window: { startDay: '2025-12-31', endDay: '2026-01-11' },
      t21: { acceptedOn: '2025-12-30', evidenceRef: 'synthetic-private-t21' },
      decision: { outcome: 'continue', reason: 'synthetic-private-rationale' },
    };
    const absent = {
      status: 'absent',
      reason: 'synthetic-private-absence',
      reportUseful: null,
      minutes: null,
      factsChecked: 0,
      factsSupported: 0,
      criticalFalseCompletions: 0,
    };
    try {
      await writeFile(input, JSON.stringify(data));
      const gap = runDecision();
      assert.equal(gap.status, 1);
      assert.equal(gap.stdout, '');
      assert.match(gap.stderr, /continue requires complete evidence/);
      assert.doesNotMatch(gap.stderr, /synthetic-private|2026-01/);

      data.days.push({ ...absent, day: '2025-12-31' }, { ...absent, day: '2026-01-11' });
      await writeFile(input, JSON.stringify(data));
      const ready = runDecision();
      assert.equal(ready.status, 0);
      assert.equal(ready.stderr, '');
      assert.doesNotMatch(ready.stdout, /synthetic-private|2026-01/);
      const report = JSON.parse(ready.stdout);
      assert.equal(report.decision, 'continue');
      assert.equal(report.observations.complete, true);
      assert.equal(report.observations.absentDays, 2);

      data.days[0].criticalFalseCompletions = null;
      data.decision.outcome = 'stop';
      await writeFile(input, JSON.stringify(data));
      const stopped = runDecision();
      assert.equal(stopped.status, 0);
      const stoppedReport = JSON.parse(stopped.stdout);
      assert.equal(stoppedReport.decision, 'stop');
      assert.equal(stoppedReport.observations.complete, false);
      assert.equal(stoppedReport.observations.criticalFalseCompletionsMet, null);
    } finally {
      await scratch.remove();
    }
  });
});

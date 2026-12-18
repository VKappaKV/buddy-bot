export type AiBudget = { expected: number; daily: number; monthly: number };
export type AiBudgetEnv = { BUDDY_AI_ENABLED?: boolean | string; BUDDY_AI_LIMITS?: string };

type StopReason = 'manual' | 'daily-limit' | 'monthly-limit' | 'provider-credit';
type BudgetRow = {
  day: string;
  month: string;
  day_attempts: number;
  month_attempts: number;
  stopped: StopReason | null;
};

export class AiPaused extends Error {}

export function parseAiBudget(value: string): AiBudget | undefined {
  const [expected, daily, monthly] = value.split('/').map(Number);
  if (!/^\d{1,5}\/\d{1,5}\/\d{1,5}$/u.test(value) || expected < 1 || expected >= daily || daily > monthly)
    return undefined;
  return { expected, daily, monthly };
}

export function aiEnabled(env: AiBudgetEnv) {
  return (
    (env.BUDDY_AI_ENABLED === undefined ||
      env.BUDDY_AI_ENABLED === true ||
      env.BUDDY_AI_ENABLED === 'true') &&
    (env.BUDDY_AI_LIMITS === undefined || Boolean(parseAiBudget(env.BUDDY_AI_LIMITS)))
  );
}

function alert(event: string, count?: number) {
  console.warn({ event: 'buddy.ai.' + event, ...(count === undefined ? {} : { attempts: count }) });
}

export async function admitAi(db: D1Database, env: AiBudgetEnv, now = new Date()): Promise<boolean> {
  if (!aiEnabled(env)) return false;
  if (env.BUDDY_AI_LIMITS === undefined) return true;
  const limits = parseAiBudget(env.BUDDY_AI_LIMITS)!;
  const day = now.toISOString().slice(0, 10);
  const month = day.slice(0, 7);
  try {
    // Both counters and the stop are updated together, before contacting any provider.
    const row = await db
      .prepare(`
      WITH usage AS MATERIALIZED (
        SELECT CASE WHEN day < ?1 THEN 0 ELSE day_attempts END AS used_day,
               CASE WHEN month < ?2 THEN 0 ELSE month_attempts END AS used_month
        FROM ai_budget WHERE id = 1
      ), decision AS MATERIALIZED (
        SELECT used_day, used_month, CASE
          WHEN used_month >= ?4 THEN 'monthly-limit'
          WHEN used_day >= ?3 THEN 'daily-limit'
        END AS reason FROM usage
      )
      UPDATE ai_budget SET
        day = MAX(day, ?1), month = MAX(month, ?2),
        day_attempts = decision.used_day + (decision.reason IS NULL),
        month_attempts = decision.used_month + (decision.reason IS NULL),
        stopped = decision.reason
      FROM decision WHERE id = 1 AND stopped IS NULL
      RETURNING day_attempts, stopped
    `)
      .bind(day, month, limits.daily, limits.monthly)
      .first<Pick<BudgetRow, 'day_attempts' | 'stopped'>>();
    if (!row) return false;
    if (row.stopped) {
      alert(row.stopped);
      return false;
    }
    if (row.day_attempts === limits.expected + 1) alert('above-expected', row.day_attempts);
    return true;
  } catch {
    alert('budget-unavailable');
    return false;
  }
}

export async function stopAi(db: D1Database, reason: 'manual' | 'provider-credit') {
  const result = await db
    .prepare('UPDATE ai_budget SET stopped = ? WHERE id = 1 AND stopped IS NULL')
    .bind(reason)
    .run();
  if (result.meta.changes) alert(reason);
}

export async function resumeAi(db: D1Database) {
  await db.prepare('UPDATE ai_budget SET stopped = NULL WHERE id = 1 AND stopped IS NOT NULL').run();
}

export async function aiPaused(db: D1Database, env: AiBudgetEnv) {
  if (!aiEnabled(env)) return true;
  if (env.BUDDY_AI_LIMITS === undefined) return false;
  const row = await db
    .prepare('SELECT stopped FROM ai_budget WHERE id = 1')
    .first<Pick<BudgetRow, 'stopped'>>();
  return !row || row.stopped !== null;
}

export async function aiBudgetStatus(db: D1Database, env: AiBudgetEnv, now = new Date()) {
  const row = await db
    .prepare('SELECT day, month, day_attempts, month_attempts, stopped FROM ai_budget WHERE id = 1')
    .first<BudgetRow>();
  const today = now.toISOString().slice(0, 10);
  const limits = env.BUDDY_AI_LIMITS && parseAiBudget(env.BUDDY_AI_LIMITS);
  const status = !aiEnabled(env)
    ? 'spenta da configurazione'
    : !row
      ? 'in pausa · contatori indisponibili'
      : row.stopped
        ? `in pausa (${row.stopped})`
        : 'attiva';
  return (
    `AI ${status}. Tentativi oggi (UTC) ${row?.day === today ? row.day_attempts : 0}${limits ? `/${limits.daily}, attesi ${limits.expected}` : ''}. ` +
    `Tentativi nel mese (UTC) ${row?.month === today.slice(0, 7) ? row.month_attempts : 0}${limits ? `/${limits.monthly}` : ''}.`
  );
}

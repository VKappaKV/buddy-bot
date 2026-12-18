export const aiAdminPath = '/admin/ai';

export const aiUses = {
  'diary-intent': 'Decision Model',
  'daily-summary': 'Riepilogo giornaliero',
} as const;
export type AiUse = keyof typeof aiUses;

export const aiStrategies = {
  balanced: 'Bilanciata',
  price: 'Prezzo più basso',
  latency: 'Primo token più rapido',
  throughput: 'Più token al secondo',
} as const;
type AiStrategy = keyof typeof aiStrategies;

export type AiRoute = { model: string; fallback_model: string | null; strategy: AiStrategy };
export type AiAdminState = { hasApiKey: boolean; routes: Record<AiUse, AiRoute | null> };

export function isAiUse(value: string): value is AiUse {
  return Object.hasOwn(aiUses, value);
}

export function isModelId(value: string) {
  return (
    value.length <= 160 && /^[\w.-]+\/[\w.-]+(?::free)?$/u.test(value) && !value.startsWith('openrouter/')
  );
}

export function isAgentModelId(model: string) {
  return isModelId(model.toLowerCase()) && !/\/auto(:free)?$/iu.test(model);
}

export function parseRoute(model: string, fallback: string, strategy: string): AiRoute | null {
  if (!isModelId(model) || (fallback && (!isModelId(fallback) || fallback === model))) return null;
  if (!Object.hasOwn(aiStrategies, strategy)) return null;
  return { model, fallback_model: fallback || null, strategy: strategy as AiStrategy };
}

export function readAiRoute(db: D1Database, use: AiUse) {
  return db
    .prepare('SELECT model, fallback_model, strategy FROM ai_routes WHERE use_case = ?')
    .bind(use)
    .first<AiRoute>();
}

export async function saveAiRoute(db: D1Database, use: AiUse, route: AiRoute | null) {
  if (!route) {
    await db.prepare('DELETE FROM ai_routes WHERE use_case = ?').bind(use).run();
    return;
  }
  await db
    .prepare(
      'INSERT INTO ai_routes (use_case, model, fallback_model, strategy) VALUES (?, ?, ?, ?) ' +
        'ON CONFLICT(use_case) DO UPDATE SET model = excluded.model, fallback_model = excluded.fallback_model, strategy = excluded.strategy',
    )
    .bind(use, route.model, route.fallback_model, route.strategy)
    .run();
}

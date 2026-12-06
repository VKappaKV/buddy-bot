import { Schema } from 'effect';

export const dailyFactTypes = ['activity', 'progress', 'commitment', 'reflection'] as const;

export const DailyNoteFactSchema = Schema.Struct({
  type: Schema.Literals(dailyFactTypes),
  area: Schema.optionalKey(Schema.String),
  description: Schema.String,
  sourceNoteId: Schema.String,
});
export type DailyNoteFact = typeof DailyNoteFactSchema.Type;
export type DailyFactType = DailyNoteFact['type'];

export const isDailyNoteFact = Schema.is(DailyNoteFactSchema);

/** Validate model output and keep only bounded, readable facts grounded in this revision's sources. */
export function parseDailyNoteFacts(value: unknown, sourceNoteIds: ReadonlySet<string>): DailyNoteFact[] {
  if (!Array.isArray(value)) return [];
  const facts: DailyNoteFact[] = [];
  for (const item of value.slice(0, 100)) {
    if (!isDailyNoteFact(item) || !sourceNoteIds.has(item.sourceNoteId)) continue;
    const description = item.description.trim().replace(/\s+/g, ' ');
    if (!description || description.length > 500) continue;
    let area: string | undefined;
    if (item.area !== undefined) {
      area = item.area.trim().replace(/\s+/g, ' ');
      if (!area || area.length > 80) continue;
    }
    facts.push({
      type: item.type,
      ...(area ? { area } : {}),
      description,
      sourceNoteId: item.sourceNoteId,
    });
  }
  return facts;
}

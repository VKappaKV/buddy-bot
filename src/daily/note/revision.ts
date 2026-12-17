import { Option, Schema } from 'effect';
import { DailyNoteFactSchema, parseDailyNoteFacts } from '../../diary/facts.ts';

export const revisionTimestamp = Schema.Int.check(Schema.isBetween({ minimum: -8.64e15, maximum: 8.64e15 }));
const source = Schema.Struct({
  messageId: Schema.NonEmptyString,
  sentAt: revisionTimestamp,
  text: Schema.String,
});
export type DailyNoteSource = typeof source.Type;

const storedConsiderations = Schema.Union([
  Schema.Struct({ text: Schema.String, summary: Schema.optionalKey(Schema.String) }),
  Schema.Struct({ summary: Schema.String, text: Schema.optionalKey(Schema.Never) }),
]);
const decodeConsiderations = Schema.decodeUnknownOption(storedConsiderations);

/** Shared text semantics for stored daily considerations and report bodies. */
export function dailyConsiderationText(value: typeof storedConsiderations.Type): string;
export function dailyConsiderationText(value: unknown): string | null;
export function dailyConsiderationText(value: unknown): string | null {
  const parsed = decodeConsiderations(value);
  return Option.isSome(parsed) ? (parsed.value.text ?? parsed.value.summary) : null;
}

export const dailyRevisionPayload = Schema.Struct({
  sourceSnapshot: Schema.Array(source).check(Schema.isMaxLength(500)),
  considerations: storedConsiderations,
  facts: Schema.Array(DailyNoteFactSchema).check(Schema.isMaxLength(100)),
}).check(
  Schema.makeFilter(
    ({ sourceSnapshot, facts }) =>
      parseDailyNoteFacts(facts, new Set(sourceSnapshot.map(({ messageId }) => messageId))).length ===
      facts.length,
  ),
);

export type RevisionPayload = typeof dailyRevisionPayload.Type;

export type FinalizedDailyNote = RevisionPayload & {
  ownerId: string;
  localDay: string;
  version: number;
  finalizedAt: number;
  stale: boolean;
};

const decodeRevisionRow = Schema.decodeUnknownOption(
  Schema.Struct({
    input_version: Schema.Int.check(Schema.isGreaterThan(0)),
    finalized_at: revisionTimestamp,
    source_snapshot_json: Schema.fromJsonString(dailyRevisionPayload.fields.sourceSnapshot),
    considerations_json: Schema.fromJsonString(dailyRevisionPayload.fields.considerations),
    facts_json: Schema.fromJsonString(dailyRevisionPayload.fields.facts),
    current_version: Schema.Int.check(Schema.isGreaterThan(0)),
    final_version: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }).check(
    Schema.makeFilter(
      (row) => row.final_version <= row.current_version && row.input_version <= row.current_version,
    ),
  ),
);

export function decodeRevision(row: unknown, ownerId: string, localDay: string): FinalizedDailyNote | null {
  const parsed = decodeRevisionRow(row);
  if (Option.isNone(parsed)) return null;
  const data = parsed.value;
  const sourceIds = new Set(data.source_snapshot_json.map(({ messageId }) => messageId));
  // Immutable stored revisions are evidence only when every fact has a source.
  const facts = parseDailyNoteFacts(data.facts_json, sourceIds);
  if (facts.length !== data.facts_json.length) return null;
  return {
    ownerId,
    localDay,
    version: data.input_version,
    finalizedAt: data.finalized_at,
    sourceSnapshot: data.source_snapshot_json,
    considerations: data.considerations_json,
    facts,
    stale: data.current_version > data.final_version,
  };
}

import { Option, Schema } from 'effect';

export const linearPageInfo = Schema.Struct({
  hasNextPage: Schema.Boolean,
  endCursor: Schema.NullOr(Schema.String),
});
const graphResponse = Schema.Struct({
  data: Schema.optional(Schema.Unknown),
  errors: Schema.optional(
    Schema.Array(
      Schema.Struct({
        extensions: Schema.optional(Schema.Struct({ code: Schema.optional(Schema.String) })),
      }),
    ),
  ),
});

type GraphqlResult =
  | { ok: true; data: unknown }
  | { ok: false; reason: 'invalid-response' | 'unauthorized' | 'provider-error' };

/** Validate the GraphQL envelope before any endpoint interprets partial data as success. */
export function decodeLinearGraphql(payload: unknown): GraphqlResult {
  const decoded = Schema.decodeUnknownOption(graphResponse)(payload);
  if (Option.isNone(decoded)) return { ok: false, reason: 'invalid-response' };
  const { data, errors } = decoded.value;
  if (errors?.length) {
    return {
      ok: false,
      reason: errors.some((error) => error.extensions?.code === 'UNAUTHENTICATED')
        ? 'unauthorized'
        : 'provider-error',
    };
  }
  return { ok: true, data };
}

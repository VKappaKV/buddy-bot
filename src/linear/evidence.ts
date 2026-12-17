import { Option, Schema } from 'effect';
import { decodeLinearGraphql, linearPageInfo } from './graphql.ts';
import type { EvidencePage, EvidenceSource, EvidenceWindow } from '../integration/evidence/model.ts';

const LINEAR_API = 'https://api.linear.app/graphql';
const PAGE_SIZE = 16;

export class LinearEvidenceError extends Error {
  readonly name = 'LinearEvidenceError';
  constructor(readonly code: 'invalid_request' | 'provider_error' | 'unauthorized' | 'invalid_response') {
    super(`Linear evidence request failed (${code}).`);
  }
}

const QUERY = `query EvidenceIssues($filter: IssueFilter!, $first: Int!, $after: String) {
  issues(filter: $filter, first: $first, after: $after) {
    nodes { id identifier updatedAt url team { id } project { id } }
    pageInfo { hasNextPage endCursor }
  }
}`;

const reference = Schema.NullOr(Schema.Struct({ id: Schema.String }));
const issuesResponse = Schema.Struct({
  issues: Schema.Struct({
    nodes: Schema.Array(
      Schema.Struct({
        id: Schema.NonEmptyString,
        updatedAt: Schema.String,
        team: reference,
        project: reference,
        identifier: Schema.optional(Schema.Unknown),
        url: Schema.optional(Schema.Unknown),
      }),
    ),
    pageInfo: linearPageInfo,
  }),
});
const invalidResponse = () => new LinearEvidenceError('invalid_response');

function safeUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' &&
      url.origin === 'https://linear.app' &&
      !url.username &&
      !url.password &&
      !url.hash
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

function validWindow(window: EvidenceWindow): boolean {
  return (
    Number.isSafeInteger(window.from) &&
    Number.isSafeInteger(window.through) &&
    window.from >= 0 &&
    window.through >= window.from
  );
}

export async function fetchLinearEvidencePage(input: {
  source: EvidenceSource;
  accessToken: string;
  window: EvidenceWindow;
  cursor: string | null;
  signal?: AbortSignal;
  fetcher?: typeof fetch;
}): Promise<EvidencePage> {
  const { source, accessToken, window, cursor, signal, fetcher = fetch } = input;
  if (
    source.provider !== 'linear' ||
    (source.kind !== 'team' && source.kind !== 'project') ||
    !source.remoteId ||
    !accessToken ||
    !validWindow(window) ||
    (cursor !== null && (typeof cursor !== 'string' || !cursor))
  ) {
    throw new LinearEvidenceError('invalid_request');
  }

  const selectedFilter =
    source.kind === 'team'
      ? { team: { id: { eq: source.remoteId } } }
      : { project: { id: { eq: source.remoteId } } };
  const response = await fetcher(LINEAR_API, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      query: QUERY,
      variables: {
        filter: {
          ...selectedFilter,
          updatedAt: {
            gte: new Date(window.from).toISOString(),
            lte: new Date(window.through).toISOString(),
          },
        },
        first: PAGE_SIZE,
        after: cursor,
      },
    }),
    redirect: 'manual',
    signal,
  });
  if (response.status === 401 || response.status === 403) throw new LinearEvidenceError('unauthorized');
  if (!response.ok) throw new LinearEvidenceError('provider_error');

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new LinearEvidenceError('invalid_response');
  }
  const result = decodeLinearGraphql(payload);
  if (!result.ok) {
    throw new LinearEvidenceError(
      result.reason === 'invalid-response'
        ? 'invalid_response'
        : result.reason === 'provider-error'
          ? 'provider_error'
          : result.reason,
    );
  }
  const { issues: connection } = Option.getOrThrowWith(
    Schema.decodeUnknownOption(issuesResponse)(result.data),
    invalidResponse,
  );
  if (connection.nodes.length > PAGE_SIZE) throw invalidResponse();
  const { hasNextPage: hasNext, endCursor } = connection.pageInfo;
  if (
    (hasNext && (!endCursor || endCursor === cursor)) ||
    (!hasNext && endCursor !== null && endCursor === cursor)
  ) {
    throw new LinearEvidenceError('invalid_response');
  }

  const events = connection.nodes
    .map((issue) => {
      const { team, project } = issue;
      const membership =
        source.kind === 'team' ? team?.id === source.remoteId : project?.id === source.remoteId;
      if (!membership) throw new LinearEvidenceError('invalid_response');
      const occurredAt = Date.parse(issue.updatedAt);
      if (!Number.isFinite(occurredAt)) throw new LinearEvidenceError('invalid_response');
      if (occurredAt < window.from || occurredAt > window.through) return null;
      return {
        id: `${issue.id}:${new Date(occurredAt).toISOString()}`,
        occurredAt,
        actorId: null,
        action: 'snapshot',
        objectId: issue.id,
        objectLabel: typeof issue.identifier === 'string' && issue.identifier ? issue.identifier : issue.id,
        url: safeUrl(issue.url),
      };
    })
    .filter((event): event is NonNullable<typeof event> => event !== null);
  return { events, nextCursor: hasNext ? endCursor : null };
}

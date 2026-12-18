import { Option, Schema } from 'effect';
import type { EvidencePage, EvidenceSource, EvidenceWindow } from '../integration/evidence/model.ts';

const API = 'https://api.github.com';
const VERSION = '2026-03-10';
const MEMBERSHIP_PAGE_SIZE = 100;
const ISSUE_PAGE_SIZE = 32;
const EVENT_PAGE_SIZE = 16;

const positiveInt = Schema.Int.check(Schema.isGreaterThan(0));
const stateSchema = Schema.Struct({
  issues: Schema.NullOr(Schema.String),
  pending: Schema.Array(positiveInt),
  events: Schema.NullOr(Schema.String),
  fullname: Schema.optional(Schema.String),
  membershipPage: Schema.optional(positiveInt),
  membershipHint: Schema.optional(positiveInt),
  issuePageSize: Schema.optional(Schema.Literal(ISSUE_PAGE_SIZE)),
});
type State = {
  -readonly [K in keyof typeof stateSchema.Type]: K extends 'pending'
    ? number[]
    : (typeof stateSchema.Type)[K];
};
const membershipSchema = Schema.Struct({
  repositories: Schema.Array(
    Schema.Struct({
      id: Schema.Union([positiveInt, Schema.NonEmptyString.check(Schema.isPattern(/^\d+$/u))]),
      full_name: Schema.String,
    }),
  ),
});
const issuePageSchema = Schema.Array(Schema.Struct({ number: positiveInt }));
const eventPageSchema = Schema.Array(
  Schema.Struct({
    id: positiveInt,
    event: Schema.String,
    created_at: Schema.String.check(Schema.makeFilter((value) => Number.isFinite(Date.parse(value)))),
    actor: Schema.optional(Schema.Unknown),
    html_url: Schema.optional(Schema.Unknown),
  }),
);
const invalidResponse = () => new GithubEvidenceError('GitHub returned invalid evidence data.');
export class GithubEvidenceError extends Error {
  constructor(
    message: string,
    readonly code: 'unauthorized' | 'provider' = 'provider',
  ) {
    super(message);
  }
}
const encode = (value: State): string => btoa(JSON.stringify(value));
function decode(cursor: string | null): State {
  if (!cursor) return { issues: null, pending: [], events: null };
  try {
    const v = Option.getOrThrowWith(
      Schema.decodeUnknownOption(Schema.fromJsonString(stateSchema))(atob(cursor)),
      invalidResponse,
    );
    // Historical accepted IDs are discarded by the schema; D1 owns durable deduplication.
    return { ...v, pending: [...v.pending] };
  } catch {
    throw new Error('Invalid GitHub evidence cursor.');
  }
}
async function evidenceJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw invalidResponse();
  }
}
function url(path: string): URL {
  return new URL(path, API);
}
function checkedNext(response: Response, expectedPaths: string[], pageSize: number): string | null {
  const link = response.headers.get('Link');
  if (!link) return null;
  for (const part of link.split(',')) {
    const match = /^\s*<([^>]+)>\s*;\s*rel="?([^";]+)"?/.exec(part);
    if (match?.[2].split(/\s+/).includes('next')) {
      const next = new URL(match[1]);
      if (
        next.origin !== API ||
        !expectedPaths.includes(next.pathname) ||
        next.username ||
        next.password ||
        next.hash
      )
        throw new Error('GitHub returned an unsafe pagination link.');
      for (const k of next.searchParams.keys())
        if (!['page', 'per_page', 'since', 'sort', 'direction', 'state'].includes(k))
          throw new Error('GitHub returned an invalid pagination link.');
      if (next.searchParams.has('per_page') && next.searchParams.get('per_page') !== String(pageSize))
        throw new Error('GitHub returned a pagination link with a mismatched page size.');
      next.searchParams.set('per_page', String(pageSize));
      return next.toString();
    }
  }
  return null;
}
function resumeUrl(value: string, expectedPaths: string[], pageSize: number): URL {
  const target = new URL(value);
  if (
    target.origin !== API ||
    !expectedPaths.includes(target.pathname) ||
    target.username ||
    target.password ||
    target.hash
  )
    throw new Error('Invalid GitHub evidence cursor.');
  for (const key of target.searchParams.keys())
    if (!['page', 'per_page', 'since', 'sort', 'direction', 'state'].includes(key))
      throw new Error('Invalid GitHub evidence cursor.');
  if (target.searchParams.has('per_page') && target.searchParams.get('per_page') !== String(pageSize))
    throw new Error('Invalid GitHub evidence cursor.');
  return target;
}

export async function fetchGithubEvidencePage(input: {
  source: EvidenceSource;
  accessToken: string;
  window: EvidenceWindow;
  cursor: string | null;
  signal?: AbortSignal;
  fetcher?: typeof fetch;
}): Promise<EvidencePage> {
  const { source, accessToken, window, signal, fetcher = fetch } = input;
  if (
    source.provider !== 'github' ||
    source.kind !== 'repository' ||
    !source.parentId ||
    !/^\d+$/.test(source.parentId) ||
    !/^\d+$/.test(source.remoteId)
  )
    throw new Error('Invalid GitHub evidence source.');
  if (
    !accessToken ||
    !Number.isSafeInteger(window.from) ||
    !Number.isSafeInteger(window.through) ||
    window.from > window.through
  )
    throw new Error('Invalid GitHub evidence request.');
  const state = decode(input.cursor);
  const get = async (target: URL): Promise<Response> => {
    if (target.origin !== API) throw new Error('Invalid GitHub API URL.');
    const response = await fetcher(target, {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${accessToken}`,
        'X-GitHub-Api-Version': VERSION,
      },
      redirect: 'manual',
      signal,
    });
    if (response.status === 401)
      throw new GithubEvidenceError('GitHub authorization expired. Reconnect the account.', 'unauthorized');
    if (!response.ok) throw new Error(`GitHub request failed (${response.status}).`);
    return response;
  };
  // Resolve the current repository path from installation membership on every poll; labels never select a path.
  const reposPath = `/user/installations/${encodeURIComponent(source.parentId)}/repositories`;
  const membershipUrl = url(reposPath);
  membershipUrl.searchParams.set('per_page', String(MEMBERSHIP_PAGE_SIZE));
  const pageNumber = state.membershipPage ?? state.membershipHint ?? 1;
  membershipUrl.searchParams.set('page', String(pageNumber));
  const membershipResponse = await get(membershipUrl);
  const membershipBody = Option.getOrThrowWith(
    Schema.decodeUnknownOption(membershipSchema)(await evidenceJson(membershipResponse)),
    invalidResponse,
  );
  const rows = membershipBody.repositories;
  if (rows.length > MEMBERSHIP_PAGE_SIZE) throw invalidResponse();
  if (
    state.membershipHint !== undefined &&
    pageNumber > 1 &&
    !state.membershipPage &&
    !rows.some((row) => String(row.id) === source.remoteId)
  ) {
    state.membershipHint = undefined;
    state.membershipPage = 1;
    return { events: [], nextCursor: encode(state) };
  }
  const selected = rows.findIndex((row) => String(row.id) === source.remoteId);
  const foundFullname = selected >= 0 ? rows[selected].full_name : null;
  const fullname = typeof foundFullname === 'string' ? foundFullname : null;
  if (fullname === null) {
    // A positive hint is only a fast path. If it misses, restart from page one immediately.
    const next = checkedNext(membershipResponse, [reposPath], MEMBERSHIP_PAGE_SIZE);
    if (next) {
      const nextUrl = resumeUrl(next, [reposPath], MEMBERSHIP_PAGE_SIZE);
      const nextPage = Number(nextUrl.searchParams.get('page'));
      if (!Number.isSafeInteger(nextPage) || nextPage <= pageNumber)
        throw new Error('GitHub returned an invalid pagination link.');
      state.membershipPage = nextPage;
      state.membershipHint = undefined;
      return { events: [], nextCursor: encode(state) };
    }
    if (pageNumber > 1) {
      // Membership may have shifted while a long scan was in progress; retry once from the start.
      state.membershipPage = 1;
      state.membershipHint = undefined;
      return { events: [], nextCursor: encode(state) };
    }
    throw new Error('Selected GitHub repository is no longer available.');
  }
  state.membershipPage = undefined;
  state.membershipHint = pageNumber;
  if (
    !fullname ||
    !/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(fullname) ||
    fullname.endsWith('/.') ||
    fullname.endsWith('/..')
  )
    throw new Error('Selected GitHub repository is no longer available.');
  const [owner, repo] = fullname.split('/').map(encodeURIComponent);
  const issuesPath = `/repos/${owner}/${repo}/issues`;
  const numericIssuesPath = `/repositories/${source.remoteId}/issues`;
  const renamed = Boolean(state.fullname && state.fullname !== fullname);
  const isInitial =
    input.cursor === null || !state.fullname || renamed || state.issuePageSize !== ISSUE_PAGE_SIZE;
  if (isInitial) {
    state.issues = null;
    state.pending = [];
    state.events = null;
    state.issuePageSize = ISSUE_PAGE_SIZE;
  }
  // Validate membership before migrating a legacy issue cursor. Restarting this same fixed
  // window at the smaller page size may replay issues, which D1 deduplicates by stable ID.
  state.fullname = fullname;
  if (isInitial) {
    const first = url(issuesPath);
    first.searchParams.set('since', new Date(window.from).toISOString());
    first.searchParams.set('sort', 'updated');
    first.searchParams.set('direction', 'asc');
    first.searchParams.set('state', 'all');
    first.searchParams.set('per_page', String(ISSUE_PAGE_SIZE));
    state.issuePageSize = ISSUE_PAGE_SIZE;
    state.issues = first.toString();
  }
  // Each call performs at most one evidence-page request and persists its continuation.
  if (state.pending.length) {
    const number = state.pending[0];
    const eventPath = `${issuesPath}/${number}/events`;
    const numericEventPath = `${numericIssuesPath}/${number}/events`;
    const response = await get(
      state.events
        ? resumeUrl(state.events, [eventPath, numericEventPath], 16)
        : url(`${eventPath}?per_page=${EVENT_PAGE_SIZE}`),
    );
    const body = Option.getOrThrowWith(
      Schema.decodeUnknownOption(eventPageSchema)(await evidenceJson(response)),
      invalidResponse,
    );
    if (body.length > EVENT_PAGE_SIZE) throw invalidResponse();
    const events = body.flatMap((event) => {
      const time = Date.parse(event.created_at);
      if (time < window.from || time > window.through) return [];
      const actor =
        event.actor && typeof event.actor === 'object' && 'id' in event.actor ? event.actor.id : null;
      const id = `github-event:${event.id}`;
      return [
        {
          id,
          occurredAt: time,
          actorId: typeof actor === 'number' && Number.isSafeInteger(actor) ? String(actor) : null,
          action: event.event,
          objectId: `${source.remoteId}#${number}`,
          objectLabel: `Issue #${number}`,
          url: safeEvidenceUrl(event.html_url),
        },
      ];
    });
    const next = checkedNext(response, [eventPath, numericEventPath], EVENT_PAGE_SIZE);
    if (next) state.events = next;
    else {
      state.events = null;
      state.pending.shift();
    }
    return { events, nextCursor: encode(state) };
  }
  if (!state.issues) return { events: [], nextCursor: null };
  const issueUrl = resumeUrl(state.issues, [issuesPath, numericIssuesPath], ISSUE_PAGE_SIZE);
  const response = await get(issueUrl);
  const body = Option.getOrThrowWith(
    Schema.decodeUnknownOption(issuePageSchema)(await evidenceJson(response)),
    invalidResponse,
  );
  if (body.length > ISSUE_PAGE_SIZE) throw new Error('GitHub returned too many issues in one page.');
  state.pending = body.map((row) => row.number);
  const next = checkedNext(response, [issuesPath, numericIssuesPath], ISSUE_PAGE_SIZE);
  state.issues = next;
  // Issues can be updated after the fixed window; events are independently filtered by occurredAt.
  return { events: [], nextCursor: encode(state) };
}

function safeEvidenceUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && u.hostname === 'github.com' && !u.username && !u.password
      ? u.toString()
      : null;
  } catch {
    return null;
  }
}

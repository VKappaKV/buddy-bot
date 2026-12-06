import type { EvidencePage, EvidenceSource, EvidenceWindow } from '../integration/evidence/model.ts';

const API = 'https://api.github.com';
const VERSION = '2026-03-10';
const MEMBERSHIP_PAGE_SIZE = 100;
const ISSUE_PAGE_SIZE = 32;
const EVENT_PAGE_SIZE = 16;

type State = {
  issues: string | null;
  pending: number[];
  events: string | null;
  fullname?: string;
  membershipPage?: number;
  membershipHint?: number;
  issuePageSize?: number;
};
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
    const v = JSON.parse(atob(cursor)) as State;
    if (
      (v.issues !== null && typeof v.issues !== 'string') ||
      !Array.isArray(v.pending) ||
      v.pending.some((n) => !Number.isSafeInteger(n) || n < 1) ||
      (v.events !== null && typeof v.events !== 'string') ||
      (v.fullname !== undefined && typeof v.fullname !== 'string') ||
      (v.membershipPage !== undefined && (!Number.isSafeInteger(v.membershipPage) || v.membershipPage < 1)) ||
      (v.membershipHint !== undefined && (!Number.isSafeInteger(v.membershipHint) || v.membershipHint < 1)) ||
      (v.issuePageSize !== undefined && v.issuePageSize !== ISSUE_PAGE_SIZE)
    )
      throw new Error();
    // Historical cursors carried accepted event IDs; D1 now owns durable deduplication.
    delete (v as State & { accepted?: unknown }).accepted;
    return v;
  } catch {
    throw new Error('Invalid GitHub evidence cursor.');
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
  const membershipBody = (await membershipResponse.json()) as { repositories?: unknown };
  if (!Array.isArray(membershipBody.repositories))
    throw new Error('GitHub returned an invalid repository list.');
  const rows = membershipBody.repositories as Array<Record<string, unknown>>;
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
    const body = (await response.json()) as unknown;
    if (!Array.isArray(body)) throw new Error('GitHub returned invalid issue events.');
    const events = body.flatMap((raw) => {
      if (!raw || typeof raw !== 'object') return [];
      const event = raw as Record<string, unknown>;
      const time = typeof event.created_at === 'string' ? Date.parse(event.created_at) : NaN;
      if (
        !Number.isSafeInteger(event.id) ||
        !Number.isFinite(time) ||
        time < window.from ||
        time > window.through ||
        typeof event.event !== 'string'
      )
        return [];
      const actor =
        event.actor && typeof event.actor === 'object' ? (event.actor as Record<string, unknown>).id : null;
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
  const body = (await response.json()) as unknown;
  if (!Array.isArray(body)) throw new Error('GitHub returned an invalid issues list.');
  state.pending = body.flatMap((row: unknown) =>
    row &&
    typeof row === 'object' &&
    Number.isSafeInteger((row as Record<string, unknown>).number) &&
    ((row as Record<string, unknown>).number as number) > 0
      ? [(row as { number: number }).number]
      : [],
  );
  if (state.pending.length > ISSUE_PAGE_SIZE) throw new Error('GitHub returned too many issues in one page.');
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

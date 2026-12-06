import assert from 'node:assert/strict';
import { test } from 'vitest';
import { fetchGithubEvidencePage, GithubEvidenceError } from '../../src/github/evidence.ts';
import type { EvidenceSource } from '../../src/integration/evidence/model.ts';

const source: EvidenceSource = {
  provider: 'github',
  kind: 'repository',
  remoteId: '42',
  parentId: '7',
  label: 'Old/name',
  accountId: '1',
  connectionRevision: 1,
  selectionGeneration: 1,
  selectionRevision: 1,
};
const window = { from: Date.parse('2026-01-01T00:00:00Z'), through: Date.parse('2026-01-31T23:59:59Z') };
const response = (body: unknown, headers?: HeadersInit, status = 200) =>
  new Response(JSON.stringify(body), { status, headers });
const repo = (id: number, full_name: string) => response({ repositories: [{ id, full_name }] });

test('resolves current fullname by numeric installation repository ID and pages issue events', async () => {
  const seen: string[] = [];
  const fetcher: typeof fetch = async (input) => {
    const u = new URL(String(input));
    seen.push(u.pathname + u.search);
    if (u.pathname.endsWith('/repositories')) return repo(42, 'new-owner/new-repo');
    if (u.pathname.endsWith('/issues')) return response([{ number: 9, user: { id: 888 } }]);
    return response([
      {
        id: 101,
        event: 'closed',
        created_at: '2026-01-05T00:00:00Z',
        actor: { id: 77 },
        html_url: 'https://github.com/new-owner/new-repo/issues/9#event-101',
      },
      { id: 102, event: 'assigned', created_at: '2026-02-01T00:00:00Z', actor: { id: 88 } },
      { id: 103, event: 'reopened', created_at: '2026-01-07T00:00:00Z', actor: null, author: { id: 999 } },
    ]);
  };
  let cursor: string | null = null;
  const all = [];
  for (let i = 0; i < 10; i++) {
    const page = await fetchGithubEvidencePage({ source, accessToken: 'secret', window, cursor, fetcher });
    all.push(...page.events);
    cursor = page.nextCursor;
    if (!cursor) break;
  }
  assert.equal(seen[1]?.startsWith('/repos/new-owner/new-repo/issues?'), true);
  assert.deepEqual(
    all.map((e) => [e.id, e.actorId]),
    [
      ['github-event:101', '77'],
      ['github-event:103', null],
    ],
  );
  assert.equal(all[0]?.objectLabel, 'Issue #9');
  assert.equal(all[0]?.url?.includes('event-101'), true);
  assert.equal(cursor, null);
});

test('finds a page-one target without following membership Link and never reads evidence before membership', async () => {
  const calls: string[] = [];
  const page = await fetchGithubEvidencePage({
    source,
    accessToken: 'secret',
    window,
    cursor: null,
    fetcher: async (input) => {
      const u = new URL(String(input));
      calls.push(u.pathname + u.search);
      if (u.pathname.endsWith('/repositories'))
        return response(
          { repositories: [{ id: 42, full_name: 'owner/repo' }] },
          {
            Link: '<https://api.github.com/user/installations/7/repositories?page=2&per_page=100>; rel="next"',
          },
        );
      return response([]);
    },
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0]?.includes('page=1'), true);
  assert.equal(calls[1]?.startsWith('/repos/owner/repo/issues?'), true);
  assert.ok(page.nextCursor);
});

test('discovers selected repository on page 21, revalidates that page, and terminates', async () => {
  const membershipPages: number[] = [];
  const fetcher: typeof fetch = async (input) => {
    const u = new URL(String(input));
    if (u.pathname.endsWith('/repositories')) {
      const n = Number(u.searchParams.get('page'));
      membershipPages.push(n);
      const headers: HeadersInit =
        n < 21
          ? {
              Link: `<https://api.github.com/user/installations/7/repositories?page=${n + 1}&per_page=100>; rel="next"`,
            }
          : {};
      return response({ repositories: n === 21 ? [{ id: 42, full_name: 'owner/repo' }] : [] }, headers);
    }
    if (u.pathname.endsWith('/issues') && !u.pathname.includes('/events')) return response([{ number: 9 }]);
    if (u.pathname.endsWith('/events')) {
      const n = Number(u.searchParams.get('page') ?? '1');
      return response(
        [{ id: n, event: 'closed', created_at: '2026-01-05T00:00:00Z' }],
        n < 4
          ? {
              Link: `<https://api.github.com/repos/owner/repo/issues/9/events?page=${n + 1}&per_page=16>; rel="next"`,
            }
          : {},
      );
    }
    return response([]);
  };
  let cursor: string | null = null;
  for (let i = 1; i <= 21; i++) {
    const before = membershipPages.length;
    const page = await fetchGithubEvidencePage({ source, accessToken: 'secret', window, cursor, fetcher });
    assert.equal(membershipPages.length - before, 1);
    cursor = page.nextCursor;
  }
  assert.deepEqual(
    membershipPages,
    Array.from({ length: 21 }, (_, i) => i + 1),
  );
  assert.ok(cursor);
  let finalCursor: string | null = cursor;
  for (let i = 0; i < 5 && finalCursor; i++) {
    const before = membershipPages.length;
    const evidence = await fetchGithubEvidencePage({
      source,
      accessToken: 'secret',
      window,
      cursor: finalCursor,
      fetcher,
    });
    assert.equal(membershipPages.length - before, 1);
    finalCursor = evidence.nextCursor;
  }
  assert.equal(finalCursor, null);
  assert.deepEqual(membershipPages.slice(21), [21, 21, 21, 21, 21]);
});

test('accepts old cursors and resets an expired membership scan to page one', async () => {
  const old = btoa(JSON.stringify({ issues: null, pending: [], events: null }));
  const pages: number[] = [];
  const fetcher: typeof fetch = async (input) => {
    const u = new URL(String(input));
    if (u.pathname.endsWith('/repositories')) {
      const n = Number(u.searchParams.get('page'));
      pages.push(n);
      return n === 1
        ? response(
            { repositories: [] },
            {
              Link: '<https://api.github.com/user/installations/7/repositories?page=2&per_page=100>; rel="next"',
            },
          )
        : response({ repositories: [] });
    }
    throw new Error('Evidence must wait for membership');
  };
  const first = await fetchGithubEvidencePage({
    source,
    accessToken: 'secret',
    window,
    cursor: old,
    fetcher,
  });
  const reset = await fetchGithubEvidencePage({
    source,
    accessToken: 'secret',
    window,
    cursor: first.nextCursor,
    fetcher,
  });
  assert.deepEqual(pages, [1, 2]);
  assert.ok(reset.nextCursor);
  assert.equal(JSON.parse(atob(reset.nextCursor!)).membershipPage, 1);
  assert.equal(JSON.parse(atob(reset.nextCursor!)).membershipHint, undefined);
});

test('restarts from page one when the hinted membership page no longer contains the repository', async () => {
  const pages: number[] = [];
  const cursor = btoa(JSON.stringify({ issues: null, pending: [], events: null, membershipHint: 21 }));
  const result = await fetchGithubEvidencePage({
    source,
    accessToken: 'secret',
    window,
    cursor,
    fetcher: async (input) => {
      const u = new URL(String(input));
      const n = Number(u.searchParams.get('page'));
      pages.push(n);
      return n === 21
        ? response({ repositories: [] })
        : response({ repositories: [{ id: 42, full_name: 'owner/repo' }] });
    },
  });
  assert.deepEqual(pages, [21]);
  assert.ok(result.nextCursor);
  const state = JSON.parse(atob(result.nextCursor!));
  assert.equal(state.membershipHint, undefined);
  assert.equal(state.membershipPage, 1);
  const restarted = await fetchGithubEvidencePage({
    source,
    accessToken: 'secret',
    window,
    cursor: result.nextCursor,
    fetcher: async (input) => {
      const u = new URL(String(input));
      if (u.pathname.endsWith('/repositories')) {
        const n = Number(u.searchParams.get('page'));
        pages.push(n);
        return response({ repositories: [{ id: 42, full_name: 'owner/repo' }] });
      }
      return response([]);
    },
  });
  assert.deepEqual(pages, [21, 1]);
  assert.ok(restarted.nextCursor);
});

test('continues past an empty final issue page and visits each pending issue once', async () => {
  const calls: string[] = [];
  const fetcher: typeof fetch = async (input) => {
    const u = new URL(String(input));
    calls.push(u.pathname + u.search);
    if (u.pathname.endsWith('/repositories')) return repo(42, 'new-owner/new-repo');
    if (u.pathname.endsWith('/issues')) {
      if (u.searchParams.get('page') === '2') return response([], { Link: '' });
      return response([{ number: 8 }, { number: 9 }], {
        Link: '<https://api.github.com/repos/new-owner/new-repo/issues?page=2&per_page=32>; rel="next"',
      });
    }
    return response([]);
  };
  let cursor: string | null = null;
  const pages = [];
  for (let i = 0; i < 8; i++) {
    const page = await fetchGithubEvidencePage({ source, accessToken: 'secret', window, cursor, fetcher });
    pages.push(page);
    cursor = page.nextCursor;
    if (!cursor) break;
  }
  assert.equal(calls.filter((p) => p.includes('/issues?')).length, 2);
  assert.equal(calls.filter((p) => p.endsWith('/8/events?per_page=16')).length, 1);
  assert.equal(calls.filter((p) => p.endsWith('/9/events?per_page=16')).length, 1);
  assert.equal(cursor, null);
  assert.ok(pages.some((p) => p.events.length === 0 && p.nextCursor));
});

test('follows GitHub numeric repository pagination links without changing page size or skipping issues', async () => {
  const seen: URL[] = [];
  const fetcher: typeof fetch = async (input) => {
    const u = new URL(String(input));
    seen.push(u);
    if (u.pathname.endsWith('/repositories')) return repo(42, 'new-owner/new-repo');
    if (u.pathname.endsWith('/issues') && !u.pathname.includes('/events')) {
      assert.equal(u.searchParams.get('per_page'), '32');
      if (u.searchParams.get('page') === '2') return response([{ number: 12 }]);
      return response([{ number: 11 }], {
        Link: '<https://api.github.com/repositories/42/issues?page=2&per_page=32>; rel="next"',
      });
    }
    if (u.pathname.endsWith('/events')) {
      assert.equal(u.searchParams.get('per_page'), '16');
      return response([
        {
          id: Number(u.pathname.includes('/11/') ? 111 : 112),
          event: 'closed',
          created_at: '2026-01-05T00:00:00Z',
        },
      ]);
    }
    throw new Error(`Unexpected request: ${u}`);
  };
  let cursor: string | null = null;
  const ids: string[] = [];
  for (let i = 0; i < 10; i++) {
    const page = await fetchGithubEvidencePage({ source, accessToken: 'secret', window, cursor, fetcher });
    ids.push(...page.events.map((event) => event.id));
    cursor = page.nextCursor;
    if (!cursor) break;
  }
  assert.deepEqual(ids, ['github-event:111', 'github-event:112']);
  assert.ok(seen.some((u) => u.pathname === '/repositories/42/issues' && u.searchParams.get('page') === '2'));
  assert.ok(seen.every((u) => u.origin === 'https://api.github.com'));
});

test('bounds long issue cursors and safely restarts a legacy in-progress issue scan', async () => {
  const fullname = `${'o'.repeat(39)}/${'r'.repeat(100)}`;
  const issueNumbers = Array.from({ length: 32 }, (_, i) => Number.MAX_SAFE_INTEGER - i);
  const issueCalls: URL[] = [];
  const issueFetcher: typeof fetch = async (input) => {
    const u = new URL(String(input));
    if (u.pathname.endsWith('/repositories')) return repo(42, fullname);
    if (u.pathname.endsWith('/issues') && !u.pathname.includes('/events')) {
      issueCalls.push(u);
      assert.equal(u.searchParams.get('per_page'), '32');
      return response(
        issueNumbers.map((number) => ({ number })),
        {
          Link: `<https://api.github.com/repos/${fullname}/issues?page=2&per_page=32>; rel="next"`,
        },
      );
    }
    if (u.pathname.endsWith('/events'))
      return response([], {
        Link: `<https://api.github.com${u.pathname}?page=2&per_page=16>; rel="next"`,
      });
    throw new Error(`Unexpected request: ${u}`);
  };
  let page = await fetchGithubEvidencePage({
    source,
    accessToken: 'secret',
    window,
    cursor: null,
    fetcher: issueFetcher,
  });
  assert.ok(page.nextCursor);
  assert.ok(page.nextCursor!.length < 2000, `cursor was ${page.nextCursor!.length} characters`);
  let state = JSON.parse(atob(page.nextCursor!));
  assert.equal(state.issuePageSize, 32);
  assert.equal(state.pending.length, 32);
  assert.ok(
    page.nextCursor!.length < 2000,
    `combined issue cursor was ${page.nextCursor!.length} characters`,
  );

  const legacyUnmarked = btoa(
    JSON.stringify({
      issues: `https://api.github.com/repos/${fullname}/issues?since=${encodeURIComponent(new Date(window.from).toISOString())}&sort=updated&direction=asc&state=all&per_page=100&page=3`,
      pending: [Number.MAX_SAFE_INTEGER],
      events: null,
      fullname: 'owner/repo',
    }),
  );
  const restarted = await fetchGithubEvidencePage({
    source,
    accessToken: 'secret',
    window,
    cursor: legacyUnmarked,
    fetcher: issueFetcher,
  });
  assert.ok(restarted.nextCursor);
  assert.equal(issueCalls.at(-1)?.searchParams.get('page'), null);
  assert.equal(issueCalls.at(-1)?.searchParams.get('per_page'), '32');
  assert.equal(issueCalls.at(-1)?.searchParams.get('since'), new Date(window.from).toISOString());
  const restartedState = JSON.parse(atob(restarted.nextCursor!));
  assert.equal(restartedState.issuePageSize, 32);
  assert.equal(restartedState.pending.length, 32);

  const legacy = btoa(
    JSON.stringify({
      issues: `https://api.github.com/repos/owner/repo/issues?since=${encodeURIComponent(new Date(window.from).toISOString())}&sort=updated&direction=asc&state=all&per_page=100&page=3`,
      pending: [Number.MAX_SAFE_INTEGER],
      events: `https://api.github.com/repos/${fullname}/issues/${Number.MAX_SAFE_INTEGER}/events?page=2&per_page=16`,
      fullname,
    }),
  );
  page = await fetchGithubEvidencePage({
    source,
    accessToken: 'secret',
    window,
    cursor: legacy,
    fetcher: issueFetcher,
  });
  state = JSON.parse(atob(page.nextCursor!));
  assert.equal(state.issuePageSize, 32);
  assert.equal(state.pending.length, 32);
  assert.equal(state.events, null);
  assert.equal(issueCalls.at(-1)?.searchParams.get('page'), null);
  assert.equal(issueCalls.at(-1)?.searchParams.get('per_page'), '32');
  assert.equal(issueCalls.at(-1)?.searchParams.get('since'), new Date(window.from).toISOString());
  assert.ok(page.nextCursor!.length < 2000);
  assert.ok(issueCalls.length >= 3, 'legacy cursors must make a fresh issue request');
});

test('restarts the fixed window after a rename and returns stable IDs for D1 deduplication', async () => {
  let fullname = 'old-owner/old-repo';
  const seen: URL[] = [];
  const fetcher: typeof fetch = async (input) => {
    const u = new URL(String(input));
    seen.push(u);
    if (u.pathname.endsWith('/repositories')) return repo(42, fullname);
    if (u.pathname.endsWith('/issues') && !u.pathname.includes('/events')) return response([{ number: 9 }]);
    if (u.pathname.endsWith('/events')) {
      if (u.searchParams.get('page') === '2')
        return response([{ id: 102, event: 'closed', created_at: '2026-01-06T00:00:00Z' }]);
      return response([{ id: 101, event: 'assigned', created_at: '2026-01-05T00:00:00Z' }], {
        Link: `<https://api.github.com/repos/${fullname}/issues/9/events?page=2&per_page=16>; rel="next"`,
      });
    }
    throw new Error(`Unexpected request: ${u}`);
  };
  const first = await fetchGithubEvidencePage({
    source,
    accessToken: 'secret',
    window,
    cursor: null,
    fetcher,
  });
  const partial = await fetchGithubEvidencePage({
    source,
    accessToken: 'secret',
    window,
    cursor: first.nextCursor,
    fetcher,
  });
  assert.deepEqual(
    partial.events.map((event) => event.id),
    ['github-event:101'],
  );
  assert.ok(partial.nextCursor);

  fullname = 'new-owner/new-repo';
  const resumed = await fetchGithubEvidencePage({
    source,
    accessToken: 'secret',
    window,
    cursor: partial.nextCursor,
    fetcher,
  });
  assert.equal(resumed.events.length, 0);
  assert.ok(resumed.nextCursor);
  assert.ok(
    seen.some(
      (u) =>
        u.pathname === '/repos/new-owner/new-repo/issues' &&
        u.searchParams.get('since') === new Date(window.from).toISOString(),
    ),
  );
  const continued = await fetchGithubEvidencePage({
    source,
    accessToken: 'secret',
    window,
    cursor: resumed.nextCursor,
    fetcher,
  });
  assert.deepEqual(
    continued.events.map((event) => event.id),
    ['github-event:101'],
  );
  assert.ok(continued.nextCursor);
  assert.ok(seen.some((u) => u.pathname === '/repos/new-owner/new-repo/issues/9/events'));
  const final = await fetchGithubEvidencePage({
    source,
    accessToken: 'secret',
    window,
    cursor: continued.nextCursor,
    fetcher,
  });
  assert.deepEqual(
    final.events.map((event) => event.id),
    ['github-event:102'],
  );
  assert.ok(
    seen.every(
      (u) =>
        u.searchParams.get('since') === null ||
        u.searchParams.get('since') === new Date(window.from).toISOString(),
    ),
  );
});

test('keeps cursors bounded across many event pages and strips legacy accepted IDs', async () => {
  const numbers = Array.from({ length: 30 }, (_, i) => i + 1);
  let eventPage = 0;
  let cursor: string | null = btoa(
    JSON.stringify({
      issues:
        'https://api.github.com/repos/owner/repo/issues?since=2026-01-01T00%3A00%3A00.000Z&sort=updated&direction=asc&state=all&per_page=32',
      pending: [],
      events: null,
      fullname: 'owner/repo',
      accepted: Array.from({ length: 5000 }, (_, i) => `old-${i}`),
      issuePageSize: 32,
    }),
  );
  const sizes: number[] = [];
  const fetcher: typeof fetch = async (input) => {
    const u = new URL(String(input));
    if (u.pathname.endsWith('/repositories')) return repo(42, 'owner/repo');
    if (u.pathname.endsWith('/issues') && !u.pathname.includes('/events'))
      return response(numbers.map((number) => ({ number })));
    if (u.pathname.endsWith('/events')) {
      eventPage++;
      const number = Number(u.pathname.split('/').at(-2));
      const headers: HeadersInit = {};
      if (number === 1 && eventPage < numbers.length) {
        headers.Link = `<https://api.github.com/repos/owner/repo/issues/${number}/events?page=${eventPage + 1}&per_page=16>; rel="next"`;
      }
      return response([{ id: eventPage, event: 'closed', created_at: '2026-01-05T00:00:00Z' }], headers);
    }
    throw new Error(`Unexpected request: ${u}`);
  };
  for (let i = 0; i < 70; i++) {
    const page = await fetchGithubEvidencePage({ source, accessToken: 'secret', window, cursor, fetcher });
    cursor = page.nextCursor;
    if (cursor) {
      sizes.push(cursor.length);
      const state = JSON.parse(atob(cursor));
      assert.equal(state.accepted, undefined);
    }
    if (!cursor) break;
  }
  assert.ok(eventPage >= numbers.length);
  assert.ok(Math.max(...sizes) <= 2000, `largest cursor was ${Math.max(...sizes)} characters`);
});

test('rejects a selected repository missing from current installation membership', async () => {
  await assert.rejects(
    fetchGithubEvidencePage({
      source,
      accessToken: 'secret',
      window,
      cursor: null,
      fetcher: async () => repo(43, 'stale/name'),
    }),
    /no longer available/,
  );
});

test('validates pagination links and maps bad authorization without exposing tokens', async () => {
  let count = 0;
  const malicious: typeof fetch = async () => {
    count++;
    return response({ repositories: [] }, { Link: '<https://evil.example/steal>; rel="next"' });
  };
  await assert.rejects(
    fetchGithubEvidencePage({ source, accessToken: 'do-not-leak', window, cursor: null, fetcher: malicious }),
    /unsafe pagination/,
  );
  const unauthorized: typeof fetch = async () => response({}, undefined, 401);
  await assert.rejects(
    fetchGithubEvidencePage({
      source,
      accessToken: 'do-not-leak',
      window,
      cursor: null,
      fetcher: unauthorized,
    }),
    (error: Error) =>
      !error.message.includes('do-not-leak') &&
      error instanceof GithubEvidenceError &&
      error.code === 'unauthorized',
  );
  assert.equal(count, 1);
});

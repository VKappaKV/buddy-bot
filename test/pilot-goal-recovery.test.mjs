import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { run } from '../scripts/pilot-goal-recovery.mjs';

const account = 'a'.repeat(32);
const source = '11111111-1111-4111-8111-111111111111';
const target = '22222222-2222-4222-8222-222222222222';
const goalId = 'goal-1';
const owner = 'owner-1';
const date = '2026-01-02T03:04:05.000Z';
const reminderOccurrence = {
  owner,
  id: `${owner}:2026-01-02:09:30`,
  localDate: '2026-01-02',
  slot: '09:30',
  instant: '2026-01-02T08:30:00.000Z',
};
const reminderSettings = {
  policy: { owner, timeZone: 'Europe/Rome', weekdays: [1, 2, 3, 4, 5], slots: ['09:30'] },
  paused: false,
};
const reminderSnapshot = {
  settings: { version: 1, json: JSON.stringify(reminderSettings) },
  mutations: [{ commandId: 'command-1', version: 1 }],
  claims: [
    {
      occurrenceId: reminderOccurrence.id,
      generation: 1,
      occurrenceJson: JSON.stringify(reminderOccurrence),
      claimedAt: '2026-01-02T08:30:00.000Z',
      outcome: null,
      recordedAt: null,
    },
  ],
};
const reminderRow = (snapshot) => ({
  version: snapshot.settings?.version ?? null,
  settings_json: snapshot.settings?.json ?? null,
  mutations_json: JSON.stringify(snapshot.mutations),
  claims_json: JSON.stringify(snapshot.claims),
  mutation_count: snapshot.mutations.length,
  claim_count: snapshot.claims.length,
});
const argv = (command, extra = []) => [
  command,
  '--account',
  account,
  '--source',
  source,
  '--owner',
  owner,
  '--manifest',
  'mock-manifest.json',
  ...extra,
];

function fileMock() {
  let contents = '';
  return {
    open: async (_path, flags, mode) => {
      assert.equal(flags, 'wx');
      assert.equal(mode, 0o600);
      return {
        writeFile: async (value) => {
          contents = value;
        },
        close: async () => {},
      };
    },
    readFile: async () => contents,
    get contents() {
      return contents;
    },
  };
}

describe('pilot goal recovery', () => {
  it('rejects a malformed reminder snapshot before target access', async () => {
    const file = fileMock();
    await file.open('mock-manifest.json', 'wx', 0o600).then((f) =>
      f
        .writeFile(
          JSON.stringify({
            version: 1,
            kind: 'reminder-recovery',
            accountId: account,
            sourceDatabaseId: source,
            ownerId: owner,
            snapshot: { settings: null, mutations: [], claims: [{ invalid: true }] },
          }),
        )
        .then(() => f.close()),
    );
    let called = false;
    assert.deepEqual(
      await run(
        argv('apply-reminders', ['--target', target, '--apply']),
        { CF_D1_RECOVERY_TOKEN: 'token' },
        {
          readFile: file.readFile,
          transport: async () => {
            called = true;
            return [];
          },
        },
      ),
      { success: false, status: 'conflict' },
    );
    assert.equal(called, false);
  });

  it('rejects a reminder snapshot for a different owner before target access', async () => {
    await assert.rejects(
      run(
        argv('apply-reminders', ['--target', target, '--apply']),
        { CF_D1_RECOVERY_TOKEN: 'token' },
        {
          readFile: async () =>
            JSON.stringify({
              version: 1,
              kind: 'reminder-recovery',
              accountId: account,
              sourceDatabaseId: source,
              ownerId: 'other-owner',
              snapshot: reminderSnapshot,
            }),
          transport: async () => {
            throw new Error('Unexpected target access');
          },
        },
      ),
      /does not match the requested owner/,
    );
  });

  it('requires an isolated target and --apply for reminder restore', async () => {
    for (const [extra, expected] of [
      [['--target', source, '--apply'], /Source and target must differ/],
      [['--target', target], /Apply requires --apply/],
    ]) {
      let called = false;
      await assert.rejects(
        run(
          argv('apply-reminders', extra),
          {},
          {
            transport: async () => {
              called = true;
              return [];
            },
          },
        ),
        expected,
      );
      assert.equal(called, false);
    }
  });

  it('exports a nonempty source-only reminder snapshot through the production helper', async () => {
    const file = fileMock();
    const calls = [];
    const result = await run(
      argv('export-reminders'),
      { CF_D1_RECOVERY_TOKEN: 'fake-token' },
      {
        open: file.open,
        fetchImpl: async (url, init) => {
          calls.push({ url, init });
          const row = reminderRow(reminderSnapshot);
          return new Response(
            JSON.stringify({ success: true, result: [{ success: true, results: [row] }] }),
            {
              status: 200,
            },
          );
        },
      },
    );
    assert.deepEqual(result, { exported: { settings: 1, mutations: 1, claims: 1, configured: true } });
    assert.equal(calls.length, 1);
    assert.ok(calls.every(({ url }) => url.endsWith(`/d1/database/${source}/query`)));
    const body = JSON.parse(file.contents);
    assert.deepEqual(body, {
      version: 1,
      kind: 'reminder-recovery',
      accountId: account,
      sourceDatabaseId: source,
      ownerId: owner,
      snapshot: reminderSnapshot,
    });
    assert.ok(calls.every(({ init }) => init.headers.authorization === 'Bearer fake-token'));
    assert.equal(file.contents.includes('fake-token'), false);
  });

  it('applies a nonempty older reminder snapshot only to the isolated target through the production helper', async () => {
    const targetSnapshot = {
      settings: reminderSnapshot.settings,
      mutations: reminderSnapshot.mutations,
      claims: [],
    };
    const latestSnapshot = {
      ...reminderSnapshot,
      settings: { version: 2, json: JSON.stringify({ ...reminderSettings, paused: true }) },
      mutations: [...reminderSnapshot.mutations, { commandId: 'pause-after-backup', version: 2 }],
    };
    const file = fileMock();
    await file.open('mock-manifest.json', 'wx', 0o600).then((f) =>
      f
        .writeFile(
          JSON.stringify({
            version: 1,
            kind: 'reminder-recovery',
            accountId: account,
            sourceDatabaseId: source,
            ownerId: owner,
            snapshot: latestSnapshot,
          }),
        )
        .then(() => f.close()),
    );
    const calls = [];
    let read = 0;
    const result = await run(
      argv('apply-reminders', ['--target', target, '--apply']),
      { CF_D1_RECOVERY_TOKEN: 'fake-token' },
      {
        readFile: file.readFile,
        fetchImpl: async (url, init) => {
          calls.push({ url, init });
          const payload = JSON.parse(init.body);
          let result;
          if (payload.sql) {
            read++;
            result = [
              { success: true, results: [reminderRow(read === 1 ? targetSnapshot : latestSnapshot)] },
            ];
          } else {
            result = payload.batch.map(() => ({ success: true, meta: { changes: 1 } }));
          }
          return new Response(JSON.stringify({ success: true, result }), { status: 200 });
        },
      },
    );
    assert.deepEqual(result, { success: true, status: 'applied' });
    assert.equal(read, 2);
    assert.equal(calls.length, 3);
    assert.ok(calls.every(({ url }) => url.endsWith(`/d1/database/${target}/query`)));
    const batch = JSON.parse(calls[1].init.body).batch;
    assert.equal(batch.length, 4);
    assert.match(batch[0].sql, /stale reminder recovery target/);
    assert.ok(batch.slice(1).every((statement) => /(?:INSERT INTO|UPDATE) reminder_/.test(statement.sql)));
    assert.ok(batch.every((statement) => statement.params.includes(owner)));
  });

  it('exports more than 500 reminder mutations without truncation', async () => {
    const file = fileMock();
    const calls = [];
    const mutations = Array.from({ length: 501 }, (_, i) => ({ commandId: `command-${i}`, version: i + 1 }));
    const snapshot = {
      ...reminderSnapshot,
      settings: { ...reminderSnapshot.settings, version: mutations.length },
      mutations,
    };
    const result = await run(
      argv('export-reminders'),
      { CF_D1_RECOVERY_TOKEN: 'fake-token' },
      {
        open: file.open,
        fetchImpl: async (url, init) => {
          calls.push({ url, init });
          return new Response(
            JSON.stringify({
              success: true,
              result: [{ success: true, results: [reminderRow(snapshot)] }],
            }),
            { status: 200 },
          );
        },
      },
    );
    assert.deepEqual(result, {
      exported: { settings: 1, mutations: 501, claims: 1, configured: true },
    });
    assert.equal(calls.length, 1);
    assert.ok(calls.every(({ url }) => url.endsWith(`/d1/database/${source}/query`)));
    assert.equal(calls[0].init.headers.authorization, 'Bearer fake-token');
    const body = JSON.parse(file.contents);
    assert.equal(body.snapshot.settings.version, 501);
    assert.deepEqual(body.snapshot.mutations, mutations);
  });

  it('does not open a reminder export when its UTF-8 snapshot exceeds the byte limit', async () => {
    let opened = false;
    const largeId = '🧪'.repeat(400_000);
    assert.ok(Buffer.byteLength(largeId, 'utf8') < 2_000_000);
    const mutations = [
      { commandId: `${largeId}a`, version: 1 },
      { commandId: `${largeId}b`, version: 2 },
    ];
    const mutationsJson = JSON.stringify(mutations);
    assert.ok(Buffer.byteLength(mutationsJson, 'utf8') > 1_900_000);
    await assert.rejects(
      run(
        argv('export-reminders'),
        { CF_D1_RECOVERY_TOKEN: 'fake-token' },
        {
          open: async () => {
            opened = true;
            throw new Error('Unexpected manifest write');
          },
          fetchImpl: async () =>
            new Response(
              JSON.stringify({
                success: true,
                result: [
                  {
                    success: true,
                    results: [
                      {
                        ...reminderRow({
                          ...reminderSnapshot,
                          settings: { ...reminderSnapshot.settings, version: 2 },
                          mutations,
                        }),
                        mutations_json: mutationsJson,
                      },
                    ],
                  },
                ],
              }),
              { status: 200 },
            ),
        },
      ),
      /reminder recovery/i,
    );
    assert.equal(opened, false);
  });

  it('exports only the requested owner scope and binds account/source in the manifest', async () => {
    const file = fileMock();
    let payload;
    const result = await run(
      argv('export'),
      { CF_D1_RECOVERY_TOKEN: 'never-output' },
      {
        open: file.open,
        transport: async (request) => {
          payload = request;
          return [
            {
              results: [
                {
                  goal_id: goalId,
                  id: goalId,
                  id_type: 'text',
                  owner_id_json: owner,
                  owner_id_type: 'text',
                  status: 'deleted',
                  status_type: 'text',
                  deleted_at: date,
                  deleted_at_type: 'text',
                },
              ],
            },
          ];
        },
      },
    );
    assert.deepEqual(result, { exported: 1, complete: true });
    assert.deepEqual(payload.params, [owner, '501']);
    assert.match(payload.sql, /WHERE owner_id=\?/);
    assert.deepEqual(JSON.parse(file.contents), {
      version: 1,
      accountId: account,
      sourceDatabaseId: source,
      ownerId: owner,
      complete: true,
      records: [{ goalId, ownerId: owner, deletedAt: date }],
    });
    assert.equal(file.contents.includes('never-output'), false);
  });

  it('rejects source as target before any provider request', async () => {
    let called = false;
    await assert.rejects(
      run(
        argv('apply', ['--target', source, '--apply']),
        { CF_D1_RECOVERY_TOKEN: 'token' },
        {
          transport: async () => {
            called = true;
            return [];
          },
        },
      ),
      /Source and target must differ/,
    );
    assert.equal(called, false);
  });

  it('applies a matching complete manifest through the domain helper and D1 batch adapter', async () => {
    const file = fileMock();
    await file.open('mock-manifest.json', 'wx', 0o600).then((f) =>
      f
        .writeFile(
          JSON.stringify({
            version: 1,
            accountId: account,
            sourceDatabaseId: source,
            ownerId: owner,
            complete: true,
            records: [{ goalId, ownerId: owner, deletedAt: date }],
          }),
        )
        .then(() => f.close()),
    );
    const liveGoal = {
      id: goalId,
      ownerId: owner,
      status: 'active',
      createdAt: date,
      updatedAt: date,
      history: [{ at: date, status: 'active' }],
    };
    const requests = [];
    const transport = async (request) => {
      requests.push(request);
      if (request.sql?.startsWith('SELECT goal_json, revision FROM goals'))
        return [{ results: [{ goal_json: JSON.stringify(liveGoal), revision: 1 }] }];
      if (request.batch) {
        liveGoal.status = 'deleted';
        liveGoal.deletedAt = date;
        return [{ meta: { changes: 1 } }, { meta: { changes: 1 } }];
      }
      throw new Error('Unexpected mocked query');
    };
    const result = await run(
      argv('apply', ['--target', target, '--apply']),
      { CF_D1_RECOVERY_TOKEN: 'secret' },
      { readFile: file.readFile, transport },
    );
    assert.deepEqual(result, {
      success: true,
      processed: 1,
      applied: 1,
      'already-deleted': 0,
      'missing-target': 0,
      invalid: 0,
      conflict: 0,
    });
    assert.equal(
      requests.some((r) => r.batch?.length === 2),
      true,
    );
    assert.equal(liveGoal.status, 'deleted');
    assert.equal(JSON.stringify(result).includes('secret'), false);
  });

  it('refuses incomplete or mismatched manifests before querying the target', async () => {
    const file = fileMock();
    await file.open('mock-manifest.json', 'wx', 0o600).then((f) =>
      f
        .writeFile(
          JSON.stringify({
            version: 1,
            accountId: account,
            sourceDatabaseId: source,
            ownerId: 'other',
            complete: false,
            records: [],
          }),
        )
        .then(() => f.close()),
    );
    let called = false;
    await assert.rejects(
      run(
        argv('apply', ['--target', target, '--apply']),
        { CF_D1_RECOVERY_TOKEN: 'secret' },
        {
          readFile: file.readFile,
          transport: async () => {
            called = true;
            return [];
          },
        },
      ),
      /Manifest is incomplete or does not match/,
    );
    assert.equal(called, false);
  });

  it('detaches integrations only on the isolated target and reports counts without credentials', async () => {
    const calls = [];
    const now = 1767323045000;
    const originalNow = Date.now;
    Date.now = () => now;
    try {
      const result = await run(
        [
          'detach-integrations',
          '--account',
          account,
          '--source',
          source,
          '--target',
          target,
          '--owner',
          owner,
          '--apply',
        ],
        { CF_D1_RECOVERY_TOKEN: 'fresh-fake-token' },
        {
          fetchImpl: async (url, init) => {
            const batch = JSON.parse(init.body).batch;
            calls.push({ url, init, batch });
            return new Response(
              JSON.stringify({
                success: true,
                result: batch.map((_, index) => ({
                  success: true,
                  meta: { changes: [1, 1, 4, 5, 6][index] },
                })),
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          },
        },
      );
      assert.deepEqual(result, {
        success: true,
        revoked: 2,
        launchTokens: 4,
        browserHandoffs: 5,
        authorizationSessions: 6,
      });
      assert.equal(calls.length, 1);
      assert.equal(
        calls[0].url,
        'https://api.cloudflare.com/client/v4/accounts/' + account + '/d1/database/' + target + '/query',
      );
      assert.equal(calls[0].init.headers.authorization, 'Bearer fresh-fake-token');
      assert.deepEqual(
        calls[0].batch.map((statement) => statement.params),
        [[String(now), owner, 'github'], [String(now), owner, 'linear'], [owner], [owner], [owner]],
      );
      assert.match(
        calls[0].batch[0].sql,
        /UPDATE integration_connections .* WHERE owner_id=\? AND provider=\? AND status<>'revoked'$/,
      );
      assert.match(
        calls[0].batch[1].sql,
        /UPDATE integration_connections .* WHERE owner_id=\? AND provider=\? AND status<>'revoked'$/,
      );
      assert.match(calls[0].batch[2].sql, /DELETE FROM integration_launch_tokens WHERE owner_id=\?$/);
      assert.match(calls[0].batch[3].sql, /DELETE FROM integration_browser_handoffs WHERE owner_id=\?$/);
      assert.match(
        calls[0].batch[4].sql,
        /DELETE FROM integration_authorization_sessions WHERE owner_id=\?$/,
      );
      assert.equal(JSON.stringify(result).includes('fresh-fake-token'), false);
    } finally {
      Date.now = originalNow;
    }
  });

  it('refuses matching target and missing apply before token or provider access', async () => {
    for (const extra of [
      ['--target', source, '--apply'],
      ['--target', target],
    ]) {
      let called = false;
      await assert.rejects(
        run(
          [
            'detach-integrations',
            '--account',
            account,
            '--source',
            source,
            '--target',
            extra[1],
            '--owner',
            owner,
            ...extra.slice(2),
          ],
          {},
          {
            fetchImpl: async () => {
              called = true;
              throw new Error('unexpected access');
            },
          },
        ),
        extra[1] === source ? /Source and target must differ/ : /Apply requires --apply/,
      );
      assert.equal(called, false);
    }
  });

  it('rejects malformed D1 changes metadata from the real invalidation helper', async () => {
    await assert.rejects(
      run(
        [
          'detach-integrations',
          '--account',
          account,
          '--source',
          source,
          '--target',
          target,
          '--owner',
          owner,
          '--apply',
        ],
        { CF_D1_RECOVERY_TOKEN: 'fake-token' },
        {
          fetchImpl: async (_url, init) => {
            const batch = JSON.parse(init.body).batch;
            return new Response(
              JSON.stringify({
                success: true,
                result: batch.map((_, index) => ({
                  success: true,
                  meta: { changes: index === 2 ? 'bad' : 0 },
                })),
              }),
              { status: 200 },
            );
          },
        },
      ),
      /invalid changes count/,
    );
  });

  it('does not report success for malformed D1 batch responses', async () => {
    await assert.rejects(
      run(
        [
          'detach-integrations',
          '--account',
          account,
          '--source',
          source,
          '--target',
          target,
          '--owner',
          owner,
          '--apply',
        ],
        { CF_D1_RECOVERY_TOKEN: 'fake-token' },
        {
          fetchImpl: async (_url, init) => {
            const batch = JSON.parse(init.body).batch;
            return new Response(
              JSON.stringify({
                success: true,
                result: batch.slice(0, 4).map(() => ({ success: true, meta: { changes: 0 } })),
              }),
              { status: 200 },
            );
          },
        },
      ),
      /invalid response/,
    );
  });

  it('rejects a non-boolean top-level success from the real invalidation helper', async () => {
    let called = false;
    await assert.rejects(
      run(
        [
          'detach-integrations',
          '--account',
          account,
          '--source',
          source,
          '--target',
          target,
          '--owner',
          owner,
          '--apply',
        ],
        { CF_D1_RECOVERY_TOKEN: 'fake-token' },
        {
          fetchImpl: async (_url, init) => {
            called = true;
            const batch = JSON.parse(init.body).batch;
            return new Response(
              JSON.stringify({
                success: 'false',
                result: batch.map(() => ({ success: true, meta: { changes: 0 } })),
              }),
              { status: 200 },
            );
          },
        },
      ),
      /invalid response/,
    );
    assert.equal(called, true);
  });

  it('does not expose provider exception details from the D1 fetch boundary', async () => {
    await assert.rejects(
      run(
        [
          'detach-integrations',
          '--account',
          account,
          '--source',
          source,
          '--target',
          target,
          '--owner',
          owner,
          '--apply',
        ],
        { CF_D1_RECOVERY_TOKEN: 'fake-token' },
        {
          fetchImpl: async () => {
            throw new Error('SYNTHETIC_PROVIDER_MARKER');
          },
        },
      ),
      (error) => {
        assert.match(error.message, /Cloudflare D1 request failed/);
        assert.equal(error.message.includes('SYNTHETIC_PROVIDER_MARKER'), false);
        return true;
      },
    );
  });

  it('does not expose malformed D1 response text from the JSON parser', async () => {
    await assert.rejects(
      run(
        [
          'detach-integrations',
          '--account',
          account,
          '--source',
          source,
          '--target',
          target,
          '--owner',
          owner,
          '--apply',
        ],
        { CF_D1_RECOVERY_TOKEN: 'fake-token' },
        {
          fetchImpl: async () => new Response('{"detail":"SYNTHETIC_PROVIDER_MARKER', { status: 200 }),
        },
      ),
      (error) => {
        assert.match(error.message, /Cloudflare D1 returned invalid JSON/);
        assert.equal(error.message.includes('SYNTHETIC_PROVIDER_MARKER'), false);
        return true;
      },
    );
  });
});

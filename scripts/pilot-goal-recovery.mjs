#!/usr/bin/env node
import { readFile, open } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const API = 'https://api.cloudflare.com/client/v4';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ACCOUNT = /^[0-9a-f]{32}$/i;

function parseArgs(args) {
  const [command, ...tail] = args;
  const options = {};
  for (let i = 0; i < tail.length; i++) {
    if (tail[i] === '--apply') {
      options.apply = true;
      continue;
    }
    if (!tail[i].startsWith('--') || !tail[i + 1] || tail[i + 1].startsWith('--'))
      throw new Error('Invalid arguments');
    options[tail[i].slice(2)] = tail[++i];
  }
  return { command, options };
}

function assertArgs(command, o) {
  const common =
    command === 'detach-integrations' || command === 'apply-reminders'
      ? ['account', 'source', 'target', 'owner']
      : ['account', 'source', 'owner', 'manifest'];
  for (const key of common) if (!o[key]) throw new Error(`Missing --${key}`);
  if (!ACCOUNT.test(o.account)) throw new Error('Invalid account ID');
  if (!UUID.test(o.source)) throw new Error('Invalid source database ID');
  if (!o.owner.trim()) throw new Error('Invalid owner ID');
  if (command === 'apply' || command === 'detach-integrations' || command === 'apply-reminders') {
    if (command === 'apply-reminders' && !o.manifest) throw new Error('Missing --manifest');
    if (!o.target || !UUID.test(o.target)) throw new Error('Invalid target database ID');
    if (o.source.toLowerCase() === o.target.toLowerCase()) throw new Error('Source and target must differ');
    if (!o.apply) throw new Error('Apply requires --apply');
  }
}

async function detachIntegrations(owner, transport) {
  const { invalidateRestoredIntegrations } = await import('../src/integration-grant-store.ts');
  const counts = await invalidateRestoredIntegrations(makeD1Adapter(transport), owner, Date.now());
  return { success: true, ...counts };
}

async function exportReminders(o, deps) {
  const { readReminderRecovery } = await import('../src/reminder-restore.ts');
  const snapshot = await readReminderRecovery(makeD1Adapter(deps.transport), o.owner);
  const manifest = {
    version: 1,
    kind: 'reminder-recovery',
    accountId: o.account.toLowerCase(),
    sourceDatabaseId: o.source.toLowerCase(),
    ownerId: o.owner,
    snapshot,
  };
  const file = await deps.open(o.manifest, 'wx', 0o600);
  try {
    await file.writeFile(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  } finally {
    await file.close();
  }
  return {
    exported: {
      settings: snapshot.settings === null ? 0 : 1,
      mutations: snapshot.mutations.length,
      claims: snapshot.claims.length,
      configured: snapshot.settings !== null,
    },
  };
}

async function applyReminders(o, deps) {
  let manifest;
  try {
    manifest = JSON.parse(await deps.readFile(o.manifest, 'utf8'));
  } catch {
    throw new Error('Recovery manifest could not be read');
  }
  if (
    !manifest ||
    manifest.version !== 1 ||
    manifest.kind !== 'reminder-recovery' ||
    manifest.accountId !== o.account.toLowerCase() ||
    manifest.sourceDatabaseId !== o.source.toLowerCase() ||
    manifest.ownerId !== o.owner
  )
    throw new Error(
      'Reminder manifest is malformed or does not match the requested owner, account, or source',
    );
  const { reconcileReminderRecovery } = await import('../src/reminder-restore.ts');
  const status = await reconcileReminderRecovery(makeD1Adapter(deps.transport), o.owner, manifest.snapshot);
  return { success: status !== 'conflict', status };
}

function makeTransport({ token, account, database, fetchImpl = fetch, deadlineMs = 15000 }) {
  const endpoint = `${API}/accounts/${account}/d1/database/${database}/query`;
  return async (payload) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), deadlineMs);
    try {
      let response;
      try {
        response = await fetchImpl(endpoint, {
          method: 'POST',
          redirect: 'manual',
          signal: controller.signal,
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        });
      } catch {
        throw new Error('Cloudflare D1 request failed');
      }
      const status =
        Number.isInteger(response.status) && response.status >= 100 && response.status <= 599
          ? response.status
          : null;
      if (!response.ok)
        throw new Error(`Cloudflare D1 request failed${status === null ? '' : ` (${status})`}`);
      let body;
      try {
        body = await response.json();
      } catch {
        throw new Error('Cloudflare D1 returned invalid JSON');
      }
      const count = payload.batch?.length ?? 1;
      if (
        body?.success !== true ||
        !Array.isArray(body.result) ||
        body.result.length !== count ||
        body.result.some((item) => item?.success !== true)
      )
        throw new Error('Cloudflare D1 returned an invalid response');
      return body.result;
    } finally {
      clearTimeout(timer);
    }
  };
}

function statementRows(result) {
  if (!Array.isArray(result?.results)) throw new Error('Cloudflare D1 returned invalid rows');
  return result.results;
}

async function exportManifest(o, deps) {
  const { readGoalTombstones } = await deps.loadHelper();
  const { records, incomplete } = await readGoalTombstones(makeD1Adapter(deps.transport), o.owner, 500);
  const manifest = {
    version: 1,
    accountId: o.account.toLowerCase(),
    sourceDatabaseId: o.source.toLowerCase(),
    ownerId: o.owner,
    complete: !incomplete,
    records,
  };
  const file = await deps.open(o.manifest, 'wx', 0o600);
  try {
    await file.writeFile(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  } finally {
    await file.close();
  }
  return { exported: records.length, complete: manifest.complete };
}

function makeD1Adapter(transport) {
  const statement = (sql, params = []) => ({
    sql,
    params,
    bind(...args) {
      this.params = args.map(String);
      return this;
    },
    async first() {
      const r = await transport({ sql: this.sql, params: this.params });
      return statementRows(r[0])[0] ?? null;
    },
    async all() {
      const r = await transport({ sql: this.sql, params: this.params });
      return { results: statementRows(r[0]) };
    },
  });
  return {
    prepare: (sql) => statement(sql),
    async batch(stmts) {
      const result = await transport({ batch: stmts.map((s) => ({ sql: s.sql, params: s.params })) });
      return result.map((r) => ({ success: r.success, meta: r.meta ?? {} }));
    },
  };
}

async function applyManifest(o, deps) {
  let manifest;
  try {
    manifest = JSON.parse(await deps.readFile(o.manifest, 'utf8'));
  } catch {
    throw new Error('Recovery manifest could not be read');
  }
  if (
    !manifest ||
    manifest.version !== 1 ||
    manifest.complete !== true ||
    manifest.accountId !== o.account.toLowerCase() ||
    manifest.sourceDatabaseId !== o.source.toLowerCase() ||
    manifest.ownerId !== o.owner ||
    !Array.isArray(manifest.records) ||
    manifest.records.length > 500
  )
    throw new Error('Manifest is incomplete or does not match the requested owner, account, or source');
  const { reconcileGoalTombstones } = await deps.loadHelper();
  const outcomes = await reconcileGoalTombstones(makeD1Adapter(deps.transport), o.owner, manifest.records);
  const counts = { applied: 0, 'already-deleted': 0, 'missing-target': 0, invalid: 0, conflict: 0 };
  for (const item of outcomes) counts[item.status]++;
  const report = {
    success: counts.invalid === 0 && counts.conflict === 0 && counts['missing-target'] === 0,
    processed: outcomes.length,
    ...counts,
  };
  return report;
}

export async function run(args, env = process.env, overrides = {}) {
  const { command, options } = parseArgs(args);
  if (!['export', 'apply', 'detach-integrations', 'export-reminders', 'apply-reminders'].includes(command))
    throw new Error('Expected export, apply, detach-integrations, export-reminders, or apply-reminders');
  assertArgs(command, options);
  const token = env.CF_D1_RECOVERY_TOKEN;
  const database = command === 'export' || command === 'export-reminders' ? options.source : options.target;
  if (!token) throw new Error('CF_D1_RECOVERY_TOKEN is required');
  if (!ACCOUNT.test(options.account) || !database) throw new Error('Invalid account or database');
  const transport =
    overrides.transport ??
    makeTransport({
      token,
      account: options.account,
      database,
      fetchImpl: overrides.fetchImpl,
      deadlineMs: overrides.deadlineMs,
    });
  const deps = {
    transport,
    readFile: overrides.readFile ?? readFile,
    open: overrides.open ?? open,
    loadHelper: overrides.loadHelper ?? (() => import('../src/goal-restore.ts')),
  };
  return command === 'export'
    ? exportManifest(options, deps)
    : command === 'export-reminders'
      ? exportReminders(options, deps)
      : command === 'apply'
        ? applyManifest(options, deps)
        : command === 'apply-reminders'
          ? applyReminders(options, deps)
          : detachIntegrations(options.owner, transport);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run(process.argv.slice(2))
    .then((result) => {
      process.stdout.write(`${JSON.stringify(result)}\n`);
      if (result.success === false || result.complete === false) process.exitCode = 1;
    })
    .catch((error) => {
      process.stderr.write(`${error.message}\n`);
      process.exitCode = 1;
    });
}

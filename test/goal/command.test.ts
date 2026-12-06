import assert from 'node:assert/strict';
import { test } from 'vitest';
import { handleGoalCommand } from '../../src/goal/command.ts';
import type { Goal } from '../../src/goal/model.ts';

type Statement = {
  sql: string;
  values: unknown[];
  bind(...values: unknown[]): Statement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta: { changes: number } }>;
};

function fakeDb(options: { replay?: boolean; conflictOnEvidence?: boolean } = {}) {
  const statements: Statement[] = [];
  const db = {
    prepare(sql: string) {
      const statement: Statement = {
        sql,
        values: [],
        bind(...values) {
          this.values = values;
          return this;
        },
        async first<T>() {
          if (sql.includes('SELECT result_revision FROM goal_mutations')) {
            return (options.replay ? { result_revision: 1 } : null) as T | null;
          }
          if (options.conflictOnEvidence && sql.startsWith('SELECT goal_id, goal_json')) {
            return {
              goal_id: 'goal-1',
              goal_json: JSON.stringify({
                id: 'goal-1',
                ownerId: 'owner-1',
                status: 'active',
                title: 'Correre',
                criterion: 'Tre allenamenti',
                window: { cadence: 'daily', label: 'Oggi', startDay: '2026-12-06', endDay: '2026-12-06' },
                progress: { kind: 'qualitative', note: 'Un allenamento' },
                createdAt: '2026-12-06T11:00:00Z',
                history: [{ type: 'created', at: '2026-12-06T11:00:00Z', by: 'owner-1' }],
              }),
              revision: 1,
            } as T;
          }
          return null;
        },
        async all<T>() {
          return { results: [] as T[] };
        },
        async run() {
          return { meta: { changes: options.conflictOnEvidence ? 0 : 1 } };
        },
      };
      statements.push(statement);
      return statement;
    },
    async batch() {
      return options.replay
        ? [{ meta: { changes: 0 } }, { meta: { changes: 0 } }]
        : [{ meta: { changes: 1 } }, { meta: { changes: 1 } }];
    },
  };
  return { db: db as unknown as D1Database, statements };
}

const base = {
  ownerId: 'owner-1',
  commandId: 'telegram-42',
  sentAt: Date.parse('2026-12-06T11:00:00Z'),
  localDay: '2026-12-06',
};

test('creates a weekly goal with a stable ID and Monday-to-Sunday dates', async () => {
  const { db, statements } = fakeDb();
  const reply = await handleGoalCommand({
    ...base,
    db,
    args: 'crea settimanale | Correre | 3 allenamenti | 3/3/allenamenti',
  });
  assert.match(reply, /goal-telegram-42/);
  const insert = statements.find((statement) => statement.sql.startsWith('INSERT INTO goals '));
  assert.ok(insert);
  const stored = JSON.parse(String(insert.values[2])) as Goal;
  assert.deepEqual(stored.window, {
    cadence: 'weekly',
    label: 'Settimana 2026-11-30–2026-12-06',
    startDay: '2026-11-30',
    endDay: '2026-12-06',
  });
  assert.deepEqual(stored.progress, { kind: 'numeric', value: 3, target: 3, unit: 'allenamenti' });
  assert.equal(stored.status, 'active');
});

test('recognizes a create replay before a now-ambiguous project label is resolved', async () => {
  const { db, statements } = fakeDb({ replay: true });
  const reply = await handleGoalCommand({
    ...base,
    db,
    args: 'crea giornaliero | Bere acqua | Otto bicchieri | 8/8/bicchieri | progetto:Work',
  });
  assert.match(reply, /già elaborato/);
  assert.equal(
    statements.some(({ sql }) => /goal_projects|^(INSERT|UPDATE)/i.test(sql)),
    false,
  );
});

test('recognizes completion replay before reading the current goal', async () => {
  const { db, statements } = fakeDb({ replay: true });
  const reply = await handleGoalCommand({ ...base, db, args: 'completa goal-telegram-42' });
  assert.equal(reply, 'Comando già elaborato.');
  assert.equal(statements.length, 1);
});

test('reports a concurrent goal revision when no evidence receipt exists', async () => {
  const { db, statements } = fakeDb({ conflictOnEvidence: true });
  const reply = await handleGoalCommand({ ...base, db, args: 'evidenza goal-1 | ref | nota' });
  assert.match(reply, /l’obiettivo è cambiato nel frattempo/);
  assert.ok(statements.some(({ sql }) => sql.startsWith('INSERT INTO goal_evidence')));
});

test('filters deleted goals in storage before applying the list limit', async () => {
  const { db, statements } = fakeDb();
  await handleGoalCommand({ ...base, db, args: 'lista' });
  assert.match(statements[0]!.sql, /status.*deleted.*LIMIT/i);
});

test('rejects invalid dates before deriving a goal period', async () => {
  const { db, statements } = fakeDb();
  const reply = await handleGoalCommand({
    ...base,
    db,
    localDay: '2026-02-31',
    args: 'crea mensile | x | y | nota',
  });
  assert.equal(reply, 'Richiesta non valida.');
  assert.equal(statements.length, 0);
});

test('rejects invalid timestamps before serving the command guide', async () => {
  const { db, statements } = fakeDb();
  const command = { ...base, db, args: 'aiuto' };
  assert.equal(await handleGoalCommand({ ...command, sentAt: Number.MAX_VALUE }), 'Richiesta non valida.');
  const help = await handleGoalCommand(command);
  assert.match(help, /crea <giornaliero\|settimanale\|mensile>/);
  assert.match(help, /progetto crea/);
  assert.match(help, /evidenza/);
  assert.equal(statements.length, 0);
});

import { Miniflare } from 'miniflare';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyD1Migrations, createD1TestDatabase } from '../d1-fixture.ts';
import { handleTaskCommand } from '../../src/task/command.ts';
import { createTaskStore } from '../../src/task/store.ts';

describe('personal task store', () => {
  let mf: Miniflare;
  let db: Awaited<ReturnType<Miniflare['getD1Database']>>;
  let store: ReturnType<typeof createTaskStore>;

  beforeEach(async () => {
    const fixture = await createD1TestDatabase('tasks');
    mf = fixture.miniflare;
    db = fixture.db;
    await applyD1Migrations(db, ['0019_tasks.sql']);
    store = createTaskStore(db);
  });

  afterEach(async () => mf.dispose());

  it('scopes tasks to each owner, accepts no due date, and recognizes a retried add', async () => {
    const task = {
      ownerId: 'alice',
      taskId: 'task-telegram-1',
      title: 'Call the dentist',
      createdAt: '2026-12-03T10:00:00Z',
      commandId: 'telegram-1',
    };
    expect(await store.add(task)).toEqual({ status: 'written' });
    expect(await store.add(task)).toEqual({ status: 'replay' });
    expect(await store.list('alice')).toEqual([
      { id: task.taskId, ownerId: 'alice', title: task.title, createdAt: task.createdAt },
    ]);
    expect(await store.list('bob')).toEqual([]);
    expect(await store.add({ ...task, ownerId: 'bob' })).toEqual({ status: 'written' });
  });

  it('completes explicitly, keeps completed history, and recognizes completion replay', async () => {
    await store.add({
      ownerId: 'alice',
      taskId: 'task-2',
      title: 'Pay rent',
      dueDate: '2026-12-10',
      createdAt: '2026-12-03T10:00:00Z',
      commandId: 'telegram-2',
    });
    const completion = {
      ownerId: 'alice',
      taskId: 'task-2',
      completedAt: '2026-12-04T08:00:00Z',
      commandId: 'telegram-3',
    };
    expect(await store.complete(completion)).toEqual({ status: 'written' });
    expect(await store.complete(completion)).toEqual({ status: 'replay' });
    expect(await store.list('alice')).toEqual([]);
    expect(await store.list('alice', { status: 'completed' })).toEqual([
      {
        id: 'task-2',
        ownerId: 'alice',
        title: 'Pay rent',
        dueDate: '2026-12-10',
        createdAt: '2026-12-03T10:00:00Z',
        completedAt: completion.completedAt,
      },
    ]);
  });

  it('does not consume a new add command when the task already exists', async () => {
    const first = {
      ownerId: 'alice',
      taskId: 'task-first',
      title: 'First task',
      createdAt: '2026-12-03T10:00:00Z',
      commandId: 'first-command',
    };
    expect(await store.add(first)).toEqual({ status: 'written' });
    expect(await store.add({ ...first, title: 'Changed title', commandId: 'second-command' })).toEqual({
      status: 'conflict',
    });
    expect(await store.add({ ...first, taskId: 'task-second', commandId: 'second-command' })).toEqual({
      status: 'written',
    });
    expect(await store.list('alice', { status: 'all' })).toHaveLength(2);
  });

  it('does not write effects when a command ID is reused for another task or action', async () => {
    const first = {
      ownerId: 'alice',
      taskId: 'task-first',
      title: 'First task',
      createdAt: '2026-12-03T10:00:00Z',
      commandId: 'same-command',
    };
    expect(await store.add(first)).toEqual({ status: 'written' });
    expect(await store.add({ ...first, taskId: 'task-second', title: 'Second task' })).toEqual({
      status: 'conflict',
    });
    expect(
      await store.complete({
        ownerId: 'alice',
        taskId: first.taskId,
        completedAt: '2026-12-04T08:00:00Z',
        commandId: first.commandId,
      }),
    ).toEqual({ status: 'conflict' });
    expect(await store.list('alice', { status: 'all' })).toEqual([
      { id: first.taskId, ownerId: 'alice', title: first.title, createdAt: first.createdAt },
    ]);

    const completion = {
      ownerId: 'alice',
      taskId: first.taskId,
      completedAt: '2026-12-04T08:00:00Z',
      commandId: 'complete-command',
    };
    expect(await store.complete(completion)).toEqual({ status: 'written' });
    expect(await store.complete({ ...completion, taskId: 'task-second' })).toEqual({ status: 'conflict' });
    expect(await store.add({ ...first, taskId: 'task-third', commandId: completion.commandId })).toEqual({
      status: 'conflict',
    });
    expect(await store.list('alice', { status: 'all' })).toHaveLength(1);
  });

  it('validates optional dates and explicitly assigned areas', async () => {
    const base = {
      ownerId: 'alice',
      title: 'Task',
      createdAt: '2026-12-03T10:00:00Z',
      commandId: 'area-command',
    };
    expect(await store.add({ ...base, taskId: 'bad-date', dueDate: '2026-02-30' })).toEqual({
      status: 'invalid',
    });
    expect(await store.add({ ...base, taskId: 'area-1', area: 'Project Alpha' })).toEqual({
      status: 'written',
    });
    expect(
      await store.add({ ...base, taskId: 'area-2', commandId: 'area-2', area: ' project   ALPHA ' }),
    ).toEqual({
      status: 'written',
    });
    expect(await store.list('alice', { status: 'open', area: 'PROJECT alpha' })).toHaveLength(2);
    expect(await store.list('alice', { status: 'open', area: 'other' })).toEqual([]);
    expect(await store.list('bob', { status: 'open', area: 'project alpha' })).toEqual([]);
    expect(await store.list('alice', { status: 'open', area: '   ' })).toEqual([]);
  });

  it('lists bounded stable pages without skipping equal timestamps', async () => {
    for (const id of ['task-c', 'task-a', 'task-b', 'task-d'])
      await store.add({
        ownerId: 'alice',
        taskId: id,
        title: id,
        createdAt: '2026-12-03T10:00:00Z',
        commandId: `command-${id}`,
      });
    expect((await store.list('alice', { status: 'all', limit: 2 })).map((task) => task.id)).toEqual([
      'task-a',
      'task-b',
    ]);
    expect(
      (await store.list('alice', { status: 'all', limit: 2, offset: 2 })).map((task) => task.id),
    ).toEqual(['task-c', 'task-d']);
    expect(await store.list('alice', { status: 'all', offset: -1 })).toEqual([]);
  });

  it('uses the completed index without sorting and preserves numbered task pages', async () => {
    await db
      .prepare(`
      WITH RECURSIVE seq(id) AS (SELECT 1 UNION ALL SELECT id+1 FROM seq WHERE id<240)
      INSERT INTO tasks (owner_id,task_id,title,created_at,completed_at,create_command_id)
      SELECT CASE WHEN id<=48 THEN 'alice' ELSE 'bob' END, printf('%03d',id), 'Task '||id,
        CASE WHEN id<=24 THEN '2026-12-03' ELSE '2026-12-02' END,
        CASE WHEN id%2=0 THEN '2026-12-04' END, 'add-'||id
      FROM seq
    `)
      .run();

    const prepare = vi.fn((sql: string) => db.prepare(sql));
    const secondPage = await createTaskStore({ prepare }).list('alice', {
      status: 'completed',
      limit: 11,
      offset: 10,
    });
    const sql = prepare.mock.calls[0]![0];
    const plan = async () =>
      (await db.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind('alice', 11, 10).all<{ detail: string }>()).results
        .map(({ detail }) => detail)
        .join('\n');

    expect(await plan()).toContain('USE TEMP B-TREE');
    await applyD1Migrations(db, ['0023_tasks_completed_order.sql']);
    const indexedPlan = await plan();
    expect(indexedPlan).toContain('tasks_completed_owner_created');
    expect(indexedPlan).not.toContain('USE TEMP B-TREE');
    expect(await store.list('alice', { status: 'completed', limit: 11, offset: 10 })).toEqual(secondPage);

    const reply = await handleTaskCommand({
      db,
      ownerId: 'alice',
      commandId: 'page-2',
      sentAt: Date.parse('2026-12-06'),
      args: '2',
    });
    expect(reply).toMatch(/^Pagina 2\n/);
    const [, completed] = reply.split('\n\n');
    expect(completed?.match(/^#\d+/gm)).toEqual([
      '#022',
      '#024',
      '#026',
      '#028',
      '#030',
      '#032',
      '#034',
      '#036',
      '#038',
      '#040',
    ]);
    expect(completed).toContain('Altre attività: /attivita 3');
  });

  it('eliminates due-date sorts while preserving date ordering and numbered pages', async () => {
    await applyD1Migrations(db, ['0023_tasks_completed_order.sql']);
    const addRow = (id: string, due: string | null, created: string, owner = 'alice', completed = false) =>
      db
        .prepare(
          'INSERT INTO tasks (owner_id,task_id,title,created_at,due_date,completed_at,create_command_id) VALUES (?,?,?,?,?,?,?)',
        )
        .bind(owner, id, id, created, due, completed ? '2026-12-05' : null, id);
    await db.batch([
      addRow('undated', null, '2026-12-05'),
      addRow('earlier', '2026-12-02', '2026-12-01'),
      addRow('due-b', '2026-12-03', '2026-12-02'),
      addRow('due-a', '2026-12-03', '2026-12-02'),
      addRow('due-new', '2026-12-03', '2026-12-03'),
      addRow('closed', '2026-12-03', '2026-12-05', 'alice', true),
      addRow('another-owner', '2026-12-03', '2026-12-05', 'bob'),
      ...Array.from({ length: 20 }, (_, i) =>
        addRow(`future-${String(i).padStart(2, '0')}`, '2026-12-10', '2026-12-04'),
      ),
    ]);

    const prepare = vi.fn((sql: string) => db.prepare(sql));
    const taskStore = createTaskStore({ prepare });
    const day = '2026-12-03';
    const exact = { status: 'open', due: { day }, limit: 5 } as const;
    const throughDay = {
      status: 'open',
      due: { day, includeEarlierOrUndated: true },
      limit: 5,
    } as const;
    const numberedPage = (page: string) =>
      handleTaskCommand({ db, ownerId: 'alice', commandId: 'list', sentAt: Date.parse(day), args: page });

    const morningBefore = await taskStore.list('alice', throughDay);
    const morningSql = prepare.mock.calls[0]![0];
    const eveningBefore = await taskStore.list('alice', exact);
    const eveningSql = prepare.mock.calls[1]![0];
    const pagesBefore = await Promise.all(['1', '2'].map(numberedPage));
    const explain = async (sql: string) =>
      (
        await db.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind('alice', day, 5, 0).all<{ detail: string }>()
      ).results
        .map(({ detail }) => detail)
        .join('\n');

    expect(await explain(morningSql)).toContain('USE TEMP B-TREE');
    await applyD1Migrations(db, ['0024_tasks_open_due_order.sql']);
    for (const sql of [morningSql, eveningSql]) {
      const plan = await explain(sql);
      expect(plan).toContain('tasks_open_owner_due_created');
      expect(plan).not.toContain('USE TEMP B-TREE');
    }

    expect(morningBefore.map(({ id }) => id)).toEqual(['earlier', 'due-new', 'due-a', 'due-b', 'undated']);
    expect(eveningBefore.map(({ id }) => id)).toEqual(['due-new', 'due-a', 'due-b']);
    expect(await taskStore.list('alice', throughDay)).toEqual(morningBefore);
    expect(await taskStore.list('alice', exact)).toEqual(eveningBefore);
    const secondDuePage = await taskStore.list('alice', { ...throughDay, limit: 2, offset: 2 });
    expect(secondDuePage.map(({ id }) => id)).toEqual(['due-a', 'due-b']);
    expect(await Promise.all(['1', '2'].map(numberedPage))).toEqual(pagesBefore);
  });
});

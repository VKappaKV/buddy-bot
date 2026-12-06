import { expect, expectTypeOf, it } from 'vitest';
import type { Goal } from '../../src/goal/model.ts';
import { createGoalStore } from '../../src/goal/store.ts';
import { applyD1Migrations, createD1TestDatabase } from '../d1-fixture.ts';

it('reads legacy goal history and excludes corrupt or miskeyed records', async () => {
  const { db, miniflare } = await createD1TestDatabase('stored-goals');
  try {
    await applyD1Migrations(db, ['0003_goals.sql']);
    const at = '2026-12-06T11:00:00Z';
    const legacy = {
      id: 'legacy',
      ownerId: 'owner',
      status: 'active',
      title: 'Passeggiare',
      criterion: 'Una passeggiata',
      createdAt: at,
      window: { cadence: 'daily', label: 'Oggi', startDay: '2026-12-06', endDay: '2026-12-06' },
      progress: { kind: 'qualitative', note: 'In corso' },
      history: [
        { type: 'created', at, by: 'owner' },
        { type: 'corrected', at, by: 'owner', changes: { criterion: 'Una passeggiata' } },
      ],
    };
    const insert = (key: string, value: unknown) =>
      db
        .prepare('INSERT INTO goals VALUES (?, ?, 1, ?, ?, ?)')
        .bind('owner', key, JSON.stringify(value), at, key);
    await db.batch([
      insert('legacy', legacy),
      insert('completed', { ...legacy, id: 'completed', status: 'completed', completedAt: at }),
      insert('deleted', { ...legacy, id: 'deleted', status: 'deleted', completedAt: at, deletedAt: at }),
      insert('missing-date', { ...legacy, id: 'missing-date', status: 'completed' }),
      insert('bad-progress', { ...legacy, id: 'bad-progress', progress: { kind: 'numeric', value: 1 } }),
      insert('bad-history', {
        ...legacy,
        id: 'bad-history',
        history: [{ type: 'renamed', at, by: 'owner' }],
      }),
      insert('wrong-owner', { ...legacy, id: 'wrong-owner', ownerId: 'other' }),
      insert('wrong-id', { ...legacy, id: 'another-goal' }),
    ]);

    const store = createGoalStore(db);
    expect(await store.read('owner', 'legacy')).toEqual({ goal: legacy, revision: 1 });
    expect(await store.read('owner', 'deleted')).toMatchObject({
      goal: { status: 'deleted', completedAt: at, deletedAt: at },
    });
    for (const id of ['missing-date', 'bad-progress', 'bad-history', 'wrong-owner', 'wrong-id']) {
      expect(await store.read('owner', id), id).toBeNull();
    }
    expect((await store.list('owner', 20)).map(({ goal }) => goal.id)).toEqual(['completed', 'legacy']);
    expectTypeOf<Extract<Goal, { status: 'completed' }>['completedAt']>().toEqualTypeOf<string>();
  } finally {
    await miniflare.dispose();
  }
});

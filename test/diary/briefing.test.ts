import { Miniflare } from 'miniflare';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyD1Migrations, createD1TestDatabase } from '../d1-fixture.ts';
import { dispatchDiaryBriefing } from '../../src/diary/briefing.ts';

describe('diary briefing dispatcher', () => {
  let mf: Miniflare;
  let db: Awaited<ReturnType<Miniflare['getD1Database']>>;
  beforeEach(async () => {
    const fixture = await createD1TestDatabase('briefing');
    mf = fixture.miniflare;
    db = fixture.db;
    await applyD1Migrations(db, [
      '0001_diary.sql',
      '0002_diary_local_day.sql',
      '0006_daily_notes.sql',
      '0019_tasks.sql',
      '0020_daily_note_facts.sql',
      '0022_diary_briefings.sql',
    ]);
  });
  afterEach(async () => mf.dispose());

  it('skips unconfigured slots and sends a clear message when the schedule is empty', async () => {
    const emptyMessages: string[] = [];
    const base = {
      db,
      ownerId: 'alice',
      now: new Date('2026-12-03T08:00:00Z'),
      timeZone: 'Europe/Rome',
      send: async (text: string) => {
        emptyMessages.push(text);
      },
      eveningRecap: async () => ({ text: '', facts: [], version: null }),
    };
    await dispatchDiaryBriefing(base);
    await dispatchDiaryBriefing({ ...base, slots: { morning: '09:01' } });
    await dispatchDiaryBriefing({ ...base, slots: { morning: '09:00' } });
    await dispatchDiaryBriefing({ ...base, slots: { evening: '09:00' } });
    expect(emptyMessages).toHaveLength(2);
    expect(emptyMessages[0]).toContain('Nessuna attività');
    expect(emptyMessages[1]).toContain('Nessun appunto classificato');
  });

  it('skips a missing local time and sends only once when the local time repeats', async () => {
    const sends: string[] = [];
    const input = {
      db,
      ownerId: 'clock-owner',
      timeZone: 'Europe/Rome',
      slots: { morning: '02:30' },
      async send(text: string) {
        sends.push(text);
      },
      eveningRecap: async () => null,
    };
    for (const time of ['2026-03-29T00:59:00Z', '2026-03-29T01:00:00Z']) {
      await dispatchDiaryBriefing({ ...input, now: new Date(time) });
    }
    expect(sends).toHaveLength(0);
    for (const time of ['2026-10-25T00:30:00Z', '2026-10-25T01:30:00Z']) {
      await dispatchDiaryBriefing({ ...input, now: new Date(time) });
    }
    expect(sends).toHaveLength(1);
    expect(sends[0]).toContain('2026-10-25');
  });

  it('recovers only within the configured slot’s 15-minute window', async () => {
    let sends = 0;
    const base = {
      db,
      timeZone: 'Europe/Rome',
      slots: { morning: '09:00' },
      send: async () => {
        sends += 1;
      },
      eveningRecap: async () => null,
    };
    for (const ownerId of ['in-window', 'at-boundary', 'hours-late']) {
      await db
        .prepare(
          'INSERT INTO tasks(owner_id,task_id,title,due_date,created_at,create_command_id) VALUES(?,?,?,?,?,?)',
        )
        .bind(ownerId, 't-1', 'Task', null, '2026-12-01T10:00:00Z', `c-${ownerId}`)
        .run();
    }
    await dispatchDiaryBriefing({
      ...base,
      ownerId: 'in-window',
      now: new Date('2026-12-03T08:14:00Z'),
    });
    await dispatchDiaryBriefing({
      ...base,
      ownerId: 'at-boundary',
      now: new Date('2026-12-03T08:15:00Z'),
    });
    await dispatchDiaryBriefing({
      ...base,
      ownerId: 'hours-late',
      now: new Date('2026-12-03T21:00:00Z'),
    });
    expect(sends).toBe(1);
    expect(await db.prepare('SELECT owner_id FROM diary_briefing_claims').first()).toEqual({
      owner_id: 'in-window',
    });
  });

  it('formats task, due date, and grounded fact references, then ignores rescans', async () => {
    await db
      .prepare(
        'INSERT INTO tasks(owner_id,task_id,title,due_date,created_at,create_command_id) VALUES(?,?,?,?,?,?)',
      )
      .bind('alice', 't-1', 'Restituire dizionario', '2026-12-03', '2026-12-01T10:00:00Z', 'c1')
      .run();
    await db
      .prepare(
        "INSERT INTO daily_note_days(owner_id,local_day,input_version,final_version) VALUES('alice','2026-12-03',1,1)",
      )
      .run();
    await db
      .prepare(
        "INSERT INTO daily_note_revisions(owner_id,local_day,input_version,finalized_at,source_snapshot_json,considerations_json,facts_json) VALUES('alice','2026-12-03',1,0,'[]','{}',?)",
      )
      .bind(
        JSON.stringify([
          {
            type: 'commitment',
            description: 'Consegnare il modulo',
            sourceNoteId: 'n-2',
          },
        ]),
      )
      .run();
    const messages: string[] = [];
    const input = {
      db,
      ownerId: 'alice',
      now: new Date('2026-12-03T08:00:00Z'),
      timeZone: 'Europe/Rome',
      slots: { morning: '09:00' },
      send: async (text: string) => {
        messages.push(text);
      },
      eveningRecap: async () => null,
    };
    await dispatchDiaryBriefing(input);
    await dispatchDiaryBriefing(input);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('Restituire dizionario');
    expect(messages[0]).toContain('scadenza 2026-12-03');
    expect(messages[0]).toContain('Suggerimento');
    expect(messages[0]).not.toContain('Consegnare il modulo');
    expect(await db.prepare('SELECT outcome FROM diary_briefing_claims').first()).toEqual({
      outcome: 'sent',
    });
  });

  it('lets null night recap be retried without a receipt and keeps ambiguous send claimed', async () => {
    await db
      .prepare(
        "INSERT INTO daily_note_days(owner_id,local_day,input_version,final_version) VALUES('alice','2026-12-03',1,1)",
      )
      .run();
    const input = {
      db,
      ownerId: 'alice',
      now: new Date('2026-12-03T21:00:00Z'),
      timeZone: 'Europe/Rome',
      slots: { evening: '22:00' },
      send: async () => {
        throw new Error('connection lost');
      },
      eveningRecap: async () => null,
    };
    await dispatchDiaryBriefing(input);
    expect(await db.prepare('SELECT COUNT(*) AS count FROM diary_briefing_claims').first()).toEqual({
      count: 0,
    });
    await dispatchDiaryBriefing({
      ...input,
      now: new Date('2026-12-03T21:00:00Z'),
      eveningRecap: async () => ({
        text: 'Riepilogo generato',
        version: 1,
        facts: [
          {
            type: 'progress' as const,
            description: 'Ho concluso la revisione',
            sourceNoteId: 'n-4',
          },
        ],
      }),
    });
    await dispatchDiaryBriefing({
      ...input,
      eveningRecap: async () => ({
        text: 'Altro',
        version: 1,
        facts: [
          {
            type: 'progress' as const,
            description: 'Ho concluso la revisione',
            sourceNoteId: 'n-4',
          },
        ],
      }),
    });
    expect(await db.prepare('SELECT outcome FROM diary_briefing_claims').first()).toEqual({
      outcome: 'unknown',
    });
  });

  it('rechecks the prepared evening version atomically before claiming and retries the current version', async () => {
    await db
      .prepare(
        "INSERT INTO daily_note_days(owner_id,local_day,input_version,final_version) VALUES('alice','2026-12-03',1,1)",
      )
      .run();
    const sent: string[] = [];
    const base = {
      db,
      ownerId: 'alice',
      now: new Date('2026-12-03T21:00:00Z'),
      timeZone: 'Europe/Rome',
      slots: { evening: '22:00' },
      send: async (text: string) => {
        sent.push(text);
      },
    };
    await dispatchDiaryBriefing({
      ...base,
      eveningRecap: async () => {
        await db
          .prepare(
            "UPDATE daily_note_days SET input_version=2 WHERE owner_id='alice' AND local_day='2026-12-03'",
          )
          .run();
        return { text: 'Bozza versione 1', facts: [], version: 1 };
      },
    });
    expect(sent).toHaveLength(0);
    expect(await db.prepare('SELECT COUNT(*) AS count FROM diary_briefing_claims').first()).toEqual({
      count: 0,
    });

    await dispatchDiaryBriefing({
      ...base,
      eveningRecap: async () => ({
        text: 'Bozza versione 2',
        facts: [],
        version: 2,
      }),
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('Bozza versione 2');
    expect(sent[0]).toContain('Sintesi senza fatti classificati');
    expect(await db.prepare('SELECT outcome FROM diary_briefing_claims').first()).toEqual({
      outcome: 'sent',
    });
  });
});

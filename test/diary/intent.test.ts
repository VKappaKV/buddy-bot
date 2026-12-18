import { URL } from 'node:url';
import { Miniflare } from 'miniflare';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyD1Migrations, createD1TestDatabase } from '../d1-fixture.ts';
import { classifyDiaryIntent, createDiaryIntentStore } from '../../src/diary/intent.ts';

const owner = 'intent-owner';
const messageId = 'telegram-123';
const now = Date.parse('2026-12-03T10:00:00Z');

describe('diary intent', () => {
  let mf: Miniflare;
  let db: Awaited<ReturnType<Miniflare['getD1Database']>>;
  let store: ReturnType<typeof createDiaryIntentStore>;

  beforeEach(async () => {
    const fixture = await createD1TestDatabase('diary-intent');
    mf = fixture.miniflare;
    db = fixture.db;
    await applyD1Migrations(db, ['0021_diary_intents.sql']);
    store = createDiaryIntentStore(db);
  });

  afterEach(async () => mf.dispose());

  it('validates classifier output and falls back on invalid, oversized, timeout, or redirect responses', async () => {
    const fetcher = (reply: () => Response) => ({ fetch: async () => reply() }) as unknown as Fetcher;
    expect(
      await classifyDiaryIntent(
        'Ho finito una camminata',
        fetcher(() => Response.json({ intent: 'save' })),
      ),
    ).toBe('save');
    expect(
      await classifyDiaryIntent(
        'testo',
        fetcher(() => Response.json({ intent: 'tasks', owner: 'oops' })),
      ),
    ).toBe('clarify');
    expect(
      await classifyDiaryIntent(
        'testo',
        fetcher(() => new Response('x'.repeat(1_025))),
      ),
    ).toBe('clarify');
    expect(
      await classifyDiaryIntent(
        'testo',
        fetcher(() => Response.redirect('https://elsewhere.test')),
      ),
    ).toBe('clarify');
    expect(
      await classifyDiaryIntent(
        'testo',
        {
          fetch: (_url: RequestInfo | URL, init?: RequestInit) =>
            new Promise<Response>((_resolve, reject) =>
              init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
            ),
        } as unknown as Fetcher,
        1,
      ),
    ).toBe('clarify');
  });

  it('retains the safe fallback if the diagnostic callback throws', async () => {
    const classifier = { fetch: async () => Response.json({ intent: 'invalid' }) } as unknown as Fetcher;
    await expect(
      classifyDiaryIntent('text', classifier, 100, () => {
        throw new Error('telemetry failed');
      }),
    ).resolves.toBe('clarify');
  });

  it('rejects corrupted persisted clarification payload metadata instead of returning it as typed input', async () => {
    await store.getOrCreate({ ownerId: owner, messageId, intent: 'clarify', text: 'note', now });
    await db
      .prepare('UPDATE diary_intents SET sent_at=-1 WHERE owner_id=? AND message_id=?')
      .bind(owner, messageId)
      .run();
    expect(await store.read(owner, messageId, now)).toBeNull();
    expect(await store.choose({ ownerId: owner, messageId, choice: 'save', now })).toEqual({
      accepted: false,
      record: null,
    });
  });

  it('uses one deadline when fetch or a response body ignores cancellation', async () => {
    const neverFetch = { fetch: () => new Promise<Response>(() => undefined) } as unknown as Fetcher;
    const stalledBody = new ReadableStream<Uint8Array>({ start() {} });
    const stalledResponse = { fetch: async () => new Response(stalledBody) } as unknown as Fetcher;
    const start = Date.now();
    expect(await classifyDiaryIntent('testo', neverFetch, 10)).toBe('clarify');
    expect(await classifyDiaryIntent('testo', stalledResponse, 10)).toBe('clarify');
    expect(Date.now() - start).toBeLessThan(500);
  });

  it('persists immutable intent and reuses it on redelivery without storing ordinary text', async () => {
    const first = await store.getOrCreate({
      ownerId: owner,
      messageId,
      intent: 'save',
      text: 'do not copy',
      now,
    });
    const replay = await store.getOrCreate({
      ownerId: owner,
      messageId,
      intent: 'today',
      text: 'changed',
      now: now + 5,
    });
    expect(first?.intent).toBe('save');
    expect(replay).toEqual(first);
    expect(
      await db
        .prepare('SELECT text_payload FROM diary_intents WHERE owner_id=? AND message_id=?')
        .bind(owner, messageId)
        .first(),
    ).toEqual({ text_payload: null });
  });

  it('keeps clarification payload for 24 hours, scopes it to owner, and cleans expired rows in a bound batch', async () => {
    await store.getOrCreate({
      ownerId: owner,
      messageId,
      intent: 'clarify',
      text: 'una nota',
      sentAt: now,
      localDay: '2026-12-03',
      now,
    });
    expect(await store.read('other-owner', messageId, now)).toBeNull();
    expect((await store.read(owner, messageId, now + 1))?.text).toBe('una nota');
    expect((await store.read(owner, messageId, now + 24 * 60 * 60 * 1000))?.text).toBeUndefined();
    expect(await store.cleanupExpired(now + 24 * 60 * 60 * 1000, 1)).toBe(1);
    expect((await store.read(owner, messageId, now))?.intent).toBe('clarify');
  });

  it('resolves concurrent choices deterministically and resumes a save after a crash', async () => {
    await store.getOrCreate({
      ownerId: owner,
      messageId,
      intent: 'clarify',
      text: 'testo originario',
      sentAt: now,
      localDay: '2026-12-03',
      now,
    });
    const choices = await Promise.all([
      store.choose({ ownerId: owner, messageId, choice: 'save', now: now + 1 }),
      store.choose({ ownerId: owner, messageId, choice: 'today', now: now + 1 }),
    ]);
    const winner = choices.find((choice) => choice.accepted)!;
    const loser = choices.find((choice) => !choice.accepted)!;
    expect(loser.record?.choice).toBe(winner.record?.choice);
    if (winner.record?.choice === 'save') {
      expect(winner.payload?.text).toBe('testo originario');
      const resumed = await store.choose({ ownerId: owner, messageId, choice: 'save', now: now + 2 });
      expect(resumed.accepted).toBe(true);
      expect(resumed.payload?.text).toBe('testo originario');
      expect(await store.completeSave(owner, messageId)).toBe(true);
      expect(
        (await store.choose({ ownerId: owner, messageId, choice: 'save', now: now + 3 })).payload,
      ).toBeUndefined();
      expect((await store.read(owner, messageId, now + 3))?.text).toBeUndefined();
    } else {
      expect(winner.payload).toBeUndefined();
      expect(
        (await store.choose({ ownerId: owner, messageId, choice: 'today', now: now + 2 })).accepted,
      ).toBe(true);
      expect((await store.read(owner, messageId, now + 2))?.text).toBeUndefined();
    }
  });

  it('refuses to persist a voice intent when its lease is replaced during classification', async () => {
    await applyD1Migrations(db, ['0001_diary.sql', '0016_voice_deferred.sql']);
    await db
      .prepare(
        "INSERT INTO voice_deferred_jobs (owner_id,message_id,job_json,status,next_attempt_at,expires_at,lease_token,lease_until,created_at) VALUES (?,?,'{}','pending',?,?,'initial',?,?)",
      )
      .bind(owner, messageId, now, now + 60_000, now + 10_000, now)
      .run();
    const text = 'Transcript under the initial lease';
    const classifier = {
      async fetch() {
        await db
          .prepare("UPDATE voice_deferred_jobs SET lease_token='current' WHERE owner_id=? AND message_id=?")
          .bind(owner, messageId)
          .run();
        return Response.json({ intent: 'clarify' });
      },
    } as unknown as Fetcher;
    const intent = await classifyDiaryIntent(text, classifier);
    const voiceFence = { ownerId: owner, messageId, fixedOwnerId: owner, leaseToken: 'initial' };
    expect(await store.getOrCreate({ ownerId: owner, messageId, intent, voiceFence, text, now })).toBeNull();
    expect(await store.read(owner, messageId, now)).toBeNull();
    expect(
      (
        await store.getOrCreate({
          ownerId: owner,
          messageId,
          intent: 'today',
          voiceFence: { ...voiceFence, leaseToken: 'current' },
          now,
        })
      )?.intent,
    ).toBe('today');
  });

  it('does not allow another owner to choose or a choice after expiry', async () => {
    await store.getOrCreate({ ownerId: owner, messageId, intent: 'clarify', text: 'nota', now });
    expect(
      (await store.choose({ ownerId: 'other-owner', messageId, choice: 'today', now: now + 1 })).record,
    ).toBeNull();
    const expired = await store.choose({
      ownerId: owner,
      messageId,
      choice: 'today',
      now: now + 24 * 60 * 60 * 1000,
    });
    expect(expired.accepted).toBe(false);
    expect(expired.record?.choice).toBeUndefined();
  });
});

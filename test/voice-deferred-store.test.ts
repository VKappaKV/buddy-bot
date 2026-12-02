import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { Miniflare } from 'miniflare';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createVoiceDeferredStore } from '../src/voice-deferred-store.ts';
import type { VoiceJob } from '../src/voice-job.ts';

describe('voice deferred store', () => {
  let mf: Miniflare;
  let db: Awaited<ReturnType<Miniflare['getD1Database']>>;
  let store: ReturnType<typeof createVoiceDeferredStore>;
  const job: VoiceJob = {
    messageId: 'message-1',
    threadId: 'thread-1',
    userId: 'owner-a',
    fileId: 'file-1',
    caption: 'note',
    sentAt: 100,
    localDay: '2026-12-01',
  };

  beforeEach(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok") } }',
      d1Databases: { DB: 'voice-deferred' },
    });
    db = await mf.getD1Database('DB');
    const sql = await readFile(new URL('../migrations/0016_voice_deferred.sql', import.meta.url), 'utf8');
    for (const statement of sql
      .split(';')
      .map((part) => part.trim())
      .filter(Boolean))
      await db.prepare(statement).run();
    store = createVoiceDeferredStore(db);
  });
  afterEach(async () => mf.dispose());

  it('isolates owners, gates claims on quota, fences replaced leases, and removes terminal metadata', async () => {
    await store.defer(job, 100, 500, 90, 150);
    expect(await store.known('owner-a', job.messageId)).toBe(true);
    expect(await store.known('owner-b', job.messageId)).toBe(false);
    expect(await store.getQuotaUntil('owner-a', 100)).toBe(150);
    expect(await store.claimDue('owner-a', 149, 'lease-old', 20)).toBeNull();
    const claimed = await store.claimDue('owner-a', 150, 'lease-new', 20);
    expect(claimed).toMatchObject({ job, token: 'lease-new', expiresAt: 500 });
    expect(await store.finish('owner-a', job.messageId, 'lease-old', 151)).toBe(false);
    expect(await store.retry('owner-a', job.messageId, 'lease-old', 151, 200, 180)).toBe(false);
    expect(await store.finish('owner-a', job.messageId, 'lease-new', 171)).toBe(false);
    const replacement = await store.claimDue('owner-a', 170, 'lease-replacement', 30);
    expect(replacement?.token).toBe('lease-replacement');
    expect(await store.retry('owner-a', job.messageId, 'lease-replacement', 171, 200, 190)).toBe(true);
    expect(await store.getQuotaUntil('owner-a', 171)).toBe(190);
    expect(await store.claimDue('owner-a', 199, 'lease-early', 30)).toBeNull();
    expect(await store.claimDue('owner-a', 200, 'lease-final', 30)).toMatchObject({ token: 'lease-final' });
    expect(await store.finish('owner-a', job.messageId, 'lease-final', 201)).toBe(true);
    expect(await store.known('owner-a', job.messageId)).toBe(true);
    expect(await store.counts('owner-a')).toEqual({ pending: 0, expired: 0 });
    const terminal = await db
      .prepare('SELECT job_json FROM voice_deferred_jobs WHERE owner_id=? AND message_id=?')
      .bind('owner-a', job.messageId)
      .first<{ job_json: string | null }>();
    expect(terminal?.job_json).toBeNull();
  });

  it('inserts once, keeps quota monotonic, and expires payloads without extending their deadline', async () => {
    await store.defer(job, 100, 200, 90, 300);
    await store.defer({ ...job, caption: 'replacement' }, 100, 500, 91, 250);
    expect(await store.getQuotaUntil('owner-a', 100)).toBe(300);
    expect(await store.claimDue('owner-a', 199, 'lease', 50)).toBeNull();
    await store.expire('owner-a', 200);
    expect(await store.counts('owner-a')).toEqual({ pending: 0, expired: 1 });
    expect(await store.known('owner-a', job.messageId)).toBe(true);
    const terminal = await db
      .prepare(
        'SELECT job_json,lease_token,lease_until,status,expires_at FROM voice_deferred_jobs WHERE owner_id=? AND message_id=?',
      )
      .bind('owner-a', job.messageId)
      .first<{
        job_json: string | null;
        lease_token: string | null;
        lease_until: number | null;
        status: string;
        expires_at: number;
      }>();
    expect(terminal).toEqual({
      job_json: null,
      lease_token: null,
      lease_until: null,
      status: 'expired',
      expires_at: 200,
    });
  });

  it('rejects invalid defer inputs with a redacted error', async () => {
    await expect(
      store.defer({ ...job, caption: 'sensitive caption', userId: '' }, 100, 200, 90),
    ).rejects.toThrow('Invalid deferred voice job');
    await expect(store.defer(job, 100, 80, 90)).rejects.toThrow('Invalid deferred voice job');
    try {
      await store.defer({ ...job, caption: 'sensitive caption', userId: '' }, 100, 200, 90);
      throw new Error('expected invalid defer to reject');
    } catch (error) {
      expect(String(error)).not.toContain('sensitive caption');
      expect(String(error)).not.toContain('owner-a');
    }
  });

  it('runs bounded cross-owner expiry for retired owners without expiring live leases', async () => {
    const retiredJob = { ...job, userId: 'retired-owner', messageId: 'retired-message' };
    const leasedJob = { ...job, userId: 'current-owner', messageId: 'live-message' };
    await store.defer(retiredJob, 100, 150, 90);
    await store.defer(leasedJob, 100, 300, 90);
    await store.claimDue('current-owner', 100, 'live-lease', 100);

    await store.expire(null, 150);

    expect(await store.counts('retired-owner')).toEqual({ pending: 0, expired: 1 });
    expect(await store.counts('current-owner')).toEqual({ pending: 1, expired: 0 });
    const retired = await db
      .prepare('SELECT job_json,status FROM voice_deferred_jobs WHERE owner_id=? AND message_id=?')
      .bind('retired-owner', 'retired-message')
      .first<{ job_json: string | null; status: string }>();
    expect(retired).toEqual({ job_json: null, status: 'expired' });
    const live = await db
      .prepare(
        'SELECT job_json,status,lease_token,lease_until FROM voice_deferred_jobs WHERE owner_id=? AND message_id=?',
      )
      .bind('current-owner', 'live-message')
      .first<{
        job_json: string | null;
        status: string;
        lease_token: string | null;
        lease_until: number | null;
      }>();
    expect(live).toEqual({
      job_json: JSON.stringify(leasedJob),
      status: 'pending',
      lease_token: 'live-lease',
      lease_until: 200,
    });
  });

  it('terminally expires malformed claimed metadata behind the matching lease fence', async () => {
    await store.defer(job, 100, 200, 90);
    await db
      .prepare('UPDATE voice_deferred_jobs SET job_json=? WHERE owner_id=? AND message_id=?')
      .bind(JSON.stringify({ ...job, userId: 'different-owner' }), 'owner-a', job.messageId)
      .run();
    expect(await store.claimDue('owner-a', 100, 'bad-lease', 50)).toBeNull();
    const terminal = await db
      .prepare(
        'SELECT job_json,status,lease_token,lease_until FROM voice_deferred_jobs WHERE owner_id=? AND message_id=?',
      )
      .bind('owner-a', job.messageId)
      .first<{
        job_json: string | null;
        status: string;
        lease_token: string | null;
        lease_until: number | null;
      }>();
    expect(terminal).toEqual({ job_json: null, status: 'expired', lease_token: null, lease_until: null });
  });

  it('caps a lease at the immutable job expiry', async () => {
    const expiringJob = { ...job, messageId: 'short-lived' };
    await store.defer(expiringJob, 100, 120, 90);
    expect(await store.claimDue('owner-a', 100, 'short-lease', 100)).toMatchObject({
      job: expiringJob,
      token: 'short-lease',
      expiresAt: 120,
    });
    const leased = await db
      .prepare('SELECT lease_until FROM voice_deferred_jobs WHERE owner_id=? AND message_id=?')
      .bind('owner-a', 'short-lived')
      .first<{ lease_until: number | null }>();
    expect(leased?.lease_until).toBe(120);
    await store.expire('owner-a', 119);
    expect(await store.counts('owner-a')).toEqual({ pending: 1, expired: 0 });
    await store.expire('owner-a', 120);
    expect(await store.counts('owner-a')).toEqual({ pending: 0, expired: 1 });
  });
});

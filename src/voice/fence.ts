export type VoiceFence = { ownerId: string; messageId: string; fixedOwnerId?: string; leaseToken?: string };

export function voiceWriteGuard(
  voice: VoiceFence | undefined,
  now: number,
  candidate?: { channel: string; id: string; userId: string },
) {
  if (!voice) return { sql: '', values: [] as (string | number)[] };
  // A configured fixed owner is a binding, not a hint. In particular, a
  // mismatch must never fall back to whichever owner happens to be paired.
  const ownerCheck =
    voice.fixedOwnerId !== undefined
      ? voice.fixedOwnerId === voice.ownerId
        ? '1=1'
        : '0=1'
      : "EXISTS (SELECT 1 FROM test_owners WHERE channel='telegram' AND user_id=?)";
  const ownerValues = voice.fixedOwnerId === undefined ? [voice.ownerId] : [];
  const leaseCheck =
    voice.leaseToken === undefined
      ? 'NOT EXISTS (SELECT 1 FROM voice_deferred_jobs WHERE owner_id=? AND message_id=?)'
      : `EXISTS (SELECT 1 FROM voice_deferred_jobs WHERE owner_id=? AND message_id=? AND status='pending' AND lease_token=? AND lease_until>? AND expires_at>?)`;
  const leaseValues =
    voice.leaseToken === undefined
      ? [voice.ownerId, voice.messageId]
      : [voice.ownerId, voice.messageId, voice.leaseToken, now, now];
  return {
    sql: candidate
      ? ` AND ?='telegram' AND ?=? AND ?=? AND (${ownerCheck}) AND ${leaseCheck}`
      : ` AND channel='telegram' AND message_id=? AND owner=? AND (${ownerCheck}) AND ${leaseCheck}`,
    values: candidate
      ? [
          candidate.channel,
          candidate.id,
          voice.messageId,
          candidate.userId,
          voice.ownerId,
          ...ownerValues,
          ...leaseValues,
        ]
      : [voice.messageId, voice.ownerId, ...ownerValues, ...leaseValues],
  };
}

type VoiceMessage = { channel: string; id: string; userId: string };

/** Voice authority and terminal diagnostic claims share the same owner/lease fence. */
export function createVoiceCaptureFence(db: Pick<D1Database, 'prepare'>, voice?: VoiceFence) {
  const authority = (now: number, candidate: VoiceMessage) => {
    const guard = voiceWriteGuard(voice, now, candidate);
    return db.prepare(`SELECT 1 WHERE 1=1${guard.sql}`).bind(...guard.values);
  };
  return {
    authority,
    async claimDiagnostic({ channel, id, userId }: VoiceMessage, now: number): Promise<boolean> {
      if (!voice) return true;
      const candidate = { channel, id, userId };
      const guard = voiceWriteGuard(voice, now, candidate);
      const claim =
        voice.leaseToken === undefined
          ? db
              .prepare(`INSERT INTO voice_deferred_jobs
              (owner_id,message_id,job_json,status,next_attempt_at,expires_at,lease_token,lease_until,created_at)
              SELECT ?,?,NULL,'done',?,?,NULL,NULL,? WHERE 1=1${guard.sql}
                AND NOT EXISTS (SELECT 1 FROM diary WHERE channel='telegram' AND message_id=? AND owner=?)
              ON CONFLICT(owner_id,message_id) DO NOTHING`)
              .bind(voice.ownerId, voice.messageId, now, now, now, ...guard.values, id, userId)
          : db
              .prepare(`UPDATE voice_deferred_jobs SET status='done',job_json=NULL,lease_token=NULL,lease_until=NULL
              WHERE owner_id=? AND message_id=? AND status='pending' AND lease_token=? AND lease_until>? AND expires_at>?${guard.sql}
                AND NOT EXISTS (SELECT 1 FROM diary WHERE channel='telegram' AND message_id=? AND owner=?)`)
              .bind(voice.ownerId, voice.messageId, voice.leaseToken, now, now, ...guard.values, id, userId);
      const result = await claim.run();
      return Boolean(result.meta.changes);
    },
  };
}

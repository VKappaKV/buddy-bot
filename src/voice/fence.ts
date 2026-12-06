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

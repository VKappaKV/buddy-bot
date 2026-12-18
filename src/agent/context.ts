import type { DiaryMessage } from '../diary/message.ts';
import { voiceWriteGuard, type VoiceFence } from '../voice/fence.ts';

export const memoryLimit = 8;
const lifetime = 15 * 60_000;

type Turn =
  | { kind: 'save' | 'today' | 'clarify' | 'done' }
  | { kind: 'chat'; excerpt: string; answer: string }
  | { kind: 'pending'; excerpt: string };

export type MemoryItem = { message_id: string; excerpt: string };

export async function readContext(db: D1Database, userId: string, now = Date.now()) {
  const [memory, history] = await db.batch<Record<string, unknown>>([
    db
      .prepare(`SELECT message_id, excerpt FROM buddy_turns
      WHERE owner_id=? AND kind='memory' ORDER BY created_at, message_id LIMIT ?`)
      .bind(userId, memoryLimit),
    db
      .prepare(`SELECT excerpt AS message, answer FROM buddy_turns
      WHERE owner_id=? AND kind='chat' AND expires_at>? ORDER BY created_at DESC, rowid DESC LIMIT 2`)
      .bind(userId, now),
  ]);
  return {
    memory: memory.results as MemoryItem[],
    recent: history.results.reverse(),
  };
}

// A single winning route per Telegram message, including on concurrent queue deliveries.
// An expired conversation or a removed memory keeps only its receipt.
export async function claimTurn(
  db: D1Database,
  message: DiaryMessage,
  turn: Turn,
  voice?: VoiceFence,
  now = Date.now(),
  snapshot: readonly MemoryItem[] = [],
) {
  const guard = voiceWriteGuard(voice, now, message);
  // Don't reintroduce a deleted fact through an in-flight reply.
  const unchanged = snapshot.length
    ? ` AND (SELECT COUNT(*) FROM buddy_turns WHERE owner_id=? AND kind='memory'
    AND message_id IN (SELECT value FROM json_each(?)))=?`
    : '';
  const result = await db
    .prepare(`INSERT INTO buddy_turns
     (owner_id,message_id,kind,excerpt,answer,created_at,expires_at)
     SELECT ?,?,?,?,?,?,? WHERE 1=1${guard.sql}${unchanged}
     ON CONFLICT(owner_id,message_id) DO NOTHING`)
    .bind(
      message.userId,
      message.id,
      turn.kind,
      'excerpt' in turn ? turn.excerpt : null,
      turn.kind === 'chat' ? turn.answer : null,
      now,
      'excerpt' in turn ? now + lifetime : null,
      ...guard.values,
      ...(snapshot.length
        ? [message.userId, JSON.stringify(snapshot.map((item) => item.message_id)), snapshot.length]
        : []),
    )
    .run();
  return Boolean(result.meta.changes);
}

const redact = "UPDATE buddy_turns SET kind='done', excerpt=NULL, answer=NULL, expires_at=NULL";

export async function expireContext(db: D1Database, now = Date.now()) {
  await db.prepare(`${redact} WHERE expires_at<=?`).bind(now).run();
}

export async function changeMemory(
  db: D1Database,
  ownerId: string,
  messageId: string,
  action: 'memory-keep' | 'memory-skip' | 'memory-drop',
  now = Date.now(),
) {
  if (action === 'memory-keep') {
    const saved = await db
      .prepare(`UPDATE OR IGNORE buddy_turns SET kind='memory', expires_at=NULL
        WHERE owner_id=? AND message_id=? AND kind='pending' AND expires_at>?
        AND (SELECT count(*) FROM buddy_turns WHERE owner_id=? AND kind='memory') < ?`)
      .bind(ownerId, messageId, now, ownerId, memoryLimit)
      .run();
    return saved.meta.changes
      ? 'Lo ricorderò.'
      : 'Non ho aggiunto il ricordo. Controlla i ricordi salvati o riprova con una nuova richiesta.';
  }
  if (action === 'memory-skip') {
    const result = await db
      .prepare(`${redact} WHERE owner_id=? AND message_id=? AND kind='pending'`)
      .bind(ownerId, messageId)
      .run();
    return result.meta.changes ? 'Proposta scartata.' : 'Questa proposta è già chiusa.';
  }
  const [removed] = await db.batch([
    db.prepare(`${redact} WHERE owner_id=? AND message_id=? AND kind='memory'`).bind(ownerId, messageId),
    // A previous reply might quote the forgotten fact.
    db.prepare(`${redact} WHERE changes()>0 AND owner_id=? AND kind='chat'`).bind(ownerId),
  ]);
  return removed.meta.changes ? 'Ricordo rimosso.' : 'Questo ricordo non è più presente.';
}

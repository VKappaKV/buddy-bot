import type { EvidenceEvent } from './integration-evidence.ts';

export type EvidenceWebhook =
  | { status: 'rejected'; httpStatus: 400 | 401 | 405 | 413 }
  | { status: 'ignored' }
  | { status: 'github'; repositoryId: string; installationId: string }
  | { status: 'linear'; teamId: string | null; projectId: string | null; event: EvidenceEvent };

const MAX_BODY = 64 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LINEAR_ACTIONS = new Set(['create', 'update', 'remove']);
const GITHUB_ISSUE_ACTIONS = new Set([
  'opened',
  'edited',
  'closed',
  'reopened',
  'assigned',
  'unassigned',
  'labeled',
  'unlabeled',
  'milestoned',
  'demilestoned',
  'locked',
  'unlocked',
  'deleted',
  'transferred',
  'pinned',
  'unpinned',
]);

function reject(httpStatus: 400 | 401 | 405 | 413): EvidenceWebhook {
  return { status: 'rejected', httpStatus };
}

async function readBounded(request: Request): Promise<Uint8Array | null | 'oversize'> {
  const declared = request.headers.get('content-length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > MAX_BODY)) return 'oversize';
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_BODY) {
        await reader.cancel();
        return 'oversize';
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

async function hmac(secret: string, bytes: Uint8Array): Promise<Uint8Array | null> {
  try {
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    return new Uint8Array(await crypto.subtle.sign('HMAC', key, bytes));
  } catch {
    return null;
  }
}

function fromHex(value: string): Uint8Array | null {
  if (!/^(?:[0-9a-f]{2})+$/i.test(value)) return null;
  const out = new Uint8Array(value.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function equal(a: Uint8Array, b: Uint8Array): boolean {
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) diff |= (a[i % (a.length || 1)] ?? 0) ^ (b[i % (b.length || 1)] ?? 0);
  return diff === 0;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function safeLinearUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' &&
      url.hostname === 'linear.app' &&
      !url.username &&
      !url.password &&
      !url.hash
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

function safeLinearId(value: unknown): string | null {
  return typeof value === 'string' && UUID.test(value) ? value : null;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const object = record(value);
  if (object)
    return `{${Object.keys(object)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(object[key])}`)
      .join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}

async function linearChangeId(
  payload: Record<string, unknown>,
  data: Record<string, unknown>,
  actor: Record<string, unknown> | null,
  action: string,
  createdAt: string,
): Promise<string | null> {
  try {
    const material = {
      organizationId: payload.organizationId ?? null,
      objectId: data.id,
      action,
      createdAt,
      actor: { type: actor?.type ?? null, id: actor?.id ?? null },
      change: { updatedFrom: payload.updatedFrom ?? null, updatedTo: payload.updatedTo ?? null, data },
    };
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(stableJson(material)));
    return `linear-webhook:${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
  } catch {
    return null;
  }
}

/** Verify a provider webhook and reduce it to metadata. GitHub is only a wake signal;
 * canonical issue evidence is read through polling to avoid duplicate ingestion paths.
 */
export async function decodeEvidenceWebhook(
  request: Request,
  provider: 'github' | 'linear',
  secret: string,
  now: number,
): Promise<EvidenceWebhook> {
  if (request.method !== 'POST') return reject(405);
  if (!secret || !Number.isSafeInteger(now) || now < 0) return reject(400);
  const bytes = await readBounded(request);
  if (bytes === 'oversize') return reject(413);
  if (!bytes) return reject(400);

  const signature =
    provider === 'github'
      ? request.headers.get('x-hub-signature-256')
      : request.headers.get('linear-signature');
  const provided = signature?.startsWith(provider === 'github' ? 'sha256=' : '')
    ? fromHex(provider === 'github' ? signature.slice(7) : signature)
    : null;
  const expected = await hmac(secret, bytes);
  if (!provided || !expected || !equal(provided, expected)) return reject(401);

  let payload: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(
      new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes),
    );
    const root = record(parsed);
    if (!root) return reject(400);
    payload = root;
  } catch {
    return reject(400);
  }

  if (provider === 'github') {
    const delivery = request.headers.get('x-github-delivery');
    const eventType = request.headers.get('x-github-event');
    if (!delivery || !UUID.test(delivery) || !eventType) return reject(400);
    if (eventType !== 'issues') return { status: 'ignored' };
    const action = payload.action;
    if (typeof action !== 'string') return reject(400);
    if (!GITHUB_ISSUE_ACTIONS.has(action)) return { status: 'ignored' };
    const repo = record(payload.repository);
    const installation = record(payload.installation);
    const repositoryId = repo?.id;
    const installationId = installation?.id;
    if (
      !(typeof repositoryId === 'number' && Number.isSafeInteger(repositoryId) && repositoryId > 0) ||
      !(typeof installationId === 'number' && Number.isSafeInteger(installationId) && installationId > 0)
    )
      return reject(400);
    return { status: 'github', repositoryId: String(repositoryId), installationId: String(installationId) };
  }

  const timestampHeader = request.headers.get('linear-timestamp');
  const delivery = request.headers.get('linear-delivery');
  const eventType = request.headers.get('linear-event');
  const headerTimestamp =
    timestampHeader !== null && /^\d{1,16}$/.test(timestampHeader) ? Number(timestampHeader) : NaN;
  const signedTimestamp = payload.webhookTimestamp;
  if (
    !Number.isSafeInteger(headerTimestamp) ||
    !Number.isSafeInteger(signedTimestamp) ||
    headerTimestamp !== signedTimestamp ||
    Math.abs(now - Number(signedTimestamp)) > 60_000 ||
    !delivery ||
    !UUID.test(delivery) ||
    !eventType
  )
    return reject(401);
  const signedType = payload.type;
  if (typeof signedType !== 'string' || signedType !== eventType) return { status: 'ignored' };
  if (signedType !== 'Issue') return { status: 'ignored' };
  if (!LINEAR_ACTIONS.has(String(payload.action))) return { status: 'ignored' };
  const data = record(payload.data);
  const actor = record(payload.actor);
  const id = safeLinearId(data?.id);
  const teamId = safeLinearId(data?.teamId);
  const projectId = data?.projectId == null ? null : safeLinearId(data?.projectId);
  const createdAt = payload.createdAt;
  const occurredAt = typeof createdAt === 'string' ? Date.parse(createdAt) : NaN;
  if (
    !data ||
    !id ||
    !teamId ||
    (data.projectId != null && !projectId) ||
    !Number.isFinite(occurredAt) ||
    typeof createdAt !== 'string'
  )
    return reject(400);
  const identifier =
    typeof data.identifier === 'string' && data.identifier.trim() ? data.identifier.trim() : id;
  const actorId = actor?.type === 'user' || actor?.type === 'User' ? safeLinearId(actor.id) : null;
  const eventId = await linearChangeId(payload, data, actor, String(payload.action), createdAt);
  if (!eventId) return reject(400);
  const event: EvidenceEvent = {
    id: eventId,
    occurredAt,
    actorId,
    action: String(payload.action),
    objectId: id,
    objectLabel: identifier,
    url: safeLinearUrl(payload.url),
  };
  return { status: 'linear', teamId, projectId, event };
}

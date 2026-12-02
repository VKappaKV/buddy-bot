import type { IntegrationProvider } from './integration-launch.ts';
import type { IntegrationResourceKind } from './integration-resource-store.ts';
import {
  evidenceCursorMaxLength,
  type EvidenceEntry,
  type EvidenceEvent,
  type EvidencePage,
  type EvidenceProgress,
  type EvidenceSource,
  type EvidenceWindow,
} from './integration-evidence.ts';

type SourceRow = {
  provider: IntegrationProvider;
  kind: IntegrationResourceKind;
  remote_id: string;
  parent_id: string | null;
  label: string;
  account_id: string;
  connection_revision: number;
  selection_generation: number;
  selection_revision: number;
};
type ProgressRow = {
  version: number;
  watermark: number | null;
  window_from: number | null;
  window_through: number | null;
  cursor: string | null;
  attempted_at: number | null;
  failure: EvidenceProgress['failure'];
};
type EntryRow = EvidenceEvent & { provider: IntegrationProvider; source_label: string; personal: number };

const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;
const timestamp = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const providerKind = (provider: string, kind: string): boolean =>
  (provider === 'github' && kind === 'repository') ||
  (provider === 'linear' && (kind === 'team' || kind === 'project'));
const safeUrl = (value: string): boolean => {
  if (!text(value, 2048)) return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      ![...url.searchParams.keys()].some((key) =>
        /token|secret|auth|code|session|signature|api.?key/i.test(key),
      )
    );
  } catch {
    return false;
  }
};
const validSource = (source: EvidenceSource): boolean =>
  !!source &&
  text(source.provider, 20) &&
  providerKind(source.provider, source.kind) &&
  text(source.remoteId, 500) &&
  (source.parentId === null || text(source.parentId, 500)) &&
  text(source.label, 500) &&
  text(source.accountId, 500) &&
  Number.isSafeInteger(source.connectionRevision) &&
  source.connectionRevision >= 1 &&
  Number.isSafeInteger(source.selectionGeneration) &&
  source.selectionGeneration >= 1 &&
  Number.isSafeInteger(source.selectionRevision) &&
  source.selectionRevision >= 1;
const validEvent = (event: EvidenceEvent): boolean =>
  !!event &&
  text(event.id, 500) &&
  timestamp(event.occurredAt) &&
  (event.actorId === null || text(event.actorId, 500)) &&
  text(event.action, 200) &&
  text(event.objectId, 500) &&
  text(event.objectLabel, 1000) &&
  (event.url === null || safeUrl(event.url));
const validWindow = (window: EvidenceWindow): boolean =>
  !!window && timestamp(window.from) && timestamp(window.through) && window.from <= window.through;
const validPage = (page: EvidencePage, window: EvidenceWindow): boolean =>
  !!page &&
  Array.isArray(page.events) &&
  page.events.length <= 100 &&
  page.events.every(
    (event) => validEvent(event) && event.occurredAt >= window.from && event.occurredAt <= window.through,
  ) &&
  (page.nextCursor === null || text(page.nextCursor, evidenceCursorMaxLength));

const progressFrom = (row?: ProgressRow): EvidenceProgress =>
  row
    ? {
        version: row.version,
        watermark: row.watermark,
        window:
          row.window_from === null || row.window_through === null
            ? null
            : { from: row.window_from, through: row.window_through },
        cursor: row.cursor,
        attemptedAt: row.attempted_at,
        failure: row.failure,
      }
    : { version: 0, watermark: null, window: null, cursor: null, attemptedAt: null, failure: null };

function fence(requireConnectionRevision = true) {
  return `EXISTS (SELECT 1 FROM integration_connections c JOIN integration_resource_selections s
    ON s.owner_id=c.owner_id AND s.provider=c.provider
    WHERE c.owner_id=? AND c.provider=? AND c.account_id=? ${requireConnectionRevision ? 'AND c.revision=?' : ''}
      AND c.selection_generation=? AND c.status='connected'
      AND s.owner_id=c.owner_id AND s.provider=c.provider AND s.kind=? AND s.remote_id=?
      AND s.selection_generation=c.selection_generation AND s.selection_revision=? AND s.removed_at IS NULL)`;
}
const sourceArgs = (ownerId: string, s: EvidenceSource, includeConnectionRevision = true) =>
  [
    ownerId,
    s.provider,
    s.accountId,
    ...(includeConnectionRevision ? [s.connectionRevision] : []),
    s.selectionGeneration,
    s.kind,
    s.remoteId,
    s.selectionRevision,
  ] as const;

export function createIntegrationEvidenceStore(db: Pick<D1Database, 'prepare' | 'batch'>) {
  const validOwner = (ownerId: string) => text(ownerId, 200);
  const scopeIdentity = (ownerId: string, s: EvidenceSource) =>
    [ownerId, s.provider, s.kind, s.remoteId] as const;
  const eventStatements = (
    ownerId: string,
    s: EvidenceSource,
    event: EvidenceEvent,
    gatePreviousWrite = false,
    requireConnectionRevision = true,
  ) => {
    const args = sourceArgs(ownerId, s, requireConnectionRevision);
    return [
      db
        .prepare(`INSERT INTO integration_evidence_events
        (owner_id,provider,selection_generation,event_id,occurred_at,actor_id,action,object_id,object_label,url)
        SELECT ?,?,?,?,?,?,?,?,?,? WHERE ${gatePreviousWrite ? 'changes()>0 AND ' : ''}${fence(requireConnectionRevision)}
        ON CONFLICT(owner_id,provider,selection_generation,event_id) DO UPDATE SET
          event_id=excluded.event_id`)
        .bind(
          ownerId,
          s.provider,
          s.selectionGeneration,
          event.id,
          event.occurredAt,
          event.actorId,
          event.action,
          event.objectId,
          event.objectLabel,
          event.url,
          ...args,
        ),
      db
        .prepare(`INSERT INTO integration_evidence_event_sources
        (owner_id,provider,selection_generation,event_id,kind,remote_id)
        SELECT ?,?,?,?,?,? WHERE changes()>0 AND ${fence(requireConnectionRevision)} AND EXISTS (
          SELECT 1 FROM integration_evidence_events e WHERE e.owner_id=? AND e.provider=?
            AND e.selection_generation=? AND e.event_id=?)
        ON CONFLICT(owner_id,provider,selection_generation,event_id,kind,remote_id)
          DO UPDATE SET remote_id=excluded.remote_id`)
        .bind(
          ownerId,
          s.provider,
          s.selectionGeneration,
          event.id,
          s.kind,
          s.remoteId,
          ...args,
          ownerId,
          s.provider,
          s.selectionGeneration,
          event.id,
        ),
    ];
  };

  return {
    async listSources(
      ownerId: string,
      provider: IntegrationProvider,
      options: { order?: 'poll-priority' | 'display' } = {},
    ): Promise<EvidenceSource[]> {
      if (!validOwner(ownerId) || !text(provider, 20)) return [];
      const orderBy =
        options.order === 'display'
          ? 's.kind,s.label COLLATE NOCASE,s.remote_id'
          : `p.attempted_at IS NOT NULL,
          p.attempted_at + CASE WHEN p.cursor IS NOT NULL AND p.failure IS NULL THEN 60000 ELSE 300000 END,
          s.kind,s.label COLLATE NOCASE,s.remote_id`;
      const result = await db
        .prepare(`SELECT s.provider,s.kind,s.remote_id,s.parent_id,s.label,
          c.account_id,c.revision AS connection_revision,c.selection_generation,s.selection_revision
        FROM integration_resource_selections s JOIN integration_connections c
          ON c.owner_id=s.owner_id AND c.provider=s.provider
          AND c.selection_generation=s.selection_generation AND c.status='connected'
        LEFT JOIN integration_evidence_progress p ON p.owner_id=s.owner_id AND p.provider=s.provider
          AND p.kind=s.kind AND p.remote_id=s.remote_id AND p.account_id=c.account_id
          AND p.selection_generation=c.selection_generation
          AND p.selection_revision=s.selection_revision
        WHERE s.owner_id=? AND s.provider=? AND s.removed_at IS NULL
        ORDER BY ${orderBy}
        LIMIT 100`)
        .bind(ownerId, provider)
        .all<SourceRow>();
      return (result.results ?? [])
        .filter((r) => providerKind(r.provider, r.kind))
        .map((r) => ({
          provider: r.provider,
          kind: r.kind,
          remoteId: r.remote_id,
          parentId: r.parent_id,
          label: r.label,
          accountId: r.account_id,
          connectionRevision: r.connection_revision,
          selectionGeneration: r.selection_generation,
          selectionRevision: r.selection_revision,
        }));
    },

    async readProgress(ownerId: string, source: EvidenceSource): Promise<EvidenceProgress> {
      if (!validOwner(ownerId) || !validSource(source)) return progressFrom();
      const row = await db
        .prepare(`SELECT version,watermark,window_from,window_through,cursor,attempted_at,failure
        FROM integration_evidence_progress WHERE owner_id=? AND provider=? AND kind=? AND remote_id=?
          AND account_id=? AND selection_generation=? AND selection_revision=?`)
        .bind(
          ...scopeIdentity(ownerId, source),
          source.accountId,
          source.selectionGeneration,
          source.selectionRevision,
        )
        .first<ProgressRow>();
      return progressFrom(row ?? undefined);
    },

    async commitPage(input: {
      ownerId: string;
      source: EvidenceSource;
      expectedVersion: number;
      window: EvidenceWindow;
      page: EvidencePage;
      now: number;
    }): Promise<boolean> {
      const { ownerId, source, expectedVersion, window, page, now } = input;
      if (
        !validOwner(ownerId) ||
        !validSource(source) ||
        !Number.isSafeInteger(expectedVersion) ||
        expectedVersion < 0 ||
        !validWindow(window) ||
        !validPage(page, window) ||
        !timestamp(now)
      )
        return false;
      const completed = page.nextCursor === null;
      const [scopeOwner, provider, kind, remoteId] = scopeIdentity(ownerId, source);
      const oldEpoch = `integration_evidence_progress.account_id<>excluded.account_id
        OR integration_evidence_progress.selection_generation<>excluded.selection_generation
        OR integration_evidence_progress.selection_revision<>excluded.selection_revision`;
      const upsert = db
        .prepare(`INSERT INTO integration_evidence_progress
        (owner_id,provider,kind,remote_id,account_id,selection_generation,selection_revision,
         version,watermark,window_from,window_through,cursor,attempted_at,failure)
        SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,NULL WHERE (?=0 OR EXISTS (SELECT 1 FROM integration_evidence_progress
          WHERE owner_id=? AND provider=? AND kind=? AND remote_id=?)) AND ${fence()}
        ON CONFLICT(owner_id,provider,kind,remote_id) DO UPDATE SET
          version=CASE WHEN ${oldEpoch} THEN 1 ELSE integration_evidence_progress.version+1 END,
          account_id=excluded.account_id,
          selection_generation=excluded.selection_generation,selection_revision=excluded.selection_revision,
          watermark=CASE WHEN ${oldEpoch} THEN excluded.watermark
            ELSE COALESCE(excluded.watermark,integration_evidence_progress.watermark) END,
          window_from=excluded.window_from,window_through=excluded.window_through,cursor=excluded.cursor,
          attempted_at=excluded.attempted_at,failure=NULL
        WHERE ((integration_evidence_progress.version=? AND NOT (${oldEpoch}))
          OR (?=0 AND ${oldEpoch})) AND ${fence()}`)
        .bind(
          scopeOwner,
          provider,
          kind,
          remoteId,
          source.accountId,
          source.selectionGeneration,
          source.selectionRevision,
          1,
          completed ? window.through : null,
          completed ? null : window.from,
          completed ? null : window.through,
          completed ? null : page.nextCursor,
          now,
          expectedVersion,
          scopeOwner,
          provider,
          kind,
          remoteId,
          ...sourceArgs(ownerId, source),
          expectedVersion,
          expectedVersion,
          ...sourceArgs(ownerId, source),
        );
      const statements = [upsert];
      for (const event of page.events) statements.push(...eventStatements(ownerId, source, event, true));
      const result = await db.batch(statements);
      return (result[0]?.meta?.changes ?? 0) > 0;
    },

    async failPage(input: {
      ownerId: string;
      source: EvidenceSource;
      expectedVersion: number;
      failure: 'unavailable' | 'reauth';
      now: number;
    }): Promise<boolean> {
      const { ownerId, source, expectedVersion, failure, now } = input;
      if (
        !validOwner(ownerId) ||
        !validSource(source) ||
        !Number.isSafeInteger(expectedVersion) ||
        expectedVersion < 0 ||
        !['unavailable', 'reauth'].includes(failure) ||
        !timestamp(now)
      )
        return false;
      const [o, p, k, id] = scopeIdentity(ownerId, source);
      const oldEpoch = `integration_evidence_progress.account_id<>excluded.account_id
        OR integration_evidence_progress.selection_generation<>excluded.selection_generation
        OR integration_evidence_progress.selection_revision<>excluded.selection_revision`;
      const result = await db
        .prepare(`INSERT INTO integration_evidence_progress
        (owner_id,provider,kind,remote_id,account_id,selection_generation,selection_revision,
         version,attempted_at,failure)
        SELECT ?,?,?,?,?,?,?,?,?,? WHERE (?=0 OR EXISTS (SELECT 1 FROM integration_evidence_progress
          WHERE owner_id=? AND provider=? AND kind=? AND remote_id=?)) AND ${fence()}
        ON CONFLICT(owner_id,provider,kind,remote_id) DO UPDATE SET
          version=CASE WHEN ${oldEpoch} THEN 1 ELSE integration_evidence_progress.version+1 END,
          account_id=excluded.account_id,
          selection_generation=excluded.selection_generation,selection_revision=excluded.selection_revision,
          watermark=CASE WHEN ${oldEpoch} THEN NULL ELSE integration_evidence_progress.watermark END,
          window_from=CASE WHEN ${oldEpoch} THEN NULL ELSE integration_evidence_progress.window_from END,
          window_through=CASE WHEN ${oldEpoch} THEN NULL ELSE integration_evidence_progress.window_through END,
          cursor=CASE WHEN ${oldEpoch} THEN NULL ELSE integration_evidence_progress.cursor END,
          attempted_at=excluded.attempted_at,failure=excluded.failure
        WHERE ((integration_evidence_progress.version=? AND NOT (${oldEpoch}))
          OR (?=0 AND ${oldEpoch})) AND ${fence()}`)
        .bind(
          o,
          p,
          k,
          id,
          source.accountId,
          source.selectionGeneration,
          source.selectionRevision,
          1,
          now,
          failure,
          expectedVersion,
          o,
          p,
          k,
          id,
          ...sourceArgs(ownerId, source),
          expectedVersion,
          expectedVersion,
          ...sourceArgs(ownerId, source),
        )
        .run();
      return (result.meta?.changes ?? 0) > 0;
    },

    async appendEvent(
      ownerId: string,
      source: EvidenceSource,
      event: EvidenceEvent,
      now: number,
    ): Promise<boolean> {
      if (!validOwner(ownerId) || !validSource(source) || !validEvent(event) || !timestamp(now)) return false;
      const result = await db.batch(eventStatements(ownerId, source, event, false, false));
      return (result[0]?.meta?.changes ?? 0) > 0;
    },

    async listEntries(ownerId: string, limit: number): Promise<EvidenceEntry[]> {
      if (!validOwner(ownerId) || !Number.isSafeInteger(limit) || limit < 1) return [];
      const bounded = Math.min(limit, 200);
      const rows = await db
        .prepare(`SELECT e.event_id AS id,e.provider,e.occurred_at AS occurredAt,
          e.actor_id AS actorId,e.action,e.object_id AS objectId,e.object_label AS objectLabel,e.url,
          (SELECT MIN(s.label) FROM integration_evidence_event_sources es
            JOIN integration_resource_selections s ON s.owner_id=es.owner_id AND s.provider=es.provider
              AND s.kind=es.kind AND s.remote_id=es.remote_id AND s.selection_generation=es.selection_generation
            JOIN integration_connections c ON c.owner_id=s.owner_id AND c.provider=s.provider
              AND c.selection_generation=s.selection_generation AND c.status='connected'
            WHERE es.owner_id=e.owner_id AND es.provider=e.provider
              AND es.selection_generation=e.selection_generation AND es.event_id=e.event_id
              AND s.removed_at IS NULL) AS source_label,
          EXISTS (SELECT 1 FROM integration_evidence_event_sources es
            JOIN integration_resource_selections s ON s.owner_id=es.owner_id AND s.provider=es.provider
              AND s.kind=es.kind AND s.remote_id=es.remote_id AND s.selection_generation=es.selection_generation
            JOIN integration_connections c ON c.owner_id=s.owner_id AND c.provider=s.provider
              AND c.selection_generation=s.selection_generation AND c.status='connected'
            WHERE es.owner_id=e.owner_id AND es.provider=e.provider
              AND es.selection_generation=e.selection_generation AND es.event_id=e.event_id
              AND s.removed_at IS NULL AND e.actor_id IS NOT NULL AND e.actor_id=c.account_id) AS personal
        FROM integration_evidence_events e
        WHERE e.owner_id=? AND EXISTS (SELECT 1 FROM integration_evidence_event_sources es
          JOIN integration_resource_selections s ON s.owner_id=es.owner_id AND s.provider=es.provider
            AND s.kind=es.kind AND s.remote_id=es.remote_id AND s.selection_generation=es.selection_generation
          JOIN integration_connections c ON c.owner_id=s.owner_id AND c.provider=s.provider
            AND c.selection_generation=s.selection_generation AND c.status='connected'
          WHERE es.owner_id=e.owner_id AND es.provider=e.provider
            AND es.selection_generation=e.selection_generation AND es.event_id=e.event_id AND s.removed_at IS NULL)
        ORDER BY e.occurred_at DESC,e.event_id ASC LIMIT ?`)
        .bind(ownerId, bounded)
        .all<EntryRow>();
      return (rows.results ?? [])
        .filter((r) => r.source_label !== null)
        .map((r) => ({
          id: r.id,
          provider: r.provider,
          occurredAt: r.occurredAt,
          actorId: r.actorId,
          action: r.action,
          objectId: r.objectId,
          objectLabel: r.objectLabel,
          url: r.url,
          sourceLabel: r.source_label,
          attribution: r.personal ? 'personal' : 'context',
        }));
    },
  };
}

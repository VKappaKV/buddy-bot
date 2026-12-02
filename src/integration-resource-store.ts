import type { IntegrationProvider } from './integration-launch.ts';

export type IntegrationResourceKind = 'repository' | 'team' | 'project';
export type SelectedIntegrationResource = {
  provider: IntegrationProvider;
  kind: IntegrationResourceKind;
  remoteId: string;
  parentId: string | null;
  label: string;
  selectedAt: number;
};

type ResourceRow = {
  provider: IntegrationProvider;
  kind: IntegrationResourceKind;
  remote_id: string;
  parent_id: string | null;
  label: string;
  selected_at: number;
};

const validKind = (provider: string, kind: string): boolean =>
  (provider === 'github' && kind === 'repository') ||
  (provider === 'linear' && (kind === 'team' || kind === 'project'));
const validText = (value: string, max: number): boolean => value.length > 0 && value.length <= max;

export function createIntegrationResourceStore(db: Pick<D1Database, 'prepare' | 'batch'>) {
  return {
    async list(ownerId: string, provider: IntegrationProvider): Promise<SelectedIntegrationResource[]> {
      if (!validText(ownerId, 200) || !validText(provider, 20)) return [];
      const rows = await db
        .prepare(`SELECT s.provider,s.kind,s.remote_id,s.parent_id,s.label,s.selected_at
        FROM integration_resource_selections s
        JOIN integration_connections c ON c.owner_id=s.owner_id AND c.provider=s.provider
          AND c.selection_generation=s.selection_generation AND c.status='connected'
        WHERE s.owner_id=? AND s.provider=? AND s.removed_at IS NULL
        ORDER BY s.kind ASC,s.label COLLATE NOCASE ASC,s.remote_id ASC LIMIT 100`)
        .bind(ownerId, provider)
        .all<ResourceRow>();
      return (rows.results ?? []).map((row) => ({
        provider: row.provider,
        kind: row.kind,
        remoteId: row.remote_id,
        parentId: row.parent_id,
        label: row.label,
        selectedAt: row.selected_at,
      }));
    },
    async select(input: {
      ownerId: string;
      provider: IntegrationProvider;
      kind: IntegrationResourceKind;
      remoteId: string;
      parentId: string | null;
      label: string;
      commandId: string;
      expectedRevision: number;
      now: number;
    }): Promise<boolean> {
      const { ownerId, provider, kind, remoteId, parentId, label, commandId, expectedRevision, now } = input;
      if (
        !validText(ownerId, 200) ||
        !validText(provider, 20) ||
        !validKind(provider, kind) ||
        !validText(remoteId, 500) ||
        (parentId !== null && !validText(parentId, 500)) ||
        !validText(label, 500) ||
        !validText(commandId, 200) ||
        !Number.isSafeInteger(expectedRevision) ||
        expectedRevision < 1 ||
        !Number.isSafeInteger(now) ||
        now < 0
      )
        return false;
      const [receipt, write] = await db.batch([
        db
          .prepare(`INSERT INTO integration_command_receipts (owner_id,command_id,provider,action,created_at)
          VALUES (?,?,?,'select',?) ON CONFLICT(owner_id,command_id) DO NOTHING`)
          .bind(ownerId, commandId, provider, now),
        db
          .prepare(`INSERT INTO integration_resource_selections
        (owner_id,provider,kind,remote_id,selection_generation,parent_id,label,selected_at,removed_at)
        SELECT ?,?,?,?,c.selection_generation,?,?,?,NULL FROM integration_connections c
        WHERE changes()>0 AND EXISTS (SELECT 1 FROM integration_command_receipts r
          WHERE r.owner_id=? AND r.command_id=? AND r.provider=? AND r.action='select')
          AND c.owner_id=? AND c.provider=? AND c.status='connected' AND c.revision=?
        ON CONFLICT(owner_id,provider,kind,remote_id) DO UPDATE SET
          selection_generation=excluded.selection_generation,parent_id=excluded.parent_id,
          label=excluded.label,selected_at=excluded.selected_at,removed_at=NULL,selection_revision=selection_revision+1
        WHERE EXISTS (SELECT 1 FROM integration_connections c WHERE c.owner_id=excluded.owner_id
          AND c.provider=excluded.provider AND c.status='connected'
          AND c.selection_generation=excluded.selection_generation)`)
          .bind(
            ownerId,
            provider,
            kind,
            remoteId,
            parentId,
            label,
            now,
            ownerId,
            commandId,
            provider,
            ownerId,
            provider,
            expectedRevision,
          ),
      ]);
      return (receipt.meta?.changes ?? 0) > 0 && (write.meta?.changes ?? 0) > 0;
    },
    async remove(input: {
      ownerId: string;
      provider: IntegrationProvider;
      kind: IntegrationResourceKind;
      remoteId: string;
      commandId: string;
      now: number;
    }): Promise<boolean> {
      const { ownerId, provider, kind, remoteId, commandId, now } = input;
      if (
        !validText(ownerId, 200) ||
        !validText(provider, 20) ||
        !validKind(provider, kind) ||
        !validText(remoteId, 500) ||
        !validText(commandId, 200) ||
        !Number.isSafeInteger(now) ||
        now < 0
      )
        return false;
      const [receipt, write] = await db.batch([
        db
          .prepare(`INSERT INTO integration_command_receipts (owner_id,command_id,provider,action,created_at)
          VALUES (?,?,?,'remove',?) ON CONFLICT(owner_id,command_id) DO NOTHING`)
          .bind(ownerId, commandId, provider, now),
        db
          .prepare(`UPDATE integration_resource_selections SET removed_at=?,selection_revision=selection_revision+1
          WHERE changes()>0 AND EXISTS (SELECT 1 FROM integration_command_receipts r
            WHERE r.owner_id=? AND r.command_id=? AND r.provider=? AND r.action='remove')
            AND owner_id=? AND provider=? AND kind=? AND remote_id=? AND removed_at IS NULL`)
          .bind(now, ownerId, commandId, provider, ownerId, provider, kind, remoteId),
      ]);
      return (receipt.meta?.changes ?? 0) > 0 && (write.meta?.changes ?? 0) > 0;
    },
  };
}

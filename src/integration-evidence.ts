import type { IntegrationProvider } from './integration-launch.ts';
import type { IntegrationResourceKind } from './integration-resource-store.ts';

export const evidenceCursorMaxLength = 2000;

export type EvidenceSource = {
  provider: IntegrationProvider;
  kind: IntegrationResourceKind;
  remoteId: string;
  parentId: string | null;
  label: string;
  accountId: string;
  connectionRevision: number;
  selectionGeneration: number;
  selectionRevision: number;
};

export type EvidenceWindow = { from: number; through: number };

export type EvidenceEvent = {
  id: string;
  occurredAt: number;
  actorId: string | null;
  action: string;
  objectId: string;
  objectLabel: string;
  url: string | null;
};

export type EvidencePage = { events: EvidenceEvent[]; nextCursor: string | null };

export type EvidenceProgress = {
  version: number;
  watermark: number | null;
  window: EvidenceWindow | null;
  cursor: string | null;
  attemptedAt: number | null;
  failure: 'unavailable' | 'reauth' | null;
};

export type EvidenceEntry = EvidenceEvent & {
  provider: IntegrationProvider;
  sourceLabel: string;
  attribution: 'personal' | 'context';
};

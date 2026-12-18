import { Schema } from 'effect';

export const executionsPath = '/admin/executions';
export const executionLimit = 50;

const milliseconds = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const executionStep = Schema.Struct({
  name: Schema.Literals([
    'Download',
    'Trascrizione',
    'Decisione',
    'Buddy',
    'Executor',
    'MCP',
    'Reviewer',
    'Lettura intento',
    'Salvataggio intento',
    'Lettura diario',
    'Lettura attività',
    'Scrittura diario',
    'Risposta',
    'Comando',
    'Accodamento',
    'Rinvio',
    'Chiarimento',
    'Riepilogo AI',
  ]),
  durationMs: milliseconds,
  status: Schema.Literals(['ok', 'error']),
  model: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^[\w.:-]+\/[\w.:-]+$/u), Schema.isMaxLength(160)),
  ),
  costUsd: Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))),
});
const execution = Schema.Struct({
  id: Schema.String.check(Schema.isUUID()),
  parentId: Schema.optionalKey(Schema.String.check(Schema.isUUID())),
  startedAt: milliseconds,
  channel: Schema.Literals(['telegram', 'whatsapp']),
  input: Schema.Literals(['text', 'voice', 'command', 'summary']),
  status: Schema.Literals(['ok', 'error', 'queued', 'retry', 'deferred', 'skipped']),
  durationMs: milliseconds,
  intent: Schema.optionalKey(Schema.Literals(['save', 'today', 'tasks', 'clarify'])),
  steps: Schema.Array(executionStep).check(Schema.isMaxLength(24)),
});

export type Execution = typeof execution.Type;
export type ExecutionStep = typeof executionStep.Type;
export const decodeExecution = Schema.decodeUnknownSync(execution, { onExcessProperty: 'error' });
export const decodeExecutions = Schema.decodeUnknownSync(
  Schema.mutable(Schema.Array(execution).check(Schema.isMaxLength(executionLimit))),
  { onExcessProperty: 'error' },
);

export const decodeStoredExecution = Schema.decodeUnknownOption(Schema.fromJsonString(execution), {
  onExcessProperty: 'error',
});

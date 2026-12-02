import {
  completeGoal,
  correctGoal,
  createGoal,
  deleteGoal,
  normalizeProjectLabel,
  renameGoal,
  resolveProjectLabel,
  type Goal,
  type GoalProgress,
  type GoalResult,
  type GoalWindow,
} from './goals.ts';
import { createGoalStore } from './goal-store.ts';

const MAX_LIST = 50;
const HELP = `Comandi obiettivi:
aiuto — mostra questa guida
lista — obiettivi attivi e completati (massimo 50)
storico <ID> — mostra lo storico completo dell’obiettivo
crea <giornaliero|settimanale|mensile> | <titolo> | <criterio> | <nota> oppure <valore>/<obiettivo>/<unità> [| progetto:<nome>[#ID]]
avanzamento <ID> | <nota> oppure <valore>/<obiettivo>/<unità>
criterio <ID> | <testo>
rinomina <ID> | <titolo>
completa <ID> — registra esplicitamente il completamento
elimina <ID> — elimina conservando lo storico
progetto crea | <nome> — crea un progetto; progetto lista — elenca gli ID
evidenza <ID obiettivo> | <riferimento stabile> | <nota> — allega senza completare l'obiettivo
evidenze <ID obiettivo> — elenca le evidenze (massimo 50)
Per un nome progetto ambiguo, ripeti crea con il suffisso #ID mostrato da progetto lista.`;

type CommandInput = {
  db: D1Database;
  ownerId: string;
  commandId: string;
  sentAt: number;
  localDay: string;
  args: string;
};

type ProjectRow = { project_id: string; label: string };

function safeAt(ms: number): string {
  return new Date(ms).toISOString();
}

function showHistory(goal: Goal): string {
  if (!goal.history.length) return 'Storico non disponibile.';
  return goal.history
    .map((event) => {
      if (event.type === 'corrected') {
        const before = event.previous ? JSON.stringify(event.previous) : 'valore precedente non disponibile';
        return `• ${event.at} — corretto da ${event.by}: ${before} → ${JSON.stringify(event.changes)}`;
      }
      if (event.type === 'renamed')
        return `• ${event.at} — rinominato da ${event.by}: ${event.from} → ${event.to}`;
      return `• ${event.at} — ${event.type} da ${event.by}`;
    })
    .join('\n');
}

function validDay(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const parsed = new Date(`${day}T00:00:00.000Z`);
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === day;
}

function dayOffset(day: string, offset: number): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

function makeWindow(cadence: GoalWindow['cadence'], day: string): GoalWindow {
  if (cadence === 'daily') return { cadence, label: `Giorno ${day}`, startDay: day, endDay: day };
  if (cadence === 'weekly') {
    const weekday = new Date(`${day}T00:00:00.000Z`).getUTCDay();
    const mondayOffset = weekday === 0 ? -6 : 1 - weekday;
    const startDay = dayOffset(day, mondayOffset);
    const endDay = dayOffset(startDay, 6);
    return { cadence, label: `Settimana ${startDay}–${endDay}`, startDay, endDay };
  }
  const startDay = `${day.slice(0, 7)}-01`;
  const endDate = new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)), 0));
  const endDay = endDate.toISOString().slice(0, 10);
  return { cadence, label: `Mese ${day.slice(0, 7)}`, startDay, endDay };
}

function parseProgress(raw: string): GoalProgress | undefined {
  const text = raw.trim();
  if (!text) return undefined;
  const numeric = text.match(/^(-?\d+(?:[.,]\d+)?)\s*\/\s*(\d+(?:[.,]\d+)?)\s*\/\s*(.+)$/);
  if (!numeric) return { kind: 'qualitative', note: text };
  const value = Number(numeric[1]!.replace(',', '.'));
  const target = Number(numeric[2]!.replace(',', '.'));
  const unit = numeric[3]!.trim();
  return Number.isFinite(value) && Number.isFinite(target) && target > 0 && unit
    ? { kind: 'numeric', value, target, unit }
    : undefined;
}

function splitParts(value: string): string[] {
  return value.split('|').map((part) => part.trim());
}

function describeGoal(goal: Goal): string {
  const metric =
    goal.progress.kind === 'numeric'
      ? `${goal.progress.value}/${goal.progress.target} ${goal.progress.unit}`
      : goal.progress.note;
  return `• ${goal.title} [${goal.id}] — ${goal.status}; ${goal.window.label}; criterio: ${goal.criterion}; progresso: ${metric}${goal.projectId ? `; progetto ${goal.projectId}` : ''}`;
}

function writeMessage(status: string): string {
  if (status === 'conflict')
    return 'Modifica non applicata: l’obiettivo è cambiato nel frattempo. Rileggi con “lista” e riprova.';
  if (status === 'invalid') return 'Comando non valido o dati incompleti. Scrivi “aiuto” per la sintassi.';
  return 'Fatto.';
}

export async function handleGoalCommand(input: CommandInput): Promise<string> {
  const { db, ownerId, commandId, sentAt, localDay } = input;
  const text = input.args.trim();
  if (!ownerId || !commandId || !Number.isFinite(new Date(sentAt).valueOf()) || !validDay(localDay))
    return 'Richiesta non valida.';
  const at = safeAt(sentAt);
  if (!text || /^(aiuto|help)$/i.test(text)) return HELP;

  const store = createGoalStore(db);
  const [verb, ...rest] = text.split(/\s+/);
  const body = rest.join(' ').trim();

  if (/^(lista|list)$/i.test(verb!)) {
    const goals = await store.list(ownerId, MAX_LIST);
    return goals.length
      ? goals.map(({ goal }) => describeGoal(goal)).join('\n')
      : 'Non hai ancora obiettivi. Usa “aiuto” per crearne uno.';
  }

  if (/^storico$/i.test(verb!)) {
    const stored = await store.read(ownerId, body);
    return stored ? showHistory(stored.goal) : 'Obiettivo non trovato.';
  }

  if (/^evidenze$/i.test(verb!)) {
    if (!body) return HELP;
    const { results = [] } = await db
      .prepare(
        'SELECT evidence_id, reference, note, attached_at FROM goal_evidence WHERE owner_id=? AND goal_id=? ORDER BY attached_at DESC, evidence_id LIMIT ?',
      )
      .bind(ownerId, body, MAX_LIST)
      .all<{ evidence_id: string; reference: string; note: string; attached_at: string }>();
    return results.length
      ? results
          .map((item) => `• ${item.attached_at} — ${item.reference}: ${item.note} [${item.evidence_id}]`)
          .join('\n')
      : 'Nessuna evidenza per questo obiettivo.';
  }

  if (/^progetto$/i.test(verb!)) {
    if (/^lista$/i.test(body)) {
      const { results = [] } = await db
        .prepare(
          'SELECT project_id, label FROM goal_projects WHERE owner_id=? ORDER BY label COLLATE NOCASE, project_id LIMIT ?',
        )
        .bind(ownerId, MAX_LIST)
        .all<ProjectRow>();
      return results.length
        ? results.map((p) => `• ${p.label} [${p.project_id}]`).join('\n')
        : 'Nessun progetto. Crea con “progetto crea | nome”.';
    }
    const match = body.match(/^crea\s*\|\s*(.+)$/i);
    if (!match || !match[1]!.trim()) return HELP;
    const label = match[1]!.trim();
    const duplicate = await db
      .prepare('SELECT project_id FROM goal_projects WHERE owner_id=? AND create_command_id=?')
      .bind(ownerId, commandId)
      .first<{ project_id: string }>();
    if (duplicate) {
      const row = await db
        .prepare('SELECT label FROM goal_projects WHERE owner_id=? AND project_id=?')
        .bind(ownerId, duplicate.project_id)
        .first<{ label: string }>();
      return row
        ? `Progetto ${row.label} [${duplicate.project_id}] già registrato.`
        : 'Comando già elaborato.';
    }
    const id = crypto.randomUUID();
    const result = await db
      .prepare(
        'INSERT INTO goal_projects (owner_id, project_id, label, label_key, created_at, create_command_id) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(owner_id, create_command_id) DO NOTHING',
      )
      .bind(ownerId, id, label, normalizeProjectLabel(label), at, commandId)
      .run();
    return (result.meta?.changes ?? 0) > 0
      ? `Progetto creato: ${match[1]!.trim()} [${id}]`
      : 'Comando già elaborato.';
  }

  if (/^crea$/i.test(verb!)) {
    const parts = splitParts(body);
    if (parts.length < 4 || parts.length > 5) return HELP;
    const cadenceKey = parts[0]!.toLocaleLowerCase('it');
    const cadence: GoalWindow['cadence'] | undefined =
      cadenceKey === 'giornaliero'
        ? 'daily'
        : cadenceKey === 'settimanale'
          ? 'weekly'
          : cadenceKey === 'mensile'
            ? 'monthly'
            : undefined;
    const progress = parseProgress(parts[3]!);
    if (!cadence || !parts[1] || !parts[2] || !progress)
      return 'Dati non validi. Controlla frequenza, titolo, criterio e progresso.';
    const id = `goal-${commandId}`;
    const priorRevision = await store.mutation(ownerId, id, commandId);
    if (priorRevision !== null) {
      const prior = await store.read(ownerId, id);
      return prior ? `Comando già elaborato: ${describeGoal(prior.goal)}` : 'Comando già elaborato.';
    }
    let projectId: string | undefined;
    if (parts[4]) {
      const spec = parts[4]!.match(/^progetto\s*:\s*(.+?)(?:#([\w-]+))?$/i);
      if (!spec) return 'Usa progetto:<nome> oppure progetto:<nome>#<ID>.';
      const selectedId = spec[2];
      let projects: ProjectRow[];
      if (selectedId) {
        const row = await db
          .prepare('SELECT project_id, label FROM goal_projects WHERE owner_id=? AND project_id=?')
          .bind(ownerId, selectedId)
          .first<ProjectRow>();
        projects = row ? [row] : [];
      } else {
        const { results = [] } = await db
          .prepare(
            'SELECT project_id, label FROM goal_projects WHERE owner_id=? AND label_key=? ORDER BY project_id LIMIT ?',
          )
          .bind(ownerId, normalizeProjectLabel(spec[1]!), MAX_LIST + 1)
          .all<ProjectRow>();
        projects = results;
      }
      const resolution = resolveProjectLabel(
        spec[1]!,
        projects.map((row) => ({ id: row.project_id, label: row.label })),
        spec[2],
      );
      if (resolution.status === 'not-found')
        return 'Progetto non trovato. Usa “progetto lista” per vedere nomi e ID.';
      if (resolution.status === 'choose')
        return `Nome ambiguo; scegli un ID e ripeti il comando: ${resolution.choices.map((p) => `${p.label}#${p.id}`).join(', ')}`;
      projectId = resolution.projectId;
    }
    const result = createGoal({
      id,
      ownerId,
      actorId: ownerId,
      title: parts[1]!,
      criterion: parts[2]!,
      ...(projectId ? { projectId } : {}),
      window: makeWindow(cadence, localDay),
      progress,
      at,
    });
    if (!result.ok) return 'Dati non validi.';
    const write = await store.create(ownerId, result.goal, commandId);
    if (write.status === 'written') return `Obiettivo creato: ${describeGoal(result.goal)}`;
    if (write.status === 'replay') {
      const prior = await store.read(ownerId, id);
      return prior ? `Comando già elaborato: ${describeGoal(prior.goal)}` : 'Comando già elaborato.';
    }
    return writeMessage(write.status);
  }

  if (/^evidenza$/i.test(verb!)) {
    const parts = splitParts(body);
    if (parts.length !== 3 || !parts.every(Boolean)) return HELP;
    const findReceipt = db
      .prepare('SELECT evidence_id FROM goal_evidence WHERE owner_id=? AND command_id=?')
      .bind(ownerId, commandId);
    const receipt = await findReceipt.first<{ evidence_id: string }>();
    if (receipt) return `Evidenza già allegata [${receipt.evidence_id}].`;
    const stored = await store.read(ownerId, parts[0]!);
    if (!stored || stored.goal.status === 'deleted') return 'Obiettivo non trovato.';
    const evidenceId = crypto.randomUUID();
    const result = await db
      .prepare(
        "INSERT INTO goal_evidence (owner_id, evidence_id, goal_id, reference, note, attached_at, command_id) SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM goals WHERE owner_id=? AND goal_id=? AND revision=? AND json_extract(goal_json, '$.status') <> 'deleted') ON CONFLICT(owner_id, command_id) DO NOTHING",
      )
      .bind(
        ownerId,
        evidenceId,
        parts[0],
        parts[1],
        parts[2],
        at,
        commandId,
        ownerId,
        parts[0],
        stored.revision,
      )
      .run();
    if ((result.meta?.changes ?? 0) > 0)
      return `Evidenza allegata [${evidenceId}]. Il completamento resta manuale.`;
    const concurrentReceipt = await findReceipt.first<{ evidence_id: string }>();
    return concurrentReceipt
      ? `Evidenza già allegata [${concurrentReceipt.evidence_id}].`
      : writeMessage('conflict');
  }

  const mutation = text.match(
    /^(avanzamento|criterio|rinomina|completa|elimina)\s+([^\s|]+)(?:\s*\|\s*(.*))?$/i,
  );
  if (!mutation) return HELP;
  const action = mutation[1]!.toLocaleLowerCase('it');
  const goalId = mutation[2]!;
  const receipt = await store.mutation(ownerId, goalId, commandId);
  if (receipt !== null) return 'Comando già elaborato.';
  const stored = await store.read(ownerId, goalId);
  if (!stored) return 'Obiettivo non trovato.';
  const goal = stored.goal;
  let updated: GoalResult;
  if (action === 'completa') updated = completeGoal(goal, ownerId, at);
  else if (action === 'elimina') updated = deleteGoal(goal, ownerId, at);
  else if (action === 'rinomina') updated = renameGoal(goal, ownerId, at, mutation[3] ?? '');
  else if (action === 'criterio') updated = correctGoal(goal, ownerId, at, { criterion: mutation[3] ?? '' });
  else {
    const progress = parseProgress(mutation[3] ?? '');
    if (!progress) return 'Progresso non valido. Usa una nota o valore/obiettivo/unità.';
    updated = correctGoal(goal, ownerId, at, { progress });
  }
  if (!updated.ok) return updated.reason === 'inactive' ? 'Obiettivo non attivo.' : 'Dati non validi.';
  const write = await store.update(ownerId, goalId, stored.revision, updated.goal, commandId);
  return write.status === 'written'
    ? action === 'completa'
      ? 'Completamento registrato.'
      : action === 'elimina'
        ? 'Obiettivo eliminato; lo storico è conservato.'
        : 'Obiettivo aggiornato.'
    : writeMessage(write.status);
}

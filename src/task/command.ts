import { createTaskStore, type Task } from './store.ts';

const pageSize = 10;

function taskLine(task: Task): string {
  return `#${task.id} · ${task.title}${task.dueDate ? ` · scadenza ${task.dueDate}` : ''}`;
}

export async function showTasks(db: D1Database, ownerId: string, page = 1): Promise<string> {
  if (!Number.isInteger(page) || page < 1 || page > 1000) return 'Pagina non valida. Usa /attivita <pagina>.';
  const store = createTaskStore(db);
  const offset = (page - 1) * pageSize;
  const [open, completed] = await Promise.all([
    store.list(ownerId, { status: 'open', limit: pageSize + 1, offset }),
    store.list(ownerId, { status: 'completed', limit: pageSize + 1, offset }),
  ]);
  const section = (label: string, tasks: Task[]) =>
    [
      label,
      ...tasks.slice(0, pageSize).map(taskLine),
      ...(!tasks.length ? ['Nessuna.'] : []),
      ...(tasks.length > pageSize ? [`Altre attività: /attivita ${page + 1}`] : []),
    ].join('\n');
  const pageLabel = page === 1 ? '' : `Pagina ${page}\n`;
  return `${pageLabel}${section('Da fare', open)}\n\n${section('Completate', completed)}`;
}

export async function handleTaskCommand(input: {
  db: D1Database;
  ownerId: string;
  commandId: string;
  sentAt: number;
  args: string;
}): Promise<string> {
  const { db, ownerId, commandId, sentAt } = input;
  const args = input.args.trim();
  const pageCommand = /^([1-9]\d{0,3})$/u.exec(args);
  if (!args) return showTasks(db, ownerId);
  if (pageCommand) return showTasks(db, ownerId, Number(pageCommand[1]));
  const store = createTaskStore(db);
  const timestamp = new Date(sentAt).toISOString();
  const add = /^aggiungi\s+([^|]+?)(?:\s*\|\s*(\S*)?(?:\s*\|\s*(.+))?)?$/u.exec(args);
  if (add) {
    const taskId = commandId.split(':').at(-1)!;
    const area = add[3]?.trim();
    const result = await store.add({
      ownerId,
      taskId,
      title: add[1],
      ...(add[2] ? { dueDate: add[2] } : {}),
      ...(area ? { area } : {}),
      commandId,
      createdAt: timestamp,
    });
    if (result.status === 'written' || result.status === 'replay') return `Attività registrata · #${taskId}`;
    return 'Controlla titolo, scadenza e area. La data va scritta come AAAA-MM-GG.';
  }
  const complete = /^completa\s+#?([1-9]\d{0,15})$/u.exec(args);
  if (complete) {
    const result = await store.complete({
      ownerId,
      taskId: complete[1],
      commandId,
      completedAt: timestamp,
    });
    return result.status === 'written' || result.status === 'replay'
      ? `Attività completata · #${complete[1]}`
      : 'Non trovo un’attività aperta con quel numero. Usa /attivita per vedere l’elenco.';
  }
  return 'Usa /attivita [pagina], /attivita aggiungi <titolo> [| AAAA-MM-GG [| area]] oppure /attivita completa <numero>.';
}

import { createDailyNoteStore } from './daily-note-store.ts';

const entriesPerPage = 5;

export async function showDailyNote(
  db: D1Database,
  { ownerId, today, timeZone, args }: { ownerId: string; today: string; timeZone: string; args: string },
): Promise<string> {
  const [dayArg, pageArg, ...extra] = args.trim().split(/\s+/u).filter(Boolean);
  const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const day = dayArg ?? yesterday;
  const page = pageArg === undefined ? 1 : Number(pageArg);
  const date = new Date(`${day}T00:00:00Z`);
  if (
    extra.length ||
    !/^\d{4}-\d{2}-\d{2}$/u.test(day) ||
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 10) !== day ||
    !Number.isSafeInteger(page) ||
    page < 1
  )
    return 'Usa /giorno [AAAA-MM-GG] [pagina] per leggere la nota chiusa.';

  const note = await createDailyNoteStore(db).readLatest(ownerId, day);
  if (!note) return `La nota del ${day} è ancora in attesa di chiusura.`;
  const pageCount = Math.max(1, Math.ceil(note.sourceSnapshot.length / entriesPerPage));
  if (page > pageCount) return `Usa /giorno ${day} con una pagina da 1 a ${pageCount}.`;
  const clock = new Intl.DateTimeFormat('it-IT', { timeZone, hour: '2-digit', minute: '2-digit' });
  const start = (page - 1) * entriesPerPage;
  const entries = note.sourceSnapshot
    .slice(start, start + entriesPerPage)
    .map(({ sentAt, text }) => `${clock.format(sentAt)} — ${text}`);
  const considerations = note.considerations;
  const summary =
    considerations &&
    typeof considerations === 'object' &&
    'text' in considerations &&
    typeof considerations.text === 'string'
      ? considerations.text
      : '';

  return [
    `Nota del ${day} · revisione ${note.version}`,
    note.stale ? 'La nota è in aggiornamento dopo una correzione.' : '',
    page === 1 && summary ? `Considerazioni\n${summary}` : '',
    `Annotazioni originali\n${entries.join('\n\n')}`,
    page < pageCount ? `Continua con /giorno ${day} ${page + 1}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

import { dailyConsiderationText } from './revision.ts';
import { dayMs, isCalendarDay, isoDay, utcDate, zoneFormatter } from '../../calendar.ts';
import { createDailyNoteStore } from './store.ts';

const entriesPerPage = 5;

export async function showDailyNote(
  db: D1Database,
  { ownerId, today, timeZone, args }: { ownerId: string; today: string; timeZone: string; args: string },
): Promise<string> {
  const [dayArg, pageArg, ...extra] = args.trim().split(/\s+/u).filter(Boolean);
  const yesterday = isoDay(new Date(utcDate(today).getTime() - dayMs));
  const day = dayArg ?? yesterday;
  const page = pageArg === undefined ? 1 : Number(pageArg);
  if (extra.length || !isCalendarDay(day) || !Number.isSafeInteger(page) || page < 1)
    return 'Usa /giorno [AAAA-MM-GG] [pagina] per leggere la nota chiusa.';

  const note = await createDailyNoteStore(db).readLatest(ownerId, day);
  if (!note) return `La nota del ${day} è ancora in attesa di chiusura.`;
  const pageCount = Math.max(1, Math.ceil(note.sourceSnapshot.length / entriesPerPage));
  if (page > pageCount) return `Usa /giorno ${day} con una pagina da 1 a ${pageCount}.`;
  const clock = zoneFormatter(timeZone, 'clock');
  const start = (page - 1) * entriesPerPage;
  const entries = note.sourceSnapshot
    .slice(start, start + entriesPerPage)
    .map(({ messageId, sentAt, text }) => `${clock.format(sentAt)} — ${text}\nFonte appunto ${messageId}`);
  const summary = dailyConsiderationText(note.considerations);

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

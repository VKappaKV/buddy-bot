export type Note = { text: string; time: string; voice: boolean; corrected?: boolean };
export type Task = { title: string; done: boolean };
export type Journal = { notes: Note[]; tasks: Task[] };
export type Mode = 'text' | 'voice' | 'edit';

type Reply =
  | { kind: 'clarify' }
  | { kind: 'offer'; title: string }
  | { kind: 'saved'; note: Note }
  | { kind: 'today'; notes: Note[] }
  | { kind: 'tasks'; tasks: Task[] }
  | { kind: 'message'; text: string };

export type Turn = { sent: string; voice: boolean; time: string; reply: Reply; correction?: boolean };

function today(notes: Note[]): Reply {
  return notes.length
    ? { kind: 'today', notes: [...notes] }
    : say('Non hai ancora scritto nulla oggi. Raccontami un momento della tua giornata.');
}

function say(text: string): Reply {
  return { kind: 'message', text };
}

function save(notes: Note[], note: Note): Reply {
  notes.push(note);
  return { kind: 'saved', note };
}

export function completeTask(journal: Journal, index: number) {
  const task = journal.tasks[index];
  if (task && !task.done) journal.tasks[index] = { ...task, done: true };
}

// The public demo runs locally. Only the private Telegram chat uses the live classifier.
function normalize(text: string) {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\d]+/gu, ' ')
    .trim()
    .replace(/^(?:ciao |ehi |buddy |per favore )+/, '')
    .replace(/ (?:per favore|grazie)$/, '');
}

function interpret(journal: Journal, note: Note): Reply {
  const { text } = note;
  const request = normalize(text).replace(/^oggi /, '');
  const question =
    text.endsWith('?') ||
    /^(?:che (?:cosa |ho |mi |devo )|cosa |come |com e |chi |dove |quando |perche |quali |quanto |puoi |mi puoi |mi fai |potresti )/.test(
      request,
    );
  const reading =
    /^(?:mi )?(?:mostra(?:mi|re)?|mostri|(?:ri)?leggi(?:mi)?|(?:ri)?leggere|ricorda(?:mi)?|ricordi|racconta(?:mi)?|riepiloga(?:mi)?|riassumi(?:mi)?|fammi|dammi|vorrei (?:vedere|sapere|rileggere)|voglio (?:vedere|sapere|rileggere)|apri|dimmi)\b/.test(
      request,
    );

  // A personal reflection can itself be a question.
  if (
    /^(?:mi chiedo|chissa|sto pensando|mi sento|che bello|che giornata)\b/.test(request) ||
    /^(?:come mai|perche|come) (?:oggi )?(?:mi |sono |sto |faccio |ho paura|non riesco)/.test(request)
  ) {
    return save(journal.notes, note);
  }

  const taskTitle = text.match(
    /^(?:devo |ricordami di |(?:aggiungi|metti|segna) (?:in lista|alla lista|tra le (?:attività|cose da fare))\s*[:,-]?\s*|da fare:\s*)(.+)$/iu,
  );
  if (taskTitle && !text.endsWith('?')) {
    const title = taskTitle[1].trim().replace(/\.$/, '');
    if (title) return { kind: 'offer', title: title[0].toUpperCase() + title.slice(1) };
  }

  const tasks =
    /\b(?:attivita|impegni|da fare|devo (?:ancora )?fare|in sospeso|in lista|in programma|scadenze|lista|task|da completare|da finire|mi manca da fare)\b/.test(
      request,
    );
  const diary =
    /\b(?:appunt[io]|diario|nota|note|annotazioni|giornata|scritto|annotato|segnato|registrato|salvato|raccontato|detto|fatto|successo|andata oggi|riepilogo|riassunto|riassumi|riepiloga)\b/.test(
      request,
    );
  const past = /\b(?:ieri|settimana|mese|scorsa|scorso)\b/.test(request);
  if (tasks && (question || reading || /^(le mie )?(attivita|cose da fare|impegni)$/.test(request))) {
    return journal.tasks.length
      ? { kind: 'tasks', tasks: [...journal.tasks] }
      : say('La lista è vuota. Prova a scrivermi «Devo riportare il libro in biblioteca».');
  }
  if (diary && (reading || question || /^(?:il )?diario di oggi$|^(?:gli )?appunti di oggi$/.test(request))) {
    return past ? say('Nella demo posso rileggere solo gli appunti di oggi.') : today(journal.notes);
  }
  if (
    question ||
    reading ||
    !request ||
    /^(oggi|diario|appunti|ciao)$/.test(request) ||
    text.startsWith('/')
  ) {
    return { kind: 'clarify' };
  }
  return save(journal.notes, note);
}

function resolve(journal: Journal, previous: Turn, answer: string): Reply | undefined {
  const request = normalize(answer);
  if (
    /^(?:(?:salva(?:lo|la)?|annota(?:lo|la)?|segna(?:lo|la)?)(?: come appunto| nel diario)?|come appunto|nel diario)$/.test(
      request,
    )
  ) {
    return save(journal.notes, { text: previous.sent, time: previous.time, voice: previous.voice });
  }
  if (
    previous.reply.kind === 'offer' &&
    /^(?:(?:si|ok|certo) )?(?:si|ok|certo|aggiungi(?:lo|la)?|metti(?:lo|la)?)(?: in lista| alla lista)?$/.test(
      request,
    )
  ) {
    const title = previous.reply.title;
    journal.tasks.push({ title, done: false });
    return say('Ho aggiunto «' + title + '» alle cose da fare. Puoi spuntarla nella pagina di oggi.');
  }
  if (/^(?:no|annulla|lascia stare)$/.test(request)) return say('Va bene, non ho aggiunto nulla.');
  if (/^(?:mostra|mostrami|rileggi|leggi|gli appunti|il diario)$/.test(request)) return today(journal.notes);
}

export function submit(
  journal: Journal,
  mode: Mode,
  text: string,
  editIndex: number,
  time: string,
  previous?: Turn,
): Turn {
  const voice = mode === 'voice';
  if (mode === 'edit') {
    const original = journal.notes[editIndex];
    const changed = original.text !== text;
    if (changed) journal.notes[editIndex] = { ...original, text, corrected: true };
    return {
      sent: text,
      time,
      voice,
      correction: true,
      reply: say(
        changed ? 'Ho corretto l’appunto delle ' + original.time + '.' : 'L’appunto è rimasto uguale.',
      ),
    };
  }

  const answer =
    previous && (previous.reply.kind === 'clarify' || previous.reply.kind === 'offer')
      ? resolve(journal, previous, text)
      : undefined;
  return { sent: text, voice, time, reply: answer ?? interpret(journal, { text, voice, time }) };
}

import { describe, expect, it } from 'vitest';
import {
  completeTask,
  submit,
  type Journal,
  type Mode,
  type Turn,
} from '../site/src/lib/buddy-chat/model.ts';

function demo() {
  const journal: Journal = { notes: [], tasks: [] };
  let previous: Turn | undefined;
  function send(text: string, mode: Mode = 'text', time = '08:12') {
    previous = submit(journal, mode, text, -1, time, previous);
    return previous.reply;
  }
  return { journal, send };
}

describe('Buddy web demo', () => {
  it.each(['text', 'voice'] as const)('handles reflections and requests equally in %s', (mode) => {
    const { journal, send } = demo();
    const reflection = 'Perché oggi mi sento così stanco?';
    expect(send(reflection, mode).kind).toBe('saved');
    for (const request of [
      'Che cosa ho scritto oggi?',
      'Mi rileggi gli appunti di oggi?',
      'Buddy, fammi vedere il diario',
      'Puoi riassumere la mia giornata?',
      'Oggi cosa ho annotato',
      'Mostra gli appunti',
    ]) {
      expect(send(request, mode)).toMatchObject({ kind: 'today', notes: [{ text: reflection }] });
    }
    expect(journal.notes).toHaveLength(1);
  });

  it('only writes an ambiguous message on confirmation, retaining its original time and source', () => {
    const { journal, send } = demo();
    expect(send('Oggi?').kind).toBe('clarify');
    send('Mostra gli appunti');
    expect(journal.notes).toHaveLength(0);
    expect(send('Quando riparte il treno?', 'voice').kind).toBe('clarify');
    send('Salvalo', 'text', '08:35');
    expect(journal.notes).toEqual([{ text: 'Quando riparte il treno?', time: '08:12', voice: true }]);
  });

  it('keeps corrections in place and leaves earlier chat replies intact', () => {
    const { journal, send } = demo();
    send('Colazione');
    send('Treno per Roma', 'voice', '09:43');
    const before = send('Cosa ho scritto oggi?');
    submit(journal, 'edit', 'Treno per Parma', 1, '11:31');
    expect(before).toMatchObject({ notes: [{ text: 'Colazione' }, { text: 'Treno per Roma' }] });
    expect(send('Leggimi il diario')).toEqual({
      kind: 'today',
      notes: [
        { text: 'Colazione', time: '08:12', voice: false },
        { text: 'Treno per Parma', time: '09:43', voice: true, corrected: true },
      ],
    });
  });

  it('does not mistake the beginning of a new note for consent', () => {
    const { journal, send } = demo();
    send('Devo fare la valigia');
    const text = 'Si è rotto il manico della valigia.';
    expect(send(text).kind).toBe('saved');
    expect(journal.tasks).toHaveLength(0);
    expect(journal.notes[0].text).toBe(text);
  });

  it('distinguishes a task request from a fact and only adds confirmed tasks', () => {
    const { journal, send } = demo();
    expect(send('Ho finito quel libro sul treno. Che finale!').kind).toBe('saved');
    expect(send('Devo restituire il libro.').kind).toBe('offer');
    expect(journal.tasks).toHaveLength(0);
    send('Sì, aggiungila');
    send('Devo fare la valigia', 'voice');
    send('Sì');
    send('Devo cambiare il biglietto');
    send('No');
    completeTask(journal, 0);
    for (const question of [
      'Cosa mi resta da fare?',
      'Quali attività ho ancora aperte?',
      'Mostrami la lista',
    ]) {
      expect(send(question, 'voice')).toEqual({
        kind: 'tasks',
        tasks: [
          { title: 'Restituire il libro', done: true },
          { title: 'Fare la valigia', done: false },
        ],
      });
    }
    expect(journal.notes).toHaveLength(1);
  });
});

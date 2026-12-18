// Worked examples, not inference results. Only the signal extraction runs.
export const decisionExamples = [
  { text: 'Mostrami gli appunti di oggi', action: 'today', reason: 'Leggi le note della giornata.' },
  { text: 'Mostrami le attività', action: 'tasks', reason: 'Apri le attività, senza leggere il diario.' },
  { text: 'Salva la nota per Giulia Rossi', action: 'save', reason: 'Conserva il testo originale in Buddy.' },
  { text: 'Non salvare il numero di Sara', action: 'clarify', reason: 'La negazione blocca il salvataggio.' },
  {
    text: 'Ricordami di chiamare Marco domani',
    action: 'clarify',
    reason: 'Promemoria fuori dalle azioni disponibili.',
  },
  {
    text: 'Mostrami le attività di Marco',
    action: 'clarify',
    reason: 'Il filtro ha perso il nome richiesto.',
  },
];

const vocabulary = new Map([
  ['mostrami', 'LEGGI'],
  ['leggi', 'LEGGI'],
  ['rileggi', 'LEGGI'],
  ['appunti', 'NOTE'],
  ['nota', 'NOTE'],
  ['diario', 'NOTE'],
  ['attività', 'ATTIVITÀ'],
  ['compiti', 'ATTIVITÀ'],
  ['oggi', 'OGGI'],
  ['domani', 'DOMANI'],
  ['salva', 'SALVA'],
  ['salvare', 'SALVA'],
  ['non', 'NEGA'],
  ['ricordami', 'PROMEMORIA'],
  ['chiamare', 'CHIAMA'],
  ['la', ''],
  ['le', ''],
  ['gli', ''],
  ['il', ''],
  ['di', ''],
  ['per', ''],
]);

export function decisionSignals(text: string) {
  const signals: string[] = [];
  for (const word of text
    .toLowerCase()
    .normalize('NFC')
    .match(/[\p{L}\p{N}]+/gu) ?? []) {
    const signal = vocabulary.get(word) ?? '[DATO]';
    if (signal && !(signal === '[DATO]' && signals.at(-1) === signal)) signals.push(signal);
  }
  return signals;
}

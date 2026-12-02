export type View = 'splash' | 'core' | 'info';
export type Polarity = 'dark' | 'light';
export type CaptureMode = 'text' | 'voice' | 'vault';
export type VisualLanguage = 'fui' | 'cartoon' | 'sketch' | 'minimal';

export const GITHUB_URL = 'https://github.com/VKappaKV/buddy-bot';

export const PRESETS = [
  {
    label: 'Nota rapida',
    input: 'Portare il microfono venerdì per il podcast.',
    receipt: 'Annotazione salvata · 2026-11-24.md',
    progress: 34,
  },
  {
    label: 'Task Linear',
    input: 'Collega PR #42 al rilascio di novembre.',
    receipt: 'Evidenza collegata · LIN-108 · PR #42',
    progress: 36,
  },
] as const;

export const VAULT_ENTRIES = [
  { line: '01', weight: 5, text: '## 2026-11-24 · Diario', tag: 'HEAD' },
  { line: '02', weight: 4, text: '- [14:08] Portare il microfono venerdì. #audio', tag: 'TG' },
  { line: '03', weight: 5, text: '- [14:19] [MIC 0:14] Chiudere nota architettura', tag: 'R2' },
  { line: '04', weight: 4, text: '- [14:32] PR #42 → Obiettivo Q4 · LIN-108', tag: 'SYNC' },
] as const;

export const SPECS = [
  {
    num: '01',
    code: '01 // CATTURA',
    title: 'Cattura immediata',
    cartoonTitle: 'Prendo tutto al volo!',
    text: 'Appunti testuali e note vocali istantanee da Telegram e WhatsApp, con ricevuta immediata.',
  },
  {
    num: '02',
    code: '02 // CONTESTO',
    title: 'Contesto collegato',
    cartoonTitle: 'Collego i puntini!',
    text: 'Collega commit, pull request GitHub e issue Linear agli obiettivi giornalieri.',
  },
  {
    num: '03',
    code: '03 // VAULT',
    title: 'Vault protetto',
    cartoonTitle: 'Non tocco le tue note!',
    text: 'Sincronizzazione diretta nel tuo vault Obsidian. Le modifiche manuali vengono sempre preservate.',
  },
  {
    num: '04',
    code: '04 // MOTORE',
    title: 'Motore edge',
    cartoonTitle: 'Veloce e blindato!',
    text: 'Runtime edge su Cloudflare con deduplicazione transazionale e archivio audio cifrato.',
  },
] as const;

export const EQ_BARS = [28, 52, 76, 44, 90, 68, 96, 58, 82, 40, 72, 88, 50, 64, 34, 46] as const;

export const VOICE_TRANSCRIPT = 'Chiudere la nota di architettura prima di sera.';

export const LANGUAGE_OPTIONS: ReadonlyArray<{
  id: VisualLanguage;
  label: string;
  short: string;
  hint: string;
}> = [
  { id: 'fui', label: 'FUI', short: '01', hint: 'HUD tecnico · Telemetria' },
  { id: 'cartoon', label: 'Cartoon', short: '02', hint: 'Disegnato · Giocoso' },
  { id: 'sketch', label: 'Sketch', short: '03', hint: 'Illustrato · Editoriale' },
  { id: 'minimal', label: 'Minimal', short: '04', hint: 'Essenziale · Puro' },
];

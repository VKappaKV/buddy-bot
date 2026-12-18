import { defaultTheme, drawBox, paint, text, truncate, widthOf, type AppOptions, type Frame } from 'tui';

export type Area = Frame['rect'];
export type Style = Parameters<Frame['styles']['style']>[0];

export const ground = '#191622';
export const surface = '#262132';
const paper = '#fff3e9';
const pink = '#ffadd2';
const mint = '#85e4ca';
const red = '#ff8b9b';
export const ink: Style = { fg: paper, bg: ground };
const border: Style = { fg: '#655772', bg: ground };
export const accent: Style = { fg: pink, bg: ground, bold: true };
export const apricot: Style = { ...accent, fg: '#ffc38e' };
export const sky: Style = { ...accent, fg: '#94d6ff' };
export const lilac: Style = { ...accent, fg: '#c6afff' };
export const theme = {
  ...defaultTheme,
  primary: accent,
  heading: { ...ink, bold: true },
  muted: { fg: '#bdb2ce', bg: ground },
  border,
  highlight: { fg: paper, bg: '#493650', bold: true },
  selected: accent,
  destructive: { fg: red, bg: ground, bold: true },
  success: { fg: mint, bg: ground, bold: true },
} satisfies NonNullable<AppOptions['theme']>;

const tabs = [
  ['Infrastruttura', 'Infra', 'Servizi e code', accent],
  ['Uso modelli', 'Uso', 'Traffico e costi', sky],
  ['Pipeline AI', 'AI', 'Modelli per ruolo', lilac],
  ['Catalogo', 'Catalogo', 'Modelli e prezzi', apricot],
  ['Esecuzioni', 'Esec.', 'Registro attività', theme.success],
] as const;

export const display = (value: string) => value.replace(/\p{Cc}|\p{Cf}/gu, ' ');

export function put(frame: Frame, x: number, y: number, width: number, value: string, style: Style = ink) {
  if (y >= 0 && y < frame.rect.rows && width > 0) text(frame, x, y, truncate(display(value), width), style);
}

export function line(frame: Frame, y: number, value: string, style: Style = ink) {
  put(frame, 2, y, frame.rect.columns - 4, value, style);
}

export function panelText(
  frame: Frame,
  x: number,
  y: number,
  width: number,
  value: string,
  style: Style = ink,
) {
  put(frame, x, y, width, value, { ...style, bg: style.bg === theme.highlight.bg ? style.bg : surface });
}

export function box(frame: Frame, area: Area, title: string, selected = false, tint: Style = lilac) {
  paint(frame, area, { bg: surface });
  return drawBox(frame.cells, area, {
    border: 'rounded',
    style: frame.styles.style({ ...(selected ? accent : border), bg: surface }),
    title: truncate(display(title), area.columns - 4),
    titleStyle: frame.styles.style({ ...(selected ? accent : tint), bg: surface }),
  });
}

export function rule(frame: Frame, x: number, y: number, width: number, style: Style = border) {
  put(frame, x, y, width, '─'.repeat(width), style);
}

// Each pair of pixel rows shares one terminal row. The face is drawn with ordinary glyphs.
const bunny = [
  '.ww.........',
  'wppw....ww..',
  '.wpw..wwwww.',
  '..wwwwwww.ww',
  '.wwwwwwwww..',
  '.wwwwwwwww..',
  '.ppwwwwwpp..',
  '..wwwwwww...',
];
const fur: Record<string, `#${string}`> = { '.': ground, w: paper, p: pink };

function mascot(frame: Frame, face: string, plain: boolean) {
  if (plain) {
    put(frame, 4, 0, 10, ' (\\ (\\');
    put(frame, 4, 1, 10, '( ' + face + ' )');
    put(frame, 4, 2, 10, ' (u) (u)');
    return;
  }
  for (let y = 0; y < bunny.length; y += 2) {
    for (let x = 0; x < bunny[y].length; x++) {
      const top = fur[bunny[y][x]];
      const bottom = fur[bunny[y + 1][x]];
      if (top !== ground || bottom !== ground) put(frame, 3 + x, y / 2, 1, '▀', { fg: top, bg: bottom });
    }
  }
  put(frame, 6, 2, 5, face, { fg: ground, bg: paper, bold: true });
  put(frame, 2, 2, 1, '✦', apricot);
  put(frame, 15, 2, 1, '✧', accent);
}

export function header(
  frame: Frame,
  tab: number,
  scope: string,
  demo: boolean,
  face: string,
  plain: boolean,
) {
  const width = frame.rect.columns;
  const [, , caption, tint] = tabs[tab];
  mascot(frame, face, plain);
  put(frame, 18, 1, 11, 'Buddy Admin', frame.theme.heading);
  put(frame, 18, 2, 18, caption, tint);
  const badge = demo ? 'Demo · dati simulati' : display(scope);
  const size = Math.min(width - 32, widthOf(badge) + 2);
  put(frame, width - 2 - size, 1, size, ' ' + truncate(badge, size - 2) + ' ', {
    ...(demo ? apricot : sky),
    bg: surface,
  });
  const labels = tabs.map((entry, i) => String(i + 1) + ' ' + entry[width >= 78 ? 0 : 1]);
  const spare = width - 4 - labels.reduce((sum, label) => sum + widthOf(label) + 2, 0);
  let x = 2;
  labels.forEach((label, index) => {
    const start = x + Math.floor((index * spare) / (tabs.length - 1));
    const color = tabs[index][3];
    if (index === tab) {
      put(frame, start, 4, widthOf(label) + 2, '▸' + label + ' ', { fg: ground, bg: color.fg, bold: true });
    } else {
      put(frame, start + 1, 4, 1, label[0], color);
      put(frame, start + 2, 4, widthOf(label) - 1, label.slice(1), frame.theme.muted);
    }
    x += widthOf(label) + 2;
  });
}

export function shortcuts(frame: Frame, hints: string[][]) {
  const y = frame.rect.rows - 1;
  paint(frame, { x: 0, y, columns: frame.rect.columns, rows: 1 }, { bg: surface });
  let x = 2;
  const compact =
    hints.reduce((total, [key, label]) => total + widthOf(key) + widthOf(label) + 5, 0) >
    frame.rect.columns - 2;
  for (const [key, label] of hints) {
    const cap = key && !compact ? ' ' + key + ' ' : key;
    const size = widthOf(cap);
    const labelWidth = widthOf(label);
    if (x + size + labelWidth + 1 > frame.rect.columns - 1) break;
    if (key)
      put(frame, x, y, size, cap, {
        fg: ground,
        bg: key === 'Esc' ? theme.muted.fg : pink,
        bold: true,
      });
    panelText(frame, x + size + 1, y, labelWidth, label);
    x += size + labelWidth + 3;
  }
}

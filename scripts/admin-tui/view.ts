import { Input, paint, truncate, widthOf, type AppOptions, type Frame } from 'tui';
import {
  accent,
  apricot,
  box,
  display,
  ground,
  header,
  ink,
  lilac,
  line,
  panelText,
  put,
  rule,
  shortcuts,
  sky,
  surface,
  theme,
  type Area,
  type Style,
} from './appearance.ts';
import { aiStrategies, aiUses, parseRoute, type AiAdminState, type AiUse } from '../../src/ai/routes.ts';
import { decisionExamples, decisionSignals } from './decision-preview.ts';
import type { AdminApi, CatalogModel, DailyUsage, Infra, ModelUsage, Usage, WindowDays } from './api.ts';
import type { Execution } from '../../src/executions.ts';

const uses = Object.keys(aiUses) as AiUse[];
const strategies = Object.keys(aiStrategies) as (keyof typeof aiStrategies)[];
const periods = [1, 7, 30] as const;
const refreshMs = [10_000, 30_000, 15_000, 300_000, 10_000] as const;
const number = new Intl.NumberFormat('it-IT', { maximumFractionDigits: 2 });
const usd = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'USD', maximumFractionDigits: 5 });
const stepPrice = new Intl.NumberFormat('it-IT', { maximumFractionDigits: 8 });
const executionTime = new Intl.DateTimeFormat('it-IT', {
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});
const outcomes = {
  ok: 'OK',
  error: 'Errore',
  queued: 'In coda',
  retry: 'Riprova',
  deferred: 'Rinviata',
  skipped: 'Saltata',
};
const inputs = { text: 'Testo', voice: 'Vocale', command: 'Comando', summary: 'Sintesi' };
const states = {
  ok: ['✓', theme.success],
  error: ['×', theme.destructive],
  queued: ['◷', sky],
  retry: ['↻', apricot],
  deferred: ['◇', lilac],
  skipped: ['–', theme.muted],
} as const;
const series = [sky, accent, lilac, apricot, theme.success];
const periodLabel = (days: WindowDays) => (days === 1 ? 'Ieri UTC' : `Ultimi ${days} giorni completi UTC`);

type Draft = { model: string; fallback: string; strategy: keyof typeof aiStrategies };

function draftRoute(draft: Draft) {
  return parseRoute(draft.model.trim(), draft.fallback.trim(), draft.strategy);
}

function bar(value: number, max: number, width: number) {
  const fill = max > 0 ? Math.round((value / max) * width * 8) : 0;
  const partial = ' ▏▎▍▌▋▊▉'[fill % 8];
  return '█'.repeat(Math.floor(fill / 8)) + (fill % 8 ? partial : '');
}

function dailyChart(
  frame: Frame,
  area: Area,
  label: string,
  values: number[],
  format: (n: number) => string,
  tone: Style,
) {
  const max = Math.max(0, ...values);
  const { x, y, columns, rows } = area;
  put(frame, x, y, columns, `${label}  ·  0–${format(max)}`, tone);
  const pitch = columns / values.length;
  const barWidth = values.length === 1 ? 3 : Math.min(6, Math.max(1, Math.floor(pitch) - 1));
  for (let row = 1; row <= rows; row++)
    put(frame, x, y + row, columns, '·'.repeat(columns), frame.theme.border);
  for (const [index, value] of values.entries()) {
    const height = max > 0 ? Math.ceil((value / max) * rows * 8) : 0;
    const left = Math.floor(index * pitch + (pitch - barWidth) / 2);
    for (let row = 0; row < rows && row * 8 < height; row++) {
      const mark = ' ▁▂▃▄▅▆▇█'[Math.min(8, height - row * 8)];
      put(frame, x + left, y + rows - row, barWidth, mark.repeat(barWidth), tone);
    }
  }
}

function table(frame: Frame, y: number, cols: [string, number][], rows: string[][]) {
  const draw = (values: string[], row: number) => {
    const bg = row === y || (row - y) % 2 ? ground : surface;
    if (bg === surface) paint(frame, { x: 2, y: row, columns: frame.rect.columns - 4, rows: 1 }, { bg });
    let x = 2;
    for (const [index, [, width]] of cols.entries()) {
      const value = truncate(display(values[index] ?? ''), width - 1);
      const color = row === y ? frame.theme.muted : index === 0 ? ink : series[(index - 1) % series.length];
      put(frame, x + (index ? width - 1 - widthOf(value) : 0), row, width - 1, value, { ...color, bg });
      x += width;
    }
  };
  draw(
    cols.map(([label]) => label),
    y,
  );
  rule(frame, 2, y + 1, frame.rect.columns - 4);
  rows.forEach((row, i) => draw(row, y + i + 2));
}

function modelTotals(rows: ModelUsage[]) {
  return rows.reduce(
    (total, row) => ({
      requests: total.requests + row.requests,
      credits: total.credits + row.credits,
      byok: total.byok + row.byok,
    }),
    { requests: 0, credits: 0, byok: 0 },
  );
}

export function createAdminView(api: AdminApi, quit: () => void, demo: boolean, plain = false) {
  let tab = 0;
  let offset = 0;
  let pageSize = 1;
  let rowCount = 0;
  let selected = 0;
  let days: WindowDays = 7;
  let infra: Infra | undefined;
  let usage: Usage | undefined;
  let today: Awaited<ReturnType<AdminApi['today']>> | undefined;
  let showModelTable = false;
  let control: AiAdminState | undefined;
  let catalog: CatalogModel[] | undefined;
  let executions: Execution[] | undefined;
  let executionIndex = 0;
  let executionDetail: Execution | undefined;
  let draft: Draft | undefined;
  let confirm: 'save' | 'restore' | undefined;
  let busy = false;
  let running = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reading: AbortController | undefined;
  let lastRead = '';
  let status = '';
  let failed = false;
  let filter = '';
  let searching = false;
  const use = () => uses[selected];
  let previewExample: number | undefined;
  let catalogIndex = 0;
  const filteredCatalog = () =>
    (catalog ?? []).filter(({ id }) => id.toLowerCase().includes(filter.trim().toLowerCase()));

  function backToRole(frame: Frame) {
    tab = 2;
    searching = false;
    offset = 0;
    reading?.abort();
    report('');
    schedule(frame);
  }

  function paginate(frame: Frame, count: number, header: number, pitch = 1) {
    rowCount = count;
    pageSize = Math.max(1, Math.floor((frame.rect.rows - header - 5) / pitch));
    offset = Math.min(offset, Math.max(0, rowCount - pageSize));
  }

  function report(message: string, error = false) {
    status = message;
    failed = error;
  }

  function schedule(frame: Frame) {
    clearTimeout(timer);
    if (running) timer = setTimeout(() => void load(frame, true), refreshMs[tab]);
  }

  function stop() {
    running = false;
    clearTimeout(timer);
    reading?.abort();
    reading = undefined;
  }

  async function load(frame: Frame, background = false) {
    if (
      busy ||
      (tab === 2 && (draft || confirm || previewExample !== undefined)) ||
      (background && tab === 3 && draft)
    ) {
      schedule(frame);
      return;
    }
    clearTimeout(timer);
    reading?.abort();
    const request = new AbortController();
    reading = request;
    const signal = request.signal;
    const currentTab = tab;
    if (!background) {
      lastRead = '';
      report('Caricamento…');
    }
    frame.redraw();
    try {
      let note = '';
      if (currentTab === 0) {
        const next = await api.infra(signal);
        if (signal.aborted) return;
        infra = next;
        const problems = next.filter(([, entry]) => 'error' in entry).length;
        if (problems) note = `${problems} fonti non disponibili`;
      }
      if (currentTab === 1) {
        const [history, current] = await Promise.all([api.models(days, signal), api.today(signal)]);
        if (signal.aborted) return;
        today = current;
        if ('error' in history && usage && 'value' in usage) note = 'Storico non aggiornato';
        else usage = history;
      }
      if (currentTab === 2) {
        const next = await api.control(signal);
        if (signal.aborted || draft || confirm) return;
        control = next;
      }
      if (currentTab === 3) {
        const next = await api.catalog(signal);
        if (signal.aborted) return;
        catalog = [...next].sort((a, b) => a.id.localeCompare(b.id));
      }
      if (currentTab === 4) {
        const next = await api.executions(signal);
        if (signal.aborted) return;
        const selectedId = executions?.[executionIndex]?.id;
        if (executionIndex > 0 || executionDetail)
          executionIndex = Math.max(
            0,
            next.findIndex((entry) => entry.id === selectedId),
          );
        executions = next;
      }
      lastRead = new Date().toLocaleTimeString('it-IT', { hour12: false });
      report(note ? `${note} · lettura ${lastRead}` : `Aggiornato alle ${lastRead}`, Boolean(note));
    } catch (error) {
      if (!signal.aborted && !(currentTab === 2 && (draft || confirm))) {
        const reason = error instanceof Error ? error.message : 'Aggiornamento non riuscito.';
        report(lastRead ? `Ultima lettura ${lastRead} · ${reason}` : reason, true);
      }
    } finally {
      if (reading === request) {
        reading = undefined;
        schedule(frame);
        frame.redraw();
      }
    }
  }

  function start(frame: Frame) {
    running = true;
    void load(frame);
  }

  async function write(frame: Frame, action: 'save' | 'restore') {
    const route = action === 'save' && draft ? draftRoute(draft) : null;
    if (action === 'save' && !route) {
      report('Controlla gli ID e usa un modello di riserva diverso.', true);
      return;
    }
    const id = use();
    reading?.abort();
    reading = undefined;
    clearTimeout(timer);
    busy = true;
    report('Invio al Worker…');
    frame.redraw();
    try {
      await api.write(id, route);
      draft = undefined;
      if (control) control = { ...control, routes: { ...control.routes, [id]: route } };
      report('Configurazione aggiornata.');
    } catch (error) {
      report(error instanceof Error ? error.message : 'Salvataggio non riuscito.', true);
    } finally {
      busy = false;
      schedule(frame);
      frame.redraw();
    }
  }

  function infraView(frame: Frame) {
    line(frame, 6, 'Cloudflare', frame.theme.heading);
    if (!infra) return line(frame, 8, 'Caricamento delle metriche Cloudflare…', frame.theme.muted);
    const wide = frame.rect.columns >= 78;
    const width = frame.rect.columns - 4;
    const available = infra.filter(([, entry]) => 'value' in entry).length;
    const count = `${available}/${infra.length} fonti disponibili`;
    put(
      frame,
      width + 2 - widthOf(count),
      6,
      widthOf(count),
      count,
      available === infra.length ? theme.success : apricot,
    );
    const half = Math.floor((width - 2) / 2);
    const queues = infra.slice(2).flatMap(([, entry]) => ('value' in entry ? [entry.value.metrics] : []));
    const backlogMax = Math.max(0, ...queues.map((metrics) => metrics[0][1]));
    const labelSize = widthOf('Messaggi ' + number.format(backlogMax));
    const bytesSize = Math.max(0, ...queues.map((metrics) => widthOf(number.format(metrics[1][1]) + ' B')));
    const tones = [apricot, sky, lilac, accent];
    const icons = ['✦', '▤', '♫', '!'];
    const spacious = wide && frame.rect.rows >= 26;
    let compactY = 7;
    for (const [index, [name, result]] of infra.entries()) {
      const scope = index === 0 ? 'Ultime 24 ore' : index === 1 ? 'Oggi UTC' : 'Backlog attuale';
      const metrics = 'value' in result ? result.value.metrics : [];
      const height = wide ? (spacious ? 7 : 5) : 2 + Math.max(1, Math.ceil(metrics.length / 2));
      const right = wide && index % 2 === 1;
      const area = {
        x: right ? half + 4 : 2,
        y: wide ? 8 + Math.floor(index / 2) * (height + 1) : compactY,
        columns: !wide ? width : right ? width - half - 2 : half,
        rows: height,
      };
      compactY += height + (frame.rect.rows >= 26 ? 1 : 0);
      const tone = 'error' in result ? theme.destructive : tones[index];
      const inner = box(frame, area, icons[index] + ' ' + name, false, tone);
      const x = inner.x + 1;
      const w = inner.columns - 2;
      const y = inner.y + (spacious ? 1 : 0);
      panelText(
        frame,
        x + w - widthOf(scope) - 1,
        area.y,
        widthOf(scope) + 2,
        ' ' + scope + ' ',
        frame.theme.muted,
      );
      if ('error' in result) {
        panelText(frame, x, y, w, result.error, frame.theme.destructive);
        continue;
      }
      if (index >= 2 && metrics.length === 2) {
        const messages = metrics[0][1];
        const label = 'Messaggi ' + number.format(messages);
        const bytes = number.format(metrics[1][1]) + ' B';
        const style = index === 3 && messages > 0 ? theme.destructive : tone;
        const barX = wide ? x : x + labelSize + 2;
        const barWidth = wide ? w : w - labelSize - bytesSize - 4;
        const barY = y + (wide ? 1 : 0);
        panelText(frame, x, y, w - widthOf(bytes) - 1, label, style);
        panelText(frame, x + w - widthOf(bytes), y, widthOf(bytes), bytes, frame.theme.muted);
        if (barWidth > 0) {
          panelText(frame, barX, barY, barWidth, '░'.repeat(barWidth), frame.theme.border);
          panelText(frame, barX, barY, barWidth, bar(messages, backlogMax, barWidth), style);
        }
        if (wide)
          panelText(
            frame,
            x,
            y + 2,
            w,
            `Scala comune 0–${number.format(backlogMax)} messaggi`,
            frame.theme.muted,
          );
        continue;
      }
      if (wide && index === 0) panelText(frame, x, y, w, result.value.title, tone);
      const cellWidth = Math.floor(w / 2);
      metrics.forEach(([label, amount], metric) => {
        const left = x + (metric % 2) * cellWidth;
        const top = y + Math.floor(metric / 2) + (wide && index === 0 ? 1 : 0);
        const value = number.format(amount);
        const style = amount > 0 && label === 'Errori' ? theme.destructive : frame.theme.heading;
        const short =
          index === 1 && cellWidth < 20
            ? ['Query lett.', 'Query scr.', 'Righe lette', 'Righe scr.'][metric]
            : label;
        const labelWidth = Math.min(widthOf(short), Math.max(1, cellWidth - widthOf(value) - 2));
        panelText(frame, left, top, labelWidth, short, frame.theme.muted);
        panelText(frame, left + labelWidth + 1, top, cellWidth - labelWidth - 1, value, style);
      });
      if (wide && metrics.length >= 2) {
        const first = metrics[0][1];
        const second = metrics[1][1];
        const total = index === 0 ? first : first + second;
        if (total > 0) {
          const label =
            (index === 0 ? 'Tasso di errore ' : 'Query in lettura ') +
            number.format(((index === 0 ? second : first) * 100) / total) +
            '%';
          panelText(frame, x, y + 2, w, label, index === 0 && second > 0 ? apricot : tone);
        }
      }
    }
  }

  function modelCharts(frame: Frame, daily: DailyUsage[], rows: ModelUsage[], totalCredits: number) {
    const columns = frame.rect.columns - 4;
    const sideBySide = columns >= 66;
    const chartWidth = sideBySide ? Math.floor((columns - 5) / 2) : columns;
    const gap = frame.rect.rows >= 24 ? 1 : 0;
    const breakdownGap = frame.rect.rows >= 26 ? 1 : 0;
    const extra = sideBySide ? Math.min(3, Math.max(0, frame.rect.rows - 28)) : 0;
    const shareY = 16 + gap + breakdownGap + extra;
    const rowsPerChart = sideBySide ? 3 + extra : 1;
    dailyChart(
      frame,
      { x: 2, y: 11 + gap, columns: chartWidth, rows: rowsPerChart },
      'Richieste / giorno',
      daily.map((day) => day.requests),
      number.format,
      sky,
    );
    dailyChart(
      frame,
      {
        x: sideBySide ? chartWidth + 7 : 2,
        y: (sideBySide ? 11 : 13) + gap,
        columns: chartWidth,
        rows: rowsPerChart,
      },
      'Crediti / giorno',
      daily.map((day) => day.credits),
      usd.format,
      accent,
    );
    const first = daily[0].date;
    const last = daily[daily.length - 1].date;
    const range = first === last ? first : `${first} → ${last}`;
    line(frame, 15 + gap + extra, `${range} UTC  ·  1 barra/giorno`, frame.theme.muted);
    if (totalCredits === 0)
      return line(frame, shareY + 1, 'Nessun credito consumato nel periodo.', frame.theme.muted);
    const count = Math.min(rows.length, frame.rect.rows - shareY - 4);
    const labelWidth = Math.min(38, Math.floor(columns * (sideBySide ? 0.41 : 0.52)));
    const barWidth = columns - labelWidth - 14;
    line(frame, shareY, `Quota crediti per modello  ·  primi ${count}`, frame.theme.heading);
    for (const [index, row] of rows.slice(0, count).entries()) {
      const y = shareY + 1 + index;
      put(frame, 2, y, labelWidth - 2, row.model);
      const tone = series[index % series.length];
      put(frame, labelWidth + 2, y, barWidth, '░'.repeat(barWidth), frame.theme.border);
      put(frame, labelWidth + 2, y, barWidth, bar(row.credits, totalCredits, barWidth), tone);
      put(
        frame,
        labelWidth + barWidth + 4,
        y,
        12,
        `${number.format((row.credits / totalCredits) * 100)}%`,
        tone,
      );
    }
  }

  function modelsView(frame: Frame) {
    line(frame, 6, `OpenRouter  ·  ${periodLabel(days)}`, frame.theme.heading);
    let currentTitle = 'Oggi UTC · in attesa';
    if (today)
      currentTitle =
        'error' in today
          ? 'Oggi UTC · non disponibile'
          : `Oggi UTC · ${usd.format(today.value.credits)} crediti${
              frame.rect.columns >= 78 ? ` · ${usd.format(today.value.byok)} BYOK` : ''
            }`;
    const summary = box(frame, { x: 2, y: 7, columns: frame.rect.columns - 4, rows: 4 }, currentTitle);
    if (!usage || 'error' in usage) {
      return panelText(
        frame,
        summary.x + 1,
        summary.y + 1,
        summary.columns - 2,
        usage?.error ?? 'Caricamento dello storico…',
        usage ? frame.theme.destructive : frame.theme.muted,
      );
    }
    const { models: rows, daily } = usage.value;
    const totals = modelTotals(rows);
    const span = Math.floor((summary.columns - 2) / 3);
    const figures = [
      ['Richieste', number.format(totals.requests)],
      [span < 16 ? 'Crediti' : 'Crediti periodo', usd.format(totals.credits)],
      ['BYOK', usd.format(totals.byok)],
    ];
    figures.forEach(([label, value], index) => {
      const x = summary.x + 1 + index * span;
      panelText(frame, x, summary.y, span - 1, label, frame.theme.muted);
      panelText(frame, x, summary.y + 1, span - 1, value, series[index]);
    });
    if (!rows.length) return line(frame, 14, 'Nessuna attività per il periodo.', frame.theme.muted);
    if (!showModelTable) return modelCharts(frame, daily, rows, totals.credits);
    const header = 13;
    if (frame.rect.columns < 78) {
      paginate(frame, rows.length, header, 2);
      line(frame, header, 'Modelli per spesa', frame.theme.muted);
      rule(frame, 2, header + 1, frame.rect.columns - 4);
      rows.slice(offset, offset + pageSize).forEach((row, i) => {
        line(frame, header + 2 + i * 2, row.model, frame.theme.heading);
        line(
          frame,
          header + 3 + i * 2,
          `${number.format(row.requests)} richieste  ·  ${number.format(row.prompt + row.completion)} token  ·  ${usd.format(row.credits)}`,
          frame.theme.muted,
        );
      });
      return;
    }
    paginate(frame, rows.length, header);
    const wide = frame.rect.columns >= 90;
    const cols: [string, number][] = wide
      ? [
          ['Modello', frame.rect.columns - 63],
          ['Richieste', 11],
          ['Token in', 10],
          ['Token out', 10],
          ['Crediti USD', 14],
          ['BYOK USD', 14],
        ]
      : [
          ['Modello', frame.rect.columns - 38],
          ['Richieste', 10],
          ['Token I/O', 12],
          ['Crediti USD', 14],
        ];
    table(
      frame,
      header,
      cols,
      rows
        .slice(offset, offset + pageSize)
        .map((row) => [
          row.model,
          number.format(row.requests),
          ...(wide
            ? [number.format(row.prompt), number.format(row.completion)]
            : [number.format(row.prompt + row.completion)]),
          usd.format(row.credits),
          ...(wide ? [usd.format(row.byok)] : []),
        ]),
    );
  }

  function catalogView(frame: Frame) {
    line(
      frame,
      6,
      draft ? aiUses[use()] + '  ·  OpenRouter' : 'OpenRouter  ·  output strutturato e ZDR',
      frame.theme.heading,
    );
    if (!catalog)
      return line(frame, 8, busy ? 'Caricamento…' : 'Catalogo non disponibile.', frame.theme.muted);
    const search = box(
      frame,
      { x: 2, y: 8, rows: 3, columns: frame.rect.columns - 4 },
      'Ricerca',
      searching,
      apricot,
    );
    if (searching) {
      Input.Root(
        frame,
        {
          id: 'catalog-search',
          label: 'Cerca un modello',
          value: filter,
          placeholder: 'Cerca un modello…',
          onSubmit: () => {
            searching = false;
          },
          onValueChange: (value) => {
            filter = value.slice(0, 160);
            offset = 0;
            catalogIndex = 0;
          },
        },
        (input) => Input.Field(input, { ...search, x: search.x + 1, columns: search.columns - 2 }),
      );
    } else {
      panelText(
        frame,
        search.x + 1,
        search.y,
        search.columns - 2,
        filter || '/  Cerca per ID modello',
        frame.theme.muted,
      );
    }
    const models = filteredCatalog();
    if (!models.length) return line(frame, 12, 'Nessun modello corrispondente.');
    const header = 12;
    const rate = (value: number | null) => (value === null ? '—' : usd.format(value * 1_000_000));
    if (draft) {
      paginate(frame, models.length, header);
      catalogIndex = Math.min(catalogIndex, models.length - 1);
      offset = Math.max(catalogIndex - pageSize + 1, Math.min(offset, catalogIndex));
      line(frame, header, '↑↓  Modello · prezzi in/out per 1M token (USD)', frame.theme.muted);
      rule(frame, 2, header + 1, frame.rect.columns - 4);
      models.slice(offset, offset + pageSize).forEach((model, index) => {
        const selected = index + offset === catalogIndex;
        const prices = rate(model.input) + ' / ' + rate(model.output);
        const width = frame.rect.columns - widthOf(prices) - 7;
        const y = header + 2 + index;
        const bg = selected ? theme.highlight.bg : ground;
        if (selected) paint(frame, { x: 2, y, columns: frame.rect.columns - 4, rows: 1 }, theme.highlight);
        put(frame, 2, y, width, (selected ? '▸ ' : '  ') + model.id, selected ? frame.theme.highlight : ink);
        put(frame, width + 5, y, widthOf(prices), prices, { ...apricot, bg });
      });
      return;
    }
    if (frame.rect.columns < 78) {
      paginate(frame, models.length, header, 2);
      line(frame, header, 'Prezzi per milione di token', frame.theme.muted);
      rule(frame, 2, header + 1, frame.rect.columns - 4);
      models.slice(offset, offset + pageSize).forEach((row, i) => {
        line(frame, header + 2 + i * 2, row.id, frame.theme.heading);
        line(
          frame,
          header + 3 + i * 2,
          `${row.context === null ? '—' : number.format(row.context)} ctx  ·  In ${rate(row.input)}  ·  Out ${rate(row.output)}`,
          frame.theme.muted,
        );
      });
      return;
    }
    paginate(frame, models.length, header);
    table(
      frame,
      header,
      [
        ['Modello', frame.rect.columns - 38],
        ['Contesto', 10],
        ['Input / 1M', 12],
        ['Output / 1M', 12],
      ],
      models
        .slice(offset, offset + pageSize)
        .map((row) => [
          row.id,
          row.context === null ? '—' : number.format(row.context),
          rate(row.input),
          rate(row.output),
        ]),
    );
  }

  function executionsView(frame: Frame) {
    const width = frame.rect.columns - 4;
    const active = executionDetail;
    if (active) {
      const parent = active.parentId ? '  ·  Origine ' + active.parentId.slice(0, 8) : '';
      line(frame, 6, 'Traccia ' + active.id.slice(0, 8) + parent, frame.theme.heading);
      line(
        frame,
        7,
        [executionTime.format(active.startedAt), active.channel, inputs[active.input]].join('  ·  '),
        frame.theme.muted,
      );
      const summary = [outcomes[active.status], number.format(active.durationMs) + ' ms'];
      if (active.intent) summary.push('Intento ' + active.intent);
      const [symbol, tone] = states[active.status];
      line(frame, 8, symbol + ' ' + summary.join('  ·  '), tone);
      if (!active.steps.length) return line(frame, 10, 'Nessuna fase registrata.', frame.theme.muted);
      const rows: { label: string; style: Style; duration?: number; price?: string }[] = [];
      for (const step of active.steps) {
        const failedStep = step.status === 'error';
        const price =
          step.costUsd === undefined
            ? '—'
            : step.costUsd > 0 && step.costUsd < 1e-8
              ? '<0,00000001'
              : stepPrice.format(step.costUsd);
        rows.push({
          label: (failedStep ? '× ' : '✓ ') + step.name,
          style: failedStep ? frame.theme.destructive : ink,
          duration: step.durationMs,
          price,
        });
        if (step.model) rows.push({ label: '  ↳ ' + step.model, style: frame.theme.muted });
      }
      const durationX = width - 25;
      line(frame, 10, 'Fase', frame.theme.muted);
      put(frame, durationX, 10, 12, 'Durata'.padStart(12), frame.theme.muted);
      put(frame, width - 11, 10, 13, 'Costo USD'.padStart(13), frame.theme.muted);
      rule(frame, 2, 11, width);
      paginate(frame, rows.length, 10);
      rows.slice(offset, offset + pageSize).forEach((row, i) => {
        const y = 12 + i;
        if (row.duration === undefined) return line(frame, y, row.label, row.style);
        const tone = row.style === ink ? theme.success : row.style;
        put(frame, 2, y, 1, row.label[0], tone);
        put(frame, 4, y, 20, row.label.slice(2), row.style);
        if (durationX > 28) {
          const length = durationX - 26;
          put(frame, 25, y, length, '░'.repeat(length), frame.theme.border);
          put(
            frame,
            25,
            y,
            length,
            bar(row.duration, Math.max(active.durationMs, row.duration), length),
            row.style === ink ? sky : tone,
          );
        }
        put(frame, durationX, y, 12, (number.format(row.duration) + ' ms').padStart(12), row.style);
        put(
          frame,
          width - 11,
          y,
          13,
          (row.price ?? '').padStart(13),
          row.price === '—' ? theme.muted : apricot,
        );
      });
      return;
    }
    line(frame, 6, 'Esecuzioni recenti', frame.theme.heading);
    if (!executions)
      return line(
        frame,
        8,
        failed ? status : 'Caricamento…',
        failed ? frame.theme.destructive : frame.theme.muted,
      );
    if (!executions.length) return line(frame, 8, 'Nessuna esecuzione registrata.', frame.theme.muted);
    const wide = width >= 74;
    const channelX = wide ? 21 : 13;
    const inputX = channelX + (width >= 80 ? 13 : 9);
    const statusX = inputX + (width >= 80 ? 11 : 8);
    const durationX = width - (wide ? 22 : 10);
    const traceX = width - 6;
    const meterWidth = durationX - statusX - 13;
    const longest = Math.max(...executions.map((item) => item.durationMs));
    put(frame, 4, 8, 15, wide ? 'Data e ora' : 'Ora', theme.muted);
    put(frame, channelX, 8, 8, 'Canale', theme.muted);
    put(frame, inputX, 8, 7, 'Input', theme.muted);
    put(frame, statusX, 8, 10, 'Esito', theme.muted);
    put(frame, durationX, 8, 12, 'Durata'.padStart(12), theme.muted);
    if (wide) put(frame, traceX, 8, 8, 'Traccia', theme.muted);
    rule(frame, 2, 9, width);
    const showPreview = wide && frame.rect.rows >= 26;
    paginate(frame, executions.length, showPreview ? 14 : 8);
    offset = Math.max(executionIndex - pageSize + 1, Math.min(offset, executionIndex));
    executions.slice(offset, offset + pageSize).forEach((item, index) => {
      const current = executionIndex === offset + index;
      const date = executionTime.format(item.startedAt);
      const [glyph, tone] = states[item.status];
      const y = 10 + index;
      const bg = current ? theme.highlight.bg : index % 2 ? ground : surface;
      paint(frame, { x: 2, y, columns: width, rows: 1 }, { bg });
      if (current) put(frame, 2, y, 1, '▸', { ...accent, bg });
      put(frame, 4, y, wide ? 16 : 8, wide ? date : date.slice(-8), { ...ink, bg, bold: current });
      put(frame, channelX, y, 8, item.channel, {
        ...(item.channel === 'telegram' ? sky : theme.success),
        bg,
      });
      put(frame, inputX, y, 7, inputs[item.input], { ...ink, bg });
      put(frame, statusX, y, 10, glyph + ' ' + outcomes[item.status], { ...tone, bg });
      if (meterWidth >= 5) {
        put(frame, statusX + 12, y, meterWidth, '░'.repeat(meterWidth), { ...theme.border, bg });
        put(frame, statusX + 12, y, meterWidth, bar(item.durationMs, longest, meterWidth), { ...tone, bg });
      }
      put(frame, durationX, y, 12, (number.format(item.durationMs) + ' ms').padStart(12), { ...ink, bg });
      if (wide) put(frame, traceX, y, 8, item.id.slice(0, 8), { ...theme.muted, bg });
    });
    if (showPreview) {
      const current = executions[executionIndex];
      const slowest = [...current.steps].sort((a, b) => b.durationMs - a.durationMs).slice(0, 3);
      const inner = box(
        frame,
        { x: 2, y: frame.rect.rows - 9, rows: 5, columns: width },
        'Traccia ' + current.id.slice(0, 8) + '  ·  Fasi più lunghe',
        false,
        theme.success,
      );
      const x = inner.x + 1;
      if (!slowest.length)
        panelText(frame, x, inner.y + 1, inner.columns - 2, 'Nessuna fase registrata.', theme.muted);
      slowest.forEach((step, i) => {
        const tone = step.status === 'error' ? theme.destructive : series[i];
        const y = inner.y + i;
        const length = inner.columns - 39;
        panelText(frame, x, y, 23, (step.status === 'error' ? '× ' : '• ') + step.name, tone);
        panelText(frame, x + 23, y, length, '░'.repeat(length), theme.border);
        panelText(
          frame,
          x + 23,
          y,
          length,
          bar(step.durationMs, Math.max(current.durationMs, step.durationMs), length),
          tone,
        );
        panelText(frame, x + length + 24, y, 13, (number.format(step.durationMs) + ' ms').padStart(13));
      });
    }
  }

  function controlView(frame: Frame) {
    if (previewExample !== undefined) {
      const sample = decisionExamples[previewExample];
      line(
        frame,
        6,
        `Esempio ${previewExample + 1}/${decisionExamples.length}  ·  Nessun invio al modello`,
        frame.theme.heading,
      );
      const inner = box(
        frame,
        { x: 2, y: 7, columns: frame.rect.columns - 4, rows: 12 },
        'Decision Model · Simulazione locale',
        true,
      );
      const x = inner.x + 1;
      const width = inner.columns - 2;
      panelText(frame, x, 8, width, 'Messaggio di esempio', frame.theme.muted);
      panelText(frame, x, 9, width, sample.text, frame.theme.heading);
      panelText(frame, x, 11, width, 'Cosa vedrebbe il modello', frame.theme.muted);
      panelText(frame, x, 12, width, decisionSignals(sample.text).join(' · '), sky);
      panelText(frame, x, 14, width, 'Decisione ipotetica', frame.theme.muted);
      panelText(
        frame,
        x,
        15,
        width,
        '↳ ' + sample.action,
        sample.action === 'clarify' ? apricot : theme.success,
      );
      panelText(frame, x, 17, width, sample.reason);
      return;
    }
    line(
      frame,
      6,
      control && !control.hasApiKey ? 'OpenRouter non configurato sul Worker' : `Worker  ·  ${api.target}`,
      frame.theme.heading,
    );
    if (draft && !confirm) line(frame, 7, 'F2  Scegli dal catalogo OpenRouter', frame.theme.muted);
    else if (!confirm && use() === 'diary-intent')
      line(frame, 7, 'F4  Simula il filtro privacy in locale', frame.theme.muted);
    if (!control) return;
    const area = { x: 2, y: 8, columns: frame.rect.columns - 4, rows: 11 };
    if (confirm) {
      const inner = box(frame, { ...area, rows: 10 }, 'Rivedi modifica', true);
      const x = inner.x + 1;
      const width = inner.columns - 2;
      panelText(frame, x, 10, width, `Conferma per ${aiUses[use()]}`, frame.theme.heading);
      if (confirm === 'save' && draft) {
        panelText(frame, x, 12, width, `Attiva     ${draft.model.trim()}`);
        panelText(frame, x, 13, width, `Riserva    ${draft.fallback.trim() || '—'}`);
        panelText(frame, x, 14, width, `Strategia  ${aiStrategies[draft.strategy]}`);
        panelText(
          frame,
          x,
          16,
          width,
          use() === 'diary-intent'
            ? 'OpenRouter riceve testo e trascrizioni.'
            : 'OpenRouter riceve le note da riassumere.',
          frame.theme.heading,
        );
      } else {
        panelText(frame, x, 12, width, 'Ripristina il percorso predefinito.');
      }
      return;
    }

    if (draft) {
      const activeDraft = draft;
      const inner = box(frame, area, aiUses[use()] + ' · OpenRouter');
      const x = inner.x + 1;
      const width = inner.columns - 2;
      const field = (name: 'model' | 'fallback', label: string, y: number) => {
        const fieldArea = box(
          frame,
          { x, y, columns: width, rows: 3 },
          label,
          frame.focused === `${name}/field`,
        );
        Input.Root(
          frame,
          {
            id: name,
            label,
            value: activeDraft[name],
            disabled: busy,
            onValueChange: (value) => {
              activeDraft[name] = value.slice(0, 160);
            },
          },
          (input) => Input.Field(input, { ...fieldArea, x: fieldArea.x + 1, columns: fieldArea.columns - 2 }),
        );
      };
      field('model', 'Modello principale', 10);
      field('fallback', 'Riserva (facoltativa)', 13);
      panelText(frame, x, 17, width, `Strategia  ${aiStrategies[activeDraft.strategy]}`, frame.theme.heading);
      return;
    }
    const wide = frame.rect.columns >= 78;
    const listWidth = wide ? Math.max(34, Math.floor(area.columns * 0.39)) : area.columns;
    const list = box(
      frame,
      { ...area, columns: listWidth, rows: wide ? 9 : 5 },
      'Ruoli della pipeline',
      true,
    );
    for (const [index, id] of uses.entries()) {
      const route = control.routes[id];
      const y = list.y + (wide ? 1 + index * 3 : index);
      const x = list.x + 1;
      const width = list.columns - 2;
      if (selected === index) {
        paint(frame, { x, y, columns: width, rows: 1 }, theme.highlight);
        panelText(frame, x, y, 1, '▸', { ...accent, bg: theme.highlight.bg });
      }
      panelText(
        frame,
        x + 2,
        y,
        width - 2,
        aiUses[id],
        selected === index ? theme.highlight : frame.theme.heading,
      );
      if (wide) {
        panelText(
          frame,
          x + 2,
          y + 1,
          width - 2,
          route ? 'OpenRouter' : 'Percorso predefinito',
          frame.theme.muted,
        );
      }
    }
    const details = box(
      frame,
      wide
        ? { x: area.x + listWidth + 2, y: 8, columns: area.columns - listWidth - 2, rows: 9 }
        : { ...area, y: 13, rows: 6 },
      'Rotta configurata',
    );
    const route = control.routes[use()];
    const x = details.x + 1;
    const y = details.y + (wide ? 1 : 0);
    const width = details.columns - 2;
    if (!route) {
      panelText(frame, x, y, width, 'Percorso predefinito', frame.theme.heading);
      panelText(
        frame,
        x,
        y + 1,
        width,
        use() === 'diary-intent' ? 'Interpretazione dei messaggi' : 'Sintesi delle annotazioni',
        frame.theme.muted,
      );
      return;
    }

    panelText(
      frame,
      x,
      y,
      width,
      control.hasApiKey ? '● OpenRouter' : '○ OpenRouter · inattiva',
      control.hasApiKey ? theme.success : apricot,
    );
    const fields = [
      ['Modello', route.model],
      ['Riserva', route.fallback_model ?? '—'],
      ['Strategia', aiStrategies[route.strategy]],
    ];
    for (const [index, [name, value]] of fields.entries()) {
      const row = y + index + (wide ? 2 : 1);
      panelText(frame, x, row, 10, name, theme.muted);
      panelText(frame, x + 11, row, width - 11, value, index === 0 ? lilac : ink);
    }
    if (wide && frame.rect.rows >= 24) {
      const flow =
        use() === 'diary-intent'
          ? ['Messaggio', 'Decision Model', 'Azione']
          : ['Note del giorno', 'Riepilogo giornaliero', 'Sintesi'];
      const size = flow.reduce((sum, label) => sum + widthOf(label), 14);
      let left = Math.floor((frame.rect.columns - size) / 2);
      for (const [index, label] of flow.entries()) {
        if (index) {
          put(frame, left, 18, 7, '  ──→  ', theme.muted);
          left += 7;
        }
        put(frame, left, 18, widthOf(label), label, index === 1 ? lilac : ink);
        left += widthOf(label);
      }
    }
  }

  const options: AppOptions = {
    theme,
    view(frame) {
      paint(frame, frame.rect, { bg: ground });
      if (frame.rect.columns < 54 || frame.rect.rows < 22) {
        line(frame, 1, 'Allarga il terminale a 54 × 22. Esc per uscire.');
        return;
      }
      const face = failed
        ? '• o •'
        : busy
          ? '– · –'
          : confirm
            ? '• ? •'
            : previewExample !== undefined || status === 'Configurazione aggiornata.'
              ? '^ ‿ ^'
              : '• ᴗ •';
      header(frame, tab, api.target, demo, face, plain);
      rowCount = 0;
      if (tab === 0) infraView(frame);
      if (tab === 1) modelsView(frame);
      if (tab === 2) controlView(frame);
      if (tab === 3) catalogView(frame);
      if (tab === 4) executionsView(frame);
      const footer = frame.rect.rows - 1;
      if (frame.rect.rows > 22 || tab !== 0 || frame.rect.columns >= 78)
        rule(frame, 2, footer - 2, frame.rect.columns - 4);
      const page = rowCount ? `${offset + 1}–${Math.min(offset + pageSize, rowCount)} / ${rowCount}` : '';
      const pageWidth = page ? widthOf(page) + 2 : 0;
      const recorded = status.startsWith('Aggiornato') || status === 'Configurazione aggiornata.';
      if (status)
        put(
          frame,
          2,
          footer - 1,
          1,
          failed ? '!' : recorded ? '✓' : '·',
          failed ? theme.destructive : recorded ? theme.success : apricot,
        );
      put(
        frame,
        4,
        footer - 1,
        frame.rect.columns - 6 - pageWidth,
        status,
        failed ? theme.destructive : status === 'Configurazione aggiornata.' ? theme.success : theme.muted,
      );
      if (page)
        put(
          frame,
          frame.rect.columns - 2 - widthOf(page),
          footer - 1,
          widthOf(page),
          page,
          frame.theme.muted,
        );
      const common = [['Esc', 'esci']];
      const hints = busy
        ? [['', 'Richiesta in corso…']]
        : confirm
          ? [
              ['Invio', 'conferma'],
              ['Esc', 'annulla'],
            ]
          : previewExample !== undefined
            ? [
                ['↑↓', 'esempio'],
                ['Esc', 'indietro'],
              ]
            : tab === 3 && draft
              ? searching
                ? [['Invio / Esc', 'chiude ricerca']]
                : [
                    ['/', 'cerca'],
                    ['Invio', 'principale'],
                    ['F5', 'riserva'],
                    ['Esc', 'torna'],
                  ]
              : draft
                ? [
                    ['Tab', 'campo'],
                    ['F5', 'strategia'],
                    ['F6', 'salva'],
                    ['Esc', 'annulla'],
                  ]
                : searching
                  ? [['Invio / Esc', 'chiude ricerca']]
                  : tab === 4
                    ? executionDetail
                      ? [
                          ['Esc', 'elenco'],
                          ['↑↓', 'scorri fasi'],
                        ]
                      : [['Invio', 'dettaglio'], ['↑↓', 'seleziona'], ...common]
                    : tab === 2 && control
                      ? [
                          ['↑↓', 'ruolo'],
                          ...(control.hasApiKey ? [['Invio', 'modifica']] : []),
                          ...(control.routes[use()] ? [['F7', 'ripristina']] : []),
                          ...common,
                        ]
                      : tab === 1
                        ? [
                            ['V', showModelTable ? 'grafici' : 'tabella'],
                            ['P', 'periodo'],
                            ...(showModelTable ? [['↑↓', 'scorri']] : []),
                            ...common,
                          ]
                        : tab === 3 && catalog
                          ? [['/', 'cerca'], ['↑↓', 'scorri'], ...common]
                          : common;
      shortcuts(frame, hints);
    },
    keys(key, frame) {
      if (key.ctrl && key.base === 'c') return false;
      if (busy) return true;
      if (key.name === 'escape' && key.alone) {
        if (executionDetail) {
          executionDetail = undefined;
          offset = 0;
        } else if (searching) searching = false;
        else if (previewExample !== undefined) previewExample = undefined;
        else if (tab === 3 && draft) backToRole(frame);
        else if (confirm) confirm = undefined;
        else if (draft) draft = undefined;
        else quit();
        return true;
      }
      if (searching) return false;
      if (confirm) {
        if (key.name === 'enter' && key.alone) {
          const action = confirm;
          confirm = undefined;
          void write(frame, action);
        }
        return true;
      }
      if (previewExample !== undefined) {
        if (key.name === 'up' || key.name === 'down') {
          const count = decisionExamples.length;
          previewExample = (previewExample + count + (key.name === 'up' ? -1 : 1)) % count;
        }
        return true;
      }
      if (tab === 2 && !draft && use() === 'diary-intent' && key.name === 'f4' && key.alone) {
        previewExample = 0;
        return true;
      }
      if (tab === 3 && draft) {
        if (key.text === '/' && catalog) searching = true;
        if (key.name === 'enter' || key.name === 'f5') {
          const chosen = filteredCatalog()[catalogIndex];
          if (chosen) {
            if (key.name === 'enter') draft.model = chosen.id;
            else draft.fallback = chosen.id;
            backToRole(frame);
          }
        }
        const move = { up: -1, down: 1, pageup: -pageSize, pagedown: pageSize };
        const delta = move[key.name as keyof typeof move];
        if (delta) catalogIndex = Math.max(0, Math.min(catalogIndex + delta, rowCount - 1));
        return true;
      }
      if (draft) {
        if (key.name === 'f2' && key.alone) {
          tab = 3;
          catalog = undefined;
          catalogIndex = 0;
          filter = '';
          offset = 0;
          void load(frame);
          return true;
        }
        if (key.name === 'f5') {
          draft.strategy = strategies[(strategies.indexOf(draft.strategy) + 1) % strategies.length];
          return true;
        }
        if (key.name === 'f6' && key.alone) {
          if (draftRoute(draft)) confirm = 'save';
          else report('Controlla gli ID e usa un modello di riserva diverso.', true);
          return true;
        }
        return false;
      }
      if (key.name === 'char' && key.alone && !key.ctrl && !key.alt) {
        const next = ['1', '2', '3', '4', '5'].indexOf(key.text);
        if (next >= 0) {
          executionDetail = undefined;
          executionIndex = 0;
          tab = next;
          offset = 0;
          void load(frame);
          return true;
        }
        if (key.base === 'p' && tab === 1) {
          days = periods[(periods.indexOf(days) + 1) % periods.length];
          usage = undefined;
          offset = 0;
          void load(frame);
          return true;
        }
        if (key.base === 'v' && tab === 1) {
          showModelTable = !showModelTable;
          offset = 0;
          return true;
        }
        if (key.text === '/' && tab === 3 && catalog) {
          searching = true;
          return true;
        }
      }
      if (tab === 4 && !executionDetail && key.name === 'enter' && key.alone) {
        executionDetail = executions?.[executionIndex];
        offset = 0;
        return true;
      }
      if (tab === 2 && control) {
        if (key.name === 'up' || key.name === 'down') {
          selected = (selected + uses.length + (key.name === 'up' ? -1 : 1)) % uses.length;
          return true;
        }
        const route = control.routes[use()];
        if (key.name === 'f7' && key.alone && route) {
          confirm = 'restore';
          return true;
        }
        if (key.name === 'enter' && key.alone && control.hasApiKey) {
          draft = {
            model: route?.model ?? '',
            fallback: route?.fallback_model ?? '',
            strategy: route?.strategy ?? 'balanced',
          };
          return true;
        }
      }
      const steps = { up: -1, down: 1, pageup: -pageSize, pagedown: pageSize };
      const step = steps[key.name as keyof typeof steps];
      if (step && tab === 4 && !executionDetail) {
        executionIndex = Math.max(0, Math.min(executionIndex + step, rowCount - 1));
        return true;
      }
      if (step && ((tab === 1 && showModelTable) || tab === 3 || tab === 4)) {
        offset = Math.max(0, Math.min(offset + step, rowCount - pageSize));
        return true;
      }
      return false;
    },
  };
  return { options, load, start, stop };
}

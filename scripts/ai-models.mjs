import { parseArgs } from 'node:util';
import { fetchCatalog } from '../src/ai/catalog.ts';

function count(value, option) {
  const parsed = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(parsed)) {
    throw new Error(`--${option} richiede un intero non negativo.`);
  }
  return parsed;
}

function display(value) {
  if (value === null) return '—';
  return Number(value.toPrecision(6));
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      input: { type: 'string', default: '1000' },
      output: { type: 'string', default: '250' },
      requests: { type: 'string', default: '1000' },
      limit: { type: 'string', default: '20' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(
      'pnpm ai:models [id-modello ...] [--input 1000] [--output 250] [--requests 1000] [--limit 20]',
    );
    console.log('Input e output sono token per richiesta. Specifica più ID esatti per confrontarli.');
    return;
  }
  const input = count(values.input, 'input');
  const output = count(values.output, 'output');
  const requests = count(values.requests, 'requests');
  const limit = count(values.limit, 'limit');
  if (limit === 0) throw new Error('--limit deve essere almeno 1.');
  const catalog = await fetchCatalog();
  const selected = positionals.length
    ? [...new Set(positionals)].map((id) => {
        const model = catalog.find((row) => row.id === id);
        if (!model) throw new Error(`Modello testuale con output strutturato assente dal catalogo: ${id}`);
        return model;
      })
    : catalog;
  if (!selected.length) throw new Error('Il catalogo non ha restituito modelli applicabili.');
  const rows = selected.map((model) => ({
    ...model,
    total:
      model.input === null || model.output === null || model.request === null
        ? null
        : (model.input * input + model.output * output + model.request) * requests,
  }));
  rows.sort((a, b) => (a.total ?? Infinity) - (b.total ?? Infinity) || a.id.localeCompare(b.id));
  console.log(
    `OpenRouter · modelli con ZDR a catalogo · ${requests} richieste · ${input} token input + ${output} token output per richiesta`,
  );
  console.table(
    rows.slice(0, positionals.length ? rows.length : limit).map((row) => ({
      Modello: row.id,
      Contesto: row.context ?? '—',
      'Input USD / 1M': display(row.input === null ? null : row.input * 1_000_000),
      'Output USD / 1M': display(row.output === null ? null : row.output * 1_000_000),
      'USD / richiesta fissi': display(row.request),
      'Inferenza USD': display(row.total),
    })),
  );
  console.log(
    'Stime da listino. Una tariffa fissa omessa vale $0. Endpoint, cache, commissioni e tasse possono cambiare il totale.',
  );
  console.log(
    'Commissione sui crediti: OpenRouter Standard 5,5% / Business 8% · Cloudflare Unified Billing 5%.',
  );
  console.log(
    'Prezzi: https://openrouter.ai/pricing · https://developers.cloudflare.com/ai-gateway/reference/pricing/',
  );
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Impossibile ottenere i prezzi.');
  process.exitCode = 1;
}

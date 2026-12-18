import process from 'node:process';
import { parseArgs } from 'node:util';
import { colorDepthOf, runApp } from 'tui';
import { createAdminApi } from './api.ts';
import { demoApi } from './demo.ts';
import { createAdminView } from './view.ts';

async function main() {
  const { values } = parseArgs({
    options: {
      demo: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      color: { type: 'boolean' },
      'env-file': { type: 'string' },
    },
  });
  if (values.help) {
    console.log('pnpm admin:tui [--demo] [--env-file percorso] [--color]');
    console.log('Configurazione: README.md#admin-terminal');
    return;
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new Error('Apri la TUI in un terminale interattivo.');
  if (values['env-file'] && !values.demo) process.loadEnvFile(values['env-file']);
  const demo = values.demo === true;
  const api = demo ? demoApi() : createAdminApi(process.env);
  const windowsTerminal = process.platform === 'win32' && Boolean(process.env.WT_SESSION);
  // tui uses TERM separately to select plain output, even with an explicit color depth.
  if ((windowsTerminal || values.color) && process.env.TERM?.toLowerCase() === 'dumb')
    process.env.TERM = 'xterm-256color';
  const colors = values.color
    ? 'truecolor'
    : colorDepthOf(
        windowsTerminal && !process.env.COLORTERM ? { ...process.env, COLORTERM: 'truecolor' } : process.env,
      );
  const view = createAdminView(api, () => app.stop(), demo, colors === 'none' || colors === '16');
  const app = runApp({ ...view.options, colors });
  view.start(app.frame);
  try {
    process.exitCode = await app.done();
  } finally {
    view.stop();
  }
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Impossibile avviare Buddy Admin.');
  process.exitCode = 1;
}

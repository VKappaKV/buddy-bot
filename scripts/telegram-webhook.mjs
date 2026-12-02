const args = process.argv.slice(2);
const faults = args[0] === '--fault-stage';
const [action, origin] = args.slice(faults ? 1 : 0);
const token = faults
  ? process.env.BUDDY_FAULT_TELEGRAM_BOT_TOKEN
  : process.env.TELEGRAM_BOT_TOKEN || process.env.TELEGRAM_TOKEN;
const secret = faults ? process.env.BUDDY_FAULT_TELEGRAM_WEBHOOK_SECRET : process.env.TELEGRAM_WEBHOOK_SECRET;
const faultBotName = process.env.BUDDY_FAULT_TELEGRAM_BOT_NAME?.trim().replace(/^@/u, '').toLowerCase();

async function bot(method, body = {}) {
  let response;
  try {
    response = await fetch('https://api.telegram.org/bot' + token + '/' + method, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new Error(method + ' request failed');
  }
  const status =
    Number.isInteger(response.status) && response.status >= 100 && response.status <= 599
      ? response.status
      : null;
  if (!response.ok) throw new Error(method + ' rejected' + (status === null ? '' : ' (' + status + ')'));
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error(method + ' returned invalid JSON');
  }
  if (!result?.ok) throw new Error(method + ' rejected' + (status === null ? '' : ' (' + status + ')'));
  return result.result;
}

function safeBotUsername(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_]{5,32}$/u.test(value) ? value : null;
}

function safePendingCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function webhookOrigin(value) {
  if (typeof value !== 'string') return null;
  const match = /^https:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)*)(?:\/)?$/i.exec(value);
  if (!match) return null;
  const host = match[1].toLowerCase();
  const tunnel = /^[a-z0-9-]+\.trycloudflare\.com$/.test(host);
  // Cloudflare assigns a Worker URL as <worker>.<account>.workers.dev.
  const pilotWorker = /^[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/.test(host);
  return tunnel || pilotWorker ? 'https://' + host : null;
}

async function run() {
  if (!token || !['info', 'set', 'clear'].includes(action))
    throw new Error('Provide a test bot token and info, set or clear');
  let url;
  if (action !== 'info') {
    const normalizedOrigin = webhookOrigin(origin);
    if (!normalizedOrigin)
      throw new Error('Expected a temporary trycloudflare.com or pilot workers.dev origin');
    const faultOrigin = /^https:\/\/buddy-pilot-faults-webhook\.[a-z0-9-]+\.workers\.dev$/u.test(
      normalizedOrigin,
    );
    if (faults && !faultOrigin) throw new Error('Expected the dedicated buddy-pilot-faults Worker origin');
    if (!faults && faultOrigin) throw new Error('Use --fault-stage with the dedicated Worker origin');
    if (faults) {
      if (!faultBotName) throw new Error('Missing expected fault-stage Telegram bot name');
      const botName = (await bot('getMe')).username;
      if (typeof botName !== 'string' || botName.toLowerCase() !== faultBotName)
        throw new Error('Token does not belong to the expected fault-stage Telegram bot');
    }
    url = normalizedOrigin + '/webhooks/telegram';
  }
  const webhook = await bot('getWebhookInfo');
  if (action === 'info') {
    const me = await bot('getMe');
    console.log(
      JSON.stringify({
        username: safeBotUsername(me.username),
        configured: typeof webhook.url === 'string' && webhook.url.length > 0,
        pending: safePendingCount(webhook.pending_update_count),
      }),
    );
    return;
  }
  if (action === 'set') {
    if (!secret) throw new Error('Missing webhook secret');
    if (webhook.url && webhook.url !== url) throw new Error('This bot already uses a different webhook');
    await bot('setWebhook', { url, secret_token: secret, allowed_updates: ['message'] });
  } else if (webhook.url === url) {
    await bot('deleteWebhook');
  }
  const current = await bot('getWebhookInfo');
  if (action === 'set' && current.url !== url) throw new Error('Webhook was not registered');
  if (action === 'clear' && current.url === url) throw new Error('Test webhook still registered');
  console.log(
    JSON.stringify({
      testWebhook: current.url === url,
      pending: safePendingCount(current.pending_update_count),
    }),
  );
}

try {
  await run();
} catch (error) {
  console.error(error instanceof Error && error.name === 'Error' ? error.message : 'Telegram request failed');
  process.exitCode = 1;
}

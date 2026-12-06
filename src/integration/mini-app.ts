const pageHeaders = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self' https://telegram.org; connect-src 'self'; form-action 'self'; frame-ancestors https://web.telegram.org https://*.telegram.org; base-uri 'none'; object-src 'none'",
};

const scriptHeaders = {
  'Content-Type': 'text/javascript; charset=utf-8',
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self' https://telegram.org; connect-src 'self'; form-action 'self'; frame-ancestors https://web.telegram.org https://*.telegram.org; base-uri 'none'; object-src 'none'",
};

export function integrationMiniAppPage(): Response {
  return new Response(
    '<!doctype html>\n' +
      '<html lang="it">\n' +
      '<head>\n' +
      '<meta charset="utf-8">\n' +
      '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
      '<title>Collega un servizio</title>\n' +
      '<script src="https://telegram.org/js/telegram-web-app.js?65"></script>\n' +
      '<script src="/integrazioni/app.js" defer></script>\n' +
      '</head>\n' +
      '<body>\n' +
      '<main>\n' +
      '<h1>Collega un servizio</h1>\n' +
      '<p>Autorizza l’accesso per completare il collegamento al servizio richiesto.</p>\n' +
      '<form id="connect-form" action="/integrazioni/avvia" method="post">\n' +
      '<button id="connect-button" type="submit">Continua</button>\n' +
      '</form>\n' +
      '<section id="handoff" hidden aria-labelledby="handoff-title">\n' +
      '<h2 id="handoff-title">Conferma nel browser</h2>\n' +
      '<p>Inserisci questo codice nella pagina che si aprirà:</p>\n' +
      '<p><strong id="confirmation-code" aria-label="Codice di conferma"></strong></p>\n' +
      '<p><a id="browser-link" href="/integrazioni/browser" target="_blank" rel="noopener noreferrer">Apri nel browser</a></p>\n' +
      '</section>\n' +
      '<p id="status" role="status" aria-live="polite"></p>\n' +
      '</main>\n' +
      '</body>\n' +
      '</html>',
    { status: 200, headers: pageHeaders },
  );
}

export function integrationMiniAppScript(): Response {
  const script = `const form = document.getElementById('connect-form');
const button = document.getElementById('connect-button');
const status = document.getElementById('status');
const handoffSection = document.getElementById('handoff');
const confirmationCode = document.getElementById('confirmation-code');
const browserLink = document.getElementById('browser-link');

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  button.disabled = true;
  status.textContent = 'Avvio del collegamento…';

  try {
    const initData = window.Telegram?.WebApp?.initData;
    if (typeof initData !== 'string' || !initData) throw new Error('stale');

    const response = await fetch('/integrazioni/avvia', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initData }),
    });
    if (!response.ok) throw new Error('stale');

    const result = await response.json();
    if (!result || typeof result.handoffUrl !== 'string' || typeof result.confirmationCode !== 'string' || !/^\\d{8}$/.test(result.confirmationCode)) throw new Error('stale');
    const handoffUrl = new URL(result.handoffUrl);
    if (handoffUrl.origin !== window.location.origin || handoffUrl.pathname !== '/integrazioni/browser' || !/^[A-Za-z0-9_-]+$/.test(handoffUrl.hash.slice(1))) throw new Error('stale');
    confirmationCode.textContent = result.confirmationCode;
    browserLink.href = handoffUrl.href;
    handoffSection.hidden = false;
    status.textContent = 'Collegamento pronto. Apri la pagina nel browser e inserisci il codice.';
    button.disabled = true;
  } catch {
    status.textContent = 'La richiesta è scaduta o non è valida. Riapri /integrazioni da Telegram e riprova.';
    button.disabled = false;
  }
});

browserLink.addEventListener('click', (event) => {
  const openLink = window.Telegram?.WebApp?.openLink;
  if (typeof openLink !== 'function') return;
  event.preventDefault();
  try { openLink.call(window.Telegram.WebApp, browserLink.href); }
  catch { window.open(browserLink.href, '_blank', 'noopener,noreferrer'); }
});
`;
  return new Response(script, { status: 200, headers: scriptHeaders });
}

const browserPageHeaders = {
  ...pageHeaders,
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
};

export function integrationBrowserPage(): Response {
  return new Response(
    '<!doctype html>\n' +
      '<html lang="it">\n' +
      '<head>\n' +
      '<meta charset="utf-8">\n' +
      '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
      '<title>Conferma collegamento</title>\n' +
      '<script src="/integrazioni/browser.js" defer></script>\n' +
      '</head>\n' +
      '<body>\n' +
      '<main>\n' +
      '<h1>Conferma collegamento</h1>\n' +
      '<p>Inserisci il codice mostrato in Telegram.</p>\n' +
      '<form id="confirm-form" action="/integrazioni/browser" method="post">\n' +
      '<label for="confirmation-code">Codice di 8 cifre</label>\n' +
      '<input id="confirmation-code" name="confirmationCode" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{8}" minlength="8" maxlength="8" required aria-describedby="status">\n' +
      '<button id="submit-button" type="submit">Conferma</button>\n' +
      '</form>\n' +
      '<p id="status" role="status" aria-live="polite"></p>\n' +
      '</main>\n' +
      '</body>\n' +
      '</html>',
    { status: 200, headers: browserPageHeaders },
  );
}

export function integrationBrowserScript(): Response {
  const script = `const handoff = window.location.hash.slice(1);
history.replaceState(null, '', window.location.pathname + window.location.search);

const form = document.getElementById('confirm-form');
const input = document.getElementById('confirmation-code');
const button = document.getElementById('submit-button');
const status = document.getElementById('status');

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!/^[0-9]{8}$/.test(input.value)) {
    status.textContent = 'Inserisci un codice di 8 cifre.';
    input.focus();
    return;
  }
  if (!/^[A-Za-z0-9_-]+$/.test(handoff)) {
    status.textContent = 'Il collegamento è scaduto. Riapri la pagina da Telegram.';
    return;
  }
  button.disabled = true;
  status.textContent = 'Verifica in corso…';
  try {
    const response = await fetch('/integrazioni/browser', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ handoff, confirmationCode: input.value }),
    });
    if (!response.ok) throw new Error('invalid');
    const result = await response.json();
    if (!result || typeof result.authorizationUrl !== 'string') throw new Error('invalid');
    const authorizationUrl = new URL(result.authorizationUrl, window.location.href);
    if (authorizationUrl.origin !== window.location.origin && authorizationUrl.protocol !== 'https:') throw new Error('invalid');
    window.location.assign(authorizationUrl.href);
  } catch {
    status.textContent = 'Codice non valido o scaduto. Controlla il codice e riprova.';
    button.disabled = false;
  }
});
`;
  return new Response(script, {
    status: 200,
    headers: {
      ...scriptHeaders,
      'Content-Security-Policy':
        "default-src 'none'; script-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
    },
  });
}

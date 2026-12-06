# Buddy Bot

Buddy Bot è un diario personale in chat. Nell’MVP l’utente usa Telegram per inviare annotazioni e vocali, rileggere la daily note e consultare i report settimanali e mensili.

## Direzione MVP · 28 novembre 2026

- **Backend su Cloudflare.** TypeScript ed Effect 4 su Workers, risorse dichiarate con Alchemy e D1 per il diario. Queues e Cron Triggers sono previsti per elaborazione asincrona e chiusure programmate. Il servizio gira interamente nel cloud. [D1](https://developers.cloudflare.com/d1/) · [Queues](https://developers.cloudflare.com/queues/) · [Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)
- **Telegram come interfaccia.** Chat SDK gestisce il canale. Obsidian, la sincronizzazione con un vault e WhatsApp escono dal perimetro dell’MVP. Un’eventuale app o web app dedicata potrà usare lo stesso backend. [Direzione e stato su Trello](https://trello.com/c/XoGtpwma)
- **Vocali effimeri.** Buddy scarica l’audio, lo invia allo speech-to-text e usa la trascrizione come testo di ingresso. Per le annotazioni salva il testo in D1 e conferma in chat dopo la scrittura. L’audio resta in memoria durante l’elaborazione. R2 è opzionale e riservato a eventuali esportazioni di note e report. [Scheda trascrizione](https://trello.com/c/6H36xP6B)
- **Daily note e report.** Una nota per utente e giorno, aggiornata con le nuove entry e finalizzata a fine giornata nel fuso dell’utente con le considerazioni di Buddy. I report settimanali e mensili derivano dalle daily note e si consultano in Telegram. [Daily note](https://trello.com/c/G2kwz3Im) · [Chiusura giornaliera](https://trello.com/c/ww06bMXJ) · [Report periodici](https://trello.com/c/4pdHOQjR)

L’obiettivo di costo è **0 USD al mese**, con un tetto di **5 USD al mese di costi aggiuntivi**. Il consumo della trascrizione e della generazione dei report va misurato durante il pilota. [Budget](https://trello.com/c/CAFnKqBX) · [Prezzi Workers AI](https://developers.cloudflare.com/workers-ai/platform/pricing/)

## AI per il pilota personale

Per la generazione del pilota personale vogliamo usare il **piano ChatGPT esistente**, senza attivare un piano di fatturazione API separato. Il percorso da verificare è **Sign in with ChatGPT** con consenso esplicito all’uso del piano. Le richieste compatibili passano dall’endpoint pubblico Responses con il token OAuth dell’utente e consumano la quota ChatGPT. [Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source) · [Modelli e inferenza](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference)

La preview documenta il flusso locale e un percorso per VM autogestite. Per un’app ospitata da remoto, OpenAI rimanda al modulo di interesse. Il supporto per il Worker di Bud va confermato prima di legare il deploy a questa integrazione. [Guida OpenAI](https://developers.openai.com/siwc/token-sharing-open-source) · [VM autogestite](https://developers.openai.com/siwc/token-sharing-open-source/self-hosted-vms)

La preview esclude ingresso audio e trascrizione. Per i vocali Telegram, il percorso già implementato usa Whisper su Workers AI e salva il testo in D1. Workers AI ha una quota gratuita giornaliera utilizzabile anche su Workers Free. La generazione testuale può usare il piano ChatGPT se il percorso per il Worker viene confermato. [Limiti della preview](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations) · [Quota Workers AI](https://developers.cloudflare.com/workers-ai/platform/pricing/)

Su Windows, `node scripts/chatgpt-local-sign-in.mjs --check` verifica il kit ufficiale locale e la cifratura delle credenziali. Il comando con `--start` apre il consenso OpenAI e invia una frase di prova dopo l’autorizzazione all’uso del piano. Per una sessione già autorizzata, `node scripts/chatgpt-smoke.mjs` legge `BUDDY_CHATGPT_ACCESS_TOKEN` dall’ambiente del processo e segnala successo quando riceve `response.completed`. [Uso del piano ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference)

`node scripts/pilot-corpus.mjs --plan` verifica la preparazione del corpus italiano senza effettuare richieste ai provider. Il runbook descrive come acquisire latenze, risposte e risultati da confrontare dopo le autorizzazioni. [Confronto sul corpus](docs/pilot-validation.md#t07--confronto-sul-corpus-italiano)

Nello stage `buddy-pilot`, `BUDDY_DAILY_SUMMARIZER_WORKER` permette di collegare un Worker di riepilogo già esistente nello stesso account tramite service binding. Il runbook descrive il formato scambiato e la verifica dei report dal telefono, dopo l’abilitazione del provider ospitato. [Riepiloghi ospitati](docs/pilot-validation.md#t15-e-t19--riepiloghi-ospitati)

## Modelli da valutare per altri utenti

Tariffe di riferimento al 28 novembre 2026, prima delle quote gratuite. Il costo per una risposta completa include anche il contesto e il testo generato.

| Opzione                                              | Tariffa di riferimento                                                                                                                                                     | Cosa confrontare                                                                                                                                                                                                                                                             |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Whisper large-v3-turbo + Qwen3 30B A3B su Workers AI | Circa 0,0005 USD/min per la trascrizione. Qwen3 costa 0,051 USD in ingresso e 0,335 USD in uscita per milione di token. Workers AI include una quota gratuita giornaliera. | Due chiamate, con trascrizione riutilizzabile e inferenza su Cloudflare. [Prezzi Workers AI](https://developers.cloudflare.com/workers-ai/platform/pricing/)                                                                                                                 |
| Gemini 3.1 Flash-Lite                                | 0,50 USD per milione di token audio in ingresso, circa 0,001 USD/min a 32 token al secondo. Il testo generato costa 1,50 USD per milione di token.                         | Un’unica chiamata per audio, entry e risposta. Verificare fedeltà dei fatti e condizioni di trattamento dei dati del piano scelto. [Prezzi Gemini](https://aistudio.google.com/docs/pricing#gemini-3.1-flash-lite) · [Formato audio](https://aistudio.google.com/docs/audio) |
| OpenAI `gpt-transcribe` + modello testuale           | 0,0045 USD/min per la trascrizione, più la chiamata testuale.                                                                                                              | Opzione futura con fatturazione API separata. [Prezzi della trascrizione OpenAI](https://developers.openai.com/api/docs/models/gpt-transcribe)                                                                                                                               |

Prima di scegliere, confrontare gli stessi 20 vocali italiani su fedeltà di nomi, date e negazioni, qualità dell’entry, latenza fino alla risposta e costo totale. [Valutazione su Trello](https://trello.com/c/mYfU8cax)

## Stato e ordine di lavoro

La roadmap su Trello riporta l’ordine aggiornato, le dipendenze e le verifiche di ciascun passaggio. [Roadmap di sviluppo](https://trello.com/c/XoGtpwma)

1. **Daily note verificata in locale.** Il replay copre 100 consegne Telegram e `/oggi` mostra testo e trascrizioni nella data locale. In parallelo proseguono l’autorizzazione del piano ChatGPT e la prova con vocali reali. [Daily note](https://trello.com/c/G2kwz3Im) · [AI del pilota](https://trello.com/c/mYfU8cax) · [Trascrizione](https://trello.com/c/6H36xP6B)
2. **Deploy privato in sviluppo.** Alchemy ha uno stage `buddy-pilot` per Worker, D1 e coda vocale. La prova locale copre un errore transitorio seguito da riconsegna. Per l’anteprima su Cloudflare serve collegare il provider al profilo Alchemy. [Deploy del pilota](https://trello.com/c/q4Sd14Xh)
3. **Chiusura e report.** Finalizzare la daily note nel fuso dell’utente, poi generare i report settimanali e mensili dalle note giornaliere. [Verifica MVP](https://trello.com/c/NN4A1oSp)

Il 23 novembre 2026 il primo prototipo ha ricevuto testo e vocale reali da telefono, confermando la ricezione dopo il salvataggio. Quella prova usava un bucket audio locale, sostituito nel nuovo percorso dalla trascrizione in memoria.

### Diario in linguaggio naturale

Il [prossimo incremento T23](https://trello.com/c/6mUNRz82) permette di mandare un appunto o chiedere di rileggere la nota di oggi in parole proprie, anche con un vocale. Testo e trascrizioni passano dalla stessa interpretazione semantica prima del salvataggio. Nei casi ambigui Buddy chiede se salvare o mostrare gli appunti. La lettura riusa il percorso di `/oggi` e rispetta il fuso del diario.

Si parte con prove locali su parafrasi nuove, riflessioni, vocali, timeout e riconsegne. Il collaudo da telefono si aggiunge a T21 quando il servizio è autorizzato e la funzione è attiva. Seguono la lettura per data e i report periodici.

### Prima demo in Telegram

1. **Chat in parole proprie.** Scrivere o dettare appunti, rileggere le voci e chiarire le richieste ambigue. [T23](https://trello.com/c/6mUNRz82)
2. **Cose da fare.** Chiedere cosa resta aperto, cosa è già fatto e quali scadenze sono registrate in Buddy. [T24](https://trello.com/c/TyRmzXzc)
3. **Recap settimanale e mensile.** Riepilogare i fatti e analizzare temi, progressi e questioni aperte nel periodo. [T19](https://trello.com/c/4pdHOQjR)
4. **Mattino e prima di dormire.** Mostrare il piano del giorno al mattino e chiudere la giornata con un recap e i prossimi passi. [T25](https://trello.com/c/ZJpyV1Ei)

Il collaudo usa dati di sviluppo sintetici e ricreabili. Dopo aver verificato il ciclo da telefono, si riprendono GitHub, Linear e l’importazione delle evidenze. [Collaudo T21](https://trello.com/c/NN4A1oSp) · [Roadmap](https://trello.com/c/XoGtpwma)

## Avvio locale

Dalla radice del progetto, con Node.js 24 o successivo e la versione di pnpm indicata in `package.json`:

```sh
pnpm install --frozen-lockfile
pnpm hooks:install
pnpm check
pnpm test
pnpm dev
```

Alchemy avvia il Worker su `127.0.0.1:8878`, emula D1 e applica le migrazioni in `migrations/`. I dati locali stanno in `.alchemy/`. Il webhook è in `src/worker.ts`, l’acquisizione in `src/diary/capture.ts` e la chiamata STT in `src/voice/transcription.ts`.

Imposta `BUDDY_DIARY_TIME_ZONE` prima di iniziare la raccolta del pilota e usa lo stesso valore per tutta la prova. Il valore predefinito è `Europe/Rome`. Buddy assegna il giorno all’ora di invio che Telegram riporta e mostra le annotazioni in chat privata con `/oggi`.

Nella chat privata del proprietario, `/obiettivi aiuto` mostra i comandi per obiettivi, progetti ed evidenze. `/promemoria anteprima` mostra la pianificazione. Puoi provare prima orari e giorni con `/promemoria anteprima Europe/Rome lun,mer,ven 09:00,18:00`. Per modificare un’annotazione, rispondi al messaggio originale con `/correggi` e il nuovo testo. `/giorno` consulta l’ultima revisione chiusa di ieri e accetta una data per leggere altri giorni.

`pnpm check` valida la configurazione, i tipi, il lint e la formattazione. `pnpm format` applica la formattazione. Lefthook e GitHub Actions eseguono `pnpm check` e `pnpm test`. Miniflare simula Telegram e Workers AI per verificare che il testo sia salvato prima della conferma, anche dopo errori e riconsegne.

### Criterio per i test

`pnpm test` usa Vitest per i comportamenti di Buddy e per le verifiche necessarie a collaudarli in isolamento. Rimuovi i test che riguardano soltanto script ausiliari, benchmark o report di sviluppo. Se un test di uno script è l’unico a proteggere un comportamento dell’app, sposta quella verifica sul codice applicativo. Evita test separati per un percorso riuscito quando un test d’integrazione o di recupero verifica già lo stesso esito.

### Landing statica

`pnpm dev:site` avvia l’anteprima di sviluppo. `pnpm build:site` genera la landing statica in `site/build/`. La schermata occupa l’altezza della viewport. L’esempio Telegram permette di alternare testo e vocale con messaggi fittizi di AI SDK UI per Svelte, anche senza JavaScript nel browser.

### Provare Telegram dal telefono

1. In `.dev.vars`, imposta `TELEGRAM_BOT_TOKEN` (o l’alias `TELEGRAM_TOKEN`). Per trascrivere vocali aggiungi `BUDDY_STT_ACCOUNT_ID` e `BUDDY_STT_API_TOKEN` per Workers AI. In `.dev.vars.phone`, imposta `BUDDY_TELEGRAM_PHONE_TEST=true` e due valori casuali distinti per `TELEGRAM_WEBHOOK_SECRET` e `TELEGRAM_PAIR_CODE`. I file con credenziali restano locali. [Token Workers AI](https://developers.cloudflare.com/workers-ai/get-started/rest-api/)
2. Avvia il Worker e il tunnel in due terminali.

   ```sh
   pnpm dev:phone --stage buddy-phone-local
   cloudflared tunnel --url http://127.0.0.1:8878 --http-host-header 127.0.0.1:8878
   ```

3. Registra il webhook con `node --env-file=.dev.vars --env-file=.dev.vars.phone scripts/telegram-webhook.mjs set <URL-del-tunnel>`. Il comando rifiuta di sostituire un webhook già configurato per un altro indirizzo.
4. Invia al bot il codice di associazione. Dopo «Canale di test collegato.», invia un testo e un vocale breve. Il bot risponde «Annotazione salvata.» dopo il salvataggio in D1.
5. A fine prova ripeti il comando del punto 3 con `clear` al posto di `set`, poi chiudi tunnel e Worker.

### Anteprima del pilota Cloudflare

Con il profilo Cloudflare collegato ad Alchemy, verifica il piano del solo stage privato. Il comando usa i file locali del bot di prova.

```sh
node --env-file=.dev.vars --env-file=.dev.vars.phone ./node_modules/alchemy/bin/cli.js plan --stage buddy-pilot --no-input
```

Il comando per il webhook accetta anche l’origine `https://<worker>.<account>.workers.dev` dello stage. Protegge un webhook già configurato per un indirizzo diverso e rimuove soltanto quello dell’origine indicata. [Preparazione del bot](https://trello.com/c/q4Sd14Xh)

### Recuperare un vocale dalla coda degli errori

Per il pilota Workers Free, pianifica il recupero entro 24 ore, il limite pubblicato per la conservazione dei messaggi. Usa la coda degli errori dello stesso stage. [Limiti Cloudflare Queues](https://developers.cloudflare.com/queues/platform/limits/)

1. Verifica e risolvi la causa del guasto. Apri l’anteprima del riferimento nella coda degli errori. L’anteprima mantiene il messaggio nella coda. [Anteprima dalla dashboard Cloudflare](https://developers.cloudflare.com/queues/examples/list-messages-from-dash/)
2. Controlla in D1 l’ID originale. Se l’annotazione è già presente, verifica lo stato della conferma. Se l’annotazione manca, ripubblica lo stesso riferimento nella coda vocale dello stage, mantenendo l’ID originale. [API Cloudflare Queues](https://developers.cloudflare.com/api/resources/queues/)
3. Rimuovi il messaggio dalla coda degli errori dopo aver verificato l’annotazione in D1. Una conferma `sending` o `unknown` può avere raggiunto Telegram e resta esclusa dal reinvio automatico.

Quando Workers AI segnala la quota gratuita giornaliera esaurita (`3036`), il pilota con coda conserva in D1 il riferimento al messaggio e riprova dopo le 00:01 UTC. Le annotazioni di testo proseguono e `/vocali` mostra i riferimenti in attesa o scaduti. D1 rimuove il riferimento al completamento o dopo 48 ore. Gli errori di capacità temporanea (`3040`) seguono il recupero ordinario delle lavorazioni ancora in coda. [Errori Workers AI](https://developers.cloudflare.com/workers-ai/platform/errors/) · [Reset della quota](https://developers.cloudflare.com/workers-ai/platform/pricing/)

Se Telegram restituisce `invalid file_id` durante `getFile`, Buddy chiude la lavorazione e chiede una sola volta di reinviare il vocale o scrivere la nota. La ricevuta terminale in D1 evita che una riconsegna ripeta l’avviso e rimuove il riferimento temporaneo al file. Gli errori temporanei o ambigui seguono i ritentativi. [Telegram getFile](https://core.telegram.org/bots/api#getfile)

### Provare le integrazioni Telegram dopo la demo

Il catalogo si apre con `/integrazioni`. `/collega github` e `/collega linear` creano un collegamento monouso. Le risorse visibili si consultano con `/risorse github` o `/risorse linear`. `/scollega` cancella l’accesso e la selezione in Buddy. Il ritiro dell’autorizzazione sul provider si effettua dalle impostazioni dell’account.

Nella fase dopo la demo, registra la Mini App con l’URL `<origine>/integrazioni`. Configura `BUDDY_INTEGRATIONS_ORIGIN` con l’origine HTTPS, senza barra finale, e `BUDDY_TELEGRAM_MINI_APP` con il nome del bot e l’eventuale nome breve dell’app separati da `/`. Conserva `BUDDY_INTEGRATION_GRANT_KEY`, 32 byte casuali in base64url, tra i segreti del Worker. [Telegram Mini Apps](https://core.telegram.org/bots/webapps#direct-link-mini-apps)

Registra due URL di callback distinti, `<origine>/integrazioni/callback/github` e `<origine>/integrazioni/callback/linear`. Configura l’ID di ogni app e il segreto GitHub. Linear chiede `read` e usa PKCE. Per GitHub registra una GitHub App con metadati, issue e pull request in sola lettura. Il suo slug è facoltativo e consente a Buddy di mostrare il link di installazione. La configurazione dell’app, l’apertura dal dispositivo e i permessi effettivi si verificano dopo la demo. [GitHub App](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app) · [Linear OAuth](https://linear.app/developers/oauth-2-0-authentication)

La Mini App mostra un codice di otto cifre. Apri il browser dal secondo pulsante e usa il codice per proseguire con il provider. `/evidenze` mostra le attività attribuite esplicitamente, il contesto e la copertura delle risorse seguite. Se configuri i webhook, usa `/webhooks/integrazioni/github` o `/webhooks/integrazioni/linear` e i rispettivi segreti del Worker. [Webhook GitHub](https://docs.github.com/en/webhooks) · [Webhook Linear](https://linear.app/developers/webhooks)

### Ripristino del pilota

Il runbook documenta il ripristino in D1 di staging e la misura di RPO e RTO. La prova locale usa dati sintetici e verifica anche cancellazione e promemoria scaduti. [Runbook](docs/pilot-recovery.md)

Il runbook di validazione raccoglie le prove da telefono, i guasti simulabili nello stage isolato `buddy-pilot-faults` e la preparazione del registro dei dieci giorni attivi. [Validazione del pilota](docs/pilot-validation.md)

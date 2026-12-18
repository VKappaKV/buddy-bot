# Buddy Admin da terminale

La TUI si avvia dal computer dell’admin. In modalità online legge metriche da Cloudflare e OpenRouter e usa l’endpoint del Worker Buddy per leggere e modificare le rotte.

## Avvio in demo

Dalla radice del repository, con Node.js 24 o successivo e la versione di pnpm indicata in [package.json](../package.json), apri un terminale interattivo di almeno 54 colonne × 22 righe.

```powershell
pnpm install --frozen-lockfile
pnpm admin:tui --demo
```

In Windows Terminal, se la palette non compare, prova `pnpm admin:tui --demo --color`. La demo usa dati simulati, aggiorna i contatori automaticamente e conserva le modifiche di routing solo per la sessione corrente.

| Tasto   | Vista e azioni                                                                                                                                                         |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1**   | Infrastruttura. Controlla richieste ed errori del Worker, query e righe D1 e messaggi in attesa nelle due code.                                                        |
| **2**   | Uso modelli. **P** cambia periodo tra 1, 7 e 30 giorni UTC conclusi. **V** alterna grafici e tabella.                                                                  |
| **3**   | Pipeline AI. **↑/↓** seleziona il ruolo. **Invio** apre la modifica, **F4** mostra gli esempi del Decision Model e **F7** propone il ripristino del ruolo selezionato. |
| **4**   | Catalogo e prezzi. **/** cerca per ID, ad esempio `reasoning`.                                                                                                         |
| **5**   | Esecuzioni. **↑/↓** seleziona una traccia, **Invio** apre le fasi, **PgSu/PgGiù** scorre e **Esc** torna all’elenco.                                                   |
| **Esc** | Chiude la ricerca, annulla la modifica o, dalla vista principale, esce.                                                                                                |

## Configurare il Decision Model

Nella scheda **3** seleziona **Decision Model** e premi **Invio**. Inserisci gli ID a mano oppure premi **F2** per aprire il catalogo OpenRouter. Usa **/** per cercare, **Invio** per chiudere la ricerca e **↑/↓** per scegliere una riga. **Invio** assegna il modello principale e **F5** la riserva. Entrambi riportano alla bozza.

Nella bozza **F5** cambia strategia, **F6** apre la verifica e **Invio** conferma. La scelta vale per la classificazione dei messaggi e delle trascrizioni (`diary-intent`). Il riepilogo giornaliero (`daily-summary`) mantiene la propria configurazione.

**Privacy.** Una rotta OpenRouter attiva per il Decision Model invia al servizio il testo del messaggio o della trascrizione da classificare. Per vedere come funzionerebbe un filtro, premi **F4** sul ruolo prima di aprire la modifica e scorri con **↑/↓**. La TUI trasforma esempi fittizi in categorie e mostra decisioni illustrative. La simulazione non chiama modelli, non modifica la rotta e non filtra il traffico reale.

## Leggere una traccia

Da 78 colonne e 26 righe, la scheda **5** mostra in basso le tre fasi più lunghe della traccia selezionata. Le barre nel riquadro confrontano ogni fase con la durata della traccia. Nell’elenco, quando c’è spazio, le barre confrontano invece ogni esecuzione con la più lunga fra quelle caricate. **↑/↓** aggiorna l’anteprima. **Invio** apre tutte le fasi anche sui terminali compatti.

La scheda **5** interroga `GET /admin/executions` ogni 10 secondi con le stesse credenziali del Control plane. Mostra fino a 50 esecuzioni degli ultimi sette giorni, dalle più recenti. Gli orari seguono il fuso del terminale. Il dettaglio aperto resta visibile anche se arrivano nuove righe.

La durata totale misura il lavoro dal gestore del messaggio o dal tentativo del consumer fino al suo esito. Le barre mostrano il tempo di ogni fase rispetto al totale. Il tempo residuo include i controlli e le operazioni tra le fasi. Per i vocali in coda, **Origine** identifica la traccia di accodamento. Ogni riprova ha una traccia propria e la durata esclude l’attesa in coda.

- **OK** indica che il gestore ha completato il percorso. Una decisione fallita può comunque produrre una richiesta di chiarimento. Controlla la fase contrassegnata da **×**.
- **Errore** su **Risposta** può indicare una conferma incerta anche dopo una scrittura riuscita. **In coda**, **Rinviata** e **Riprova** distinguono consegna alla coda, attesa della quota e nuovo tentativo richiesto.
- **Sintesi** misura la chiamata al generatore del riepilogo. La pubblicazione della nota avviene successivamente.
- Il costo in USD deriva da `usage.cost` restituito da OpenRouter. **—** indica un costo sconosciuto o non applicabile. **0** indica uno zero esplicito. La voce del modello riporta quello restituito fra le alternative configurate o il modello Whisper chiamato direttamente.

Il Worker registra in D1 metadati tecnici con ID casuali. Esclude messaggi, audio, trascrizioni, argomenti dei comandi, identificativi personali ed errori grezzi. La scrittura avviene in background e può mancare in caso di guasto. Il cron elimina le tracce scadute in lotti da 500. Il registro serve alla diagnosi e può essere incompleto.

## Cosa serve quando il pilota è online

1. **Worker e D1.** Nel D1 di `buddy-pilot` applica le migrazioni per [rotte AI](../migrations/0025_ai_routes.sql) ed [esecuzioni](../migrations/0026_executions.sql). Distribuisci il Worker che espone `/admin/ai` e `/admin/executions`. Verifica nel piano Alchemy che Worker, D1 e code appartengano al pilota. Registra l’origine HTTPS restituita dal deploy. [Anteprima del piano Cloudflare](../README.md#anteprima-del-pilota-cloudflare) · [Configurazione Alchemy](../alchemy.run.ts)
2. **Segreti del Worker.** Configura `BUDDY_AI_ADMIN_PASSWORD` come password casuale di 32–128 caratteri tra lettere, cifre, trattino e underscore. Per attivare nuove rotte OpenRouter, configura anche `BUDDY_OPENROUTER_API_KEY` con la chiave di inferenza del pilota. Il Control plane usa la stessa password lato client e lato Worker. [Schema dei segreti](../.env.schema)
3. **Risorse e permessi Cloudflare.** Raccogli l’ID account, il nome effettivo dello script pubblicato, l’UUID del D1 e gli ID delle due code. In Alchemy gli identificativi logici sono `Webhook`, `Diary`, `VoiceJobs` e `VoiceJobDeadLetters`. Crea un token ristretto all’account del pilota con **Account Analytics Read** e **Queues Read**. [Autenticazione GraphQL](https://developers.cloudflare.com/analytics/graphql-api/getting-started/authentication/) · [Permessi per le metriche delle code](https://developers.cloudflare.com/api/resources/queues/methods/get_metrics/)
4. **Accesso alle metriche OpenRouter.** Crea una chiave di gestione e recupera il campo `hash` della chiave di inferenza configurata sul Worker. Se usi una chiave di gestione con scope, servono `activity:view_all` e `api_keys:view_all` per il workspace della chiave Buddy. Conserva la chiave di gestione sul computer dell’admin. [Elenco chiavi](https://openrouter.ai/docs/api/api-reference/api-keys/list) · [Attività per chiave](https://openrouter.ai/docs/api/api-reference/analytics/get-user-activity-grouped-by-endpoint)

## Configura e avvia la sessione online

Copia il [file di esempio](../.env.admin.example) dalla radice del repository.

```powershell
Copy-Item .env.admin.example .env.admin
```

Inserisci i valori del pilota in `.env.admin`, che è escluso da Git.

Usa solo l’origine per `BUDDY_ADMIN_URL`, senza percorso. La TUI aggiunge il percorso della scheda. Per una prova contro il Worker locale puoi usare `http://127.0.0.1:8878`. Puoi configurare le fonti una alla volta. Il catalogo pubblico si apre anche senza credenziali.

```powershell
pnpm admin:tui --env-file .env.admin
```

La scheda attiva programma una nuova lettura dopo 10 secondi per l’infrastruttura, 30 per l’uso modelli, 15 per il routing e 5 minuti per il catalogo. Il refresh del routing si sospende durante modifica e conferma. La TUI legge il backlog corrente e la spesa della chiave OpenRouter di oggi UTC. Lo storico per singolo modello copre i giorni conclusi pubblicati da OpenRouter. [Backlog Cloudflare](https://developers.cloudflare.com/queues/observability/metrics/) · [Storico OpenRouter](https://openrouter.ai/docs/api/api-reference/analytics/get-user-activity-grouped-by-endpoint)

## Primo collaudo con le risorse reali

- **Esecuzioni.** Invia una nota sintetica, apri **5** e verifica le fasi di scrittura e risposta. Con un vocale in coda, cerca il collegamento tra **Origine** e la riga **In coda**.
- **Infra.** In **1**, verifica che tutte le fonti configurate rispondano. Confronta il backlog con la dashboard Cloudflare e registra l’ora del confronto. Verifica che il timestamp della TUI avanzi da solo.
- **Uso modelli.** In **2**, confronta la spesa del giorno e lo storico con l’attività OpenRouter della chiave Buddy. Un risultato vuoto può essere corretto se la chiave è nuova o se il traffico è solo di oggi.
- **Control plane.** In **3**, rileggi le rotte del pilota. Per un collaudo con scritture, salva una rotta di prova e riapri la TUI per verificarne la persistenza. Invia una nota sintetica su Telegram per provare la classificazione oppure finalizza una giornata con note sintetiche per provare il riepilogo. Verifica nell’attività OpenRouter della chiave Buddy che la richiesta riporti il modello scelto e ripristina la configurazione iniziale. Per instradare dati personali con ZDR rigoroso, attiva prima **ZDR only** nelle impostazioni OpenRouter. [Impostazioni di conservazione](https://learn.openrouter.ai/courses/guardrails/control-model-access)
- **Diagnosi.** Un `401` sul Control plane indica credenziali rifiutate. Per un `404`, controlla l’origine, la versione del Worker e la presenza della password nello stage. Per errori nelle sole metriche, controlla il perimetro del token e gli ID. Se compare «Worker da aggiornare» o una risposta HTML al posto del JSON, controlla di aver puntato alla versione e all’origine giuste.

L’avvio in demo prova l’interfaccia e il flusso di routing simulato. Il collegamento ai servizi reali si considera verificato dopo i controlli qui sopra con l’account e lo stage effettivi.

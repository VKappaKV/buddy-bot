# Runbook di validazione del pilota

Questo runbook raccoglie procedure ed evidenze da compilare durante l’uso reale. La procedura scritta o un test locale non dimostrano un esito live. Lasciare ogni risultato **non verificato** finché l’operatore non lo osserva e registra. Non inventare eventi, misure o prove.

## T07 — Confronto sul corpus italiano

Il corpus contiene 30 casi di testo e 20 copioni audio sintetici. Il controllo locale verifica il formato e la durata dei WAV nella directory `.alchemy/t07-audio/`. Su Windows, `scripts/generate-italian-corpus-audio.ps1` rigenera i WAV quando è disponibile una voce `it-IT`.

```sh
node scripts/pilot-corpus.mjs --plan
```

Dopo il consenso locale con `chatgpt-local-sign-in.mjs --start`, scegliere un ID esatto tra i modelli mostrati a fine prova. Ripetere con il secondo modello autorizzato e un altro file. Ogni esecuzione richiede conferma e usa la sessione salvata. Per Whisper, usare le credenziali Workers AI autorizzate con le variabili `BUDDY_STT_ACCOUNT_ID` e `BUDDY_STT_API_TOKEN`.

```sh
node scripts/chatgpt-local-sign-in.mjs --benchmark <MODELLO_CONSENTITO> .alchemy/t07-testo.local.json
node scripts/pilot-corpus.mjs --audio .alchemy/t07-whisper.local.json
```

Per il confronto STT, lasciare i WAV invariati tra le due prove. La seconda configurazione può usare `whisper-cli` e un modello multilingue già disponibili sul computer. Il comando usa l’italiano e la CPU, registra l’impronta del modello e misura ogni trascrizione includendo l’avvio del processo. Annotare anche versione di `whisper-cli` e hardware. [whisper.cpp](https://github.com/ggml-org/whisper.cpp/tree/v1.8.4/examples/cli)

```sh
node scripts/pilot-corpus.mjs --audio-local .alchemy/t07-locale.local.json <CLI> <FILE_MODELLO> <ID_MODELLO>
node scripts/pilot-corpus.mjs --compare-audio .alchemy/t07-whisper.local.json .alchemy/t07-locale.local.json
```

Il confronto verifica l’impronta del corpus e di tutti i 20 WAV. Mostra la latenza mediana e il tasso di errori di parola sugli stessi casi riusciti in entrambe le prove, con i conteggi di casi riusciti, falliti e saltati. Lo script salva il rapporto parziale se una richiesta fallisce e il confronto segnala il risultato come incompleto. Tenere privati i file con le trascrizioni. Per il testo allineare anche l’impronta dell’istruzione.

Dopo due prove STT complete e il consenso ChatGPT, generare le annotazioni da entrambe le trascrizioni. Il comando verifica i rapporti contro i WAV locali prima di accedere alla sessione e richiede conferma per un massimo di 40 richieste di inferenza. Alterna quale fonte invia per prima a ogni caso. Una trascrizione vuota produce l’esito `empty-source` e lascia il caso nel confronto senza consumare una richiesta. In caso di errore salva il rapporto parziale con i tentativi mancanti.

```sh
node scripts/chatgpt-local-sign-in.mjs --benchmark-audio-entries <MODELLO_CONSENTITO> .alchemy/t07-whisper.local.json .alchemy/t07-locale.local.json .alchemy/t07-annotazioni.local.json
```

Registrare costi e uso con il riferimento del provider quando sono attribuibili alla prova. Per l’esecuzione locale indicare l’assenza di addebiti API e la disponibilità o meno delle misure di calcolo. Lasciare il costo totale come **non misurato** finché mancano dati attribuibili.

Per il testo contare i fatti attesi preservati e le aggiunte non supportate. Per l’audio, una trascrizione vuota ricevuta con successo conta come cancellazione di tutte le parole di riferimento di quel caso. Valutare le trascrizioni senza mostrare il nome del modello e segnare per ogni caso la conservazione di nomi, date, negazioni e incertezze pertinenti secondo `grading_dimensions` nel [corpus](../test/fixtures/italian-pilot-corpus.json). Per le annotazioni da vocale, usare lo stesso modello e la stessa istruzione sulle due fonti e giudicare le annotazioni sul copione di partenza. Mostrare al revisore `caseId`, risultato e testo prodotto con etichette neutre, coprendo la corrispondenza tra indici e servizi. Segnare quali fatti sono preservati, omessi o aggiunti per ciascuna fonte. Tenere nel denominatore gli esiti `empty-source` come annotazioni mancanti e registrare a parte gli errori o i tentativi non avviati. I 30 casi di testo misurano la riscrittura su input testuali diretti. La registrazione Ogg/Opus reale da telefono rientra in T08 e T21.

Il consenso locale abilita la prova sul computer. Una risposta completata verifica che l’inferenza abbia funzionato con quella sessione. Per le app ospitate da remoto la documentazione OpenAI indirizza al modulo di interesse. L’eventuale abilitazione del Worker va verificata a parte. [Uso del piano ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source)

### Valutazione semantica dei vocali

Usare gli stessi casi per ciascun servizio. Per ogni categoria assegnare un solo esito per caso. **Chiaro** significa che il dato è leggibile nella trascrizione, con forme numeriche equivalenti accettate. **Ambiguo** significa che la forma è alterata e il significato si può ricostruire. **Perso** significa che manca un dettaglio necessario oppure è diventato un dato diverso. Valutare separatamente il nome, la direzione della correzione e il livello di incertezza.

| Categoria              | Casi del corpus con prefisso `IT-A`                    | Chiari | Ambigui | Persi |
| ---------------------- | ------------------------------------------------------ | -----: | ------: | ----: |
| Nomi                   | 01, 02, 03, 07, 08, 09, 10, 14, 16, 18, 20             |      6 |       2 |     3 |
| Date e orari           | 01, 02, 04, 06, 07, 08, 09, 11, 12, 14, 15, 16, 18, 20 |     11 |       2 |     1 |
| Negazioni e correzioni | 01, 02, 03, 05, 06, 07, 10, 12, 13, 14, 16, 17, 19, 20 |     13 |       1 |     0 |
| Incertezze             | 01, 04, 09, 14, 15                                     |      5 |       0 |     0 |

I conteggi derivano dalla prova locale Whisper.cpp v1.8.4 con `base-q5_1` sui 20 WAV sintetici verificati. Per i nomi sono ambigui A08 e A20 e persi A10, A14 e A16. Per date e orari sono ambigui A02 e A14. In A04 restano il 12 e le 9:30, mentre il giorno della settimana è perso. In A20 la correzione da venerdì a sabato mattina è chiara. In A07 resta la negazione, con il suo oggetto poco leggibile. Gli altri casi in tabella sono chiari. Restano da misurare la trascrizione Workers AI, la qualità delle annotazioni generate dalle due fonti e il costo attribuibile.

## T11–T14 — Collegamento ed evidenze delle integrazioni

Eseguire queste prove dopo il collaudo del percorso principale della demo in Telegram. [Roadmap](https://trello.com/c/XoGtpwma)

Sul Worker autorizzato usare l’origine HTTPS del pilota e una Mini App registrata su `<origine>/integrazioni`. Verificare che ogni provider abbia il proprio callback sotto `/integrazioni/callback/`. Usare un repository e un team o progetto di prova, con almeno una risorsa accessibile lasciata fuori dalla selezione. Conservare segreti, codici e identificativi privati fuori dal registro condiviso. [Configurazione Buddy](../README.md#provare-le-integrazioni-telegram) · [Telegram Mini Apps](https://core.telegram.org/bots/webapps#direct-link-mini-apps)

Per GitHub usare una GitHub App con metadati, issue e pull request in sola lettura. Il webhook `issues` può anticipare l’import. Per Linear usare una app OAuth con scope `read` e il webhook `Issue` se autorizzato. Registrare consegne ed esiti con riferimenti opachi. [GitHub App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app) · [GitHub App installations](https://docs.github.com/en/rest/apps/installations?apiVersion=2026-03-10#list-repositories-accessible-to-the-user-access-token) · [Linear OAuth](https://linear.app/developers/oauth-2-0-authentication) · [Webhook Linear](https://linear.app/developers/webhooks)

| Item    | Prova sul pilota                                                                                                                                                                                                                                                              |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **T11** | Aprire `/integrazioni` e completare `/collega` dal telefono e da Telegram Web. Verificare l’account restituito nel callback e nel catalogo. In una seconda sessione di prova, lasciare scadere il codice monouso e verificare che un nuovo `/collega` consenta di riprendere. |
| **T12** | Elencare installazioni e repository, seguire il repository di prova e rimuoverlo. Verificare che le letture riguardino gli ID selezionati. Ritirare il grant del bot di prova e osservare lo stato prima di ricollegare.                                                      |
| **T13** | Autorizzare Linear, seguire un team o progetto e verificarne la rimozione. In una sessione di prova osservare una rotazione effettiva del grant, quindi revocare l’app e verificare che Buddy richieda un nuovo collegamento.                                                 |
| **T14** | Leggere `/evidenze` mentre l’import è in corso e dopo la chiusura della finestra. Controllare duplicati, un evento con attore proprietario, uno con attore collega o sconosciuto e una risorsa esclusa. Le letture di stato Linear alimentano il contesto.                    |

La copertura GitHub è indicativa. Durante la ricerca di un repository in più pagine, il cron conserva la posizione e `/evidenze` mostra la copertura parziale. Registrare ambiente, revisione, risultati e riferimenti privati per ciascuna prova. [Paginazione GitHub](https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api)

## T15 e T19 — Riepiloghi ospitati

Una volta approvato l’uso del provider da un’app ospitata, impostare `BUDDY_DAILY_SUMMARIZER_WORKER` al nome esatto del Worker di riepilogo già predisposto nello stesso account Cloudflare. Verificare che le route pubbliche, `workers.dev` e gli URL di anteprima del Worker scelto siano disabilitati. Nel piano di `buddy-pilot` controllare che `DAILY_SUMMARIZER` punti a quel Worker tramite un service binding. Con il campo vuoto, il cron del pilota salta la generazione delle considerazioni. [Service bindings Cloudflare](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/) · [Route workers.dev](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)

Il Worker di riepilogo riceve `POST /daily` con `ownerId`, `localDay`, `version` e `sources`. Restituisce JSON con `text`, una sintesi non vuota di massimo 2.000 caratteri, e `facts` per la demo. Ogni fatto contiene `type` (`activity`, `progress`, `commitment` o `reflection`), `description`, `sourceNoteId` uguale a un `messageId` delle fonti ricevute e un’eventuale `area`. Le risposte precedenti con il solo `text` restano leggibili, con la classificazione indicata come assente. Provare una nota sintetica di un giorno concluso, attendere il cron e controllare `/giorno`. Leggere anche `/settimana` e `/mese` per periodi conclusi e verificare che una correzione compaia nella revisione successiva. Registrare solo stato, tempi, conteggi e riferimenti privati, con le note fuori dai log. Il collaudo con il provider reale misura separatamente fedeltà e consumo. [Chiamate HTTP tra Worker](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/http/)

La risposta JSON completa del servizio ha un limite di 16 KiB, campi aggiuntivi inclusi. Il Worker applica una sola scadenza di 15 secondi alla chiamata e alla lettura. Una risposta riuscita ma troppo grande o malformata rimanda la versione interessata. Una disconnessione o la scadenza attiva invece la pausa condivisa dello stage. [Lettura e annullamento delle risposte tra Worker](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/http/#read-or-forward-the-response-body)

### Chat e fasce del pilota

Dopo la verifica T07, `BUDDY_DIARY_INTENT_WORKER` può indicare il nome esatto del servizio privato autorizzato per T23. Riceve `POST /classify` con `{ "text": "…" }` e risponde con `{ "intent": "save" }`, usando uno fra `save`, `today`, `clarify` e `tasks`. Configurare `BUDDY_BRIEFING_MORNING` e `BUDDY_BRIEFING_EVENING` come orari `HH:mm` nel fuso del diario. Una fascia vuota resta disattivata.

Il cron può recuperare un invio durante i primi 15 minuti della fascia. Se il passaggio all’ora legale salta l’orario locale impostato, la fascia non scatta quel giorno. Il ritorno all’ora solare può ripetere l’orario. La ricevuta limita l’invio a uno.

## T21 — Accettazione end-to-end

Verificare con un telefono reale e un account Telegram autorizzato l’intero percorso, inclusi duplicati, indisponibilità del provider e riavvio senza perdita. Prima di iniziare annotare data e ora UTC, operatore, revisione e ambiente.

### Sequenza della prima demo

Usare uno storico sintetico e ricreabile con più giorni di diario, attività aperte e concluse, una settimana chiusa e un mese chiuso. L’orologio di prova permette di mostrare entrambi gli invii programmati nella stessa sessione.

1. Salvare un testo e un vocale. Chiedere in parole proprie cosa è stato scritto oggi e provare una richiesta ambigua. [T23](https://trello.com/c/6mUNRz82)
2. Aggiungere e completare una cosa da fare. Chiedere a Buddy il riepilogo e verificare stati e scadenze. [T24](https://trello.com/c/TyRmzXzc)
3. Mostrare il briefing del mattino e il recap prima di dormire. Verificare fuso, prossimi passi e distinzione tra impegni registrati e suggerimenti. [T25](https://trello.com/c/ZJpyV1Ei)
4. Aprire il recap settimanale e mensile. Verificare fatti, conteggi e riferimenti agli appunti. [T19](https://trello.com/c/4pdHOQjR)
5. Aprire `/status <area>`, correggere un appunto di un giorno precedente con `/correggi` e attendere la nuova revisione. Verificare che `/giorno`, `/settimana`, `/mese` e STATUS mostrino la correzione con la fonte originale. [T26](https://trello.com/c/aomsxo85)

La [prova Miniflare](../test/prototype.test.ts) ripete questa correzione su dati sintetici e attiva le due fasce con un orologio fissato. Registra evidenza locale. La sessione da telefono e le prove nello stage autorizzato completano l’accettazione T21.

Per la sessione da telefono, concordare le due fasce del bot privato nel fuso del diario e annotarle nel registro prima della prova. L’orologio fissato serve alla ripetizione locale. Sul bot ospitato si osservano i due invii del cron nelle fasce concordate.

### Preparazione e sicurezza

1. Verificare account cloud, app/istanza, ambiente e identificativo allowlist rispetto al registro privato approvato. Confermare che il telefono/account Telegram di prova sia quello previsto e che le scritture puntino all’istanza autorizzata. Se un controllo non coincide o è incerto, non inviare né scrivere.
2. Separare live e staging. Simulare quote esaurite, errori o indisponibilità solo in staging isolato. Non manipolare quote o provocare guasti del provider live. Concordare in anticipo il messaggio di prova, gli orari e la destinazione autorizzata delle note.
3. Tenere i log condivisi privi di segreti, numeri/ID personali, testo del messaggio, audio, trascrizioni e contenuti delle note. Usare identificativi di evidenza opachi e annotare soltanto esiti, tempi, conteggi e codici errore redatti. Custodire eventuali materiali di prova solo nell’archivio privato autorizzato, mai allegarli ai log condivisi.

### Esecuzione osservabile

Per ogni passaggio registrare l’ID evidenza, timestamp UTC, esito (superato/fallito/non verificato) e riferimento privato all’eventuale dettaglio. Non includere contenuti personali nel registro condiviso.

| ID     | Azione                                                                                                                      | Controllo osservabile                                                                                                                                                                                   |
| ------ | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T21-01 | Inviare dal telefono un messaggio di testo concordato.                                                                      | Il bot lo riceve una volta, lo conferma e la voce appare una sola volta nel diario del giorno atteso.                                                                                                   |
| T21-02 | Inviare una nota vocale Telegram reale in formato Ogg/Opus.                                                                 | Il bot accetta il file, completa la trascrizione e registra una sola voce. Usare metadati privilegiati per verificare l’assenza di oggetti audio nell’infrastruttura Buddy e i campi audio vuoti in D1. |
| T21-03 | Consultare giorno, settimana, mese e STATUS nella chat autorizzata. Correggere una nota di prova e mostrare i due briefing. | Stessa fonte nelle quattro viste aggiornate, periodi corretti, un invio per fascia, attività registrate riconoscibili e isolamento per proprietario.                                                    |
| T21-04 | Ripetere una consegna/aggiornamento usando il medesimo evento di prova, senza crearne uno nuovo.                            | La deduplicazione evita una seconda voce o una seconda risposta con effetto di scrittura. Registrare conteggi prima/dopo.                                                                               |
| T21-05 | In staging isolato, simulare provider non disponibile e poi ripristinarlo.                                                  | Errore/fallback comprensibile, nessuna perdita o duplicazione. Dopo il ripristino il flusso torna operativo. Annotare codici e tempi redatti.                                                           |
| T21-06 | In staging isolato, riavviare il processo/istanza durante una lavorazione pendente.                                         | Dopo il riavvio la lavorazione riprende o resta visibilmente recuperabile. Nessuna perdita o doppia voce.                                                                                               |
| T21-07 | In un ambiente isolato, simulare un `429` con codice `3036` e poi il reset della quota.                                     | `/vocali` mostra l’attesa e il prossimo tentativo. Il testo continua a salvarsi. La conferma del vocale segue la scrittura dopo il reset.                                                               |

Al termine confrontare i conteggi delle voci prima e dopo, le ricevute/stati delle lavorazioni e quanto mostrato nella chat. Per qualsiasi differenza, conservare solo metadati redatti e marcare il caso fallito. Non correggere i dati live durante la prova senza procedura autorizzata.

Miniflare permette di simulare localmente i guasti di T21-05 e T21-07. Segnare l’ambiente usato per ogni prova. Eseguire T21-01…03 sul pilota privato con i provider approvati. Lo stage di guasto usa gli stessi percorsi applicativi e risponde con testo fittizio, che non prova precisione di trascrizione o qualità dei riepiloghi reali.

La prova locale di T21-06 riceve un vocale sintetico nel webhook, lo passa alla coda e lo lascia in attesa dopo un `3036` simulato. Una seconda istanza Workerd apre lo stesso D1 su disco e conserva il lavoro e l’associazione Telegram. Dopo aver anticipato la scadenza nel database di prova, il cron salva una sola annotazione con l’ID, l’ora e il giorno originali, invia una sola conferma e rimuove il riferimento temporaneo al file. La verifica del cambio di versione e degli identificativi delle risorse Cloudflare si raccoglie durante il collaudo ospitato. [Prova di riavvio](../test/prototype.test.ts)

### Stage isolato per T21-04…07

1. Dopo l’autorizzazione, predisporre un bot Telegram di test distinto da quello di `buddy-pilot`. Usare un file locale `.dev.vars.faults` con `BUDDY_FAULT_TELEGRAM_BOT_TOKEN`, `BUDDY_FAULT_TELEGRAM_WEBHOOK_SECRET`, `BUDDY_FAULT_TELEGRAM_USER`, `BUDDY_FAULT_TELEGRAM_BOT_NAME` e `BUDDY_FAULT_MODE`. Il Worker ammette l’utente di prova configurato. Il comando verifica il nome del bot prima di modificare il webhook e accetta solo l’origine `buddy-pilot-faults-webhook.<account>.workers.dev`. Usare testo e vocali di collaudo privi di dati personali. Il provider simulato è una risorsa interna senza URL pubblico.
2. Controllare il piano per `buddy-pilot-faults` prima del primo deploy e dopo ogni cambio di modalità. Verificare che bot, Worker, database D1 e code appartengano allo stage di collaudo. Conservare il database e le code originali di questo stage tra i cambi di modalità. Registrare l’URL del Worker `Webhook` restituito dal deploy e verificare il bot prima di configurare il webhook.

   ```sh
   node ./node_modules/alchemy/bin/cli.js plan --stage buddy-pilot-faults --env-file .dev.vars.faults --no-input
   node ./node_modules/alchemy/bin/cli.js deploy --stage buddy-pilot-faults --env-file .dev.vars.faults
   node --env-file=.dev.vars.faults scripts/telegram-webhook.mjs --fault-stage info
   node --env-file=.dev.vars.faults scripts/telegram-webhook.mjs --fault-stage set <URL_STAGING>
   ```

3. **T21-04 e T21-05, preparare i guasti.** Impostare `BUDDY_FAULT_MODE=unavailable`. Inviare da telefono un testo sintetico. Buddy propone un chiarimento. Verificare che il messaggio non entri nel diario prima della scelta, selezionare «Salva come appunto» e controllare che rimanga una sola voce con l’identificativo e l’ora originali anche dopo una riconsegna. `/giorno AAAA-MM-GG` mostra che la nota attende la finalizzazione. Inviare anche un vocale di prova. Dopo i ritentativi, recuperare dalla coda degli errori il riferimento originale con la procedura del [README](../README.md#recuperare-un-vocale-dalla-coda-degli-errori).
4. **T21-04 e T21-05, provare la ripresa.** Nel D1 di collaudo usare uno storico sintetico con una giornata chiusa ancora da finalizzare. Lasciare che il cron incontri il `503` del servizio di riepilogo in modalità `unavailable` e conservi la pausa di cinque minuti. Passare a `healthy`. Durante la pausa verificare il salvataggio di un nuovo testo e l’assenza di altre chiamate al servizio di riepilogo. Alla scadenza verificare che il cron finalizzi la giornata e mantenga una sola voce per il messaggio originale. Se il periodo è chiuso, verificare il relativo report. Ripubblicare il riferimento originale del vocale e, dopo il salvataggio, ripubblicarlo di nuovo. Controllare che la stessa voce e la stessa conferma compaiano una sola volta.
5. **T21-06 e T21-07, ripresa dopo deploy e quota.** Impostare `voice-quota`, inviare un vocale di prova con margine prima della mezzanotte UTC e registrare il prossimo tentativo indicato da `/vocali`, convertito in UTC. Il calcolo parte dal momento in cui il Worker riceve il `3036` dal provider. Inviare anche un testo e verificarne l’acquisizione. Prima dell’orario registrato passare a `healthy` sullo stesso stage. Verificare in Cloudflare che `Webhook` sia passato a una nuova versione annotata `T21 · healthy` e che D1 e code abbiano mantenuto gli stessi identificativi. Controllare che il vocale sia ancora in attesa prima dell’orario previsto e che un successivo tick del cron lo registri una sola volta, con data e ID originali. Se manca la prova del cambio di versione, lasciare T21-06 non verificato. Il cambio di versione prova il recupero del lavoro persistito tra revisioni.

Al termine scollegare il solo webhook di collaudo con `node --env-file=.dev.vars.faults scripts/telegram-webhook.mjs --fault-stage clear <URL_STAGING>` se previsto per la finestra approvata. Registrare modalità, versione, timestamp, conteggi ed esiti. Tenere separati i risultati del pilota reale e i guasti simulati.

**Registro T21** — revisione ____ · ambiente ____ · operatore ____ · finestra UTC ____ · account/app/allowlist verificati (sì/no) ____ · esiti T21-01…07 ____ · anomalie ____ · decisione (accettato/non accettato/non verificato) ____ · link/riferimento all’evidenza privata ____.

Stato iniziale **non verificato**. Compilare solo dopo l’esecuzione reale. Allegare qui riferimenti, non messaggi, audio o trascrizioni.

### Controlli prima della beta privata

Registra revisione, stage, data, esito ed evidenza redatta per ogni prova. La verifica locale copre concorrenza, deduplicazione e destinatario simulato. Il collaudo ospitato deve confermare la consegna nella chat privata, l’uso della chiave del pilota e il comportamento durante la pausa.

| Area               | Prova nello stage autorizzato                                                                                                                                                                                                                          | Esito atteso prima dell’apertura                                                                                                                                                                                        |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Accesso e dati     | Verifica account Cloudflare, bot, webhook autenticato, chat associata e credenziali admin. Da una chat di test non associata prova i comandi operatore. Controlla impostazioni di conservazione del provider e log.                                    | Solo il proprietario usa i comandi operatore e riceve gli avvisi nella chat privata. I log di budget contengono cause e conteggi. Prompt, trascrizioni e segreti restano fuori dai log operativi.                       |
| Spesa              | Controlla ricarica manuale e Auto Recharge su OpenRouter, limite totale della chiave Buddy e tariffa del modello. Verifica piano Cloudflare e quote per Worker, inferenza, D1 e code.                                                                  | L’attività di prova è attribuibile alla chiave Buddy. L’operatore sa dove vedere gli addebiti, disabilitare la chiave e distinguere gli avvisi di spesa dai blocchi effettivi.                                          |
| Avvisi AI          | In un ambiente isolato con budget esplicito, usa dati sintetici e soglie basse, per esempio `1/3/8`. Supera l’atteso, lascia passare il cron, poi supera il giornaliero. Ripeti i tentativi e osserva più tick. Prova separatamente un `402` simulato. | Un avviso alla prima anomalia del giorno e uno all’arresto automatico, nella chat privata. Se maturano prima dello stesso tick possono arrivare insieme. I tentativi negati non generano altri messaggi né chiamate AI. |
| Pausa e ripresa    | Durante la pausa invia testo e un vocale di prova. Controlla `/ai_budget` e `/vocali`, prova lo spegnimento da configurazione e verifica una ripresa con una finestra di budget disponibile.                                                           | Il testo si salva, il vocale resta in attesa e al recupero viene registrato una volta. I contatori restano coerenti. La pausa manuale non genera un avviso automatico.                                                  |
| Qualità e recupero | Completa le prove T21 da telefono con il modello scelto e verifica un backup D1 su uno staging separato. Annota come fermare le chiamate, ripristinare il Worker e recuperare un vocale.                                                               | Testo, trascrizione e riepilogo sono utilizzabili. L’operatore ha provato la procedura di recupero e sa dove leggere un invio Telegram non confermato.                                                                  |

Se Telegram non conferma l’invio, Buddy registra `buddy.ai.telegram-alert-unconfirmed` in Workers Logs. Un invio senza esito certo non viene ripetuto per evitare duplicati. Lo stato effettivo resta disponibile con `/ai_budget`. Il blocco AI protegge le chiamate di Buddy. I controlli a livello di account coprono le rispettive voci di fatturazione. Prima di riabilitare l’AI su un database ripristinato, confronta i contatori dello snapshot con l’attività fatturata dal provider dopo la data di quel backup. [Controlli Cloudflare](https://developers.cloudflare.com/billing/manage/spend-management/) · [Limiti OpenRouter](https://learn.openrouter.ai/courses/first-request/create-an-api-key) · [Procedura di ripristino](pilot-recovery.md)

## T22 — Osservazione d’uso di dieci giorni attivi

Avviare il conteggio solo dopo l’accettazione T21. Raccogliere **dieci giorni effettivamente attivi**, non necessariamente consecutivi. Un giorno è attivo quando l’utente usa il flusso per una registrazione o un riepilogo previsto. Registrare ogni data osservata una sola volta e includere anche tutte le assenze, con la relativa ragione. Le assenze non contano come giorni attivi. Non ricostruire a memoria dati mancanti e non inventare eventi o misure.

Usare il formato JSON seguente, coerente con lo script di calcolo. Inserire solo dati osservati. `reportUseful` è una risposta binaria dell’utente o `null` se non misurata. `minutes` è il tempo aggiuntivo osservato per correggere, ritentare o verificare, oppure `null` se non misurato. `friction` è facoltativo e ammette `none`, `low` o `high`. Conservare il registro dettagliato privatamente e riportare in documenti condivisi soltanto riferimenti opachi e aggregati senza testi o dati personali.

```json
{
  "timeZone": "Europe/Rome",
  "days": []
}
```

Aggiungere una riga per ogni data di calendario con `day`, `status`, `reportUseful`, `minutes`, `factsChecked`, `factsSupported` e `criticalFalseCompletions`. Per `status: "absent"` indicare `reason`, usare `null` per utilità e minuti e lasciare i tre conteggi a zero. Il registro iniziale è vuoto. Un denominatore pari a zero o un esito `null` significa **non misurato**.

Per un giorno attivo, usare `criticalFalseCompletions: null` quando la verifica dei completamenti critici manca. Scrivere `0` dopo averla eseguita e aver riscontrato zero casi. Conservare il conteggio degli incidenti osservati anche se altri giorni restano senza verifica. Definire con l’operatore quali impegni costituiscono completamenti critici prima dell’avvio.

### Criteri e calcolo

- **10 giorni attivi misurati** — dieci righe attive con utilità, minuti e verifica dei completamenti critici, almeno un fatto verificato e nessuna data mancante nella finestra. Riportare le assenze e le rispettive ragioni, comprese quelle all’inizio e alla fine del periodo.
- **Almeno 7 report utili su 10** — contare le righe attive con `reportUseful: true`. Il criterio è soddisfatto quando `usefulDays` è almeno 7. Non calcolare una media di valutazioni da 1 a 10.
- **Overhead mediano massimo 5 minuti/giorno** — mediana dei minuti delle giornate attive misurate. Il criterio è non misurato senza valori di minuti.
- **Almeno 95% di fatti supportati** — sommare `factsSupported` e dividerlo per `factsChecked` sulle giornate attive. Il criterio è non misurato se il denominatore è zero. Definire prima della raccolta cosa costituisce un fatto controllato e supportato.
- **Zero completamenti critici falsi** — sommare `criticalFalseCompletions` sulle giornate attive. Un incidente fa fallire il criterio. Lo zero equivale a un superamento con dieci giorni attivi verificati e nessuna data mancante nella finestra. `criticalObservedDays` espone il denominatore della verifica.

Comando per calcolare gli aggregati dal file JSON compilato

```sh
node scripts/pilot-score.mjs <percorso-al-ledger.json>
```

### Decisione del pilota

Registrare in `window.startDay` e `window.endDay` gli estremi inclusivi della finestra concordata. Annotare in `t21.acceptedOn` il giorno locale dell’accettazione T21 e in `t21.evidenceRef` il riferimento all’evidenza privata. Se l’osservazione comincia nella stessa data, includere solo attività avvenute dopo il collaudo. Il comando confronta le date dichiarate e verifica che sia presente un riferimento T21. L’accettazione T21 resta una verifica del collaudo.

Riportare denominatori, assenze, dati mancanti, periodo e metodo di calcolo. Conservare risultati negativi e anomalie. Annotare la scelta dell’operatore in `decision.outcome` e la motivazione in `decision.reason` nel registro privato.

- **Continuare** (`continue`) richiede beneficio osservato, evidenze complete e tutti e quattro i criteri raggiunti.
- **Correggere e ripetere** (`correct`) indica lacune risolvibili. Registrare responsabile e nuova finestra nella motivazione.
- **Tagliare o interrompere** (`stop`) registra la decisione di chiudere per rischi persistenti o utilità insufficiente. È possibile registrare anche una decisione su evidenza incompleta.

```sh
node scripts/pilot-score.mjs --decision <percorso-al-ledger.json>
```

L’output condivisibile contiene scelta e aggregati. Date, motivazioni di assenza, motivazione della scelta e riferimenti T21 restano nel registro privato.

Stato iniziale **non avviato**. Inserire date e risultati solo quando osservati. Non dichiarare completato il pilota in anticipo.

## Riferimenti

[Scheda Trello T21](https://trello.com/c/NN4A1oSp) · [Scheda Trello T22](https://trello.com/c/fJDqQRSR)

# Runbook di recupero — pilota privato Buddy

## Ambito e regole

Questa procedura ripristina i dati D1 del pilota in un database remoto di staging vuoto e separato. Non ripristinare mai in-place il database live: il comando `wrangler d1 backup restore` sovrascrive il database indicato. Non eseguire deploy, riattivare webhook, cron o integrazioni, né fare cutover durante la prova. Un operatore deve prima verificare l’esito e decidere esplicitamente se e quando pianificare un successivo cutover. I comandi `d1 export` e `d1 execute --file` qui sotto seguono la procedura documentata da Cloudflare. [Import/export D1](https://developers.cloudflare.com/d1/best-practices/import-export-data/) · [Comandi Wrangler D1](https://developers.cloudflare.com/workers/wrangler/commands/d1/)

## 1. Identificare risorse e baseline

1. Concordare una finestra di osservazione e annotare in UTC l’ora, l’operatore e il motivo. Verificare l’account Cloudflare previsto con `npx wrangler whoami`; confrontare l’account ID con il registro privato del pilota. Consultare `npx wrangler d1 list` e identificare il database live sia per nome sia per UUID; non affidarsi al solo nome. Se account o UUID non coincidono, fermarsi.
2. Scegliere/creare un database D1 di recupero **nuovo e vuoto**, dedicato allo staging, nello stesso account. Annotare nome e UUID distinti da quelli live e verificare che sia vuoto. Tutte le operazioni di import e verifica successive devono nominare esplicitamente questo database e usare `--remote`.
3. Salvare un baseline senza segreti: timestamp UTC, account ID, nomi/UUID live e staging, versione Wrangler, revisione del codice e migrazioni applicate, esito di `npx wrangler d1 migrations list <NOME_LIVE> --remote`, conteggi per le tabelle rilevanti e intervallo temporale dei record. Registrare conteggi e query usate, non righe personali o contenuti del diario. Registrare anche solo metadati redatti del backup: identificatore interno, file, dimensione, hash, timestamp di inizio/fine e stato di cifratura; non includere SQL, token, ciphertext, chiavi o valori dei secret.

## 2. Esportare e proteggere il backup

Usare una postazione e una destinazione controllate dall’operatore, con cifratura at-rest già attiva, accesso minimo e spazio sufficiente. Il file SQL contiene dati personali e va trattato come dato sensibile; verificare prima che la destinazione cifrata sia montata e che il percorso non sia sincronizzato o condiviso. Annotare `T_backup_start` subito prima dell’esportazione e `T_backup_complete` solo dopo aver verificato il completamento, dimensione non nulla e hash. Conservare il file cifrato insieme ai soli metadati redatti; rimuovere eventuali copie temporanee non cifrate dopo la verifica secondo la procedura locale di gestione dati.

```sh
npx wrangler d1 export <NOME_LIVE> --remote --output=<PERCORSO_NEL_VOLUME_CIFRATO>/buddy-pilot.sql
```

Se l’esportazione fallisce o la destinazione non è cifrata, non proseguire con l’import. La documentazione D1 indica l’export SQL e l’esecuzione del file SQL come percorso di trasferimento; le modalità di protezione del file e la custodia della chiave restano responsabilità dell’operatore. [Import/export D1](https://developers.cloudflare.com/d1/best-practices/import-export-data/)

## 3. Importare esclusivamente nello staging

Ricontrollare immediatamente nome e UUID del database di staging. Deve essere il database nuovo e vuoto annotato al punto 1; non sostituire il nome con quello live. Annotare `T_restore_start`, quindi importare il dump nel solo staging:

```sh
npx wrangler d1 execute <NOME_STAGING_VUOTO> --remote --file=<PERCORSO_NEL_VOLUME_CIFRATO>/buddy-pilot.sql
```

Annotare `T_restore_complete` a import concluso. In caso di errore, fermarsi: non riprovare alla cieca e non puntare un comando a un database non vuoto. Creare un altro target vuoto e ripartire dopo aver verificato dump, account e destinazione. L’import documentato usa `d1 execute --file`; non usare il ripristino in-place del backup sul database live. [Import/export D1](https://developers.cloudflare.com/d1/best-practices/import-export-data/) · [Ripristino backup D1 e avvertenza sull’overwrite](https://developers.cloudflare.com/d1/reference/backups/)

## 4. Verificare prima di qualsiasi riattivazione

Confrontare staging con il baseline, usando query di sola lettura tramite `npx wrangler d1 execute <NOME_STAGING_VUOTO> --remote --command "…"` e controlli applicativi solo in ambiente isolato. Verificare almeno:

- tabelle, indici, migrazioni, conteggi e intervalli temporali attesi;
- una voce del diario campione identificata in modo non sensibile, e una cancellazione conservata come tombstone (`goals.status='deleted'`), ove presenti;
- attività aperte e concluse, revisioni giornaliere con l’identificativo della fonte di ogni fatto, decisioni di chat e ricevute dei briefing. Una decisione già risolta e una consegna con esito incerto devono conservare il loro stato. In isolamento verificare la riconsegna di un evento campione senza attivare il bot;
- outbox/receipt e stati pendenti o incerti: confrontare conteggi e non inviare nuovamente elementi in dubbio;
- impostazioni, claim e occorrenze dei promemoria dovuti: i claim persistiti devono impedire doppie consegne; non inviare notifiche reali come parte della verifica;
- connessioni OAuth: `integration_connections` contiene credenziali cifrate. Conservare la chiave `BUDDY_INTEGRATION_GRANT_KEY` nel secret manager. I token Telegram, webhook secret, pair code, credenziali provider e ogni altro binding secret vanno gestiti separatamente e non copiati nel runbook o nell’export.

### Disabilitare le autorizzazioni importate

Prima di collegare lo staging a qualsiasi Worker, mantenere scollegati la chiave OAuth, i provider, i webhook e il cron. Verificare che lo schema dello staging includa le migrazioni delle integrazioni, anche se il backup è precedente. Usare l’account e i due UUID registrati al punto 1, con lo stesso token di scrittura su D1 previsto per applicare le cancellazioni.

```sh
node scripts/pilot-goal-recovery.mjs detach-integrations --account <ACCOUNT_ID> --source <UUID_SORGENTE> --target <UUID_STAGING> --owner <ID_TELEGRAM> --apply
```

Il comando scrive nel solo database indicato da `--target` e rifiuta l’UUID dichiarato come sorgente. Per il proprietario indicato disabilita GitHub e Linear, rimuove le credenziali cifrate e invalida link, passaggi al browser e sessioni OAuth importati. Conservare i soli conteggi restituiti. Se la risposta è incerta, verificare gli UUID e ripetere sullo stesso staging isolato. Se il backup contiene più proprietari, ripetere per ciascuno.

Verificare sullo staging che non restino connessioni riutilizzabili, credenziali, lease o sessioni pendenti. Tutti i conteggi della query devono essere zero prima di accettare lo staging.

```sql
SELECT
  (SELECT COUNT(*) FROM integration_connections
    WHERE status <> 'revoked' OR credentials_ciphertext IS NOT NULL OR credentials_iv IS NOT NULL
      OR expires_at IS NOT NULL OR refresh_started_at IS NOT NULL
      OR refresh_lease_token IS NOT NULL OR refresh_lease_expires_at IS NOT NULL) AS grant_residui,
  (SELECT COUNT(*) FROM integration_launch_tokens) AS link_residui,
  (SELECT COUNT(*) FROM integration_browser_handoffs) AS passaggi_residui,
  (SELECT COUNT(*) FROM integration_authorization_sessions) AS sessioni_residue;
```

Per ricollegare un’integrazione l’utente completa un nuovo flusso OAuth con consenso esplicito dopo verifica e decisione di cutover.

### Riconciliare le cancellazioni

Confrontare le cancellazioni nel ripristino con il registro autorevole più recente, comprese quelle successive alla data del backup. La parità con il solo snapshot può reintrodurre un elemento cancellato dopo l’export. Prima del cutover applicare i riferimenti di cancellazione mancanti e ripetere i controlli di lettura. Se il riferimento più recente è indisponibile, lasciare lo staging isolato.

Per i goal, esportare il registro aggiornato dalla sorgente ancora accessibile e custodire il file nel volume cifrato separato. Alimentare `CF_D1_RECOVERY_TOKEN` dal gestore dei segreti. Usare un token di lettura per l’export e un token autorizzato alla scrittura per l’applicazione sul D1 di staging già importato e isolato. Confrontare UUID e account con il baseline prima dei comandi. [API query D1](https://developers.cloudflare.com/api/resources/d1/subresources/database/methods/query/)

```sh
node scripts/pilot-goal-recovery.mjs export --account <ACCOUNT_ID> --source <UUID_SORGENTE> --owner <ID_TELEGRAM> --manifest <FILE_NUOVO_NEL_VOLUME_CIFRATO>
node scripts/pilot-goal-recovery.mjs apply --account <ACCOUNT_ID> --source <UUID_SORGENTE> --target <UUID_STAGING> --owner <ID_TELEGRAM> --manifest <FILE_NEL_VOLUME_CIFRATO> --apply
```

Lo script conserva solo ID e orari di cancellazione. L’export informa se il registro risulta incompleto. L’applicazione si ferma prima di usare registri incompleti o di una sorgente diversa. Una destinazione mancante, un conflitto o una cancellazione illeggibile richiedono un controllo prima del cutover. Conservare il conteggio restituito e verificare la lista dei goal nello staging.

### Riconciliare i promemoria

Il backup può precedere una pausa, una rimozione o un cambio d’orario. Esportare da una sorgente autorevole disponibile e applicare il file allo staging isolato. Se il ripristino verrebbe usato per il passaggio in produzione, concordare una finestra in cui i comandi e il cron dei promemoria sulla sorgente sono fermi e le operazioni in corso sono concluse. Ripetere l’export alla fine della finestra prima dell’attivazione se nel frattempo sono tornate possibili modifiche o consegne. Tenere lo staging scollegato fino alla verifica.

```sh
node scripts/pilot-goal-recovery.mjs export-reminders --account <ACCOUNT_ID> --source <UUID_SORGENTE> --owner <ID_TELEGRAM> --manifest <FILE_NUOVO_NEL_VOLUME_CIFRATO>
node scripts/pilot-goal-recovery.mjs apply-reminders --account <ACCOUNT_ID> --source <UUID_SORGENTE> --target <UUID_STAGING> --owner <ID_TELEGRAM> --manifest <FILE_NEL_VOLUME_CIFRATO> --apply
```

Il file contiene fuso, orari, stato, ricevute dei comandi e registrazioni dei tentativi di consegna di un proprietario. Custodirlo insieme agli altri artefatti cifrati. Il comando esegue un aggiornamento atomico su D1, conserva anche i tentativi con esito incerto e segnala uno staging più recente o divergente. Un tentativo senza esito resta registrato e impedisce la ripetizione dell’invio. [Batch D1](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch)

Registrare solo i conteggi e l’esito. Controllare in staging impostazioni e ricevute attese e provare una scadenza rimossa senza inviare messaggi. Il comando legge tutte le ricevute e i tentativi del proprietario finché il contenuto serializzato rientra in 1.900.000 byte UTF-8, entro il limite D1 di 2.000.000. Un export oltre il limite si interrompe prima di scrivere il file. Se la sorgente corrente è indisponibile, il file risulta incompleto o il comando restituisce un conflitto, tenere scollegato il cron fino alla riconciliazione verificata. [Limiti D1](https://developers.cloudflare.com/d1/platform/limits/)

### Ultima copia della demo prima di un eventuale cutover

Le attività, i chiarimenti, le correzioni e le ricevute dei briefing successive al backup devono essere disponibili nella copia usata per riattivare la demo. Se la sorgente è disponibile, fermare le scritture e gli invii nella finestra concordata e produrre l’ultima copia in un target vuoto e separato. Confrontare i conteggi e i riferimenti di prova, comprese le ricevute con esito incerto, prima di riattivare Telegram o cron. Se la sorgente manca, registrare la perdita osservata e lasciare la copia isolata finché l’operatore dispone di evidenze sufficienti per decidere.

## 5. RPO/RTO, budget e decisione

Prima della prova, concordare con il proprietario gli obiettivi RPO e RTO. Annotare in UTC l’ultimo dato confermato prima del guasto simulato e il più recente dato verificato nel ripristino. La differenza fra questi due istanti misura la perdita di dati osservata. Registrare a parte inizio e fine dell’export per rilevare l’età del backup. L’RTO osservato va dall’inizio della procedura di recupero alla verifica riuscita. Se manca un riferimento attendibile, registrare “non misurabile”. Riportare come misure hosted solo i risultati della prova D1 remota.

Prima della prova OAuth, verificare sul Worker distribuito che la rimozione delle query dagli URL sia attiva e che i log automatici delle invocazioni e le tracce siano disabilitati. Nei messaggi applicativi registrare solo l’operazione e l’esito. I comandi per Telegram e D1 riportano l’operazione o lo stato HTTP quando la risposta del servizio è illeggibile. Nel verbale usare soltanto un riferimento opaco, l’esito atteso e il riscontro della verifica delle impostazioni. [Log delle invocazioni Workers](https://developers.cloudflare.com/workers/observability/logs/workers-logs/#invocation-logs) · [Impostazioni dello script Worker](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/settings/methods/get/)

Prima di un eventuale cutover, confermare che costi e quote del percorso scelto rientrino nel budget del pilota e che la continuità non dipenda dall’avvio accidentale di un piano API separato o da un acquisto non autorizzato. Il recupero D1 non deve avviare servizi a pagamento aggiuntivi. Conservare backup e chiavi in una destinazione controllata dall’operatore, con accesso e disponibilità indipendenti dall’istanza/worker ripristinato; verificare che l’operatore possa recuperarli anche se il servizio Buddy non è disponibile. Nessun budget o valore RPO/RTO è assunto da questo runbook.

Il Worker registra in D1 un’unica richiesta in corso per il servizio di riepilogo dello stage. Dopo una risposta `429`, un errore `5xx` o una perdita di collegamento, la pausa di cinque minuti vale per tutte le giornate in attesa. Le acquisizioni del diario restano attive. Nella verifica del budget rilevare la frequenza e il consumo del servizio ospitato durante ripresa e funzionamento ordinario.

L’operatore documenta esito, discrepanze e decisione: **accettare staging e pianificare separatamente il cutover**, oppure **rifiutare e mantenere il live invariato**. Un errore di conteggi, schema, tombstone, receipt/outbox, promemoria, chiave o autorizzazioni comporta il rifiuto dello staging. Il rollback della prova consiste nel non effettuare cutover e nel lasciare il live intatto; non cancellare risorse live. Un eventuale cutover richiede una procedura e una finestra approvate separatamente.

## Evidenza disponibile

Le prove Miniflare ripristinano copia e registri, conservano il diario e invalidano le autorizzazioni OAuth importate. Per i promemoria verificano un orario rimosso, la riconsegna del vecchio comando, un invio con esito incerto e due applicazioni sovrapposte allo stesso staging. I test diretti del ripristino verificano anche il rifiuto di dati incompatibili e di un esito D1 malformato. Le misure RPO e RTO restano da raccogliere su staging remoto. [Prova di ripristino](../test/backup-restore.test.ts) · [Prova degli esiti D1](../test/integration/grant-store.test.ts)

La prova sullo snapshot D1 della demo verifica le migrazioni `0019`–`0022` su una seconda istanza locale. Dopo la copia si rileggono attività aperte e concluse, un fatto con la fonte originale e una scelta di chat già risolta. Una scelta incompatibile viene rifiutata. Il dispatcher conserva la ricevuta con esito incerto e non effettua un altro invio. [Prova D1 della demo](../test/backup-restore.test.ts)

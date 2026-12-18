# Sviluppo Buddy Bot

## Obiettivo

Completare gli item di sviluppo aperti, aggiornare la roadmap Trello man mano che cambia lo stato e consegnare una vista di priorità, sviluppi futuri e valutazioni dei worker. La direzione pubblicata il 28 novembre definisce il percorso critico del MVP. Gli item storici e successivi restano visibili con le loro dipendenze.

## Pipeline AI e Decision Model · 17 dicembre 2026

Nella [scheda 3](docs/admin-tui.md#configurare-il-decision-model) la scelta del modello principale e della riserva dal catalogo OpenRouter aggiorna solo il ruolo selezionato. Il Decision Model riusa la rotta `diary-intent`. Il riepilogo mantiene `daily-summary`. In demo **F4** illustra il filtro su esempi sintetici con esiti ipotetici. Il filtro resta fuori dal Worker. Nessuna integrazione diretta con Gemini o modifica del pilota.

## Telemetria e vista Esecuzioni · 17 dicembre 2026

Su `main` a `09299c7`, il working tree integra la scheda **5** con il Worker e D1. La migrazione [0026](migrations/0026_executions.sql) aggiunge il registro tecnico. Il Worker scrive le tracce in background e la TUI legge le ultime 50 degli ultimi sette giorni tramite `GET /admin/executions`. Il lavoro locale su sito, adapter Telegram e ottimizzazioni di acquisizione era già presente.

Verifica locale con `pnpm check` e `pnpm exec vitest run` superata il 17 dicembre, 318 prove su 47 file. Miniflare copre accesso admin, messaggi, riprove e rinvii vocali, chiarimenti e riepiloghi con servizi simulati. In `pnpm admin:tui --demo`, **5** e **Invio** aprono le fasi del vocale. Il collaudo sul pilota richiede al gestore dello stage di applicare la migrazione, distribuire il Worker e confrontare messaggi sintetici e tracce con le risorse reali. [Guida](docs/admin-tui.md)

## Stato al 3 dicembre 2026

**Base per riprendere.** `main` contiene l'integrazione del pilota nel merge `3a382e5`. Sono presenti modifiche locali preesistenti in `README.md`, `docs/pilot-validation.md`, `site/src/lib/buddy-chat/ChatThread.svelte` e `site/src/routes/+page.svelte`. Il tracciamento del 1 dicembre documenta una fase precedente. [Roadmap corrente](https://trello.com/c/XoGtpwma) · [Specifica di prodotto](https://trello.com/c/0GewJvjL)

**Primo incarico locale.** T23 con risposte simulate, a partire dai casi appunto, lettura di oggi e chiarimento. Fissare prima il contratto comune con T24. In parallelo definire il formato dei fatti con origine in T15, condiviso da T25, T19 e T26. Concludere con una prova sul diff integrato. [T23](https://trello.com/c/6mUNRz82) · [T24](https://trello.com/c/TyRmzXzc) · [T15](https://trello.com/c/ww06bMXJ)

**Prove esterne da riprendere.** L'ultimo tentativo registrato in T03 si ferma sul profilo Alchemy `default` scollegato. T07 ha dati STT locali su 20 WAV sintetici. Le misure Workers AI, il percorso testuale con consenso e il costo attribuibile sono ancora aperti. Il collaudo T21 richiede una sessione privata da telefono e prove di recupero nello stage autorizzato. L'ultimo riscontro T22 è 0/10 giorni reali. GitHub e Linear seguono il collaudo della demo. [T03](https://trello.com/c/CAFnKqBX) · [T07](https://trello.com/c/mYfU8cax) · [T21](https://trello.com/c/NN4A1oSp) · [T22](https://trello.com/c/fJDqQRSR)

**Regia.** Usare [buddy-delivery](.agents/skills/buddy-delivery/SKILL.md) per preparare gli incarichi Luna e la review Sol. Anteprima richiesta prima del passaggio di consegne.

## Prima demo integrata in locale · 3 dicembre 2026

Base `main` a `3a382e5`. Le quattro modifiche locali preesistenti restano identificate nella sezione di apertura. Il lavoro della demo è nel working tree con migrazioni `0019`–`0022`.

Verifica finale eseguita sul working tree. `pnpm check` superato. `pnpm test` superato con 296 prove Vitest su 42 file e 57 prove Node. Il pacchetto di test rimane locale e usa servizi finti.

Le prove Miniflare in `test/prototype.test.ts` coprono due percorsi. `interpreta diario e attività` prova testo, voce in coda, riconsegna, chiarimento, attività e ripresa con classificatore spento. `propaga una correzione Telegram` prova `/correggi` → `/giorno`, `/settimana`, `/mese` e `/status` con il riferimento originale, più gli invii del mattino e della sera con orologio fissato. Le due prove usano servizi finti. [Collaudo](docs/pilot-validation.md#t21--accettazione-end-to-end) · [Roadmap](https://trello.com/c/XoGtpwma)

| Incarico                            | Voto  | Prova o lacuna che lo spiega                                                                                     |
| ----------------------------------- | ----- | ---------------------------------------------------------------------------------------------------------------- |
| T23 Luna, implementazione           | 8     | Intento durevole, cinque prove locali. Termine della chiamata incompleto su un servizio che non si interrompe    |
| T23 Luna, semplificazione           | 9     | Termine unico anche quando richiesta o lettura restano sospese                                                   |
| T24 Luna, implementazione           | 8     | Persistenza e isolamento provati. Collisioni non tutte coperte                                                   |
| T24 Luna, semplificazione           | 8 → 7 | Prova migliorata per azioni concorrenti. Sol riproduce la falsa ricevuta su stesso ID attività e comando diverso |
| T24 Luna, subentro                  | 9     | Una tabella con ricevute atomiche, prove di conflitto, area e continuazione delle liste                          |
| T15 Luna, implementazione           | 8     | Fatti e fonti insieme nella revisione, con una lettura senza chiamanti                                           |
| T15 Luna, semplificazione           | 9     | Eliminata la lettura inutilizzata. 34 righe nette in meno rispetto alla patch Luna                               |
| Sol, review chat                    | 10    | Riproduce conflitto, perdita di autorità del vocale e riconsegna a classificatore spento                         |
| T19 Luna, implementazione           | 9     | Fonti, conteggi, periodi e aggiornamento della cache provati                                                     |
| T19 Luna, semplificazione           | 8     | Un solo passaggio sui fatti e test dati scarsi, con cinque righe produttive in più                               |
| T25 Luna, invii                     | 8     | Fuso e ricevute per fascia provati. Mancavano recupero della fascia e alcuni contenuti                           |
| T25 Luna, semplificazione invii     | 8 → 7 | Finestra e indice rimossi o corretti. Sol riproduce una ricevuta valida per il recap superato                    |
| T25 Luna, subentro invii            | 9     | Ricevuta condizionata alla versione corrente e prova di una correzione concorrente                               |
| T25 Luna, revisione serale          | 8     | Bozza inedita e riusata. Manca una prova senza provider                                                          |
| T25 Luna, semplificazione revisione | 9 → 7 | Scrittura condivisa. Sol riproduce una bozza valida che resta in attesa                                          |
| T25 Luna, subentro revisione        | 9     | Prove su versione ritirata, bozza senza provider e giorni contigui durante l’indisponibilità                     |
| T26 Luna, implementazione           | 8     | Evidenze per area. Attività reali e impegni estratti erano mischiati                                             |
| T26 Luna, semplificazione           | 9 → 8 | Attività distinte e giorni contati. Sol riproduce una tendenza con fatti fuori finestra                          |
| T26 Luna, subentro                  | 9     | La soglia usa gli stessi intervalli del confronto, con prove ai confini                                          |
| Sol, review demo                    | 10    | Controprove indipendenti su guida del cron, concorrenza della bozza, fonti e STATUS                              |

L’avvio Windows ha restituito 1920 per alcuni worker. La shell PowerShell circoscritta ha permesso agli stessi worker di riprendere. L’errore di avvio è stato registrato fuori punteggio. I subentri hanno ricevuto la patch disponibile, la riproduzione e il risultato atteso.

Il profilo Alchemy `default` è presente e la sua directory è vuota. La directory locale della sessione Buddy non è presente. Restano piano e collaudo ospitato T03–T08, ripristino T20, accettazione T21 e T22 a 0/10. Gli item T11–T14 e F05 seguono la demo, la prima scrittura confermata F02 segue le letture e il pilota.

## Preparazione locale del collaudo ospitato · 3 dicembre 2026

Verifica della tranche. `pnpm check` superato. `pnpm test` ha eseguito 298 prove Vitest su 42 file e 57 prove Node. Il file di ripristino finale è stato eseguito di nuovo senza modifiche durante il test, con sei prove superate.

T21. Il servizio privato fittizio di `buddy-pilot-faults` ora espone anche `/classify`. Ventisei prove di provider, configurazione e runtime Workerd dimostrano `save` in modalità sana e `clarify` su 503, oltre al lookup dei servizi configurati solo per il pilota. La prova Telegram locale con recupero e quella con correzione trasversale passano entrambe. Il runbook distingue l’orologio fissato in locale dagli orari concordati sul bot privato. [T21](https://trello.com/c/NN4A1oSp) · [Runbook](docs/pilot-validation.md#t21--accettazione-end-to-end)

T20. Il test copia D1 su una seconda istanza Miniflare e copre attività aperte e concluse, fatti con fonte, scelta già risolta e ricevuta `unknown`. Dopo il ripristino il dispatcher non invia. Il cron completo è provato a parte nello scenario Telegram. Sei prove locali di ripristino passano. Il runbook richiede una copia aggiornata e verificata prima di una riattivazione. [T20](https://trello.com/c/ciTzey4p) · [Ripristino](docs/pilot-recovery.md)

| Incarico                  | Voto  | Prova o lacuna che lo spiega                                                                                                   |
| ------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------ |
| T21 Luna, implementazione | 9     | Provider isolato, scelta sana e fallback provati. Mancava il controllo esplicito del lookup configurato                        |
| T21 Luna, semplificazione | 8     | Ha confermato isolamento e rilevato il lookup mancante. La regia ha poi accorpato le fixture Workerd                           |
| T20 Luna, implementazione | 6 → 8 | La copia iniziale non raggiungeva il database effettivo, riprodotto due volte. La bozza corretta ha superato la prova puntuale |
| T20 Luna, subentro        | 9     | Verifica la scelta già risolta e il rifiuto di una scelta incompatibile dopo il ripristino. Sei prove superate                 |
| Sol, review prontezza     | 10    | Riproduce il target vuoto e riesegue l’intera suite di ripristino sulla patch corretta. Distingue dispatcher e cron            |

T07. Il controllo locale ha verificato l’impronta del corpus, 30 testi e 20 audio sintetici per 109 secondi, e la cifratura del kit su dati sintetici. Il profilo Alchemy `default` resta senza configurazione, la sessione Buddy è assente e non è stata osservata l’abilitazione del provider ospitato. T21 resta da accettare su telefono e T22 è a 0/10. Le milestone ora riportano GitHub e Linear dopo la demo. [T07](https://trello.com/c/mYfU8cax) · [Milestone](https://trello.com/c/z7jSr2tM)

## Candidato locale riproducibile · 3 dicembre 2026

La patch locale di 42 file si applica al commit `3a382e5bdf4cb89cc15e30123b03046fc0447e35`. È in `.alchemy/release-verification/buddy-pilot-3a382e5-local.patch`, insieme al manifest `pilot-git-3a382e5-proof.json` con SHA-256 e comandi di verifica. I controlli Git in avanti sulla base e all’indietro sul clone sono riusciti. Il clone locale usa `core.autocrlf=false`, Node `v24.18.1`, pnpm `11.21.0` e il lockfile della base. README, registro e due modifiche Svelte preesistenti restano nel working tree principale.

La prima copia da archivio ha superato installazione offline e test, ma il formatter ha rilevato terminazioni CRLF nella base. Il clone separato esegue il controllo nativo di 131 file. Sol ha inoltre riprodotto il falso positivo con `/mese` senza risposta. Il test richiede una nuova risposta a ogni comando e una fonte presente nel mese ma fuori dalla settimana. Nel clone con risposta mensile soppressa, fallisce per la nuova risposta mancante. [Evidenza T21](https://trello.com/c/NN4A1oSp)

| Incarico                    | Voto | Prova o lacuna che lo spiega                                                                                     |
| --------------------------- | ---- | ---------------------------------------------------------------------------------------------------------------- |
| Luna, primo candidato       | 7    | Installazione offline e 355 test riusciti. Il controllo completo falliva sulle terminazioni del checkout Windows |
| Luna, verifica del manifest | 9    | Confronta 42 hash e le esclusioni con la base. Individua dati mancanti per la ripetizione                        |
| Luna, recupero del clone    | 9    | Ripete il percorso sul clone isolato con lockfile della base e controllo di formato attivo                       |
| Sol, review del candidato   | 10   | Verifica l’isolamento e riproduce il falso positivo del report mensile                                           |
| Luna, prova dei due periodi | 9    | Aggiunge fonte fuori settimana, controllo della risposta nuova e mantiene la prova da diario a STATUS            |

Gli accessi attesi restano assenti. Il profilo Alchemy `default` è vuoto e la sessione Buddy con consenso al modello è assente. T21 attende il telefono e i servizi ospitati. T22 ha zero giorni attivi. [T03](https://trello.com/c/CAFnKqBX) · [T07](https://trello.com/c/mYfU8cax) · [Roadmap](https://trello.com/c/XoGtpwma)

## Passaggio di consegne del 1 dicembre 2026 · storico

**Punto di partenza.** Aprire il worktree condiviso `explore/ui-visual-languages`, con `HEAD` a `fa0b6bf`. Al momento della review, 12 file tracciati sono modificati e 129 sono fuori da Git, di cui 20 sotto `site/`. Valutare la landing preesistente separatamente. Nel worktree `pnpm check`, `pnpm test` e `git diff --check` sono riusciti, con 258 test Vitest e 57 Node. Trello distingue 5 schede MVP completate, 11 in corso e 2 in backlog. L’obiettivo di sviluppo è bloccato sugli accessi e sui riscontri esterni. [Roadmap](https://trello.com/c/XoGtpwma)

1. **Salvare una base riproducibile.** Inventariare con `git status --short --branch` e `git ls-files --others --exclude-standard`. Separare gli incrementi del backend dalla landing. Quando il perimetro delle modifiche è verificato, salvare una base locale in commit piccoli con migrazioni, codice e test pertinenti. Da un checkout di quella revisione verificare `pnpm install --frozen-lockfile`, `pnpm check` e `pnpm test`. Conservare privatamente i WAV T07 e il rapporto Whisper.cpp con le rispettive impronte. Se i WAV cambiano, ripetere anche la misura locale sul corpus rigenerato. [Corpus e misure T07](docs/pilot-validation.md#t07--confronto-sul-corpus-italiano)
2. **Riprendere T03.** Il proprietario collega il profilo `default` oppure autorizza l’avvio del collegamento. A collegamento riuscito, eseguire il piano in sola lettura di `buddy-pilot` già autorizzato e registrarne l’esito. Rileggere risorse, code, migrazioni, binding, segreti e budget prima della decisione sul deploy. [Comando del piano](README.md#anteprima-del-pilota-cloudflare) · [Scheda T03](https://trello.com/c/CAFnKqBX)
3. **Portare in parallelo i percorsi autorizzati.** Un incarico segue T07 e confronta Workers AI e Whisper.cpp sugli stessi 20 WAV, poi verifica ChatGPT con consenso e misura qualità e costo attribuibile. Un altro segue il pilota ospitato dopo le autorizzazioni per deploy e prove, con T04/T08, applicazioni reali per T11–T14 e provider di riepilogo per T15/T19. In staging isolato verificare T20 con tempi di ripristino, perdita dati osservata e impostazioni dei segreti. [Collaudo del pilota](docs/pilot-validation.md#t21--accettazione-end-to-end) · [Ripristino](docs/pilot-recovery.md)
4. **Chiudere con evidenze osservate.** Per T21 registrare esito e riferimento privato delle prove da telefono e dei guasti nello stage autorizzato, compresa la continuità fra versioni sullo stesso D1 e sulle stesse code. Avviare T22 solo dopo l’accettazione T21. Il registro parte da 0/10 giorni e termina con la decisione motivata dell’operatore. [T21](https://trello.com/c/NN4A1oSp) · [T22](https://trello.com/c/fJDqQRSR)

**Metodo da migliorare.** Tenere al massimo due o tre incarichi indipendenti in parallelo. Ogni incarico parte con proprietario, criterio di uscita e prova da produrre. Un revisore con contesto completo valuta il lavoro integrato prima del cambio di stato su Trello. Un calo confermato giustifica il subentro con artefatti, ultimo test ed esito atteso già pronti. Il registro conta 241 incarichi, mediana 9/10 e 59 cali. Questi numeri descrivono i checkpoint dei worker. Per la consegna conta la prova che chiude il criterio della scheda.

## Ordine di lavoro del 1 dicembre 2026 · storico

| Priorità              | Item                             | Evidenza di uscita                                                                             |
| --------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------- |
| 1                     | T05 + T10, annotazioni e `/oggi` | Replay di 100 eventi, note per giorno locale, prova di accesso e conservazione dopo il riavvio |
| 1, in parallelo       | T07 + primo incremento T08       | Percorso AI testuale verificato, prova reale Telegram → Whisper → diario                       |
| 2                     | T03 + T04 + T08 asincrono        | Worker privato e webhook, riconsegna e recupero dei vocali, misurazione del consumo            |
| 3                     | T15 → T19                        | Finalizzazione per fuso, revisione tardiva e report settimanali e mensili ricostruibili        |
| 4                     | T20 → T21 → T22                  | Ripristino e budget verificati, prova da telefono, dieci giorni attivi di pilota               |
| In parallelo dopo T05 | T06 e T09                        | Reminder e goal in Telegram, secondo i criteri attuali delle schede                            |
| Dopo T04 e T05        | T11 → T12 e T13 → T14            | Riesaminare il perimetro del pilota e verificare discovery, autorizzazioni e import            |
| Storico o dopo MVP    | T02, T16–T18 e F01–F03           | Trello conserva lo storico Obsidian e indica F01–F03 come successivi al MVP                    |

## Regia e valutazione

Worker 6 Luna con incarico isolato, perimetri di scrittura espliciti e passaggio di consegne. Il revisore ha accesso al contesto e restituisce prove, difetti e decisioni richieste. La regia mantiene questo registro e aggiorna la roadmap.

Valutazione per checkpoint su 10 punti. Correttezza 0–4, evidenza 0–3, rispetto dell’incarico 0–2 e passaggio di consegne 0–1. I cambi di punteggio richiedono evidenza su checkpoint comparabili. In caso di calo confermato, la regia conserva il lavoro, ritira il perimetro di scrittura e lo assegna a un nuovo worker con le prove e i passi rimanenti.

## Primo incremento

- `d1_capture`: `src/diary/capture.ts` e migrazione D1. Proprietario autenticato e ora di invio, deduplica e conferma durevole, lettura autorizzata per giorno.
- `telegram_command`: `src/worker.ts`, `alchemy.run.ts`, `.env.schema`. `/oggi` nativo, accesso privato, fuso e paginazione.
- `replay_cases`: `test/prototype.test.ts`. Migrazioni in sequenza, replay T05 e flusso T10.
- `test_baseline`: riproduzione del problema di accesso alle dipendenze su più pacchetti.
- `d1_recovery`, `telegram_recovery` e `replay_recovery`: consegne riviste dopo il calo di evidenza al passaggio dai controlli statici al runtime.
- `review_t05_t10`: revisione con fonti SDK e riscontro sui test integrati. La regia ha corretto la risposta per mittenti estranei e aggiunto la verifica della trascrizione nella daily note.

Diff preesistente sul branch `explore/ui-visual-languages` dai lavori di landing e trascrizione. Le verifiche usano quel backend come base e conservano le modifiche esistenti.

## Verifica degli accessi · 1 dicembre 2026

- Prima verifica senza avanzamento dei criteri aperti dopo la valutazione semantica T07. La configurazione locale contiene un profilo Alchemy e nessun collegamento Cloudflare. La sessione locale ChatGPT risulta assente. L’autorizzazione utente confermata copre l’anteprima Cloudflare in sola lettura. Il collegamento del profilo e il consumo dei provider richiedono riscontri separati. [T03](https://trello.com/c/CAFnKqBX) · [T07](https://trello.com/c/mYfU8cax)
- T21 attende il collaudo ospitato e da telefono. T22 rimane a 0/10 giorni. Le verifiche locali disponibili sono già nel registro e nella roadmap. [T21](https://trello.com/c/NN4A1oSp) · [T22](https://trello.com/c/fJDqQRSR)
- Seconda verifica consecutiva. Il collegamento Cloudflare e la sessione locale ChatGPT risultano ancora assenti. L’ultima autorizzazione confermata copre l’anteprima in sola lettura. Su Trello il collaudo e la raccolta reale sono ancora da avviare.
- Terza verifica consecutiva. Il profilo Alchemy resta senza collegamento Cloudflare, la sessione locale ChatGPT è assente e T21 non è avviato. Gli esiti ancora aperti dipendono da accessi, autorizzazioni e prove effettive sul pilota.

## Ventiquattresimo incremento · 1 dicembre 2026

- T07. La regia ha ricontrollato l’impronta del corpus, le 20 impronte dei WAV e i 35 errori su 235 parole nel rapporto Whisper.cpp `base-q5_1`. La revisione semantica usa categorie e casi fissati, con tre esiti distinti. Nomi 6 chiari, 2 ambigui, 3 persi su 11. Date e orari 11, 2, 1 su 14. Negazioni e correzioni 13, 1, 0 su 14. Incertezze 5, 0, 0 su 5. [Runbook](docs/pilot-validation.md#valutazione-semantica-dei-vocali)
- T07. La regia ha incluso A11 con il riferimento «oggi», considerato chiara in A20 la correzione di venerdì in sabato mattina e classificato come perso il giorno della settimana in A04. Nei casi A02 e A14 il riferimento temporale resta ricostruibile. La valutazione riguarda il rapporto della trascrizione locale. Restano misura Workers AI, annotazioni con consenso ChatGPT e costo attribuibile. [Scheda T07](https://trello.com/c/mYfU8cax) · [Roadmap](https://trello.com/c/XoGtpwma)

## Ventitreesimo incremento · 1 dicembre 2026

- Quadro di avanzamento. Confrontate 30 schede Trello. Il perimetro MVP attuale contiene 5 schede Completato, 11 In corso e 2 in Backlog MVP. La direzione pubblicata conserva T02 e T16–T18 come storico Obsidian. F01–F03 sono Dopo MVP. La vista del pilota permette di selezionare la singola scheda, leggere il prossimo riscontro e consultare le valutazioni per incremento. [Roadmap](https://trello.com/c/XoGtpwma)
- Valutazioni. Il grafico usa l’ultimo punteggio per incarico. Il registro conserva entrambi i checkpoint iniziali di `d1_capture`. I cali includono le frecce nelle tabelle e il passaggio da 8 a 5 registrato in due righe per lo stesso incarico. Il controllo ha confrontato il totale del grafico con gli incarichi registrati e verificato le interazioni della vista.
- Restano il collegamento del profilo Cloudflare per l’anteprima autorizzata, il consenso ChatGPT per i confronti e le prove ospitate e da telefono. T22 rimane a 0/10 giorni effettivi. Le ultime verifiche di codice registrate restano 315 test locali. [Runbook](docs/pilot-validation.md)

## Ventiduesimo incremento · 1 dicembre 2026

- T22. Il calcolo usa la finestra inclusiva dichiarata per distinguere assenze registrate da date mancanti, anche prima e dopo le righe presenti. `null` significa che la verifica dei completamenti critici manca. Un incidente osservato fallisce il criterio anche in un periodo incompleto. La soglia del 95% usa il confronto esatto dei conteggi. [Runbook](docs/pilot-validation.md#t22--osservazione-duso-di-dieci-giorni-attivi)
- T22. `--decision` richiede la data di accettazione T21, il riferimento privato e una scelta motivata dell’operatore. Accetta `continue` con evidenze complete e soglie raggiunte. Può registrare `correct` o `stop` con esito negativo o incompleto. La CLI pubblica soltanto scelta e aggregati. Le prove sintetiche verificano finestre incomplete, assenze esplicite, scelta positiva e interruzione.
- T22 rimane a 0/10 giorni reali. L’accettazione T21 e la raccolta osservata restano dipendenze aperte. [Scheda T22](https://trello.com/c/fJDqQRSR) · [Roadmap](https://trello.com/c/XoGtpwma)
- `pnpm check`, `pnpm test` e `git diff --check` riusciti. Vitest ha verificato 258 test in 38 file e Node ha verificato 57 test.

## Ventunesimo incremento · 1 dicembre 2026

- T20. Il Worker restituisce un `503` generico con `Cache-Control: no-store` per le eccezioni impreviste delle integrazioni. Cron e coda propagano un errore fisso dell’operazione senza includere la causa originaria. Le prove verificano errori di lookup e di attività pianificata e confermano che la coda non riconosce un messaggio se il setup fallisce.
- T20. I comandi per Telegram e D1 normalizzano le eccezioni di trasporto e le risposte illeggibili in diagnostiche fisse. Telegram conserva lo stato HTTP e stampa solo i tipi ammessi per nome, configurazione e coda. La CLI D1 è stata provata anche dall’entrypoint con trasporto simulato. [Runbook](docs/pilot-recovery.md#5-rporto-budget-e-decisione)
- T20. Workerd con D1 locale ha riprodotto un errore contenente un marcatore sintetico nella query per il proprietario. Il callback ha restituito `503` con `no-store`. Il marcatore non era nel corpo o nell’output del processo. La configurazione Alchemy locale verifica la rimozione delle query e l’assenza di log automatici e tracce in entrambi gli stage. Resta la verifica delle impostazioni e dei binding dei segreti sul Worker distribuito. [T20](https://trello.com/c/ciTzey4p) · [Roadmap](https://trello.com/c/XoGtpwma)
- `pnpm check`, `pnpm test` e `git diff --check` riusciti. Vitest ha verificato 258 test in 38 file e Node ha verificato 51 test.

## Ventesimo incremento · 1 dicembre 2026

- T15 e T20. Il servizio di riepilogo può restituire fino a 16 KiB di JSON UTF-8. Il client verifica i byte letti anche quando la lunghezza dichiarata è assente o inferiore a quella effettiva. Accetta il BOM UTF-8 già supportato e mantiene un’unica scadenza di 15 secondi, dalla richiesta alla fine del corpo. La cancellazione di un flusso non trattiene il cron. [Runbook](docs/pilot-validation.md#t15-e-t19--riepiloghi-ospitati) · [Lettura e cancellazione tra Worker](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/http/#read-or-forward-the-response-body)
- T15 e T20. Una risposta oltre soglia o malformata rimanda la versione interessata. Timeout, disconnessione, `429` e `5xx` mantengono la pausa condivisa. La prova in due Workerd usa un riepilogo formalmente valido con 20 KiB di campi aggiuntivi. La versione precedente lo finalizzava. La prova con il limite registra il tentativo in D1 per la prima giornata e al tick seguente chiude l’altra, consultabile in `/giorno`, `/settimana` e `/mese`.
- Restano le misure e la prova sul servizio di riepilogo ospitato. [T15](https://trello.com/c/ww06bMXJ) · [T20](https://trello.com/c/ciTzey4p) · [Roadmap](https://trello.com/c/XoGtpwma)
- `pnpm check`, `pnpm test` e `git diff --check` riusciti. Vitest ha verificato 245 test in 37 file e Node ha verificato 49 test.

## Diciannovesimo incremento · 1 dicembre 2026

- T07. `--benchmark-audio-entries` verifica due rapporti STT completi e distinti contro il corpus sintetico e i 20 WAV correnti. Per ciascun vocale usa la stessa istruzione di diario e un unico modello per entrambe le trascrizioni, alternando la fonte inviata per prima. Il rapporto conserva l’origine e l’impronta di ogni caso. Le trascrizioni vuote risultano `empty-source` e gli errori mantengono gli esiti parziali senza riportare il testo del provider.
- T07. La prova locale ha eseguito 40 casi, 20 per fonte, con il rapporto reale Whisper.cpp, una copia di controllo dalle frasi del corpus e inferenza simulata per le annotazioni. Il comando Windows ha validato i rapporti e si è fermato alla conferma quando è stato annullato. Il percorso fonte vuota e quello errore sono coperti, anche quando la fonte vuota segue una richiesta fallita. [Runbook](docs/pilot-validation.md#t07--confronto-sul-corpus-italiano)
- Restano le misure effettive su Workers AI e sul piano ChatGPT, la valutazione semantica delle annotazioni e il costo attribuibile. [Scheda T07](https://trello.com/c/mYfU8cax) · [Roadmap](https://trello.com/c/XoGtpwma)
- `pnpm check`, `pnpm test` e `git diff --check` riusciti. Vitest ha verificato 241 test in 37 file e Node ha verificato 49 test.

## Diciottesimo incremento · 1 dicembre 2026

- T07. Whisper.cpp v1.8.4 su CPU Windows x64, modello multilingue `base-q5_1`, ha elaborato 20 WAV sintetici italiani. Nella verifica finale 20 impronte su 20 coincidevano con i file di origine. Il ricalcolo ha contato 35 errori su 235 parole di riferimento, pari al 14,9%, e una latenza mediana di 945 ms compreso l’avvio del processo. Costo API locale assente e costo di calcolo non misurato. [Release usata](https://github.com/ggml-org/whisper.cpp/releases/tag/v1.8.4) · [Modello](https://huggingface.co/ggerganov/whisper.cpp/blob/main/ggml-base-q5_1.bin)
- T07. Il confronto verifica l’impronta del corpus e dei 20 WAV anche sui casi falliti e saltati. Latenza ed errori usano gli stessi casi riusciti nelle due prove. Il comando produce solo aggregati e segnala le prove incomplete con codice di uscita 1. Gli errori di lettura non mostrano brani delle trascrizioni e una nuova etichetta non rende diverse due copie dello stesso modello.
- Restano la misurazione Workers AI sugli stessi WAV, la valutazione semantica delle trascrizioni e delle annotazioni generate da entrambe, il costo totale attribuibile, il confronto dei 30 casi di testo e la verifica OpenAI per il Worker ospitato. [Runbook](docs/pilot-validation.md#t07--confronto-sul-corpus-italiano) · [Scheda T07](https://trello.com/c/mYfU8cax) · [Roadmap](https://trello.com/c/XoGtpwma)
- `pnpm check`, `pnpm test` e `git diff --check` riusciti. Vitest ha verificato 241 test in 37 file e Node ha verificato 45 test.

## Diciassettesimo incremento · 1 dicembre 2026

- T20. Il ripristino dei promemoria supporta oltre 500 ricevute e tentativi con un limite di 1.900.000 byte UTF-8 per proprietario. SQLite misura le rappresentazioni prima di costruire gli elenchi e la CLI rifiuta un export oltre soglia prima di aprire il file. Il confronto delle ricevute è lineare. La lettura avviene in una sola istruzione per proprietario e la riconciliazione in un batch atomico. [Runbook](docs/pilot-recovery.md) · [Limiti D1](https://developers.cloudflare.com/d1/platform/limits/)
- T20. Miniflare ha applicato uno storico di 520 ricevute e 520 tentativi partendo da 510 di ciascuno, ha mantenuto l’ordine originale e ha rifiutato il successivo tentativo di riapplicare lo storico precedente. Ripetendo lo storico completo lo staging risulta già allineato. Il test copre anche una ricevuta UTF-8 di 1.100.001 byte e l’export oltre soglia dopo la seconda.
- T20. La revisione ha riprodotto il raddoppio dei dati nelle righe intermedie di SQLite e l’inversione dei record con scansione non ordinata. La query conserva nelle proprie righe intermedie solo il JSON e l’identificativo d’ordine. Le aggregazioni ordinano l’input. Una prova SQLite con limite da 2.000.000 byte e scansione invertita ha confermato entrambe le correzioni. `EXPLAIN` mostra gli indici esistenti per proprietario su impostazioni, ricevute e tentativi.
- `pnpm check`, `pnpm test` e `git diff --check` riusciti. Vitest ha verificato 241 test in 37 file e Node ha verificato 40 test. Restano ripristino ospitato e misure effettive RPO/RTO. [Scheda T20](https://trello.com/c/ciTzey4p) · [Roadmap](https://trello.com/c/XoGtpwma)

## Sedicesimo incremento · 1 dicembre 2026

- T15 e T19. `BUDDY_DAILY_SUMMARIZER_WORKER` collega a `buddy-pilot` un Worker di riepilogo esistente nello stesso account. Alchemy usa `Worker.lookup` e passa un service binding al Worker del diario. Il campo è facoltativo e i nomi malformati fermano la configurazione prima delle risorse. Lo stage di guasto usa il provider simulato previsto e lo sviluppo locale ignora il campo.
- T15 e T19. In due Workerd, il cron ha trasmesso giorno, versione e fonti al Worker sintetico tramite `POST /daily`. D1 ha salvato la revisione e `/giorno`, `/settimana` e `/mese` l’hanno letta. La revisione indipendente ha ripetuto la prova. Restano autorizzazione del provider ospitato, verifica delle route del Worker scelto, piano Cloudflare e prova sullo stage. [Runbook](docs/pilot-validation.md#t15-e-t19--riepiloghi-ospitati)
- `pnpm check`, `pnpm test` e `git diff --check` riusciti. Vitest ha verificato 239 test in 37 file e Node ha verificato 39 test. [Roadmap Trello](https://trello.com/c/XoGtpwma) · [Scheda T15](https://trello.com/c/ww06bMXJ) · [Scheda T19](https://trello.com/c/4pdHOQjR)

## Quindicesimo incremento · 1 dicembre 2026

- T08. Il ramo Telegram tratta come terminale il solo errore esplicito `invalid file_id` di `getFile`. La risposta ambigua che cita una possibile indisponibilità temporanea conserva i ritentativi. Il ramo terminale salva in D1 una ricevuta senza riferimento al file e chiede al proprietario di reinviare il vocale o scrivere la nota. [Telegram getFile](https://core.telegram.org/bots/api#getfile)
- T08. La revisione usa le query reali su SQLite per provare cambio di proprietario, sostituzione del lease, salvataggio concorrente e risposta Telegram di esito incerto. La ricevuta terminale impedisce il secondo invio. Se il primo invio ha esito incerto, l’avviso può mancare.
- T08. La prova finale con il consumer Workerd vede un solo avviso con istruzioni di reinvio, una ricevuta terminale senza file, nessuna trascrizione o voce per l’identificativo rifiutato, e la conferma persistita di un nuovo vocale valido. `pnpm check`, `pnpm test` e `git diff --check` riusciti. Vitest ha verificato 231 test in 37 file e Node ha verificato 39 test.
- Roadmap. Trello indica 5 schede di sviluppo completate, 11 In corso e due di collaudo nel backlog. Il percorso Obsidian storico comprende T02 e T16–T18. F01–F03 sono Dopo MVP. Restano il collegamento Cloudflare, il piano, le prove ospitate e le dieci giornate attive. [Roadmap](https://trello.com/c/XoGtpwma)

## Quattordicesimo incremento · 1 dicembre 2026

- T21-06. Un webhook Telegram simulato accoda un vocale e Workerd salva il riferimento dopo la risposta `3036`. Una seconda istanza Workerd apre lo stesso D1 su disco e ritrova il riferimento, la scadenza della quota e l’associazione Telegram. Il cron non tenta la trascrizione prima della scadenza anche quando il provider di prova è già disponibile.
- T21-06. Anticipando le sole scadenze nella fixture, il cron salva una sola voce con ID, ora e giorno originali, conferma una sola volta e svuota il riferimento temporaneo. La prova verifica i campi audio vuoti e ripete il tick. La revisione ha verificato che il chiamante Miniflare attende il completamento del cron. [Runbook](docs/pilot-validation.md#t21--accettazione-end-to-end)
- `pnpm check`, `pnpm test` e `git diff --check` riusciti. Vitest ha verificato 222 test in 37 file e Node ha verificato 39 test. La prova mirata e il controllo dei tipi dei test sono riusciti anche dopo l’aggiunta della verifica sulla persistenza della quota.
- T03, T04, T08 e T21. Restano il collegamento del profilo Cloudflare, il piano autenticato, il percorso da telefono e la verifica su Cloudflare della continuità tra due versioni con gli stessi identificativi D1 e Queues. T15 e T19 attendono il provider ospitato. T22 è a zero giorni attivi. [Roadmap](https://trello.com/c/XoGtpwma)

## Tredicesimo incremento · 1 dicembre 2026

- T20. `export-reminders` e `apply-reminders` portano nello staging orari, stato, ricevute dei comandi e tentativi di consegna successivi al backup. Il file è legato a proprietario, account e sorgente. Un’esportazione oltre 500 ricevute dei comandi o 500 tentativi per proprietario si ferma prima di scrivere il file. [Runbook](docs/pilot-recovery.md)
- T20. Il batch verifica di nuovo lo stato di destinazione prima di scrivere. La prova Miniflare forza due applicazioni sovrapposte dallo stesso stato iniziale e verifica che solo una possa scrivere la ricevuta per la stessa versione. I tentativi mantengono l’ordine della sorgente, usato da `/promemoria rimanda` quando gli orari coincidono.
- T20. Da uno snapshot precedente alle modifiche, la prova verifica la rimozione di un orario, la riconsegna del vecchio comando, un invio con esito incerto e una scadenza attiva che continua a essere consegnata. Il comando ammette la ripetizione del file già applicato e rifiuta uno staging più recente o divergente.
- T03. L’utente ha autorizzato l’anteprima Cloudflare in sola lettura. `alchemy plan` per `buddy-pilot` si è fermato perché `default`, l’unico profilo Alchemy locale, è privo del collegamento Cloudflare. Il collegamento è una decisione separata. Il piano non ha applicato risorse. [Scheda T03](https://trello.com/c/CAFnKqBX)
- `pnpm check`, `pnpm test` e `git diff --check` riusciti. Vitest ha verificato 221 test in 37 file e Node ha verificato 39 test. La revisione indipendente ha ripetuto i casi di concorrenza, ordine, transizione dell’esito e compatibilità storica. [Roadmap aggiornata](https://trello.com/c/XoGtpwma) · [Scheda T20](https://trello.com/c/ciTzey4p)

## Dodicesimo incremento · 1 dicembre 2026

- T20. Il comando `detach-integrations` usa il database di staging indicato e rifiuta l’UUID dichiarato come sorgente. In un batch D1 invalida i grant GitHub e Linear del proprietario, azzera le credenziali cifrate e il lease di refresh e rimuove link, passaggi al browser e sessioni OAuth. Per ricollegare un account serve un nuovo consenso. [Runbook](docs/pilot-recovery.md)
- T20. Una copia SQLite precedente allo scollegamento contiene ancora i grant iniziali. Dopo l’invalidazione la prova verifica revisioni e generazioni aggiornate, credenziali e lease rimossi, risposta tardiva rifiutata, ripetizione senza nuove modifiche e isolamento dell’altro proprietario. Restano leggibili diari e ricevute. La cancellazione del goal successiva al backup continua a essere riconciliata.
- T20. La prova distingue una consegna già registrata e un rinvio scaduto privo di claim. Il cron non recapita nessuno dei due. Il runbook richiede il confronto con le impostazioni più recenti prima di riattivare il cron. La riconciliazione delle modifiche ai promemoria successive al backup resta manuale.
- `pnpm check`, `pnpm test` e `git diff --check` riusciti. Vitest ha verificato 219 test in 37 file e Node ha verificato 33 test. Le prove del comando usano il trasporto HTTP simulato. La revisione ha verificato anche il rifiuto di un esito D1 con `success` di tipo stringa.
- Roadmap. T20 resta In corso. Per chiuderla servono prova sul D1 di staging autorizzato, misure RPO/RTO e controllo dei segreti. Seguono collaudo da telefono T21 e dieci giorni attivi T22. [Roadmap aggiornata](https://trello.com/c/XoGtpwma) · [Scheda T20](https://trello.com/c/ciTzey4p)

## Undicesimo incremento · 1 dicembre 2026

- T14. Il cursore GitHub conserva la pagina dell’installazione. Ogni esecuzione legge una pagina e riverifica l’ID selezionato prima di chiamare le pagine di issue o eventi. Una prova simulata raggiunge il repository a pagina 21 e completa la finestra. Una prova su D1 riprende la scansione ricostruendo lo store, deduplica un evento consegnato su due pagine e verifica che la rimozione impedisca altre letture. [Paginazione GitHub](https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api)
- T14. Le nuove pagine contengono fino a 32 issue. I cursori esistenti ripartono dalla stessa finestra dopo la verifica di appartenenza. In una prova con nomi lunghi e numeri al massimo intero sicuro, il cursore con due continuazioni occupa 1.680 dei 2.000 caratteri ammessi dallo store. Un cursore fuori limite conserva la posizione precedente e registra copertura parziale. `/evidenze` ordina le risorse indipendentemente dalle priorità del cron.
- T11–T14. Il [runbook](docs/pilot-validation.md) ora descrive le prove di collegamento, selezione, revoca ed evidenza con account autorizzati. La prova locale esistente mostra il nome dell’account nel callback e nel catalogo Telegram. Restano registrazione delle app, dispositivi reali e verifica remota delle API e dei permessi.
- `pnpm check`, `pnpm test` e `git diff --check` riusciti. Vitest ha verificato 219 test in 37 file. Node ha verificato 28 test. [Roadmap aggiornata](https://trello.com/c/XoGtpwma) · [Scheda T14](https://trello.com/c/ZMBzbG6v)

## Decimo incremento · 1 dicembre 2026

- T20. La migrazione `0018` consente un solo tentativo concorrente per il servizio di riepilogo dello stage. `429`, `5xx` ed errori di collegamento registrano una pausa condivisa di cinque minuti. Una risposta inutilizzabile o un errore della singola richiesta conserva il rinvio per versione di T15. Il salvataggio delle annotazioni è indipendente dalla pausa.
- T20. Il tentativo ha una scadenza recuperabile se l’esito di una scrittura D1 è incerto. Solo il token corrente può registrare la pausa o liberare il tentativo. Il Worker usa 15 secondi per la chiamata e la lettura del corpo e controlla che resti tempo sufficiente dopo la conferma del claim. Sul codice finale, un binding Workerd locale ha interrotto la lettura dopo 15.142 ms e ha registrato la pausa. La prima configurazione della prova è rimasta in attesa ed è stata chiusa. La prova conclusiva usa `dispatchFetch` e il ritardo nativo `scheduler.wait`.
- `pnpm check`, `pnpm test` e `git diff --check` riusciti. Vitest ha verificato 210 test in 36 file. Node ha verificato 28 test. Il cron prova `429` e `503` su due giornate, acquisizione durante la pausa, ripresa alla scadenza e sovrapposizione di due esecuzioni. SQLite ha confrontato 38.880 transizioni del controllo condiviso in sequenze di cinque eventi. [Roadmap aggiornata](https://trello.com/c/XoGtpwma)
- T03, T20 e T21. Restano autorizzazione Cloudflare, prove ospitate e misure dei consumi e del ripristino. La pausa controlla l’avvio di nuovi tentativi. Il collaudo con il provider reale deve verificare la cancellazione delle richieste già ricevute e i consumi.

## Nono incremento · 1 dicembre 2026

- T15. La migrazione `0017` aggiunge una versione e una scadenza per il nuovo tentativo. Dopo un errore del provider o un risultato inutilizzabile, D1 registra il rinvio di cinque minuti e libera la lease nella stessa operazione. Una correzione è eleggibile subito, anche durante il passaggio da una precedente revisione del Worker. Se l’esito della scrittura è incerto, la scadenza della lease consente il recupero.
- T19 e T21. Miniflare verifica che il cron chiuda una seconda giornata durante il rinvio della prima. Il report mensile compare soltanto quando entrambe sono finalizzate e contiene entrambe le sintesi. La prova di ripresa T21 ora contempla il nuovo intervallo.
- `pnpm check`, `pnpm test` e `git diff --check` riusciti. Vitest ha verificato 192 test in 34 file. Node ha verificato 28 test. Un controllo SQLite ha confrontato 163.840 transizioni in sequenze di cinque eventi, compresa la scrittura da una versione precedente, e ha confermato l’indice `daily_note_days_pending`. La rimozione in memoria del controllo di versione riproduce il rinvio errato. [Roadmap aggiornata](https://trello.com/c/XoGtpwma)
- T15, T19 e T21 restano da verificare sul Worker ospitato. Il rinvio è per versione della nota. Durante un guasto generale, con più giornate pendenti, il cron può ancora tentare una generazione a ogni tick.

## Ottavo incremento · 1 dicembre 2026

- `pnpm check`, `pnpm test` e `git diff --check` riusciti. Vitest ha verificato 187 test in 34 file. Node ha verificato 28 test. Il comando audio reale ha completato 20 casi su 20 con i WAV locali, il percorso Whisper e risposte simulate, senza accedere a Cloudflare. [Roadmap aggiornata](https://trello.com/c/XoGtpwma)
- T07. `scripts/pilot-corpus.mjs --plan` convalida i 30 casi di testo e i 20 WAV sintetici effettivi. I WAV durano complessivamente 109 secondi arrotondati. Le misure registrano identità del modello, impronte, latenza ed esiti. Una risposta audio vuota conta come cancellazione di tutte le parole di quel caso. Un errore di richiesta ferma il resto e il report conserva ciò che è stato misurato.
- T07. Il DevKit locale espone il benchmark sul modello scelto dopo conferma esplicita e consenso salvato. `--check` ha verificato il pin e il roundtrip DPAPI con un dato sintetico. Le misure reali dei modelli, il confronto con un secondo STT e il consenso da account restano da raccogliere. OpenAI indirizza le app ospitate da remoto al modulo di interesse. [Requisiti OpenAI](https://developers.openai.com/siwc/token-sharing-open-source) · [Runbook](docs/pilot-validation.md#t07--confronto-sul-corpus-italiano)
- T15 e T19. Il cron sceglie un solo giorno chiuso, il più vecchio eleggibile. Un errore persistente lo lascia subito eleggibile e può occupare tutti i tick. La prossima correzione locale deve permettere il passaggio ad altre giornate durante il rinvio della versione in errore. Verificare anche la ripresa della versione corretta.

## Settimo incremento · 1 dicembre 2026

- `pnpm check`, `pnpm test` e `git diff --check` riusciti. Vitest ha verificato 187 test in 34 file. Node ha verificato 14 test. Le prove locali esercitano il servizio privato in Miniflare, la separazione fra stage nel piano simulato, il comando webhook con richieste simulate e tre tick del cron con esiti `503`, `200` e nessuna nuova generazione. [Roadmap aggiornata](https://trello.com/c/XoGtpwma) · [Scheda T21](https://trello.com/c/NN4A1oSp)
- T21. La definizione Alchemy ammette `buddy-pilot-faults` come stage isolato. Collega un bot dedicato e un servizio privato privo di origine pubblica. Il servizio simula indisponibilità `503`, quota `3036` e ripresa. Il pilota usa i propri binding Telegram e di trascrizione, indipendenti dalla configurazione di collaudo.
- T21. La versione di `Webhook` sullo stage di collaudo indica la modalità. Il [runbook](docs/pilot-validation.md#stage-isolato-per-t21-0407) guida riconsegna, ripresa dopo deploy e verifica del reset UTC conservando D1 e code tra versioni. Il comando webhook verifica la destinazione di collaudo e l’identità del bot prima della scrittura.
- T07, T15 e T19. Il collegamento testuale già usato dal Worker è `DAILY_SUMMARIZER`. Lo stage di guasto usa il provider simulato su quel collegamento. Il pilota privato attende ancora la configurazione del provider consentito e la prova ospitata del diritto di usare il piano ChatGPT.
- T03, T21 e T22. L’anteprima Cloudflare attende l’autorizzazione già chiesta. La prova da telefono, i guasti sullo stage e i dieci giorni attivi restano da eseguire.

## Sesto incremento · 1 dicembre 2026

- `pnpm check`, `pnpm test` e `git diff --check` riusciti. Vitest ha verificato 160 test in 30 file. Node ha verificato 14 test del ripristino e del calcolo pilota. La prova vocale copre il rollback D1 prima della conferma alla coda, il replay già salvato, un riferimento Telegram incoerente e la ripresa alle 00:01 UTC. La prova della coda errori esercita `3040`. [Roadmap aggiornata](https://trello.com/c/XoGtpwma)
- T08 e T20. Il codice Workers AI `3036` passa la lavorazione da Queue a D1 con un riferimento effimero e un limite fino alle 00:01 UTC successive. Confermare la consegna alla coda solo dopo il commit D1. I vocali nuovi in attesa evitano anche la richiesta media a Telegram. Il cron riprende una lavorazione per volta e `/vocali` mostra attesa e scadenza. La trascrizione ripresa conserva ID, orario e data locale di origine. D1 rimuove il payload quando termina o scade dopo 48 ore. `3040` segue i ritentativi e la coda errori per i lavori che appartengono ancora a Queue. [Workers AI](https://developers.cloudflare.com/workers-ai/platform/errors/) · [Reset della quota](https://developers.cloudflare.com/workers-ai/platform/pricing/)
- T08. Il Worker convalida i due ID Telegram rispetto al proprietario prima del download. D1 verifica proprietario e, per la ripresa, token e scadenza della lavorazione quando salva o reclama la conferma. La conferma dopo un replay usa la ricevuta già registrata. Per un vocale vuoto il Worker reclama una sola risposta di esito, senza aggiungere una voce al diario.
- T21 e T22. Il [runbook di validazione](docs/pilot-validation.md) prepara prove osservabili e il registro privato. `scripts/pilot-score.mjs` calcola aggregati da un registro fornito, conta almeno sette report utili su dieci attivi, espone date mancanti e criteri non ancora misurati. Le prove guasti disponibili girano in locale. Sono pendenti il collaudo da telefono e le dieci giornate reali dopo T21.
- T03. L’approvazione automatica ha respinto una nuova anteprima dello stage `buddy-pilot` perché avrebbe interrogato il profilo Cloudflare esterno usando le credenziali locali mentre il consenso risultava pendente. Il 1 dicembre è stata chiesta conferma esplicita per l’anteprima in sola lettura. Il codice e le prove locali sono proseguiti.

## Quinto incremento · 1 dicembre 2026

- `pnpm check` e `pnpm test` riusciti. Vitest ha verificato 139 test in 26 file. Node ha verificato i 4 test del comando di ripristino. `git diff --check` riuscito.
- T11. Il link Telegram firma l’avvio e genera il passaggio monouso. La Mini App mostra il codice di otto cifre e apre il browser. Il browser convalida il codice e imposta il cookie usato dal callback. Le prove locali esercitano scadenza, cinque tentativi, riscatto concorrente e callback. Restano gesto di apertura e cookie nel browser del telefono e di Telegram Web configurati.
- T14. Il cron importa una pagina per connettore dalle risorse scelte, con checkpoint a finestra fissa e stato parziale visibile in `/evidenze`. Gli ID degli eventi GitHub provengono dall’API issue events. Il webhook GitHub può anticipare la lettura. Linear salva le letture di stato come contesto e distingue gli attori espliciti dei webhook firmati. Un aggiornamento riletto dopo un’interruzione mantiene la propria identità. Il test Worker esercita firma, deduplica, attore collega, team escluso, polling cron e stato dopo scollegamento. La copertura GitHub è indicativa perché l’API pagina una lista mutabile.
- T20. Il test ripristina uno snapshot SQLite antecedente alla cancellazione e applica il registro più recente con controllo proprietario. Il comando `scripts/pilot-goal-recovery.mjs` esporta e applica il registro tramite l’API D1, con verifica su risposte simulate. Il test con provider di generazione a quota esaurita prova salvataggio, conferma e stato ancora aperto dopo 429. Restano misure su staging ospitato, custodia effettiva del registro e prova quota sulla voce. [Runbook](docs/pilot-recovery.md)
- Roadmap. T11, T14 e T20 restano In corso. Preparare le verifiche di entrambi i provider e la prova integrata da telefono una volta configurato il pilota. [Roadmap Trello](https://trello.com/c/XoGtpwma)

## Quarto incremento · 1 dicembre 2026

- `pnpm check` e `pnpm test` riusciti. La suite contiene 109 test in 21 file. La regia ha avviato la ricognizione delle fonti GitHub e Linear per preparare l’import T14.
- T11. Worker e webhook Telegram collegano `/integrazioni`, `/collega`, la Mini App, i callback distinti per provider e il catalogo con l’identità restituita dall’API. Firma Telegram, token monouso, browser e revisione della connessione sono controllati in D1. La prova locale trasferisce il cookie direttamente. Il passaggio da Telegram Web, che usa un iframe, deve stabilire il cookie nel browser di primo livello. Il telefono va provato con la Mini App configurata.
- T12 e T13. GitHub verifica le installazioni visibili all’identità autorizzata. Linear richiede `read`. Le selezioni si possono consultare, aggiungere e rimuovere dalla chat. Revisioni e ricevute D1 rifiutano risposte tardive e riconsegne. `/scollega` cancella i token locali e invalida le selezioni. Il ritiro sul provider avviene dalle impostazioni dell’account. Restano app reali, destinazioni autorizzate e prove con provider effettivi.
- T13. La rotazione Linear persiste il primo tentativo per revisione e usa una lease con token univoco. Le prove verificano retry con lo stesso token dopo risposta persa, scadenza, revoca e risposta tardiva. D1 è l’autorità per la coppia cifrata. La prova live richiede la registrazione OAuth.
- T20. Il [runbook](docs/pilot-recovery.md) usa un database D1 di staging vuoto e misura la perdita di dati rispetto al watermark verificato. Il ripristino sintetico usa tutte le migrazioni locali e controlla nota, cancellazione e promemoria. Lo stack disabilita log automatici e tracce e imposta la redazione delle query. Restano riconciliazione verificata delle cancellazioni dopo il backup, esaurimento quota nella coda vocale e misure D1 ospitate.
- Roadmap. T11, T12, T13 e T20 sono In corso. T14 può avanzare usando risorse selezionate e fixture. La prova reale richiede provider configurati. T21 richiede Worker e bot ospitati. T22 parte con la verifica da telefono e richiede dieci giorni attivi. [Roadmap Trello](https://trello.com/c/XoGtpwma)
- T14. La ricognizione ha separato eventi con attore verificabile e fotografie aggiornate degli oggetti. L’import attribuisce attività solo con un ID attore esplicito, conserva contesto altrui o incerto e avanza il cursore solo su pagine completate. Sono da implementare persistenza, deduplica, copertura e verifica con le risorse selezionate. [Eventi GitHub](https://docs.github.com/en/rest/issues/events) · [Webhook Linear](https://linear.app/developers/webhooks)
- La prova integrata ha rilevato che il runtime Cloudflare rifiuta `redirect: 'error'`. La regia ha impostato `redirect: 'manual'` e lasciato che gli adapter rifiutino le risposte non riuscite, senza seguire la destinazione. Il test di collegamento sul Worker è passato dopo la correzione.

## Terzo incremento · 1 dicembre 2026

- `pnpm check` riuscito. `pnpm test` riuscito con 76 test in 13 file. La regia ha spostato T06 e T09 in Completato con evidenza locale e ha aggiornato la [roadmap Trello](https://trello.com/c/XoGtpwma).
- T08. Il test di ingresso chiama il Worker e tiene in attesa la scrittura in coda, poi prova il rifiuto con `503` e la riconsegna. La prova passa dal pairing Telegram e dalla lettura del proprietario in D1. Resta il vocale Ogg/Opus reale da telefono con Workers AI.
- T06 e T09. `/promemoria` e `/obiettivi` sono collegati al bot. Le prove locali esercitano clock, cambio d’ora, pausa concorrente, rinvio sostitutivo, deduplicazione, goal qualitativi e numerici, evidenze, accesso e revisioni. L’invio programmato è esercitato tramite il Worker e un adapter Telegram simulato.
- T15 e T19. Il cron chiude la giornata precedente tramite il servizio privato `DAILY_SUMMARIZER` quando collegato. `/giorno` legge una nota chiusa. `/settimana` e `/mese` derivano report dai giorni finalizzati, conservano le revisioni e aggiornano i periodi chiusi quando cambia una nota. Il test con Miniflare e servizio simulato verifica che il giorno corrente resti aperto e che una correzione rigeneri il report di novembre. Il collegamento del provider ospitato è ancora aperto. La lettura in chat può recuperare un aggiornamento di report rimasto indietro.
- T11. Avvio monouso associato al proprietario e firma Telegram Mini App provati in locale. Restano catalogo, instradamento dal bot, autorizzazioni e provider reali. Su Trello T11, T15 e T19 sono passati in In corso.

## Verifiche precedenti

- Checkpoint 1 dicembre. `pnpm check` riuscito. `pnpm test` riuscito con 32 test in cinque suite. `node scripts/chatgpt-local-sign-in.mjs --check` ha verificato il DevKit fissato e DPAPI. Le schede T05 e T10 sono state anche contrassegnate come completate su Trello.
- T08. È verde anche il test di esaurimento dei tentativi, parcheggio di solo riferimento e redrive che genera una sola annotazione e conferma originale. In README è documentata la finestra prudente di 24 ore per Workers Free e la verifica in D1 prima di rimuovere un messaggio dalla coda degli errori. Restano le prove di ingresso con `Queue.send` trattenuta e rifiutata, il proprietario associato su D1 e il percorso reale.

- 1 dicembre. Roadmap aggiornata nella [scheda di direzione](https://trello.com/c/XoGtpwma). [T05](https://trello.com/c/O4bWqsyz) e [T10](https://trello.com/c/G2kwz3Im) sono in Completato con evidenza locale. T03, T04, T07 e T08 sono In corso.
- T05 e T10. `pnpm check` e `pnpm test` riusciti, 12 test superati. Il replay ha verificato 100 consegne Telegram, 80 ID e 80 conferme, incluso un errore D1 recuperato. In `/oggi` sono stati verificati testo e trascrizione simulata, proprietario, chat privata, giorno di Roma, pagine distinte e nota vuota. La prova SQL in memoria ha verificato conservazione dello storico e uso dell’indice.
- Ambiente. La lettura diretta di file Vitest e delle dichiarazioni di TypeScript e Cloudflare riproduce `EPERM` con l’accesso ordinario. La prova `pnpm test` con accesso concesso raggiunge Vitest 5.1.0 e Miniflare. Questa è la modalità di esecuzione da usare per la verifica integrata.
- T07. `scripts/chatgpt-smoke.mjs` è stato verificato con quattro stream simulati, completato, fallito, interrotto e malformato. Corpus con 30 testi e 20 WAV sintetici italiani verificati in `.alchemy/t07-audio/`. Il DevKit ufficiale OpenAI al commit `0a36fefeb913055c8c7a1a29b63d82b96b2e841a` è compilato in `C:/Users/MSI/AppData/Local/Temp/buddy-siwc-devkit-0a36fef`. La verifica delle dipendenze di esecuzione è passata dopo l’aggiornamento compatibile di `undici` nella sola copia temporanea. `scripts/chatgpt-local-sign-in.mjs --check` ha verificato il commit e un roundtrip DPAPI sintetico. La regia ha chiesto all’utente di poter aprire la schermata ufficiale di consenso, senza risposta al checkpoint. Restano inferenza reale, misure e conferma OpenAI per il Worker remoto.
- T03 e T04. Tipi del pilot stack e della coda verificati. Il comando webhook accetta `workers.dev` e protegge il webhook esistente, con controlli offline. L’anteprima effettiva con `node --env-file=.dev.vars --env-file=.dev.vars.phone ./node_modules/alchemy/bin/cli.js plan --stage buddy-pilot --no-input` è arrivata al calcolo del piano, poi ha segnalato che Cloudflare non è configurato nel profilo `default`. Servono il collegamento Cloudflare e la prova da telefono. Nessun deploy effettuato.
- T08. Native Queue + DLQ sono dichiarate nel solo stage privato. Verificato con Miniflare il singolo test di enqueue, ritentativo dopo errore STT, didascalia preservata, singola riga e conferma e replay. Restano le prove di esaurimento e ripartenza da DLQ, il completamento della revisione dei limiti e il vocale reale. I due valori Workers AI per la modalità REST locale sono assenti dai file di configurazione. Il modello astratto ha controllato 4.080 stati, senza equivalere a una prova del provider.
- T06 e T09. I test isolati di obiettivi, promemoria e audio hanno superato 17 casi. Lo store T09 ha inoltre verificato con SQLite creazione, revisioni, deduplica di una vecchia richiesta e lettura per proprietario. Il successivo `pnpm check` ha trovato due tipi troppo stretti nella fixture T09, corretti dalla regia. Restano i controlli integrati dopo le ultime modifiche, i comandi e la persistenza dei reminder. Le due schede sono In corso.

## Incarichi del secondo incremento

- `voice_dead_letter`: `test/prototype.test.ts`, provare esaurimento dei tentativi, parcheggio di un riferimento e redrive intenzionale. La revisione ha segnalato anche la prova di `Queue.send` trattenuta e rifiutata, il percorso D1 del proprietario, una scadenza per i download e distinzione tra audio noto troppo grande ed errori transitori.
- T08. `voice_timeout` ha consegnato il timeout condiviso e il test offline di arresto della lettura. `voice_ingress_recovery` ha consegnato le risposte agli audio troppo grandi e ha tolto l’attesa del typing dall’ack del webhook. Riesaminare il typing avviato senza attesa prima di chiudere la revisione.
- T09. Regole, test e store disponibili. Congelare i comandi Telegram, la forma delle revisioni e il flusso di scelta del progetto. Collegare e verificare prima di spostare la scheda.
- T06. Il modello astratto ha controllato 14 stati. Usare inserimento condizionato atomico su versione e pausa, con chiave di occorrenza. Una pausa precedente alla registrazione blocca l’invio. Una registrazione già iniziata può concludersi. Per un rinvio dopo la prima consegna, mantenere l’ID originale e deduplicare una nuova generazione, così il rinvio può generare una sola nuova consegna.
- T15, T19, T20–T22 e T11–T14 restano aperti nelle priorità pubblicate. T22 richiede un pilota di dieci giorni attivi dopo T21.

## Valutazioni registrate

La regia ha chiesto all’utente di poter aprire ChatGPT e Cloudflare per i passaggi di consenso e collegamento. Al checkpoint non è stato osservato un consenso o un collegamento reale. Riprendere le prove remote quando l’utente conferma, mentre continua l’implementazione offline.

### Verifica degli accessi

| Incarico                        | Punteggio | Riscontro                                                                                             |
| ------------------------------- | --------: | ----------------------------------------------------------------------------------------------------- |
| `pilot_gate_delivery_audit`     |      8/10 | Ha verificato nei documenti la sequenza dal piano al collaudo. La regia ha controllato le schede.     |
| `pilot_gate_integrations_audit` |      9/10 | Ha associato i criteri delle integrazioni e dell’AI ai rispettivi riscontri esterni ancora necessari. |
| `review_pilot_access_gate`      |     10/10 | Ha verificato l’autorizzazione effettiva, lo stato degli accessi e i criteri ancora aperti.           |

### Ventiquattresimo incremento

| Incarico                                  | Punteggio | Riscontro                                                                                         |
| ----------------------------------------- | --------: | ------------------------------------------------------------------------------------------------- |
| `pilot_t07_semantic_names_dates`          |  9 → 7/10 | Ha verificato i nomi. Ha saltato un riferimento temporale e penalizzato una rettifica conservata. |
| `pilot_t07_semantic_polarity_uncertainty` |      9/10 | Ha verificato tutti i casi applicabili, mantenendo distinti i nomi e la forma della correzione.   |
| `pilot_t07_semantic_dates_recovery`       |      8/10 | Ha ripristinato la copertura e riconosciuto la rettifica. Tre giudizi hanno richiesto confronto.  |
| `review_pilot_t07_semantic_rehearsal`     |     10/10 | Ha verificato tutti i gruppi e motivato i casi ambigui sul testo effettivo.                       |

### Ventitreesimo incremento

| Incarico                         | Punteggio | Riscontro                                                                                               |
| -------------------------------- | --------: | ------------------------------------------------------------------------------------------------------- |
| `pilot_overview_scores_audit`    |  9 → 7/10 | Ha verificato mediana e distribuzione. Il conteggio dei cali ometteva due righe con colonna checkpoint. |
| `pilot_overview_status_audit`    |      9/10 | Ha verificato la direzione Trello, i prerequisiti e i limiti dell’anteprima autorizzata.                |
| `pilot_overview_scores_recovery` |      9/10 | Ha ricontato i cali con freccia e quello registrato su due righe consecutive.                           |
| `review_pilot_overview`          |     10/10 | Ha confrontato tutte le schede della vista con Trello e verificato dati, punteggi e selezioni.          |

### Ventiduesimo incremento

| Incarico                          | Punteggio | Riscontro                                                                                                    |
| --------------------------------- | --------: | ------------------------------------------------------------------------------------------------------------ |
| `pilot_decision_scoring_evidence` |  9 → 8/10 | Ha verificato bordi e audit. La revisione ha riprodotto il falso superamento dovuto al calcolo preesistente. |
| `pilot_decision_packet`           |      9/10 | Ha verificato il riferimento T21 e la scelta esplicita, mantenendo i dati privati nel registro.              |
| `pilot_decision_proof`            |      9/10 | Ha verificato assenze, audit e decisione. La regia ha aggiunto la prova dalla CLI.                           |
| `pilot_decision_scoring_recovery` |      9/10 | Ha reso esatto il confronto con il 95% e rifiutato totali oltre il limite intero rappresentabile.            |
| `review_pilot_decision_evidence`  |     10/10 | Ha riprodotto il falso positivo con interi validi e verificato gli esiti anche su evidenze parziali.         |

### Ventunesimo incremento

| Incarico                                  | Punteggio | Riscontro                                                                                                               |
| ----------------------------------------- | --------: | ----------------------------------------------------------------------------------------------------------------------- |
| `pilot_secret_integration_boundary_audit` |      9/10 | Ha distinto gli errori OAuth già gestiti dalle eccezioni inattese prima della risposta.                                 |
| `pilot_secret_operations_audit`           |      8/10 | Ha trovato i punti d’uscita dei comandi e il rischio dei messaggi arbitrari.                                            |
| `pilot_secret_background_boundary_audit`  |      9/10 | Ha individuato le eccezioni grezze nel cron e nel setup della coda.                                                     |
| `pilot_secret_worker_failure_guard`       |  9 → 7/10 | Ha redatto le eccezioni Worker. Il lint ha rilevato un parametro inutilizzato e la coda aveva due gestioni sovrapposte. |
| `pilot_secret_operator_guard`             |  9 → 8/10 | Ha redatto gli errori nei comandi. Restava da limitare meglio i metadati Telegram.                                      |
| `pilot_secret_operator_proof`             |      8/10 | Ha provato trasporto e JSON non validi con dati sintetici. La regia ha rafforzato il caso HTTP.                         |
| `pilot_secret_native_proof`               |      9/10 | Ha preparato la prova Workerd con un errore D1 reale. La regia l’ha eseguita in locale.                                 |
| `pilot_secret_worker_guard_recovery`      |      9/10 | Ha corretto il lint e conservato un unico confine per l’errore della coda.                                              |
| `pilot_secret_operator_guard_recovery`    |      9/10 | Ha verificato tipi, stato HTTP e metadati Telegram senza riportare il corpo.                                            |
| `review_pilot_secret_diagnostics`         |     10/10 | Ha rilevato i punti mancanti, verificato tipi e lint e ripetuto le prove sui comandi.                                   |

### Ventesimo incremento

| Incarico                                 | Punteggio | Riscontro                                                                                              |
| ---------------------------------------- | --------: | ------------------------------------------------------------------------------------------------------ |
| `pilot_summary_bounded_body`             |  9 → 7/10 | Ha imposto il tetto. Respingeva il BOM già accettato e teneva una promessa in attesa per lettura.      |
| `pilot_summary_bounded_unit`             |      8/10 | Ha provato il limite e i flussi bloccati. Una fixture falliva il controllo dei tipi.                   |
| `pilot_summary_bounded_workerd`          |  8 → 6/10 | Ha provato cron e D1. I report periodici correttamente aspettavano la giornata della stessa settimana. |
| `pilot_summary_bounded_body_recovery`    |  9 → 7/10 | Ha ripristinato il BOM e un unico timer. La revisione ha trovato due tipi incompatibili con Workerd.   |
| `pilot_summary_bounded_workerd_recovery` |      9/10 | Ha spostato le due giornate in periodi distinti e conservato le prove dei tre comandi Telegram.        |
| `pilot_summary_bounded_type_recovery`    |  8 → 6/10 | Ha corretto i tipi. Il test di gate ha rilevato una pausa condivisa dopo un errore per giornata.       |
| `pilot_summary_bounded_unit_recovery`    |      9/10 | Ha verificato il tempo cumulativo di header e corpo e corretto il tipo degli header nei test.          |
| `pilot_summary_bounded_gate_recovery`    |      9/10 | Ha corretto il confine tra errori di trasporto e risposte per una singola giornata.                    |
| `review_pilot_summary_bounded`           |     10/10 | Ha verificato il timer e rilevato i difetti di tipo e l’ambiguità della prima prova Workerd.           |

### Diciannovesimo incremento

| Incarico                          | Punteggio | Riscontro                                                                                              |
| --------------------------------- | --------: | ------------------------------------------------------------------------------------------------------ |
| `pilot_voice_entry_inputs`        |      9/10 | Ha verificato rapporti completi, corpus e WAV e preparato i casi in ordine alternato.                  |
| `pilot_voice_entry_proof`         |  8 → 6/10 | I due test principali si fermavano su una fixture con identificativo e formato risposta incompatibili. |
| `pilot_voice_entry_test_recovery` |      9/10 | Ha corretto le fixture e provato rapporti incompleti, input non valido e fonte vuota dopo un errore.   |
| `review_pilot_voice_entries`      |     10/10 | Ha riprodotto il difetto di conteggio, verificato il confine del consenso e ripetuto i test.           |

### Diciottesimo incremento

| Incarico                     | Punteggio | Riscontro                                                                                                              |
| ---------------------------- | --------: | ---------------------------------------------------------------------------------------------------------------------- |
| `pilot_stt_compare_contract` |      9/10 | Ha trovato il punto di riuso dei WAV e separato la latenza locale da quella del servizio ospitato.                     |
| `pilot_stt_compare_quality`  |      9/10 | Ha collegato il corpus ai criteri semantici, distinguendo trascrizioni, annotazioni e costo.                           |
| `pilot_stt_local_adapter`    |  9 → 7/10 | Ha collegato il comando locale. La verifica ha trovato la lettura intera e la pulizia prima della fine del processo.   |
| `pilot_stt_adapter_recovery` |      9/10 | Ha limitato la lettura prima dell’allocazione e atteso la chiusura del processo. La prova reale ha completato 20 casi. |
| `pilot_stt_paired_metrics`   |      8/10 | Ha calcolato gli aggregati sui casi comuni. La revisione ha richiesto una struttura più diretta.                       |
| `pilot_stt_metrics_recovery` |      9/10 | Ha semplificato gli aggregati e validato etichette, latenza e impronte del modello.                                    |
| `pilot_stt_paired_tests`     |      8/10 | Ha coperto mediana, tasso ponderato, audio diverso e denominatore nullo. La regia ha provato la CLI.                   |
| `review_pilot_stt_paired`    |     10/10 | Ha ricalcolato tutte le impronte e i punteggi, riprodotto perdite dai messaggi di errore e verificato le correzioni.   |

### Diciassettesimo incremento

| Incarico                                          | Punteggio | Riscontro                                                                                                                               |
| ------------------------------------------------- | --------: | --------------------------------------------------------------------------------------------------------------------------------------- |
| `pilot_reminder_history_bound_audit`              |      9/10 | Ha individuato il tetto nei due livelli e il confronto quadratico delle ricevute.                                                       |
| `pilot_reminder_history_acceptance_audit`         |      9/10 | Ha verificato che il normale store può superare 500 record e ha indicato le prove mancanti.                                             |
| `pilot_reminder_history_byte_budget`              |  9 → 7/10 | Ha sostituito il tetto con i byte. La prova con il limite D1 ha trovato una doppia rappresentazione che respingeva una ricevuta valida. |
| `pilot_reminder_history_materialization_recovery` |      9/10 | Ha tolto i campi duplicati ordinando le stesse righe. La regia ha poi fissato l’ordine al punto di aggregazione.                        |
| `pilot_reminder_history_real_rehearsal`           |      8/10 | Ha verificato 520 ricevute e 520 tentativi su D1. La regia ha aggiunto lo staging con 510 record già presenti.                          |
| `pilot_reminder_history_cli_proof`                |      9/10 | Ha verificato un export da oltre 500 ricevute e il rifiuto prima dell’apertura del file.                                                |
| `review_pilot_reminder_history_budget`            |     10/10 | Ha riprodotto i due difetti con SQLite e verificato limite, byte UTF-8 e ordine sul codice corretto.                                    |

### Sedicesimo incremento

| Incarico                                  | Punteggio | Riscontro                                                                                                    |
| ----------------------------------------- | --------: | ------------------------------------------------------------------------------------------------------------ |
| `pilot_summary_alchemy_binding_audit`     |      9/10 | Ha verificato nell’SDK installato la ricerca in sola lettura e il collegamento al nome del Worker.           |
| `pilot_summary_service_acceptance_audit`  |      9/10 | Ha tracciato il contratto del riepilogo, i vincoli del cron e le prove che richiedono il provider ospitato.  |
| `pilot_summary_stage_wiring`              |      9/10 | Ha aggiunto il collegamento facoltativo al solo pilota e mantenuto il provider di guasto dedicato.           |
| `pilot_summary_stage_configuration_proof` |      8/10 | Ha verificato nome e isolamento. La regia ha aggiunto i rifiuti prima delle risorse e un nome privato lungo. |
| `pilot_summary_private_runtime_proof`     |      9/10 | Ha provato il cron in due Workerd con D1, fonti esatte e lettura dei tre comandi Telegram.                   |
| `review_pilot_summary_binding`            |      9/10 | Ha ripetuto 34 prove e il test Workerd e distinto il riferimento configurato dalla verifica delle route.     |

### Quindicesimo incremento

| Incarico                                   | Punteggio | Riscontro                                                                                                                            |
| ------------------------------------------ | --------: | ------------------------------------------------------------------------------------------------------------------------------------ |
| `pilot_score_ledger_visual_audit`          |  8 → 5/10 | Il totale dichiarato e la distribuzione dei punteggi non coincidevano.                                                               |
| `pilot_score_ledger_count_recovery`        |      9/10 | Ha verificato 173 righe, 172 incarichi distinti e 45 cali nei 14 incrementi precedenti.                                              |
| `pilot_completion_scope_audit`             |      8/10 | Ha indicato evidenze e dipendenze ospitate. La regia ha ricontato le schede direttamente da Trello.                                  |
| `pilot_voice_unavailable_acceptance_audit` |      9/10 | Ha individuato il file respinto senza avviso di recupero per il proprietario.                                                        |
| `pilot_voice_unavailable_provider`         |      9/10 | Ha limitato la classificazione alla risposta Telegram esplicita e verificato i casi temporanei o ambigui.                            |
| `pilot_voice_unavailable_capture`          |      9/10 | Ha collegato l’avviso alla ricevuta D1 con controllo di proprietario, lease e nota esistente.                                        |
| `pilot_voice_unavailable_rehearsal`        |  9 → 7/10 | La prova copriva i gestori direttamente. La regia ha riassegnato la verifica al consumer Workerd.                                    |
| `pilot_voice_unavailable_workerd_recovery` |      8/10 | Ha usato il Worker compilato e il consumer reale. La regia ha atteso la ricevuta persistita per rendere stabile l’ultima asserzione. |
| `review_pilot_voice_unavailable`           |     10/10 | Ha verificato il flusso e provato quattro casi indipendenti di autorità, concorrenza o esito incerto.                                |

### Quattordicesimo incremento

| Incarico                            | Punteggio | Riscontro                                                                                                                      |
| ----------------------------------- | --------: | ------------------------------------------------------------------------------------------------------------------------------ |
| `pilot_hosted_preflight_acceptance` |      8/10 | Ha verificato il percorso di isolamento e indicato le prove che richiedono lo stage ospitato.                                  |
| `pilot_voice_acceptance_audit`      |      9/10 | Ha rieseguito 23 prove e individuato il riavvio di Workerd come prova locale mancante.                                         |
| `pilot_reporting_acceptance_audit`  |      9/10 | Ha verificato 24 prove di chiusura, report e calcolo del pilota.                                                               |
| `pilot_voice_restart_rehearsal`     |      9/10 | Ha esercitato webhook, coda e cron su due istanze Workerd con lo stesso D1.                                                    |
| `review_pilot_voice_restart`        |      9/10 | Ha verificato il completamento del cron e individuato la verifica aggiuntiva sulla scadenza della quota, aggiunta dalla regia. |

### Tredicesimo incremento

| Incarico                               | Punteggio | Riscontro                                                                                                                                            |
| -------------------------------------- | --------: | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `t20_reminder_restore_protocol`        |      9/10 | Ha identificato la finestra senza scritture sulla sorgente e i dati necessari per ripristinare il comportamento.                                     |
| `t20_reminder_restore_replay_audit`    |      9/10 | Ha verificato le ricevute dei comandi e il rischio di ripetizione nello stesso minuto.                                                               |
| `t20_reminder_restore_store`           |  8 → 5/10 | Il controllo dei tipi riusciva, ma il recupero rifiutava le impostazioni più vecchie e poteva scambiare una risposta incompleta per uno stato vuoto. |
| `t20_reminder_restore_store_recovery`  |  9 → 7/10 | Ha verificato il recupero SQLite ordinario. La revisione ha riprodotto due scritture divergenti sovrapposte.                                         |
| `t20_reminder_restore_cli`             |  8 → 6/10 | Le prime risposte simulate usavano uno schema diverso da quello della query effettiva.                                                               |
| `t20_reminder_restore_cli_recovery`    |      9/10 | Ha collegato l’helper reale, verificato gli UUID nei test e conservato l’esito di ogni istruzione D1.                                                |
| `t20_reminder_restore_real_rehearsal`  |      9/10 | Ha distinto una rimozione, un tentativo incerto, la riconsegna di un comando e un orario ancora valido.                                              |
| `review_t20_reminder_restore`          |     10/10 | Ha riprodotto la sovrapposizione di due applicazioni e la perdita dell’ordine dei tentativi con lo stesso orario.                                    |
| `t20_reminder_restore_atomic_recovery` |      9/10 | Ha verificato lo stato completo nel batch e conservato l’ordine dei tentativi.                                                                       |
| `t20_reminder_restore_race_proof`      |      9/10 | Ha sovrapposto due applicazioni Miniflare e verificato che sopravviva una sola ricevuta per versione.                                                |

### Dodicesimo incremento

| Incarico                                  | Punteggio | Riscontro                                                                                                                       |
| ----------------------------------------- | --------: | ------------------------------------------------------------------------------------------------------------------------------- |
| `t20_restore_grant_inventory`             |      9/10 | Ha individuato chiave, grant e tre tabelle OAuth che un backup può far riapparire.                                              |
| `t20_restore_acceptance_gap`              |      9/10 | Ha distinto una consegna già registrata da un rinvio scaduto e individuato il possibile ripristino di vecchie impostazioni.     |
| `t20_restore_invalidation`                |      9/10 | Ha riusato i campi della revoca esistente e limitato il batch al proprietario.                                                  |
| `t20_restore_operator_command`            |  8 → 6/10 | Ha collegato il comando, ma i primi test potevano passare sostituendo l’helper o facendo mancare il token.                      |
| `t20_restore_operator_recovery`           |  9 → 8/10 | Ha controllato il batch reale con un trasporto simulato. La revisione ha riprodotto l’accettazione di un esito HTTP malformato. |
| `t20_restore_oauth_rehearsal`             |  8 → 6/10 | Ha coperto snapshot e OAuth. Il primo caso di rinvio usava una ricevuta già registrata.                                         |
| `t20_restore_rehearsal_evidence_recovery` |      9/10 | Ha verificato il rinvio scaduto senza claim e la rimozione di un lease Linear realmente acquisito.                              |
| `review_t20_restore_integrated`           |     10/10 | Ha ripetuto i test mirati e riprodotto un falso successo con un booleano API malformato.                                        |
| `t20_restore_response_recovery`           |      9/10 | Ha riprodotto la risposta malformata sul comando effettivo e verificato che ora venga rifiutata.                                |

### Undicesimo incremento

| Incarico                              | Punteggio | Riscontro                                                                                               |
| ------------------------------------- | --------: | ------------------------------------------------------------------------------------------------------- |
| `t14_coverage_candidate`              |      9/10 | Ha individuato il ciclo della ricerca nei repository quando l’installazione supera il limite di pagine. |
| `t12_t13_live_acceptance_gap`         |      9/10 | Ha verificato il perimetro locale di selezione e revoca e isolato le prove con app effettive.           |
| `t11_handoff_acceptance_gap`          |      8/10 | Ha verificato il passaggio al browser. La regia ha ritrovato la prova del nome account già esistente.   |
| `t14_github_membership_resume`        |  8 → 5/10 | I test mirati passavano, ma il cursore perdeva la pagina trovata e il test D1 non arrivava al termine.  |
| `t14_github_durable_membership_test`  |      9/10 | Ha riprodotto il difetto con D1 e verificato ripresa, deduplica, attribuzione e rimozione.              |
| `t14_stable_coverage_order`           |      9/10 | Ha mantenuto stabili le pagine di chat mentre cambia la priorità del cron.                              |
| `t14_github_cursor_recovery`          |  9 → 7/10 | Ha ripristinato la pagina. La revisione ha riprodotto un cursore troppo grande con la pagina di issue.  |
| `t14_github_cursor_capacity_recovery` |      9/10 | Ha verificato i cursori con pagine da 32 e la ripresa della stessa finestra dai cursori precedenti.     |
| `review_t14_github_progress`          |     10/10 | Ha misurato la dimensione dei cursori e riprodotto e verificato la ripresa della finestra precedente.   |

### Decimo incremento

| Incarico                      | Punteggio | Riscontro                                                                                               |
| ----------------------------- | --------: | ------------------------------------------------------------------------------------------------------- |
| `t20_summarizer_gate_store`   |      9/10 | Ha verificato esclusione concorrente, disponibilità alla scadenza e rifiuto delle transizioni tardive.  |
| `t20_summarizer_adapter`      |  8 → 6/10 | I test mirati passavano. Il controllo dei tipi dei test ha rilevato un contratto di pausa errato.       |
| `t20_adapter_types_recovery`  |      9/10 | Ha corretto il contratto e verificato claim tardivo, timeout del corpo e redirect manuale.              |
| `t20_summarizer_worker_tests` |      9/10 | Ha provato il cron con `429` e `503`, acquisizione durante la pausa e ripresa alla scadenza esatta.     |
| `review_t20_summarizer_gate`  |     10/10 | Ha verificato i vincoli SQL e l’interruzione di una risposta lenta attraverso un binding Workerd reale. |

### Nono incremento

| Incarico                  | Punteggio | Riscontro                                                                                                              |
| ------------------------- | --------: | ---------------------------------------------------------------------------------------------------------------------- |
| `t15_retry_store`         |      9/10 | Rinvio e rilascio atomici in D1. Ha aggiunto il vincolo di versione per le scritture da Worker precedenti.             |
| `t15_retry_finalization`  |      8/10 | Ha verificato rilascio, risposta incerta e calcolo dalla fine del tentativo. La regia ha unificato due rami di rinvio. |
| `t15_retry_runtime_tests` |      9/10 | Ha verificato cron e D1 su due giornate, confine esatto della scadenza e report mensile.                               |
| `review_t15_retry`        |     10/10 | Ha riprodotto il commit seguito da perdita della risposta e controllato l'eleggibilità dopo una correzione.            |

### Ottavo incremento

| Incarico                             | Punteggio | Riscontro                                                                                                                                     |
| ------------------------------------ | --------: | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `t07_chatgpt_corpus_entry`           |      8/10 | Ha collegato il benchmark al DevKit e al consenso salvato. La regia ha aggiunto il controllo anticipato del file e il limite delle richieste. |
| `t07_audio_corpus_fixture`           |  9 → 7/10 | Ha validato formato e durata. La lettura poteva superare il limite se il file cresceva dopo il controllo.                                     |
| `t07_audio_bounds_recovery`          |      9/10 | Ha limitato la lettura sullo stesso file aperto e ha verificato i 20 WAV con un provider simulato.                                            |
| `t15_finalization_failure_review`    |      9/10 | Ha collegato l’ordinamento D1 e il limite del cron al blocco delle giornate successive durante errori persistenti.                            |
| `t07_corpus_orchestration_test`      |      9/10 | Ha provato lo stesso ordine dei 30 casi, le impronte, l’esito parziale e il salvataggio senza sovrascrittura.                                 |
| `review_t07_corpus_measurement`      |     10/10 | Ha riprodotto il confronto interrotto per una risposta vuota e individuato il modello STT assegnato implicitamente.                           |
| `t07_measurement_semantics_recovery` |  9 → 6/10 | Ha conservato i risultati vuoti. La prima convalida dell’identificativo respingeva il modello Whisper del comando.                            |
| `t07_audio_cli_label_recovery`       |      9/10 | Ha riprodotto e corretto il rifiuto dell’ID Whisper. La regia ha preservato anche gli identificativi di altri STT.                            |

### Settimo incremento

| Incarico                                    | Punteggio | Riscontro                                                                                                                   |
| ------------------------------------------- | --------: | --------------------------------------------------------------------------------------------------------------------------- |
| `pilot_hosted_isolation_review`             |  9 → 7/10 | Ha individuato stage, coda e cron. La prova con il servizio privato è riuscita in Vitest e ha richiesto correzioni di tipi. |
| `pilot_hosted_text_boundary`                |  9 → 5/10 | Ha distinto il consenso ChatGPT dal servizio del Worker. Il test iniziale perdeva il metodo POST e falliva alla ripresa.    |
| `pilot_fault_provider`                      |      9/10 | Ha consegnato i tre esiti del servizio e prove su configurazione, metodo, percorso e corpo in ingresso.                     |
| `pilot_fault_transcription_transport`       |  8 → 6/10 | I test mirati passavano, ma il metodo `fetch` perdeva il ricevitore del servizio.                                           |
| `pilot_fault_transcription_recovery`        |      9/10 | Ha riprodotto il difetto con un test che falliva e ha verificato la correzione.                                             |
| `pilot_fault_scheduled_recovery`            |  9 → 7/10 | Ha ripristinato la prova sul cron. Il controllo dei tipi ha trovato un’opzione del timer incompatibile.                     |
| `pilot_fault_stage_coverage`                |  9 → 7/10 | Ha provato la separazione fra stage in Vitest. Restava da correggere il tipo del contesto simulato.                         |
| `pilot_fault_webhook_checks`                |  9 → 7/10 | Ha verificato il comando con Telegram simulato. Restava da usare il tipo URL di Node nel test.                              |
| `pilot_fault_runtime_types_recovery`        |      9/10 | Ha corretto i tipi URL e il confine con Miniflare. Le nove prove del servizio e del comando sono riuscite.                  |
| `pilot_fault_schedule_stage_types_recovery` |      9/10 | Ha corretto i tipi del contesto simulato e ripristinato il timer deterministico.                                            |
| `review_pilot_fault_stage`                  |     10/10 | Ha trovato il rischio di destinazione del webhook, il POST mancante e i riferimenti da osservare nella finestra UTC.        |

### Sesto incremento

| Incarico                             | Punteggio | Evidenza                                                                                                                                                    |
| ------------------------------------ | --------: | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pilot_acceptance_runbook`           |  8 → 5/10 | Ha strutturato T21 e T22. La prima soglia di utilità usava la media di un voto invece del conteggio di report utili.                                        |
| `pilot_measurement_runbook_recovery` |      8/10 | Ha riallineato la regola al conteggio binario. La regia ha reso lo scheletro coerente con le assenze e corretto il controllo audio a soli metadati.         |
| `pilot_measurement_score`            |  8 → 6/10 | Soglie aggregate e test iniziali. Un registro con giorni omessi o senza fatti controllati poteva sembrare completo.                                         |
| `pilot_score_coverage_recovery`      |      9/10 | Segnala date mancanti e criteri non misurati, calcola metriche indipendenti e distingue incidenti critici effettivi.                                        |
| `voice_quota_provider`               |      9/10 | Ha verificato 3036, 3040 e body 429 inattesi, con limite di lettura e risposte simulate.                                                                    |
| `voice_quota_store`                  |  8 → 5/10 | Prelievo e lease durevoli. Un input invalido tornava senza errore e l’expiry originaria poteva lasciare i riferimenti di un proprietario ritirato.          |
| `voice_deferred_store_recovery`      |      9/10 | Ha aggiunto rifiuto esplicito, pulizia globale limitata, cap della lease e gestione dei riferimenti illeggibili.                                            |
| `voice_quota_protocol`               |      8/10 | Ha esaminato la sequenza fra coda, commit e conferma e la competizione tra lease. La regia ha verificato la condizione esistente di incremento della nota.  |
| `voice_quota_runtime_proof`          |      8/10 | Ha esercitato richiesta firmata, coda e cron su D1 Miniflare. La regia ha aggiunto fallimento sul commit, replay già salvato e lettura `/vocali`.           |
| `voice_capture_fence`                |  8 → 5/10 | Ha provato owner e lease cambiati. La condizione iniziale impediva anche il salvataggio dei vocali ordinari, privi di lease.                                |
| `voice_capture_fence_recovery`       |      9/10 | Coerenza di owner e lease, percorso ordinario e singola risposta per transcript vuoto provati su Miniflare.                                                 |
| `review_voice_quota_pilot`           |     10/10 | Ha riprodotto il problema sul transito ordinario e individuato replay sotto quota, riferimenti non coerenti, feedback vuoto e lacune del collaudo ospitato. |

### Quinto incremento

| Incarico                              | Punteggio | Evidenza                                                                                                                                                          |
| ------------------------------------- | --------: | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `telegram_browser_backend`            |      9/10 | Ha verificato firma, scadenza, conferma e riscatto concorrente su D1, con il cookie emesso dal browser.                                                           |
| `telegram_browser_pages`              |      8/10 | Ha separato Mini App e browser, con frammento rimosso e apertura esplicita. Serve il gesto sul dispositivo.                                                       |
| `restore_deleted_goal`                |  8 → 5/10 | Lo snapshot precede la cancellazione. Il registro iniziale poteva sembrare completo con righe invalide e mancava il proprietario per record.                      |
| `restore_owner_fence_recovery`        |      9/10 | Ha respinto il registro di un proprietario diverso su un ID coincidente e segnalato lo snapshot incompleto.                                                       |
| `evidence_d1_store`                   |      9/10 | Sei scenari Miniflare su replay, ordine, finestre, revisione, attribuzione e refresh concorrente al webhook.                                                      |
| `github_evidence_poll`                |  8 → 5/10 | Identità e attore corretti. Il cursore di una pagina finale poteva riaprire l’elenco, e una pagina poteva saltare elementi.                                       |
| `github_evidence_cursor_recovery`     |  8 → 6/10 | Paginazione e percorsi numerici ufficiali verificati. Rimaneva il caso di rinomina nel mezzo di una finestra.                                                     |
| `github_rename_recovery`              |      9/10 | La rinomina riapre la stessa finestra. La prova verifica il nuovo percorso e la deduplica.                                                                        |
| `linear_evidence_poll`                |      8/10 | Scopo, pagina e contesto provati. La regia ha aggiunto la distinzione per errori GraphQL di autorizzazione.                                                       |
| `integration_evidence_webhooks`       |  8 → 5/10 | Firma e limiti del payload presenti. L’esempio ufficiale usa `user` minuscolo e la prima deduplica dipendeva dal trasporto.                                       |
| `linear_webhook_attribution_recovery` |      8/10 | Attore ufficiale, tipo firmato e identità stabile dello stesso evento, integrati e verificati dalla regia.                                                        |
| `evidence_poll_driver`                |  8 → 6/10 | Finestra e avanzamento implementati. Un errore di accesso non registrato poteva ritardare le altre risorse.                                                       |
| `evidence_poll_fairness_recovery`     |      8/10 | Conserva finestra e cursore dopo accesso fallito. La regia ha chiuso il caso di interruzione lunga senza saltare la copertura.                                    |
| `quota_capture_proof`                 |      8/10 | Prova acquisizione e revisione aperta con 429 dal generatore. La consegna da telefono resta distinta.                                                             |
| `pilot_recovery_cli`                  |      8/10 | Confronta sorgente, destinazione e proprietario con test su trasporto simulato. La regia ha riusato il validatore del registro e ristretto la risposta accettata. |
| `review_evidence_restore_browser`     |     10/10 | Ha trovato casi confermati di paginazione, rinomina, attribuzione, risposta Linear, competizione con refresh e copertura dopo interruzione.                       |

### Quarto incremento

| Incarico                             | Punteggio | Evidenza                                                                                                                                                                  |
| ------------------------------------ | --------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `github_connection_contract`         |      9/10 | Ha distinto callback di installazione, autorizzazione utente, permessi e installazioni verificate dalle API ufficiali.                                                    |
| `linear_connection_contract`         |      9/10 | Ha riportato scope, PKCE e finestra di recupero con riferimenti ufficiali e limiti delle prove simulate.                                                                  |
| `restore_rehearsal`                  |      8/10 | Ha ripristinato artefatti Miniflare isolati e provato tombstone e invii. La regia ha esteso il caricamento a tutte le migrazioni.                                         |
| `linear_oauth_adapter`               |      8/10 | Adapter read-only con prove di exchange, pagina e revoca. La regia ha controllato gli scope restituiti e rifiutato i redirect.                                            |
| `github_oauth_adapter`               |  8 → 5/10 | Prove di identità e paginazione riuscite. Sorgente e fixture usavano un host errato per la revoca.                                                                        |
| `github_oauth_recovery`              |      8/10 | Host API e versione verificati su documentazione ufficiale, redirect rifiutati. Un tipo della fixture è stato riallineato.                                                |
| `linear_refresh_protocol`            |      9/10 | Ha esaminato claim concorrenti, perdita della risposta, scadenza e revoca. Ha distinto la finestra documentata dal clock locale.                                          |
| `integration_grant_store`            |      9/10 | AES-GCM e CAS provati su Miniflare, con rifiuto della sostituzione di identità durante la riconnessione.                                                                  |
| `telegram_connect_page`              |      8/10 | Pagina e script essenziali, input Telegram firmato e intestazioni protettive. La scelta della regia sul browser richiede un passaggio aggiuntivo per Telegram Web.        |
| `integration_authorization_proof`    |      8/10 | Miniflare verifica concorrenti, proprietario, provider, cookie e revisione. La fixture di osservazione è stata riallineata a TypeScript.                                  |
| `pilot_restore_runbook`              |      7/10 | Ha documentato il recupero su staging e la custodia dei segreti. La revisione ha corretto la formula RPO e aggiunto la verifica delle cancellazioni posteriori al backup. |
| `linear_refresh_store`               |      8/10 | D1 ha provato lease, generazione, revoca e scadenza. La convalida integrata ha aggiornato la chiave sintetica della fixture.                                              |
| `linear_refresh_driver`              |  8 → 5/10 | Retry e risposta di errore coperti. La prima versione valutava la scadenza con l’ora di avvio anche dopo il ritorno del provider.                                         |
| `linear_refresh_clock_recovery`      |      9/10 | Verifica l’ora di completamento. La prova differita oltre la scadenza resta in retry.                                                                                     |
| `integration_resource_store`         |  8 → 5/10 | Ha aggiunto selezioni e ricevute. La verifica della scrittura confrontava la generazione delle selezioni con la revisione delle credenziali.                              |
| `integration_resource_commands`      |  8 → 5/10 | Ha collegato lettura e scelta. Il controllo Linear poteva sovrapporre una risorsa letta con il vecchio account alla revisione del nuovo account.                          |
| `integration_selection_recovery`     |      9/10 | Associa la selezione alla revisione che ha autorizzato la lettura. Le selezioni attive sopravvivono al normale refresh.                                                   |
| `integration_fixture_types_recovery` |      9/10 | Controllo tipi riuscito su cinque fixture, mantenute le verifiche di comportamento.                                                                                       |
| `review_integration_flow`            |     10/10 | Ha tracciato entry point, browser e cookie, revoca, stato operativo, log del Worker e limiti della prova di ripristino.                                                   |
| `evidence_import_contract`           |      9/10 | Ha identificato attori espliciti, ID delle consegne, limiti dei feed e la distinzione tra cursore completo e pagina parziale.                                             |

### Terzo incremento

| Incarico                           | Punteggio | Evidenza                                                                                                                                                  |
| ---------------------------------- | --------: | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `voice_ingress_proof`              |      6/10 | Ha verificato il proprietario associato in D1. La prova iniziale simulava il confine sbagliato della coda.                                                |
| `voice_queue_boundary_recovery`    |      8/10 | Ha provato attesa e rifiuto sul Worker. La regia ha corretto il mock di `getMe` e la fixture del runtime.                                                 |
| `goal_command`                     |  8 → 6/10 | Ha consegnato la grammatica dei goal. La revisione ha trovato lacune nello storico e nel replay.                                                          |
| `goal_store_types`                 |      9/10 | Ha allineato lo store al tipo nativo di D1. Il controllo TypeScript verifica il collegamento al Worker.                                                   |
| `goal_history_recovery`            |      8/10 | Ha conservato i valori precedenti e anticipato il controllo replay. La regia ha distinto il conflitto sull’evidenza da una riconsegna.                    |
| `reminder_store`                   |      8/10 | Ha introdotto versioni D1 e registrazione atomica. La regia ha rivisto ordine e isolamento per proprietario.                                              |
| `reminder_command`                 |  8 → 5/10 | Configurazione e pausa collegate. La revisione ha trovato recupero di invii scaduti e rinvii che si sovrascrivevano.                                      |
| `reminder_schedule_recovery`       |  8 → 6/10 | Rinvii distinti e scadenza corretti. Restavano l’anteprima effettiva e la sostituzione del rinvio per la stessa occorrenza.                               |
| `reminder_preview_recovery`        |  8 → 7/10 | Anteprima e sostituzione del rinvio corrette. La suite ha poi trovato la data ripetuta nel testo consegnato.                                              |
| `reminder_preview_format_recovery` |      9/10 | Ha estratto il solo fuso dall’output di `Intl`. Le dieci prove promemoria sono passate.                                                                   |
| `planning_telegram_proof`          |      7/10 | Ha esercitato i comandi dal webhook firmato. Le fixture richiedevano correzioni di tipi e risposta.                                                       |
| `planning_tests_recovery`          |      8/10 | Ha ripristinato i tipi delle fixture. La regia ha allineato anche gli identificativi della prima prova vocale.                                            |
| `reminder_dispatch_proof`          |      8/10 | Ha verificato il dispatch concorrente su D1, pausa e cambio d’ora. La prova del punto di ingresso cron è arrivata dopo.                                   |
| `scheduled_entry_proof`            |      9/10 | Ha esercitato il metodo `scheduled` e una sola consegna Telegram al proprietario associato.                                                               |
| `review_planning`                  |     10/10 | Ha individuato e verificato problemi di concorrenza, replay, anteprima e rinvio prima della chiusura.                                                     |
| `close_note_protocol`              |      9/10 | Ha riprodotto il caso di revisione obsoleta e proposto una condizione atomica verificabile.                                                               |
| `daily_note_store`                 |      8/10 | Ha consegnato revisioni e lease associate al proprietario. La regia ha aggiunto la condizione per i soli nuovi eventi.                                    |
| `daily_note_proof`                 |      8/10 | Ha esercitato Miniflare D1 e l’invalidazione di una finalizzazione. La fixture del giorno è stata corretta in integrazione.                               |
| `diary_correction`                 |  8 → 5/10 | La modifica e lo storico erano atomici. Una riconsegna di un comando senza variazione poteva annullare una correzione successiva.                         |
| `diary_correction_replay_recovery` |      9/10 | Ha scritto la ricevuta anche nel caso senza variazione e aggiunto la prova Miniflare di riconsegna dopo un’altra correzione.                              |
| `daily_finalization`               |  7 → 5/10 | Ha validato l’output generato. Il primo identificatore della lease poteva ripetersi tra istanze.                                                          |
| `daily_fence_recovery`             |      9/10 | Ha isolato la lease con UUID e verificato che un provider assente non avvii la generazione.                                                               |
| `daily_overflow_recovery`          |      9/10 | Ha fermato i ritentativi della sola versione oltre limite e rifiutato il testo copiato da più fonti, con prove mirate.                                    |
| `report_revisions`                 |  8 → 6/10 | Le revisioni erano immutabili. La lettura poteva preferire una revisione obsoleta a parità di timestamp.                                                  |
| `report_latest_recovery`           |      9/10 | Ha confrontato le fonti correnti nella stessa lettura e provato le revisioni 9 e 10 con timestamp identico.                                               |
| `report_commands`                  |      7/10 | Ha consegnato selezione del periodo e aggiornamento. La regia ha eliminato il testo grezzo dalle fonti del report e fissato il periodo nella paginazione. |
| `scheduled_diary_proof`            |      9/10 | Ha provato chiamata al cron, correzione e aggiornamento del report con D1 e un servizio di generazione simulato.                                          |
| `review_diary_revisions`           |     10/10 | Ha riprodotto in SQLite la riconsegna senza variazione, la selezione della revisione errata e la giornata oltre limite.                                   |
| `integration_session_design`       |      9/10 | Ha verificato il flusso di associazione e i vincoli di autorizzazione sulle fonti ufficiali.                                                              |
| `integration_launch`               |      8/10 | Ha consegnato firma, scadenza e uso singolo. La regia ha completato la configurazione della prova Miniflare.                                              |

### Secondo incremento

| Incarico                 | Punteggio | Evidenza                                                                                                                                      |
| ------------------------ | --------: | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `pilot_stack`            |  8 → 5/10 | Stage corretto, ma i primi tre segreti erano dichiarati come variabili normali.                                                               |
| `pilot_secret_recovery`  |      9/10 | Segreti redatti verificati nel tipo e nel sorgente Alchemy, fallback per alias vuoto.                                                         |
| `pilot_queue_stack`      |      9/10 | Coda e DLQ solo nel pilota. Il provider deve ancora calcolare il piano autenticato.                                                           |
| `voice_protocol`         |      9/10 | 4.080 stati astratti e controesempi espliciti, con limiti dichiarati.                                                                         |
| `voice_job`              |      9/10 | Decoder e refetch provati con servizi simulati. La revisione ha poi esteso il requisito al timeout.                                           |
| `voice_job_tests`        |      9/10 | Prove riuscite dei limiti e dei percorsi con Telegram simulato.                                                                               |
| `voice_queue_runtime`    |      8/10 | Miniflare su riconsegna e una conferma riuscito, con limiti emersi in revisione.                                                              |
| `voice_queue_replay`     |  7 → 5/10 | Miniflare respingeva i ritardi decimali. L’artefatto accidentale della shell è stato rimosso.                                                 |
| `voice_queue_recovery`   |      8/10 | Opzioni corrette e ripetibilità migliorata. La regia ha corretto la struttura della didascalia nella fixture.                                 |
| `review_voice`           |      9/10 | Ha individuato DLQ, timeout, typing e verifica dell’enqueue con riferimenti primari.                                                          |
| `voice_timeout`          |      7/10 | Il limite di dieci secondi è nel codice. La regia ha corretto il mock che partiva prima della lettura e l’ordine di annullamento. Test verde. |
| `voice_ingress_recovery` |  7 → 5/10 | Risposta all’oversize utile, firma SDK non valida al controllo tipi.                                                                          |
| `voice_ingress_types`    |      6/10 | Firma migliore, con campi media inizialmente a un livello errato. La regia ha usato il tipo installato e la suite passa.                      |
| `voice_dead_letter`      |      9/10 | Miniflare verifica esaurimento, parcheggio e ripartenza esplicita, con un risultato e una conferma.                                           |
| `goals_domain`           |  8 → 6/10 | Sei casi di comportamento invocati, ma la fixture aveva un tipo più stretto del dominio.                                                      |
| `goals_tests_recovery`   |      5/10 | `satisfies` lasciava il tipo inferito troppo stretto. La regia ha annotato il tipo direttamente.                                              |
| `goals_store`            |      8/10 | Prova SQLite di revisione, replay vecchio e filtro per proprietario. Manca il collegamento al bot.                                            |
| `reminders_domain`       |  8 → 6/10 | Corretto il concetto di rinvio. La verifica integrata ha rilevato un errore di tipo e un esito ambiguo.                                       |
| `reminders_recovery`     |      9/10 | Casi di rinvio, cambio d’ora e collisione superati con Vitest.                                                                                |
| `reminder_protocol`      |      9/10 | Modello astratto con limite dichiarato e controesempio sulla ripetizione dopo esito incerto.                                                  |
| `italian_recordings`     |      9/10 | Script riuscito con accesso alla voce italiana del sistema. 20 WAV verificati.                                                                |

### Primo incremento

| Incarico              | Checkpoint                             |        Punteggio | Evidenza                                                                                                                      |
| --------------------- | -------------------------------------- | ---------------: | ----------------------------------------------------------------------------------------------------------------------------- |
| `d1_capture`          | Migrazione verificata in SQLite        | 8/10 provvisorio | Correttezza 3, evidenza 2, perimetro 2, passaggio 1. I test del Worker erano ancora da eseguire.                              |
| `d1_capture`          | Avvio della suite integrata            |             5/10 | Correttezza 1, evidenza 1, perimetro 2, passaggio 1. API Effect incompatibile, nuovo worker `d1_recovery`.                    |
| `test_baseline`       | Diagnosi dell’accesso locale           |             9/10 | Correttezza 3, evidenza 3, perimetro 2, passaggio 1. Riproduzione su più pacchetti e distinzione tra accesso e file mancanti. |
| `d1_recovery`         | Effettivo import e test locali         |             9/10 | Correzione del filtro Effect e validazione delle date. Verifica integrata passata.                                            |
| `telegram_command`    | Controllo tipi e accessi               |         8 → 5/10 | Il comando base era collegato, ma l’opzione `longMessages` faceva fallire TypeScript e una risposta raggiungeva l’estraneo.   |
| `telegram_recovery`   | Adapter e verifica integrata           |             9/10 | Spostamento dell’opzione sull’adapter e rimozione della divisione manuale, con controlli locali superati dopo l’integrazione. |
| `replay_cases`        | Replay e primo tentativo di correzione |         8 → 5/10 | Fixture da 100 consegne, con casi di prova iniziali che interferivano con i test precedenti e cursore non verificabile.       |
| `replay_recovery`     | Replay e paginazione integrati         |             9/10 | Prova di pagine distinte, simulazione di Telegram meno restrittiva, suite e tipi superati.                                    |
| `review_t05_t10`      | Revisione del primo incremento         |            10/10 | Ha individuato e documentato tre correzioni confermate dai sorgenti o dalla suite, oltre alla decisione sul fuso.             |
| `ai_t07`              | Documentazione e comando di prova      |             9/10 | Fonti primarie e test SSE simulati, con rimanenti dipendenze di accesso dichiarate.                                           |
| `italian_corpus`      | Materiale di valutazione               |             9/10 | 50 ID univoci e aspettative indipendenti, con copioni distinti da registrazioni.                                              |
| `deploy_requirements` | Preparazione deploy e coda             |             8/10 | Sequenza e vincoli leggibili, con un checkpoint di esecuzione ancora da fare sullo stage.                                     |
| `pilot_webhook`       | Origine pilota e guardie               |             9/10 | Mock con URL normalizzato, rifiuto degli URL impropri e tutela dell’installazione esistente.                                  |

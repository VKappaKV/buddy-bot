# Buddy in chat privata

La beta riguarda i messaggi privati del proprietario Telegram, inclusi i vocali dopo la trascrizione. Un unico modello OpenRouter svolge tre ruoli. Ogni chiamata parte con un contesto nuovo.

| Ruolo    | Cosa riceve                                                                                                                | Cosa può restituire                                                       |
| -------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Buddy    | [Soul.md](../src/agent/Soul.md), memoria confermata, giorno locale, ultimi due scambi di conversazione e messaggio attuale | Una risposta, un'azione del diario, una proposta di ricordo o un incarico |
| Executor | Un estratto letterale del messaggio e il catalogo MCP                                                                      | Il nome di uno strumento di lettura o un rifiuto                          |
| Reviewer | Lo stesso incarico, giorno, nome dello strumento e righe numerate                                                          | Gli indici delle righe pertinenti, anche nessuno                          |

Una conversazione normale costa una chiamata al modello. Una lettura delegata ne usa fino a tre, in sequenza, con una scadenza complessiva di 9 secondi per la decisione. L'applicazione compone la risposta dalle sole righe approvate. L'esecutore e il revisore non possono scrivere ricordi, pubblicare messaggi, generare codice eseguibile o selezionare un altro utente. Il revisore utilizza lo stesso modello e può sbagliare la selezione.

## Prove in chat

- «Ricorda che preferisco le risposte brevi». Controlla la frase e scegli **Ricorda** oppure **Scarta**. Solo una frase letterale del messaggio corrente può diventare un ricordo.
- «Cosa ricordi di me?» mostra i ricordi con i pulsanti per rimuoverli. Anche con AI in pausa, `/ricordi` permette di consultarli e cancellarli senza passare dal modello.
- «Quali attività ho ancora aperte?» delega la lettura delle ultime dieci attività aperte, con le eventuali scadenze.
- «Cosa risulta su Linear questa settimana?» interroga un campione di massimo dieci eventi complessivi di GitHub e Linear degli ultimi sette giorni. Il backend usa gli eventi già importati dalle risorse ancora selezionate e connesse. Distingue attività personale e contesto. Mancano i nomi dei repository e la copertura può essere parziale.
- «Oggi ho chiuso la bozza» e «Mostrami il diario di oggi» usano il percorso del diario. In caso di dubbio tra le due azioni restano disponibili i pulsanti di chiarimento.

## Dati e confini

[Memory.md](../src/agent/Memory.md) è il modello vuoto condiviso. Buddy compone il documento personale a ogni richiesta aggiungendo fino a otto frasi confermate, di massimo 180 caratteri ciascuna. Le frasi risiedono in D1 per proprietario. Il repository non contiene ricordi personali.

La chat diretta conserva per 15 minuti fino a 1000 caratteri della domanda e 1500 della risposta per scambio. Nello stesso intervallo è possibile confermare un ricordo proposto. I contenuti scaduti sono esclusi dalle letture e il cron li cancella al passaggio successivo. In sviluppo locale senza cron serve un'esecuzione di manutenzione per la cancellazione fisica. Rimuovere un ricordo elimina anche il contesto di conversazione recente del proprietario. Le ricevute restano per impedire duplicati. Diario, messaggi già consegnati su Telegram e backup hanno cicli di vita separati.

MCP gira all'interno del Worker. Il canale privato JSON-RPC espone `tasks_open` e `integration_recent`, senza parametri. Il server ricava il proprietario dalla chat autenticata. Non espone un endpoint pubblico e non contatta direttamente le API esterne. I dati restituiti dagli strumenti non entrano nella memoria, nella cronologia del principale o nelle tracce. Il provider del modello riceve i dati necessari per ogni ruolo, inclusi i titoli delle attività o i metadati degli eventi per la revisione. Il filtro dei frammenti che sembrano credenziali è euristico. Evita di inviare segreti.

## Attivazione e ripristino

1. Applica le migrazioni fino a [0029_buddy_turns.sql](../migrations/0029_buddy_turns.sql) inclusa, anche sul pilota con la beta disabilitata. Alchemy le applica all'avvio dello stack.
2. Configura la chiave privata `BUDDY_OPENROUTER_API_KEY` e imposta `BUDDY_AGENT_MODEL` sull'ID esatto `provider/modello` con output JSON strutturato. Il provider deve restituire lo stesso ID. Alchemy legge i due file Markdown in fase di configurazione. Riavvia lo stack dopo ogni modifica. Lo stage dei guasti resta isolato.
3. Il modello scelto sostituisce la classificazione dei messaggi privati. La beta non imposta fallback. Ogni inferenza passa dai controlli AI del pilota. Se la decisione fallisce o l'AI è in pausa, il testo non viene salvato automaticamente nel diario. La coda rinvia un vocale se interviene la pausa. La trascrizione vocale esistente tramite Whisper e i riepiloghi programmati restano configurati separatamente.
4. Per tornare al percorso precedente, svuota `BUDDY_AGENT_MODEL` e riavvia lo stack. Le ricevute restano valide e `/ricordi` continua a consentire la rimozione dei dati.

Per ripetere le prove locali usa `pnpm exec vitest run test/agent`. I test simulano Telegram e OpenRouter e usano D1 locale. Verificano i confini fra i ruoli e le operazioni, senza misurare accuratezza, costi e latenza di un modello reale.

---
name: buddy-delivery
description: Coordina incrementi Buddy con più task, refactoring trasversali, review integrate o passaggi di consegne. Definisce responsabilità, prove, review di semplicità e misure di costo, tempo ed efficacia per agente. Gestisci direttamente le modifiche piccole e autonome.
---

# Consegna Buddy

Il pianificatore è l’unico responsabile dell’accettazione. Se la sessione principale svolge questo ruolo, evita un secondo livello di pianificazione. Altrimenti la regia principale segue comunicazione, perimetro e blocchi, riusando le verifiche del pianificatore.

## Preparare il lavoro

1. Leggi `WORKLOG.md`, la sezione corrente della [roadmap Buddy](https://trello.com/c/XoGtpwma), la [specifica](https://trello.com/c/0GewJvjL) e le schede interessate. Verifica revisione, modifiche preesistenti e prova di partenza. Lo storico aiuta a ricostruire decisioni, mentre l'ultima direzione approvata guida il piano.
2. Per ogni item indica risultato osservabile, dipendenze, responsabile, file assegnati e prova di accettazione. Verifica subito la disponibilità dei prerequisiti che possono bloccare un intero percorso. Ogni blocco riporta l'ultimo riscontro, chi può sbloccarlo e l'evento che rende utile ritentare.
3. Distingui sviluppo locale, collaudo nello stage autorizzato e osservazioni del pilota. Registra eventuali simulazioni come prove locali. Tratta lettura, collegamento dell'account, consenso all'uso di un servizio e deploy come azioni con ambiti distinti. Nel dubbio sulle autorizzazioni, prosegui con il lavoro indipendente consentito.
4. Prima di delegare, fissa la baseline e i criteri misurabili. Per un refactoring registra branch, commit, file locali inclusi, test, file e righe nel perimetro, import locali runtime, cicli e moduli con più responsabilità. Scegli flussi reali da seguire dall’ingresso alla persistenza. Conserva comandi e convenzioni di conteggio per ripeterli alla fine.
5. Verifica modelli, effort, profondità e parallelismo disponibili. Usa i profili indicati quando disponibili e consentiti. Per deleghe con modello esplicito usa `fork_turns: none` se previsto. Se la profondità è limitata, la regia può avviare gli agenti per conto dell’orchestratore. Registra eventuali sostituzioni e verifiche mancanti. Una verifica dello stesso autore vale come autocontrollo.

## Ruoli e decisioni

1. **Pianificatore · GPT-6.3 Astra Ultra.** Traduce la richiesta in criteri identificabili, invarianti e limiti di perimetro. Avvia un orchestratore e gli affida piano, baseline e risorse disponibili. Decide sulle variazioni di contratto e sull’accettazione di ogni risultato.
2. **Orchestratore · GPT-6.3 Astra High.** Divide il piano in task verificabili e ordina le dipendenze. Assegna a ogni task un implementatore e un reviewer indipendente. Avvia al massimo tre implementatori simultanei, con un solo proprietario per file o contratto in scrittura. Stabilizza prima i contratti condivisi oppure usa checkout isolati. Tiene il registro e integra le patch.
3. **Implementatore · GPT-6.1 Sol Medium.** Riceve ID, obiettivo, checkout, file assegnati, contratti, vincoli sul lavoro altrui e prova ripetibile. Consegna diff identificabile, comandi, esiti, rischi e dati del proprio tentativo. Rilascia la scrittura alla consegna. Per un subentro conserva patch e output, interrompi la precedente assegnazione e trasferisci criterio, stato e prossima prova.
4. **Reviewer tecnico per task · GPT-6.2 Sol Medium** (`buddy-sol-reviewer`). In sola lettura confronta la patch con il criterio originale, i chiamanti e le prove. Riproduce i casi a rischio. Registra approvazione o rilievi con ID, gravità, riferimento, caso ripetibile ed esito atteso. L’orchestratore rimanda i difetti all’implementatore e richiede una nuova verifica sulla patch corretta.
5. **Reviewer di semplicità · GPT-6 Luna Low** (`buddy-luna-skeptic`). Dopo la review tecnica, verifica ogni patch di logica nuova o riorganizzata. Cerca duplicazioni, API native o del progetto riusabili, wrapper, astrazioni e rami superflui. Segue i chiamanti e confronta i percorsi di errore. Con scrittura esclusiva applica solo tagli dimostrabili nel perimetro assegnato. Riporta delta rispetto alla patch ricevuta, motivazione e prove di equivalenza. Accetta anche zero tagli. Ogni modifica torna al reviewer tecnico per conferma sul nuovo diff.
6. **Accettazione del pianificatore.** L’orchestratore restituisce per task criterio, revisione o impronta, esiti delle due review, prove integrate, metriche e residui. Il pianificatore confronta il risultato con la richiesta iniziale, approfondisce le lacune e approva il diff specifico prima dell’eventuale commit. Se cambia il diff, ripeti le verifiche interessate.
7. **Reviewer finale · GPT-6.3 Astra High.** Usa un agente indipendente dalle fasi precedenti. Fornisci richiesta, baseline, diff integrato, criteri e prove. Ripete l’audit con lo stesso metodo, segue i flussi scelti e cerca regressioni tra task, duplicazioni, moduli di puro passaggio e nuove concentrazioni. Motiva i costi di navigazione e le variazioni di dimensione. Un rilievo bloccante riapre il task e richiede nuova review del risultato integrato. Il pianificatore chiude solo dopo il via libera finale e i controlli sulla stessa revisione pulita.

Esegui in parallelo analisi e test leggeri indipendenti. Limita la concorrenza delle suite Miniflare pesanti e riserva alla suite completa una finestra esclusiva. Ripeti i timeout in isolamento con i limiti originali prima di attribuirli al carico. Registra sia il fallimento sia la ripetizione.

## Registro per agente

Apri il registro all’avvio del piano. L’orchestratore raccoglie una riga per agente, task e tentativo, inclusi pianificazione, review, correzioni, attese e tentativi interrotti. Identifica anche il genitore. Ogni agente restituisce i propri dati alla consegna. Integra i dati osservabili dal runtime e riporta il riepilogo nel passaggio di consegne.

| Gruppo | Campi da registrare |
|---|---|
| Identità | ID agente e genitore, ruolo, modello ed effort effettivi, task, tentativo, revisione |
| Tempi | Inizio e fine UTC, durata trascorsa, secondi attivi, attesa, blocco e causa, coordinamento |
| Consumi | Token input non in cache, input in cache, output, altri addebiti, fonte, costo, valuta e natura del dato |
| Risultato | Criteri verificati, esito, prove, riaperture, ID dei difetti segnalati e confermati, delta di semplicità |

- **Costi.** Preferisci l’addebito osservato. Per una stima usa quantità disgiunte per tariffa documentata del modello, indicando fonte, data e unità. Sottrai la cache dall’input se già inclusa. Conta i token di ragionamento una sola volta. Se mancano dati, indica `N/D` e la copertura, per esempio 4 agenti su 6. Separa costi effettivi e stimati. Con copertura parziale mostra il subtotale noto e indica `N/D` per totale e costo medio complessivo. Escludi dai totali i consumi dei figli già inclusi nel genitore.
- **Tempi.** La durata della consegna va dall’avvio del piano all’accettazione finale. Somma separatamente i secondi attivi degli agenti. Classifica gli intervalli del singolo agente una volta sola. Il coordinamento è una parte del tempo attivo. Con due worker simultanei di 10 minuti ciascuno, il lavoro vale 20 minuti-agente e la durata 10 minuti se coincidono gli estremi.
- **Efficacia.** Per implementatore misura task accettati alla prima review tecnica su task valutati, cicli di correzione per task e regressioni confermate. Per reviewer misura rilievi confermati su rilievi valutati e difetti sfuggiti rilevati più avanti. Attribuisci ogni difetto al primo rilevatore tramite ID. Per semplicità indica duplicazioni eliminate e comportamento preservato. Per pianificatore e orchestratore riporta copertura dei criteri, riaperture, blocchi e quota di coordinamento.
- **Rilievi trasversali.** Collega un unico ID a tutti i task coinvolti, assegna un responsabile della correzione e riapri i criteri interessati. Conta il difetto una volta nel totale. Attribuiscilo come sfuggito a una review solo se era riproducibile sul diff esaminato e rientrava nei suoi criteri. Classifica separatamente i difetti emersi soltanto con l’integrazione. Mantieni lo storico della prima review anche dopo una riapertura.
- **Confronto.** A chiusura mostra una riga per agente con attività, durata, attesa, token, costo, esito e indicatore del ruolo. Aggiungi costo per task accettato includendo review e rilavorazioni, durata complessiva e copertura delle misure. Confronta ruoli e task di difficoltà simile, mostrando numeratore e denominatore. Usa `N/D` con denominatore nullo. Con un cambio di proprietario conserva i tentativi individuali e conta una sola volta il task nel totale.

Obiettivi iniziali per valutare il metodo, da calibrare su consegne comparabili.

- Almeno 80% dei task accettati alla prima review tecnica e al massimo 1,5 cicli di correzione medi per task. Un ciclo va dalla richiesta di modifiche alla riconsegna.
- Al massimo 20% di coordinamento sui minuti-agente attivi misurati.
- Zero regressioni osservate dopo l’integrazione, difetti bloccanti aperti, test instabili per concorrenza, duplicazioni introdotte e astrazioni prive di responsabilità dimostrabile.

## Registrare e preparare il passaggio

- Aggiorna la roadmap con stato, dipendenze e riferimenti alle prove. Registra nella specifica i cambiamenti di comportamento, distinguendo proposte e decisioni approvate. Cambia lo stato di un item solo quando la prova soddisfa il suo criterio. Per Buddy, l'accettazione da telefono e le prove di guasto T21 precedono la raccolta reale T22.
- In `WORKLOG.md` indica revisione da usare, modifiche fuori dal tuo perimetro, prova ripetibile, blocchi con responsabile e primo incarico utile. Se è previsto un passaggio di consegne, verifica che patch, test e fixture necessarie siano recuperabili dalla revisione indicata o da un percorso privato tracciato con impronta. Per una consegna di codice, prova dalla stessa base pulita quando possibile. Mostra l'anteprima prima del trasferimento se l'utente l'ha richiesta.
- Se serve un voto, usa 4 punti per correttezza, 3 per evidenza, 2 per perimetro e 1 per riprendibilità. Motiva i cali con riscontri comparabili. Per giudicare il metodo usa anche criteri accettati alla prima review, riaperture e tempo di blocco. I punteggi dei worker descrivono i checkpoint, mentre la consegna dipende dalle prove integrate.

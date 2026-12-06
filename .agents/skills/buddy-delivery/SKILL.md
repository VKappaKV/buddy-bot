---
name: buddy-delivery
description: Coordina incrementi Buddy che coinvolgono più item, una review integrata o un handoff. Usala per decidere dipendenze, delegare lavoro indipendente e aggiornare roadmap e specifica sulla base di prove. Gestisci direttamente le modifiche piccole e autonome.
---

# Consegna Buddy

La regia mantiene il quadro complessivo. Un Luna implementa un incarico circoscritto e un secondo Luna cerca come semplificarne la patch. Sol valuta il risultato integrato contro il prodotto e le prove.

## Preparare il lavoro

1. Leggi `WORKLOG.md`, la sezione corrente della [roadmap Buddy](https://trello.com/c/XoGtpwma), la [specifica](https://trello.com/c/0GewJvjL) e le schede interessate. Verifica revisione, modifiche preesistenti e prova di partenza. Lo storico aiuta a ricostruire decisioni, mentre l'ultima direzione approvata guida il piano.
2. Per ogni item indica risultato osservabile, dipendenze, responsabile, file assegnati e prova di accettazione. Verifica subito la disponibilità dei prerequisiti che possono bloccare un intero percorso. Ogni blocco riporta l'ultimo riscontro, chi può sbloccarlo e l'evento che rende utile ritentare.
3. Distingui sviluppo locale, collaudo nello stage autorizzato e osservazioni del pilota. Registra eventuali simulazioni come prove locali. Tratta lettura, collegamento dell'account, consenso all'uso di un servizio e deploy come azioni con ambiti distinti. Nel dubbio sulle autorizzazioni, prosegui con il lavoro indipendente consentito.

## Delegare e integrare

Avvia normalmente due o tre worker al massimo, quando gli incarichi sono verificabili in modo indipendente. Assegna un solo proprietario per file o contratto in scrittura, oppure usa checkout isolati. Concorda prima interfacce e invarianti condivise. Se un secondo lavoro dipende da un contratto ancora aperto, inizia dal contratto o assegna un'attività indipendente.

Usa `buddy-luna-worker` con GPT-6 Luna e senza ereditare la conversazione. Passa solo obiettivo, revisione o checkout, riferimenti indispensabili, file in scrittura, contratto già deciso, criterio, comando di prova e formato di risposta. Con uno strumento che espone `fork_turns`, usa `none`; seleziona il modello esplicitamente se lo strumento non può scegliere il profilo per nome. Le istruzioni del repo e i permessi del runtime continuano ad applicarsi.

Luna restituisce esito, riferimenti al diff, comandi con risultati e blocco o prossimo passo. La regia valuta i checkpoint rispetto allo stesso criterio. Se un difetto o una regressione comparabile giustifica il subentro, conserva patch e output, interrompi la precedente assegnazione in scrittura e trasferisci solo stato, criterio e prossimo test.

Quando il worker consegna una patch con logica nuova o riorganizzata, passa il risultato a `buddy-luna-skeptic` con GPT-6 Luna e senza cronologia. Fornisci patch, criterio di accettazione, file pertinenti, test e perimetro di scrittura. Il secondo Luna cerca duplicati, astrazioni e rami superflui e applica i tagli verificabili. Dagli la scrittura dopo che il primo worker l'ha rilasciata. Chiedi il delta rispetto alla patch del worker e le prove rieseguite, senza quote di riduzione. Per una modifica banale basta la verifica della regia.

La regia integra e verifica le parti insieme. Affida quindi la review a `buddy-sol-reviewer` con GPT-6.2 Sol. Passa obiettivo originale, requisiti e schede, decisioni già autorizzate, base e diff integrato, prove con esiti e criteri ancora aperti. Se lo strumento consente un fork completo solo con il modello ereditato, usalo quando la regia è già Sol. Altrimenti seleziona Sol con un fork senza cronologia e fornisci il pacchetto completo di review. Il revisore restituisce rilievi ordinati per gravità, criteri soddisfatti, prove mancanti e prossima decisione. La regia decide il passo successivo e fa verificare le correzioni sul nuovo diff.

## Registrare e preparare il passaggio

- Aggiorna la roadmap con stato, dipendenze e riferimenti alle prove. Registra nella specifica i cambiamenti di comportamento, distinguendo proposte e decisioni approvate. Cambia lo stato di un item solo quando la prova soddisfa il suo criterio. Per Buddy, l'accettazione da telefono e le prove di guasto T21 precedono la raccolta reale T22.
- In `WORKLOG.md` indica revisione da usare, modifiche fuori dal tuo perimetro, prova ripetibile, blocchi con responsabile e primo incarico utile. Se è previsto un passaggio di consegne, verifica che patch, test e fixture necessarie siano recuperabili dalla revisione indicata o da un percorso privato tracciato con impronta. Per una consegna di codice, prova dalla stessa base pulita quando possibile. Mostra l'anteprima prima del trasferimento se l'utente l'ha richiesta.
- Se serve un voto, usa 4 punti per correttezza, 3 per evidenza, 2 per perimetro e 1 per riprendibilità. Motiva i cali con riscontri comparabili. Per giudicare il metodo usa anche criteri accettati alla prima review, riaperture e tempo di blocco. I punteggi dei worker descrivono i checkpoint, mentre la consegna dipende dalle prove integrate.

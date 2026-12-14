<script lang="ts">
  import Icon from './Icon.svelte';
  import write from './buddy-chat/assets/buddy-save.webp';
  import listen from './buddy-chat/assets/buddy-listen.webp';
  import read from './buddy-chat/assets/buddy-today.webp';
</script>

<div class="guide">
  <h1>Come funziona <em>Buddy</em></h1>
  <ol role="list">
    <li>
      <img src={write} alt="" width="96" height="96" />
      <div>
        <h2>Scrivi quando vuoi</h2>
        <p>«Ho finito quel libro sul treno. Che finale!» Raccontalo a Buddy su Telegram e lo ritrovi nel diario con l’ora del messaggio.</p>
      </div>
    </li>
    <li>
      <img src={listen} alt="" width="96" height="96" />
      <div>
        <h2>Manda un vocale</h2>
        <p>Puoi anche parlare. Buddy trascrive il vocale e capisce se stai raccontando qualcosa o facendo una domanda.</p>
      </div>
    </li>
    <li>
      <img src={read} alt="" width="96" height="96" />
      <div>
        <h2>Rileggi la giornata</h2>
        <p>«Cosa ho scritto oggi?» Buddy ti risponde in chat con gli appunti in ordine di tempo. La domanda resta fuori dal diario.</p>
      </div>
    </li>
  </ol>

  <a class="action" href="#demo" data-sveltekit-reload>Prova la chat <Icon name="arrow" size={20} /></a>

  <div class="questions">
    <details>
      <summary>Posso già usare Buddy su Telegram?</summary>
      <p>Per ora la prova su Telegram è privata. Qui puoi esplorare la chat senza account. La demo usa un vocale di esempio e si svuota quando ricarichi la pagina.</p>
    </details>
    <details>
      <summary>Come capisce cosa voglio fare?</summary>
      <p>Conta il senso della frase. «Perché oggi mi sento così stanco?» è una riflessione da conservare. «Mi rileggi gli appunti di oggi?» è una richiesta. Nel dubbio Buddy ti chiede cosa preferisci prima di scrivere nel diario.</p>
    </details>
    <details>
      <summary>Come correggo un appunto?</summary>
      <p>Nella demo, apri la pagina di oggi e tocca la matita accanto al testo. Puoi correggere anche una trascrizione. L’appunto mantiene il suo posto e l’ora originale.</p>
    </details>
    <details>
      <summary>Posso tenere una lista di cose da fare?</summary>
      <p>Nella demo prova a scrivere «Devo restituire il libro». Conferma che vuoi aggiungerlo alla lista, poi chiedi «Cosa mi resta da fare?». Quando hai finito, spunta l’attività nella pagina di oggi.</p>
    </details>
    <details>
      <summary>E se voglio rileggere i giorni passati?</summary>
      <p>Su Telegram puoi rileggere una giornata passata o consultare i riepiloghi della settimana e del mese. Nella demo puoi esplorare la giornata di oggi.</p>
    </details>
  </div>
</div>

<style>
  .guide { width: min(100%, 56rem); margin: 0 auto; text-align: center; }
  h1 { font: 500 clamp(2.6rem, 5vw, 3.8rem)/1.04 var(--serif); letter-spacing: -0.05em; text-wrap: balance; }
  em { color: var(--strong); }
  ol { margin: 2rem 0 1.65rem; padding: 0; list-style: none; display: grid; grid-template-columns: repeat(3, 1fr); gap: 1rem; }
  li { border-radius: 1.1rem; background: #f9d1e2; padding: 1.4rem; border: 1px solid #321b2a1c; }
  li:nth-child(2) { background: #d7e7f6; }
  li:nth-child(3) { background: #fae9b9; }
  img { object-fit: contain; margin-bottom: 0.6rem; }
  h2 { font: 500 1.57rem/1.12 var(--serif); letter-spacing: -0.04em; }
  p { font-size: 0.94rem; line-height: 1.55; margin-top: 0.6rem; text-wrap: pretty; }
  .questions { text-align: left; width: min(100%, 39rem); margin: 2rem auto 0; }
  details { border-top: 1px solid var(--line); }
  details:last-child { border-bottom: 1px solid var(--line); }
  summary { display: flex; justify-content: space-between; align-items: center; gap: 1rem; font-weight: 550; padding: 0.8rem 0; cursor: pointer; }
  summary::-webkit-details-marker { display: none; }
  summary::after { content: '+'; font-size: 1.4rem; line-height: 1; font-weight: 400; }
  details[open] summary::after { content: '−'; }
  details p { margin: 0 1.5rem 1rem 0; color: var(--quiet); }
  @media (max-width: 52rem) {
    ol { grid-template-columns: 1fr; gap: 0.7rem; margin-block: 1.35rem; }
    li { display: flex; text-align: left; align-items: center; gap: 0.85rem; padding: 1rem; }
    img { width: 20%; height: auto; margin: 0; }
    h2 { font-size: 1.36rem; }
    p { font-size: 0.89rem; margin-top: 0.35rem; }
    .guide { max-width: 34rem; }
  }
</style>

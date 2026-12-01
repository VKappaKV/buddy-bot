<script lang="ts">
  import { GITHUB_URL, PRESETS, VAULT_ENTRIES, VOICE_TRANSCRIPT, type CaptureMode } from './buddyData';
  import journalArt from './assets/journal-rabbit.webp';

  const steps = [
    { symbol: '✎', title: 'Scrivi dalla chat', description: 'Appunta un pensiero su Telegram o WhatsApp.' },
    { symbol: '∿', title: 'Manda un vocale', description: 'Buddy trascrive la tua registrazione.' },
    { symbol: '▤', title: 'Ritrovalo nel vault', description: 'Rileggi gli appunti nel diario Obsidian.' },
  ] as const;

  const modes = [
    { id: 'text', label: 'Testo' },
    { id: 'voice', label: 'Vocale' },
    { id: 'vault', label: 'Vault' },
  ] as const;

  let mode = $state<CaptureMode>('text');
  let draft = $state('');
  let note = $state('');

  function saveNote(event: SubmitEvent) {
    event.preventDefault();
    const text = draft.trim();
    if (!text) return;
    note = text;
    draft = '';
  }
</script>

<div class="journal">
  <header class="masthead frame">
    <a class="brand" href="/" aria-label="Buddy Bot, home">
      <span class="brand-icon" aria-hidden="true"><span></span></span>
      Buddy Bot
    </a>
    <nav aria-label="Navigazione principale">
      <a href="#come-funziona">Come funziona</a>
      <a href="?style=sketch" data-sveltekit-reload>Altri stili</a>
    </nav>
  </header>

  <main class="frame">
    <section class="hero" aria-labelledby="journal-title">
      <div class="hero-copy">
        <h1 id="journal-title">Un posto per quello che vuoi <em>ricordare.</em></h1>
        <p>Scrivi un appunto o manda un vocale dalla chat. Buddy li raccoglie nel tuo diario Obsidian.</p>
        <a class="action hero-action" href="#demo">Prova il diario <span aria-hidden="true">↓</span></a>
      </div>
      <div class="illustration">
        <img src={journalArt} alt="" width="1312" height="1199" fetchpriority="high" />
      </div>
    </section>

    <ol class="steps" id="come-funziona" aria-label="Come funziona">
      {#each steps as step (step.title)}
        <li>
          <span class="step-symbol" aria-hidden="true">{step.symbol}</span>
          <div>
            <h2>{step.title}</h2>
            <p>{step.description}</p>
          </div>
        </li>
      {/each}
    </ol>

    <section class="demo" id="demo" aria-labelledby="demo-title">
      <div class="demo-heading">
        <h2 id="demo-title">Prova a lasciare una nota.</h2>
        <p>Questa è una demo. Le note restano in questa pagina fino a quando la chiudi o la ricarichi.</p>
      </div>
      <div class="demo-card">
        <div class="modes" role="group" aria-label="Vista della demo">
          {#each modes as item (item.id)}
            <button type="button" aria-pressed={mode === item.id} onclick={() => (mode = item.id)}>
              {item.label}
            </button>
          {/each}
        </div>

        <div class="demo-content">
          {#if mode === 'text'}
            <form onsubmit={saveNote}>
              <label for="journal-note">Nota di prova</label>
              <textarea id="journal-note" rows="3" maxlength="500" bind:value={draft}></textarea>
              <div class="form-actions">
                <button class="example" type="button" onclick={() => (draft = PRESETS[0].input)}>Usa un esempio</button>
                <button class="action" type="submit" disabled={!draft.trim()}>Aggiungi alla demo</button>
              </div>
            </form>
            <div class="paper paper-preview" role="status">
              <h3>Nel diario</h3>
              {#if note}<strong>Nota aggiunta alla demo.</strong><p>{note}</p>
              {:else}<p>Qui vedrai la tua nota.</p>{/if}
            </div>
          {:else if mode === 'voice'}
            <div class="paper paper-full">
              <h3>Trascrizione di esempio</h3>
              <p>{VOICE_TRANSCRIPT}</p>
            </div>
          {:else}
            <div class="paper paper-full">
              <h3>Anteprima del diario</h3>
              {#if note}<p>{note}</p>{/if}
              <p>{VAULT_ENTRIES[1].text}</p>
            </div>
          {/if}
        </div>
      </div>
    </section>
  </main>

  <footer class="masthead frame">
    <span>Buddy Bot</span>
    <a href={GITHUB_URL}>Codice su GitHub <span aria-hidden="true">↗</span></a>
  </footer>
</div>

<style>
  .journal {
    --ink: #261e22;
    --quiet: #5f5256;
    --canvas: #fbf8f2;
    --line: #e3dad3;
    --pink: #f5cad9;
    --lilac: #ebe2f6;
    --yellow: #f6edcb;
    --green: #e7eddc;
    --strong: #512e42;
    --serif: Georgia, 'Times New Roman', serif;
    min-height: 100svh;
    background: var(--canvas);
    color: var(--ink);
    font: 400 1rem/1.6 'Geist Variable', system-ui, sans-serif;
  }

  .frame { width: min(100% - 3.5rem, 74rem); margin-inline: auto; }

  .masthead, nav, .form-actions {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
  }

  .masthead { min-height: 4.5rem; gap: 0 1rem; font-size: 0.875rem; font-weight: 600; }
  nav { gap: clamp(0.65rem, 2.2vw, 1.65rem); }

  .masthead a {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    text-decoration: none;
  }

  .masthead a:hover, .example:hover { text-decoration: underline; text-underline-offset: 0.2em; }
  .brand { gap: 0.55rem; font-size: 1.08rem; }

  .brand-icon {
    display: grid;
    place-items: center;
    width: 1.9rem;
    height: 1.9rem;
    border-radius: 0.45rem;
    background: var(--ink);
  }

  .brand-icon span {
    width: 0.7rem;
    height: 0.94rem;
    border: 1.5px solid var(--canvas);
    border-inline-start-width: 3px;
    border-radius: 0.14rem;
    transform: rotate(-12deg);
  }

  .hero {
    display: grid;
    grid-template-columns: minmax(0, 1.13fr) minmax(0, 1fr);
    min-height: clamp(24rem, 42vw, 31.5rem);
    align-items: center;
    gap: clamp(0.8rem, 3vw, 2.75rem);
    padding: clamp(1.75rem, 5vw, 4rem);
    border: 1px solid #e8b6c8;
    border-radius: 0.75rem;
    background: var(--pink);
  }

  h1, h2, h3 { font-family: var(--serif); text-wrap: balance; }
  p { text-wrap: pretty; }
  h1 {
    font-size: clamp(2.85rem, 6vw, 5.2rem);
    line-height: 0.99;
    letter-spacing: -0.052em;
    font-weight: 500;
  }

  h1 em { color: var(--strong); }
  .hero-copy p { margin-block: 1.35rem 1.65rem; max-width: 36ch; color: #493944; }

  .action {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.75rem;
    min-height: 44px;
    padding: 0.65rem 0.95rem;
    border: 1px solid var(--ink);
    border-radius: 0.35rem;
    background: var(--ink);
    color: #fffaf3;
    font: 600 0.875rem/1.2 'Geist Variable', system-ui, sans-serif;
    text-decoration: none;
    cursor: pointer;
  }

  .hero-action { padding-inline-end: 0.83rem; }
  .action:hover:not(:disabled) { background: var(--strong); }
  .action:disabled { opacity: 0.55; cursor: default; }

  .illustration {
    display: grid;
    place-items: center;
    position: relative;
    isolation: isolate;
    min-width: 0;
  }

  .illustration::before, .illustration::after {
    content: '';
    position: absolute;
    z-index: -1;
    width: 73%;
    height: 61%;
    bottom: 10%;
    border: 1px solid #452d4122;
    border-radius: 0.7rem;
  }

  .illustration::before { background: var(--yellow); transform: translateX(9%) rotate(9deg); }
  .illustration::after { background: var(--lilac); transform: translateX(-8%) rotate(-7deg); }
  .illustration img { display: block; width: min(100%, 25rem); height: auto; }

  .steps {
    display: grid;
    grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr) minmax(0, 1.08fr);
    gap: 0.65rem;
    padding: 0;
    margin: 0.65rem 0 0;
    list-style: none;
    scroll-margin-top: 1rem;
  }

  .steps li {
    display: flex;
    align-items: flex-start;
    gap: 0.8rem;
    padding: 1rem 1.1rem;
    border: 1px solid var(--line);
    border-radius: 0.7rem;
    background: var(--yellow);
  }

  .steps li:nth-child(2) { background: var(--lilac); }
  .steps li:nth-child(3) { background: var(--green); }
  .step-symbol {
    flex: 0 0 1.9rem;
    display: grid;
    place-items: center;
    height: 1.9rem;
    border: 1px solid #51404d55;
    border-radius: 0.32rem;
    font: 500 1.05rem/1 var(--serif);
  }

  .steps h2 { font-size: clamp(1.12rem, 2vw, 1.45rem); line-height: 1.15; }
  .steps p { margin-top: 0.35rem; font-size: 0.875rem; line-height: 1.45; color: #4a3f44; }

  .demo {
    display: grid;
    grid-template-columns: minmax(0, 0.78fr) minmax(0, 1.65fr);
    align-items: start;
    gap: clamp(2rem, 5vw, 4.5rem);
    padding-block: clamp(3rem, 8vw, 6.25rem);
  }

  .demo-heading h2 {
    font-size: clamp(2.1rem, 4.2vw, 3.45rem);
    font-weight: 500;
    letter-spacing: -0.045em;
    line-height: 1.04;
  }

  .demo-heading p { max-width: 34ch; color: var(--quiet); margin-top: 1rem; }

  .demo-card {
    border: 1px solid var(--line);
    border-radius: 0.75rem;
    background: #fffdfa;
  }

  .modes {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem;
    padding: 0.55rem;
    border-bottom: 1px solid var(--line);
  }

  .modes button, .example {
    min-height: 44px;
    padding: 0.45rem 0.75rem;
    border: 0;
    border-radius: 0.4rem;
    background: transparent;
    color: inherit;
    font: 600 0.875rem/1.2 'Geist Variable', system-ui, sans-serif;
    cursor: pointer;
  }

  .modes button[aria-pressed='true'] { background: var(--lilac); }
  .modes button:hover:not([aria-pressed='true']) { background: var(--canvas); }

  .demo-content {
    display: grid;
    grid-template-columns: minmax(0, 1.25fr) minmax(0, 0.85fr);
    gap: 1rem;
    padding: clamp(0.85rem, 2.5vw, 1.4rem);
  }

  form { display: grid; align-content: start; gap: 0.55rem; }
  label { font-weight: 600; font-size: 0.875rem; }
  .form-actions { gap: 0.25rem; }
  .example { padding-inline: 0 0.45rem; }

  textarea {
    width: 100%;
    min-height: 6rem;
    resize: vertical;
    padding: 0.65rem;
    border: 1px solid #a68e8a;
    border-radius: 0.4rem;
    background: var(--canvas);
    color: inherit;
    font: inherit;
  }

  .paper {
    background: var(--yellow);
    border: 1px solid #e7dcb7;
    border-radius: 0.45rem;
    padding: 0.9rem;
    overflow-wrap: anywhere;
  }

  .paper-full { grid-column: 1 / -1; }
  .paper h3 { font-size: 1.2rem; line-height: 1.25; margin-bottom: 0.45rem; }
  .paper p + p { margin-top: 0.65rem; }
  .paper-preview { font-size: 0.875rem; }
  .paper-preview strong { display: block; margin-bottom: 0.35rem; }

  footer { border-top: 1px solid var(--line); }
  footer a { gap: 0.35rem; }

  :is(a, button, textarea):focus-visible { outline: 2px solid #734266; outline-offset: 3px; }

  @media (prefers-reduced-motion: no-preference) {
    .action { transition: background-color 140ms ease, transform 140ms ease; }
    .action:active:not(:disabled) { transform: scale(0.96); }
  }

  @media (max-width: 53rem) {
    .frame { width: calc(100% - 2rem); }
    .demo { grid-template-columns: 1fr; }
    .steps li { flex-direction: column; }
  }

  @media (max-width: 39rem) {
    .masthead { min-height: 3.75rem; }
    .hero, .steps, .demo-content { grid-template-columns: 1fr; }
    .hero { gap: 1.6rem; padding: 1.45rem 1.1rem; }
    h1 { font-size: clamp(2.35rem, 10.1vw, 3.6rem); max-width: 14ch; }
    .illustration img { width: min(78%, 16rem); }
    .steps li { flex-direction: row; }
  }
</style>


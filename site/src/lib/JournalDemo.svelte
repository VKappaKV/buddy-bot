<script lang="ts">
  import { GITHUB_URL } from './buddyData';
  import brandIcon from './assets/buddy-brand.png';
  import journalArt from './assets/journal-rabbit.webp';
  import ChatThread from './buddy-chat/ChatThread.svelte';

  const steps = [
    { symbol: '✎', title: 'Scrivi in chat', description: 'Manda un appunto a Buddy su Telegram.' },
    { symbol: '∿', title: 'Detta un pensiero', description: 'Se mandi un vocale, Buddy lo trascrive.' },
    { symbol: '▤', title: 'Rileggi la nota di oggi', description: 'Scrivi /oggi in chat per ritrovare appunti e trascrizioni.' },
  ] as const;
</script>

<div class="journal" id="inizio">
  <header class="masthead frame">
    <a class="brand" href="#inizio" aria-label="Buddy Bot, inizio" data-sveltekit-reload>
      <img class="brand-icon" src={brandIcon} alt="" width="31" height="31" />
      Buddy Bot
    </a>
    <nav aria-label="Navigazione principale">
      <a href="#come-funziona" data-sveltekit-reload>Come funziona</a>
    </nav>
  </header>

  <main class="frame stage">
    <section class="splash" aria-labelledby="journal-title">
      <div class="cover">
        <img class="cover-art" src={journalArt} alt="" width="1312" height="1199" fetchpriority="high" />
        <h1 id="journal-title">Dalla chat <em>al tuo diario.</em></h1>
        <p>Manda un appunto o un vocale. Buddy li raccoglie nella nota di oggi.</p>
        <a class="action splash-action" href="#demo" data-sveltekit-reload>
          Prova la chat <span aria-hidden="true">→</span>
        </a>
      </div>
    </section>

    <section class="panel info" id="come-funziona" tabindex="-1" aria-labelledby="info-title">
      <a class="back" href="#inizio" data-sveltekit-reload><span aria-hidden="true">←</span> Inizio</a>
      <h1 class="panel-title" id="info-title">Come funziona Buddy</h1>
      <ol class="steps" role="list">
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
      <a class="action" href="#demo" data-sveltekit-reload>
        Prova la chat <span aria-hidden="true">→</span>
      </a>
    </section>

    <section class="panel demo" id="demo" tabindex="-1" aria-label="Demo di Buddy">
      <a class="back" href="#inizio" data-sveltekit-reload><span aria-hidden="true">←</span> Inizio</a>
      <div class="demo-chat buddy-chat-theme">
        <ChatThread />
      </div>
      <p class="demo-note">Gli appunti di prova restano in questa scheda.</p>
    </section>
  </main>

  <footer class="masthead frame">
    <a href={GITHUB_URL}>Codice su GitHub <span aria-hidden="true">↗</span></a>
  </footer>
</div>

<style>
  :global(*, *::before, *::after) {
    box-sizing: border-box;
  }

  :global(body) {
    margin: 0;
    font-synthesis: none;
    -webkit-font-smoothing: antialiased;
  }

  :global(h1, h2, h3, p, dl, dd) {
    margin: 0;
  }

  :global(a) {
    color: inherit;
  }

  .journal {
    --ink: #321b2a;
    --quiet: #624858;
    --canvas: #faf6f2;
    --line: #e6d9db;
    --pink: #f7c7dc;
    --blue: #c9ddef;
    --apricot: #f2bca9;
    --yellow: #f4e4ae;
    --strong: #5b2b47;
    --serif: Georgia, 'Times New Roman', serif;
    --ease-out: cubic-bezier(0.23, 1, 0.32, 1);
    display: grid;
    grid-template-rows: auto 1fr auto;
    min-block-size: 100svh;
    background: var(--canvas);
    color: var(--ink);
    font: 400 1rem/1.6 'Geist Variable', system-ui, sans-serif;
  }

  .frame { width: min(100% - 3.5rem, 74rem); margin-inline: auto; }

  .masthead, nav {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
  }

  .masthead { min-height: 4rem; gap: 0 1rem; font-size: 0.875rem; font-weight: 600; }
  nav { gap: clamp(0.65rem, 2.2vw, 1.65rem); }

  .masthead a, .back {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    text-decoration: none;
  }

  .brand { gap: 0.55rem; font-size: 1.08rem; }

  .brand-icon {
    display: block;
    width: 1.9rem;
    height: 1.9rem;
    border-radius: 0.45rem;
  }

  .stage {
    display: grid;
    place-items: center;
    padding-block: clamp(1rem, 3svh, 2rem);
  }

  .panel { width: 100%; }
  .panel:not(:target), .stage:has(> .panel:target) > .splash { display: none; }

  .splash {
    --card-radius: 1.05rem;
    position: relative;
    isolation: isolate;
    width: min(100% - 1.3rem, 27.5rem);
  }

  .cover {
    display: grid;
    justify-items: center;
    gap: clamp(0.85rem, 2svh, 1.15rem);
    padding: clamp(1.35rem, 4svh, 2.1rem) clamp(1rem, 5vw, 2.5rem);
    border: 1px solid #e2a8c3;
    border-radius: var(--card-radius);
    background: var(--pink);
    box-shadow: 0 18px 34px -18px #3b1a2e45;
    text-align: center;
  }

  .splash::before, .splash::after {
    content: '';
    position: absolute;
    z-index: -1;
    inset: 3% 0;
    border: 1px solid #321b2a26;
    border-radius: var(--card-radius);
    pointer-events: none;
  }

  .splash::before { background: var(--blue); transform: translateX(-8px) rotate(-2.2deg); }
  .splash::after { background: var(--apricot); transform: translateX(8px) rotate(2.2deg); }

  .cover-art {
    display: block;
    width: min(100%, clamp(7rem, 29svh, 13rem));
    height: auto;
  }

  h1, h2 { font-family: var(--serif); text-wrap: balance; }
  p { text-wrap: pretty; }
  #journal-title {
    font-size: clamp(2.5rem, 1.7rem + 4vw, 3.8rem);
    line-height: 0.97;
    letter-spacing: -0.05em;
    font-weight: 500;
  }

  #journal-title em { display: block; color: var(--strong); }
  .cover p { max-width: 28ch; color: #52364a; line-height: 1.5; }

  .action {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.75rem;
    min-height: 44px;
    padding: 0.65rem 0.95rem;
    border: 1px solid var(--ink);
    border-radius: 0.6rem;
    background: var(--ink);
    color: #fffaf3;
    font: 600 0.875rem/1.2 'Geist Variable', system-ui, sans-serif;
    text-decoration: none;
    cursor: pointer;
    transition: background-color 140ms ease;
  }

  .splash-action { border-radius: 999px; padding-inline: 1.1rem 0.95rem; }

  .back {
    gap: 0.45rem;
    color: var(--strong);
    font-size: 0.875rem;
    font-weight: 600;
  }

  .info {
    display: grid;
    justify-items: start;
    gap: 1rem;
    max-width: 54rem;
  }

  .steps {
    display: grid;
    grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr) minmax(0, 1.08fr);
    gap: 0.65rem;
    padding: 0;
    margin: 0;
    list-style: none;
  }

  .steps li {
    display: flex;
    align-items: flex-start;
    gap: 0.8rem;
    padding: 1rem 1.1rem;
    border: 1px solid var(--line);
    border-radius: 0.7rem;
    background: var(--pink);
  }

  .steps li:nth-child(2) { background: var(--blue); }
  .steps li:nth-child(3) { background: var(--yellow); }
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
    --chat-height: clamp(16rem, calc(100dvh - 13rem - clamp(2rem, 6dvh, 4rem)), 41rem);
    display: grid;
    gap: 0.35rem;
    width: min(100%, max(19rem, calc(var(--chat-height) * 0.75)));
  }

  .demo .back { justify-self: start; }
  .demo-chat { block-size: var(--chat-height); container-type: inline-size; }
  .demo-note { color: var(--quiet); font-size: 0.78rem; }

  .panel-title {
    font-size: clamp(2.1rem, 4.2vw, 3.45rem);
    font-weight: 500;
    letter-spacing: -0.045em;
    line-height: 1.04;
  }

  footer.masthead { min-height: 3rem; justify-content: flex-end; color: var(--quiet); }
  footer a { gap: 0.35rem; }

  a:focus-visible { outline: 2px solid #734266; outline-offset: 3px; }

  @media (hover: hover) and (pointer: fine) {
    .masthead a:hover, .back:hover {
      text-decoration: underline;
      text-underline-offset: 0.2em;
    }

    .action:hover { background: var(--strong); }
  }

  @media (prefers-reduced-motion: no-preference) {
    .cover-art { animation: settle 280ms var(--ease-out) both; }
    .panel:target :is(.demo-chat, .steps) { animation: settle 180ms var(--ease-out) both; }
    .action { transition: background-color 140ms ease, transform 140ms var(--ease-out); }
    .action:active { transform: scale(0.97); }

    @keyframes settle {
      from { opacity: 0.65; transform: translateY(5px); }
      to { opacity: 1; transform: translateY(0); }
    }

  }

  @media (max-width: 53rem) {
    .frame { width: calc(100% - 2rem); }
    .steps li { flex-direction: column; }
  }

  @media (max-width: 39rem) {
    .masthead { min-height: 3.5rem; }
    .steps { grid-template-columns: 1fr; }
    .steps li { flex-direction: row; }
  }

  @media (max-width: 23rem) {
    .masthead { gap: 0 0.45rem; font-size: 0.8125rem; }
    .brand { gap: 0.45rem; font-size: 1rem; }
    .brand-icon { width: 1.75rem; height: 1.75rem; }
  }

  @media (max-height: 36rem) {
    .cover { gap: 0.75rem; padding-block: 1.25rem; }
  }
</style>


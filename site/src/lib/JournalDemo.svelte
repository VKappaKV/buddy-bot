<script lang="ts">
  import { GITHUB_URL, VOICE_TRANSCRIPT } from './buddyData';
  import brandIcon from './assets/buddy-brand.png';
  import journalArt from './assets/journal-rabbit.webp';
  import ChatThread from './buddy-chat/ChatThread.svelte';
  import Guide from './Guide.svelte';
  import Icon from './Icon.svelte';
  import Waveform from './Waveform.svelte';
</script>

<div class="journal" id="inizio">
  <header class="masthead frame">
    <a class="brand" href="#inizio" aria-label="Buddy Bot, inizio" data-sveltekit-reload>
      <img src={brandIcon} alt="" width="36" height="36" />
      Buddy Bot
    </a>
    <nav aria-label="Navigazione principale">
      <a class="how" href="#come-funziona" data-sveltekit-reload><Icon name="book" /> Come funziona</a>
      <a class="home" href="#inizio" data-sveltekit-reload><Icon name="back" /> Inizio</a>
    </nav>
  </header>

  <main class="frame stage">
    <section class="splash" aria-labelledby="journal-title">
      <div class="sample voice" aria-hidden="true">
        <div class="record">
          <span><Icon name="mic" size={23} /></span>
          <Waveform />
          <small>0:05</small>
        </div>
        <svg class="arrow" viewBox="0 0 124 72" fill="none">
          <path d="M5 4c6 41 62 71 110 43m-20-5 22 4-10 18" />
        </svg>
      </div>
      <div class="cover">
        <div class="art">
          <img src={journalArt} alt="" width="1312" height="1199" fetchpriority="high" />
          <svg class="rays" viewBox="0 0 50 50" fill="none" aria-hidden="true">
            <path d="M37 18 32 5M25 25 10 14M20 37 6 36" />
          </svg>
        </div>
        <h1 id="journal-title">Dalla chat <em>al tuo diario.</em></h1>
        <p>Racconta la giornata a Buddy su Telegram. Per rileggerla, basta chiedere.</p>
        <a class="action" href="#demo" data-sveltekit-reload>
          Prova la chat <Icon name="arrow" size={20} />
        </a>
      </div>
      <div class="sample memo" aria-hidden="true">
        <svg class="arrow" viewBox="0 0 124 72" fill="none">
          <path d="M5 17C45-3 109 4 113 62M98 48l15 16 8-20" />
        </svg>
        <div class="memo-head"><em>Oggi</em><small>08:12</small></div>
        <p>{VOICE_TRANSCRIPT}</p>
      </div>
    </section>

    <section class="panel" id="come-funziona" tabindex="-1" aria-label="Come funziona Buddy">
      <Guide />
    </section>

    <section class="panel" id="demo" tabindex="-1" aria-label="Demo di Buddy">
      <ChatThread />
    </section>
  </main>

  <footer class="masthead frame">
    <span><Icon name="telegram" size={17} /> In prova privata su Telegram</span>
    <a href={GITHUB_URL}>GitHub <Icon name="external" size={15} /></a>
  </footer>
</div>

<style>
  :global(*, *::before, *::after) { box-sizing: border-box; }
  :global(body) {
    margin: 0;
    background: #faf6f2;
    font-synthesis: none;
    -webkit-font-smoothing: antialiased;
  }
  :global(h1, h2, h3, p, blockquote) { margin: 0; }
  :global(a) { color: inherit; }
  :global(button, textarea) { font: inherit; color: inherit; }
  :global(button) { cursor: pointer; border: 0; padding: 0; background: none; }
  :global(:is(a, button, summary, textarea, [tabindex="0"]):focus-visible) {
    outline: 2px solid #884269;
    outline-offset: 3px;
  }
  :global(button, a, summary) { touch-action: manipulation; }
  :global(svg) { flex-shrink: 0; }
  .journal {
    --ink: #321b2a;
    --quiet: #664f5b;
    --line: #e6d9db;
    --pink: #f7c7dc;
    --blue: #c9ddef;
    --apricot: #f6bfa6;
    --paper: #fffdf9;
    --strong: #602e4b;
    --serif: Georgia, 'Times New Roman', serif;
    --ease-out: cubic-bezier(0.23, 1, 0.32, 1);
    display: grid;
    grid-template-rows: auto 1fr auto;
    min-height: 100svh;
    color: var(--ink);
    font: 400 1rem/1.5 'Geist Variable', system-ui, sans-serif;
  }

  .frame { width: min(100% - 6rem, 76rem); margin-inline: auto; }
  .masthead, .masthead a, footer span {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }
  .masthead { min-height: 5.5rem; justify-content: space-between; font-size: 0.93rem; font-weight: 550; }
  .masthead a { min-height: 44px; text-decoration: none; }
  .masthead .brand { gap: 0.62rem; font-size: 1.28rem; font-weight: 700; letter-spacing: -0.045em; }
  .brand img { border-radius: 0.65rem; }
  footer.masthead { min-height: 4.5rem; color: var(--quiet); font-size: 0.82rem; font-weight: 450; }
  footer.masthead a { gap: 0.2rem; }
  .stage { display: grid; grid-template-columns: minmax(0, 1fr); place-items: center; padding-block: 1.35rem; }
  .panel { width: 100%; outline: none; scroll-margin-top: 6rem; }
  .panel:not(:target), .journal:has(.panel:target) :is(.splash, footer),
  .journal:not(:has(.panel:target)) .home,
  .journal:has(#come-funziona:target) .how { display: none; }
  nav { display: flex; gap: 1.6rem; }
  .journal:has(.panel:target) .stage { padding-block: 0.5rem 2rem; }

  .splash {
    --radius: 1.35rem;
    position: relative;
    isolation: isolate;
    width: min(100% - 2.25rem, 28.5rem);
    text-align: center;
  }
  .cover, .splash::before, .splash::after {
    border: 1px solid #46193430;
    border-radius: var(--radius);
    box-shadow: inset 0 1px 0 #ffffff66, 0 3px 4px #46193409, 0 20px 34px -18px #3b1a2e3b;
  }
  .cover {
    display: grid;
    justify-items: center;
    gap: clamp(1rem, 2.35svh, 1.5rem);
    padding: clamp(1.5rem, 4svh, 2.5rem) 1.25rem clamp(2rem, 5svh, 3rem);
    background: var(--pink);
  }
  .splash::before, .splash::after {
    content: '';
    position: absolute;
    z-index: -1;
    inset: 4.5% 0;
    pointer-events: none;
  }
  .splash::before { background: var(--blue); transform: translateX(-3.4%) rotate(-5deg); }
  .splash::after { background: var(--apricot); transform: translateX(3.4%) rotate(5deg); }
  .art { position: relative; width: min(72%, clamp(9rem, 27svh, 14rem)); }
  .art img { display: block; width: 100%; height: auto; }
  .rays, .arrow { position: absolute; stroke: var(--ink); stroke-linecap: round; stroke-linejoin: round; }
  .rays { width: 18%; left: 3%; top: 21%; stroke-width: 3; }
  h1 {
    font: 500 clamp(2.55rem, 14vw, 4.25rem)/0.96 var(--serif);
    letter-spacing: -0.055em;
  }
  h1 em { display: block; color: var(--strong); }
  .cover p { max-width: 21rem; text-wrap: balance; color: #52364a; font-size: 1.06rem; }
  :global(.journal .action) {
    display: inline-flex;
    align-items: center;
    gap: 0.9rem;
    min-height: 3.25rem;
    padding: 0.8rem 1.35rem 0.8rem 1.55rem;
    border-radius: 999px;
    background: var(--ink);
    color: #fffaf3;
    font-weight: 600;
    text-decoration: none;
    box-shadow: 0 4px 8px #40183015;
  }
  .cover .action { margin-top: 0.3rem; }

  .sample { position: absolute; pointer-events: none; }
  .sample small { font: 500 0.8rem 'Geist Variable', sans-serif; font-variant-numeric: tabular-nums; }
  .arrow { width: 7rem; stroke-width: 2; }
  .voice {
    right: calc(100% + clamp(3rem, 6vw, 6.5rem));
    top: 27%;
    transform: rotate(-8deg);
  }
  .record {
    display: flex;
    align-items: center;
    gap: 0.7rem;
    background: #e0edfa;
    border: 1px solid #bdcede;
    border-radius: 1.6rem 1.6rem 1.6rem 0.42rem;
    color: #364861;
    padding: 0.77rem 1.1rem 0.77rem 0.85rem;
    box-shadow: 0 8px 13px -7px #3a37462b;
  }
  .record span {
    display: grid;
    place-items: center;
    width: 2.5rem;
    height: 2.5rem;
    background: #bacfe9;
    border-radius: 50%;
  }
  .voice .arrow { right: -2.35rem; top: calc(100% + 1.1rem); }
  .memo {
    left: calc(100% + clamp(3rem, 6vw, 6.5rem));
    bottom: 20%;
    transform: rotate(7deg);
    text-align: left;
    width: 13.25rem;
    padding: 1.4rem 1.25rem;
    background: #fae9ac;
    border: 1px solid #e8d591;
    border-radius: 0.27rem 0.27rem 0.9rem 0.27rem;
    box-shadow: 1px 10px 16px -8px #62402336;
    font: italic 1.24rem/1.42 var(--serif);
  }
  .memo::before {
    content: '';
    position: absolute;
    left: 29%;
    top: -0.7rem;
    width: 42%;
    height: 1.5rem;
    background: #f4b69bc2;
    transform: rotate(-12deg);
    clip-path: polygon(0 0,100% 0,98% 20%,100% 33%,98% 54%,100% 75%,98% 100%,0 100%,2% 73%,0 56%,2% 34%);
  }
  .memo-head { display: flex; align-items: baseline; justify-content: space-between; margin-bottom: 0.45rem; }
  .memo-head em { font-size: 1.5rem; font-weight: 700; letter-spacing: -0.04em; }
  .memo-head small { color: #755e45; }
  .memo p { background: repeating-linear-gradient(transparent 0 calc(1.42em - 1px), #88602e38 0 1.42em); }
  .memo .arrow { left: -3rem; bottom: calc(100% + 2.2rem); }
  @media (hover: hover) {
    .masthead a:hover { color: var(--strong); text-decoration: underline; text-underline-offset: 0.25em; }
    :global(.journal .action:hover) { background: var(--strong); }
  }
  @media (prefers-reduced-motion: no-preference) {
    .splash, .panel:target { animation: settle 320ms var(--ease-out); }
    :global(.journal .action), :global(.action svg) { transition: 180ms var(--ease-out); }
    :global(.action:hover svg) { transform: translateX(3px); }
    :global(.journal .action:active) { transform: scale(0.97); }
    @keyframes settle { from { opacity: 0.45; transform: translateY(7px); } }
  }
  @media (max-width: 74rem) {
    .sample { scale: 0.82; }
    .voice { right: calc(100% + 2.5rem); }
    .memo { left: calc(100% + 2.5rem); }
  }
  @media (max-width: 64rem) {
    .sample { display: none; }
    .frame { width: calc(100% - 3rem); }
  }
  @media (max-width: 38rem) {
    .frame { width: calc(100% - 2rem); }
    .masthead, footer.masthead { min-height: 4rem; }
    .masthead { font-size: 0.86rem; }
    .masthead .brand { font-size: 1.08rem; gap: 0.42rem; }
    .brand img { width: 31px; height: 31px; }
    nav { gap: 1rem; }
    footer.masthead { font-size: 0.74rem; }
    .cover { padding-inline: 1rem; }
    .cover p { font-size: 1rem; }
    .splash::before { transform: translateX(-2.2%) rotate(-3deg); }
    .splash::after { transform: translateX(2.2%) rotate(3deg); }
    .journal:has(#demo:target) .home { display: none; }
    .journal:has(#demo:target) .stage { padding-block: 0 0.75rem; }
  }
  @media (max-height: 49rem) {
    .masthead { min-height: 4rem; }
    footer.masthead { min-height: 3.5rem; }
    .cover { gap: 0.85rem; padding-block: 1.35rem 1.65rem; }
    .art { width: min(65%, 23svh, 11rem); }
    h1 { font-size: min(13.5vw, 3.7rem); }
  }
  @media (max-height: 38rem) {
    .stage { padding-block: 0.6rem; }
    .cover { padding-block: 1rem; }
  }
</style>

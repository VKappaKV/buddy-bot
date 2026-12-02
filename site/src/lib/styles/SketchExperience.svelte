<script lang="ts">
  import SketchCompanion from './SketchCompanion.svelte';
  import {
    EQ_BARS,
    GITHUB_URL,
    PRESETS,
    SPECS,
    VAULT_ENTRIES,
    VOICE_TRANSCRIPT,
    type CaptureMode,
    type Polarity,
    type View,
  } from '../buddyData';
  import { getXNormFromEvent, playClick, playHover, playTick, playToggle } from '../haptics';

  interface Props {
    view: View;
    polarity: Polarity;
    fxEnabled: boolean;
    sfxEnabled: boolean;
    captureMode: CaptureMode;
    capturing: boolean;
    liveLatency: number;
    selectedPreset: number;
    customSent: string | null;
    voicePlaying: boolean;
    onOpenView: (next: View, event?: Event) => void;
    onModeChange: (next: CaptureMode) => void;
    onSubmitNote: (note: string, xNorm: number) => void;
    onSelectPreset: (index: number, xNorm: number) => void;
    onToggleVoice: (xNorm: number) => void;
    onToggleSfx: (event: MouseEvent) => void;
    onToggleFx: (event: MouseEvent) => void;
    onTogglePolarity: (event: MouseEvent) => void;
  }

  let {
    view,
    polarity,
    fxEnabled,
    sfxEnabled,
    captureMode,
    capturing,
    liveLatency,
    selectedPreset,
    customSent,
    voicePlaying,
    onOpenView,
    onModeChange,
    onSubmitNote,
    onSelectPreset,
    onToggleVoice,
    onToggleSfx,
    onToggleFx,
    onTogglePolarity,
  }: Props = $props();

  let draft = $state('');

  const activeTextNote = $derived(customSent ?? PRESETS[selectedPreset].input);
  const activeReceipt = $derived(
    customSent ? 'Annotazione salvata · 2026-11-24.md' : PRESETS[selectedPreset].receipt
  );

  function submitQuickNote(event: SubmitEvent) {
    event.preventDefault();
    const cleaned = draft.trim();
    if (!cleaned) return;
    onSubmitNote(cleaned, getXNormFromEvent(event));
    draft = '';
  }
</script>

<div class="sketch-screen" data-theme={polarity} data-fx={fxEnabled ? 'on' : 'off'}>
  <!-- TOP BAR -->
  <header class="s-pad s-topbar">
    <button
      type="button"
      class="s-brand"
      onpointerenter={(e) => playHover(getXNormFromEvent(e))}
      onclick={(e) => onOpenView('splash', e)}
    >
      <!-- Tiny hand-inked pocket-notebook mark -->
      <svg class="s-brand-mark" viewBox="0 0 22 22" fill="none" aria-hidden="true">
        <rect
          x="3.5"
          y="2.5"
          width="15"
          height="17"
          rx="2.5"
          stroke="currentColor"
          stroke-width="1.6"
        />
        <line x1="7.5" y1="3" x2="7.5" y2="19" stroke="currentColor" stroke-width="1.3" opacity="0.5" />
        <circle cx="13" cy="9.5" r="1.2" fill="var(--s-terracotta)" />
        <path
          d="M11 13.5 Q13 15 15 13.5"
          stroke="currentColor"
          stroke-width="1.3"
          stroke-linecap="round"
        />
      </svg>
      <span>Buddy Bot</span>
    </button>

    <nav class="s-nav" aria-label="Navigazione principale">
      <button
        type="button"
        class="s-nav-link"
        class:active={view === 'info'}
        onpointerenter={(e) => playHover(getXNormFromEvent(e))}
        onclick={(e) => onOpenView(view === 'info' ? 'splash' : 'info', e)}
      >
        {view === 'info' ? 'Chiudi' : 'Come funziona'}
      </button>
      <a
        class="s-nav-link"
        href={GITHUB_URL}
        target="_blank"
        rel="noreferrer"
        onpointerenter={(e) => playHover(getXNormFromEvent(e))}
        onclick={(e) => playClick(getXNormFromEvent(e))}
      >
        Codice ↗
      </a>
    </nav>
  </header>

  <!-- MAIN STAGE -->
  <main id="main-stage" class="s-pad s-main">
    {#if view === 'splash'}
      <section class="s-splash" aria-labelledby="sketch-brand-title">
        <SketchCompanion
          {view}
          mode={captureMode}
          {capturing}
          {voicePlaying}
          {fxEnabled}
          size="hero"
        />

        <div class="s-hero-text">
          <h1 id="sketch-brand-title" class="s-headline">
            Un
            <span class="s-underlined">
              <em>compagno discreto</em>
              <svg
                class="s-underline-svg"
                viewBox="0 0 220 14"
                preserveAspectRatio="none"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="M3 10 C56 3, 148 4, 217 9"
                  stroke="var(--s-terracotta)"
                  stroke-width="2.6"
                  stroke-linecap="round"
                />
              </svg>
            </span>
            per il tuo diario.
          </h1>

          <p class="s-lead">
            Mandi un appunto o un vocale su Telegram e WhatsApp. Buddy lo trascrive, collega commit
            e attività, e aggiorna il tuo vault Obsidian preservando ogni tua modifica.
          </p>
        </div>

        <div class="s-cta-row">
          <button
            type="button"
            class="s-primary-btn"
            onpointerenter={(e) => playHover(getXNormFromEvent(e))}
            onclick={(e) => onOpenView('core', e)}
          >
            <span>Prova la cattura</span>
            <span class="s-arrow" aria-hidden="true">→</span>
          </button>

          <button
            type="button"
            class="s-ghost-btn"
            onpointerenter={(e) => playHover(getXNormFromEvent(e))}
            onclick={(e) => onOpenView('info', e)}
          >
            Come funziona
          </button>
        </div>

        <ul class="s-channel-bar" aria-label="Integrazioni supportate">
          <li>Telegram</li>
          <li aria-hidden="true" class="s-dot-sep">·</li>
          <li>WhatsApp</li>
          <li aria-hidden="true" class="s-dot-sep">·</li>
          <li>GitHub &amp; Linear</li>
          <li aria-hidden="true" class="s-dot-sep">·</li>
          <li>Obsidian Vault</li>
        </ul>
      </section>
    {:else if view === 'core'}
      <section class="s-core" aria-labelledby="sketch-core-title">
        <div class="s-core-head">
          <div>
            <h1 id="sketch-core-title">Taccuino di cattura</h1>
            <p class="s-core-sub">Scrivi una nota o passa fra vocale e vault per vedere il flusso.</p>
          </div>
          <button
            type="button"
            class="s-nav-link"
            onpointerenter={(e) => playHover(getXNormFromEvent(e))}
            onclick={(e) => onOpenView('splash', e)}
          >
            ← Panoramica
          </button>
        </div>

        <div class="s-core-grid">
          <!-- LEFT: Tactile Stationery Capture Sheet -->
          <div class="s-sheet">
            <div class="s-sheet-header">
              <div class="s-tabs" role="tablist" aria-label="Modalità di cattura">
                <button
                  type="button"
                  role="tab"
                  aria-selected={captureMode === 'text'}
                  class="s-tab"
                  class:active={captureMode === 'text'}
                  onpointerenter={(e) => playHover(getXNormFromEvent(e))}
                  onclick={(e) => {
                    playClick(getXNormFromEvent(e));
                    onModeChange('text');
                  }}
                >
                  <svg class="s-tab-ico" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path
                      d="M2.5 13.5 L4 9.5 L11.5 2 L14 4.5 L6.5 12 Z"
                      stroke="currentColor"
                      stroke-width="1.4"
                      stroke-linejoin="round"
                    />
                  </svg>
                  <span>Testo</span>
                </button>

                <button
                  type="button"
                  role="tab"
                  aria-selected={captureMode === 'voice'}
                  class="s-tab"
                  class:active={captureMode === 'voice'}
                  onpointerenter={(e) => playHover(getXNormFromEvent(e))}
                  onclick={(e) => {
                    playClick(getXNormFromEvent(e));
                    onModeChange('voice');
                  }}
                >
                  <svg class="s-tab-ico" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <rect x="5.5" y="2" width="5" height="8" rx="2.5" stroke="currentColor" stroke-width="1.4" />
                    <path
                      d="M3.5 8 C3.5 10.6, 5.5 12.2, 8 12.2 C10.5 12.2, 12.5 10.6, 12.5 8 M8 12.2 L8 14.5"
                      stroke="currentColor"
                      stroke-width="1.4"
                      stroke-linecap="round"
                    />
                  </svg>
                  <span>Vocale</span>
                </button>

                <button
                  type="button"
                  role="tab"
                  aria-selected={captureMode === 'vault'}
                  class="s-tab"
                  class:active={captureMode === 'vault'}
                  onpointerenter={(e) => playHover(getXNormFromEvent(e))}
                  onclick={(e) => {
                    playClick(getXNormFromEvent(e));
                    onModeChange('vault');
                  }}
                >
                  <svg class="s-tab-ico" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <polygon
                      points="8,1.5 13.5,5.5 11.2,14 4.8,14 2.5,5.5"
                      stroke="currentColor"
                      stroke-width="1.4"
                      stroke-linejoin="round"
                    />
                  </svg>
                  <span>Vault</span>
                </button>
              </div>

              <span class="s-status" class:hot={capturing}>
                <span class="s-status-dot" aria-hidden="true"></span>
                {capturing ? 'Salvataggio...' : `${liveLatency} ms`}
              </span>
            </div>

            <div class="s-stage" role="tabpanel">
              {#if captureMode === 'text'}
                <div class="s-thread">
                  <div class="s-msg s-msg--user">
                    <span class="s-who">Tu · Telegram</span>
                    <p>{activeTextNote}</p>
                  </div>

                  <div class="s-msg s-msg--bot">
                    <div class="s-msg-top">
                      <span class="s-who">Buddy</span>
                      <span class="s-saved-badge" class:hot={capturing}>
                        {capturing ? 'Sincronizzo' : 'Salvato'}
                      </span>
                    </div>
                    <p class="s-receipt">{activeReceipt}</p>
                  </div>
                </div>

                <form class="s-composer" onsubmit={submitQuickNote}>
                  <input
                    type="text"
                    bind:value={draft}
                    placeholder="Annota un pensiero al volo..."
                    aria-label="Scrivi un appunto di prova"
                    maxlength="120"
                    onkeydown={(e) => {
                      if (e.key.length === 1) playTick(draft.length, 0.35, false);
                    }}
                  />
                  <button
                    type="submit"
                    class="s-send-btn"
                    onpointerenter={(e) => playHover(getXNormFromEvent(e))}
                  >
                    Invia
                  </button>
                </form>

                <div class="s-presets">
                  <span class="s-presets-label">Esempi:</span>
                  {#each PRESETS as preset, i (preset.label)}
                    <button
                      type="button"
                      class="s-preset-pill"
                      class:selected={customSent === null && selectedPreset === i}
                      onpointerenter={(e) => playHover(getXNormFromEvent(e))}
                      onclick={(e) => onSelectPreset(i, getXNormFromEvent(e))}
                    >
                      {preset.label}
                    </button>
                  {/each}
                </div>
              {:else if captureMode === 'voice'}
                <div class="s-voice">
                  <div class="s-audio-row">
                    <button
                      type="button"
                      class="s-play-btn"
                      aria-label={voicePlaying ? 'Metti in pausa vocale' : 'Riproduci vocale'}
                      aria-pressed={voicePlaying}
                      onpointerenter={(e) => playHover(getXNormFromEvent(e))}
                      onclick={(e) => {
                        const xNorm = getXNormFromEvent(e);
                        playToggle(!voicePlaying, xNorm);
                        onToggleVoice(xNorm);
                      }}
                    >
                      {voicePlaying ? '❚❚' : '▶'}
                    </button>

                    <div class="s-wave" class:playing={voicePlaying && fxEnabled} aria-hidden="true">
                      {#each EQ_BARS as height, i (i)}
                        <span
                          role="presentation"
                          class="s-wave-bar"
                          class:accent={i % 4 === 1}
                          style={`--h: ${height}%; --d: ${(i % 5) * 125}ms;`}
                          onpointerenter={(e) => playTick(i, getXNormFromEvent(e), false)}
                        ></span>
                      {/each}
                    </div>

                    <span class="s-duration">0:14</span>
                  </div>

                  <blockquote class="s-quote">
                    “{VOICE_TRANSCRIPT}”
                  </blockquote>

                  <p class="s-voice-meta">
                    Vocale Opus archiviato in R2 cifrato · trascritto e collegato al diario.
                  </p>
                </div>
              {:else}
                <div class="s-vault">
                  <div class="s-vault-bar">
                    <span class="s-vault-path">vault/daily/2026-11-24.md</span>
                    <span class="s-vault-safe">Modifiche manuali tutelate</span>
                  </div>

                  <ol class="s-md-sheet" aria-label="Righe del diario Obsidian">
                    {#each VAULT_ENTRIES as entry, i (entry.line)}
                      <li
                        class="s-md-row"
                        onpointerenter={(e) => playTick(i, getXNormFromEvent(e), false)}
                      >
                        <span class="s-md-num">{entry.line}</span>
                        <code>{entry.text}</code>
                      </li>
                    {/each}
                  </ol>
                </div>
              {/if}
            </div>
          </div>

          <!-- RIGHT: Editorial Companion & Calm 3-Step Flow -->
          <aside class="s-side-panel" aria-label="Compagno e passaggi del flusso">
            <SketchCompanion
              {view}
              mode={captureMode}
              {capturing}
              {voicePlaying}
              {fxEnabled}
              size="side"
            />

            <div class="s-steps">
              <p class="s-steps-eyebrow">Flusso</p>
              <button
                type="button"
                class="s-step-btn"
                class:active={captureMode === 'text'}
                onpointerenter={(e) => playHover(getXNormFromEvent(e))}
                onclick={(e) => {
                  playClick(getXNormFromEvent(e));
                  onModeChange('text');
                }}
              >
                <span class="s-step-num">01</span>
                <span class="s-step-copy">
                  <strong>Chat quotidiana</strong>
                  <small>Telegram o WhatsApp</small>
                </span>
              </button>

              <button
                type="button"
                class="s-step-btn"
                class:active={captureMode === 'voice'}
                onpointerenter={(e) => playHover(getXNormFromEvent(e))}
                onclick={(e) => {
                  playClick(getXNormFromEvent(e));
                  onModeChange('voice');
                }}
              >
                <span class="s-step-num">02</span>
                <span class="s-step-copy">
                  <strong>Voce &amp; contesto</strong>
                  <small>Trascrizione + PR/issue</small>
                </span>
              </button>

              <button
                type="button"
                class="s-step-btn"
                class:active={captureMode === 'vault'}
                onpointerenter={(e) => playHover(getXNormFromEvent(e))}
                onclick={(e) => {
                  playClick(getXNormFromEvent(e));
                  onModeChange('vault');
                }}
              >
                <span class="s-step-num">03</span>
                <span class="s-step-copy">
                  <strong>Obsidian Vault</strong>
                  <small>Note pulite e tue</small>
                </span>
              </button>
            </div>
          </aside>
        </div>
      </section>
    {:else}
      <!-- INFO: Stationery Index Cards -->
      <section class="s-specs" aria-labelledby="sketch-spec-title">
        <header class="s-specs-head">
          <div>
            <h1 id="sketch-spec-title">Come lavora Buddy Bot</h1>
            <p class="s-core-sub">Quattro pilastri, nessuna complessità superflua.</p>
          </div>
          <button
            type="button"
            class="s-nav-link"
            onpointerenter={(e) => playHover(getXNormFromEvent(e))}
            onclick={(e) => onOpenView('splash', e)}
          >
            ← Indietro
          </button>
        </header>

        <div class="s-cards-grid">
          {#each SPECS as item, idx (item.code)}
            <article
              class="s-index-card"
              onpointerenter={(e) => playTick(idx, getXNormFromEvent(e), false)}
            >
              <span class="s-card-num">{item.num}</span>
              <h2>{item.title}</h2>
              <p>{item.text}</p>
            </article>
          {/each}
        </div>
      </section>
    {/if}
  </main>

  <!-- FOOTER -->
  <footer class="s-pad s-dock">
    <p class="s-colophon">Buddy Bot · Taccuino personale</p>

    <div class="s-controls" role="toolbar" aria-label="Controlli interfaccia">
      <button
        type="button"
        class="s-ctrl s-ctrl--accent"
        onpointerenter={(e) => playHover(getXNormFromEvent(e))}
        onclick={(e) => onOpenView(view === 'core' ? 'splash' : 'core', e)}
      >
        {view === 'core' ? 'Panoramica' : 'Apri taccuino'}
      </button>

      <span class="s-sep" aria-hidden="true">·</span>

      <button
        type="button"
        class="s-ctrl"
        class:muted={!sfxEnabled}
        aria-pressed={sfxEnabled}
        onpointerenter={(e) => playHover(getXNormFromEvent(e))}
        onclick={onToggleSfx}
      >
        Suono {sfxEnabled ? 'on' : 'off'}
      </button>

      <span class="s-sep" aria-hidden="true">·</span>

      <button
        type="button"
        class="s-ctrl"
        class:muted={!fxEnabled}
        aria-pressed={fxEnabled}
        onpointerenter={(e) => playHover(getXNormFromEvent(e))}
        onclick={onToggleFx}
      >
        Moto {fxEnabled ? 'on' : 'off'}
      </button>

      <span class="s-sep" aria-hidden="true">·</span>

      <button
        type="button"
        class="s-ctrl"
        onpointerenter={(e) => playHover(getXNormFromEvent(e))}
        onclick={onTogglePolarity}
      >
        {polarity === 'light' ? 'Notte' : 'Carta'}
      </button>
    </div>
  </footer>
</div>

<style>
  .sketch-screen {
    --s-bg: #f8f6f0;
    --s-card: #fffefb;
    --s-tint: #f1eee5;
    --s-wash: rgba(244, 217, 132, 0.34);
    --s-ink: #1c1b18;
    --s-muted: #68645b;
    --s-faint: #989389;
    --s-line: rgba(28, 27, 24, 0.13);
    --s-border: rgba(28, 27, 24, 0.85);
    --s-shadow: 3px 3px 0 rgba(28, 27, 24, 0.12);
    --s-terracotta: #d95d39;
    --s-ochre: #f4d984;
    --s-sage: #2d6e4e;
    --s-btn-bg: #1c1b18;
    --s-btn-ink: #fffefb;
    --s-gutter: clamp(1.25rem, 4.5vw, 3.6rem);
    --s-serif: 'Newsreader', Georgia, 'Times New Roman', serif;
    --s-sans: 'Geist Variable', system-ui, -apple-system, sans-serif;
    --s-mono: 'JetBrains Mono', ui-monospace, monospace;

    position: relative;
    display: grid;
    grid-template-rows: auto 1fr auto;
    min-block-size: 100vh;
    min-block-size: 100svh;
    color-scheme: light;
    background-color: var(--s-bg);
    background-image: radial-gradient(rgba(28, 27, 24, 0.065) 1px, transparent 1px);
    background-size: 24px 24px;
    color: var(--s-ink);
    font-family: var(--s-sans);
    transition:
      background-color 240ms ease,
      color 240ms ease;
  }

  .sketch-screen[data-theme='dark'] {
    --s-bg: #161513;
    --s-card: #1f1d1a;
    --s-tint: #262420;
    --s-wash: rgba(235, 122, 88, 0.14);
    --s-ink: #f0ece3;
    --s-muted: #a6a094;
    --s-faint: #847e73;
    --s-line: rgba(240, 236, 227, 0.12);
    --s-border: rgba(240, 236, 227, 0.45);
    --s-shadow: 3px 3px 0 rgba(0, 0, 0, 0.45);
    --s-terracotta: #eb7a58;
    --s-ochre: #d6b65c;
    --s-sage: #6fc295;
    --s-btn-bg: #f0ece3;
    --s-btn-ink: #161513;
    color-scheme: dark;
    background-image: radial-gradient(rgba(240, 236, 227, 0.06) 1px, transparent 1px);
  }

  .s-pad {
    inline-size: min(calc(100% - 2 * var(--s-gutter)), 68rem);
    margin-inline: auto;
  }

  /* ─── Header ─── */
  .s-topbar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 1rem;
    padding-block: clamp(1rem, 2.5svh, 1.7rem);
  }

  .s-brand {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.2rem 0;
    border: 0;
    background: transparent;
    color: var(--s-ink);
    font: 500 0.9rem/1 var(--s-sans);
    letter-spacing: -0.01em;
    cursor: pointer;
  }

  .s-brand-mark {
    inline-size: 20px;
    block-size: 20px;
  }

  .s-nav {
    display: inline-flex;
    align-items: center;
    gap: 1.25rem;
  }

  .s-nav-link {
    padding: 0.25rem 0;
    border: 0;
    background: transparent;
    color: var(--s-muted);
    font: 400 0.85rem/1 var(--s-sans);
    text-decoration: none;
    cursor: pointer;
    transition: color 150ms ease;
  }

  .s-nav-link:hover,
  .s-nav-link.active {
    color: var(--s-ink);
  }

  /* ─── Main Stage ─── */
  .s-main {
    display: grid;
    align-items: center;
    padding-block: clamp(1rem, 3.2svh, 2.2rem);
  }

  /* ─── Splash ─── */
  .s-splash {
    display: grid;
    justify-items: center;
    text-align: center;
    gap: clamp(1.25rem, 3svh, 1.9rem);
    max-inline-size: 40rem;
    margin-inline: auto;
  }

  .s-hero-text {
    display: grid;
    justify-items: center;
    gap: 0.95rem;
  }

  .s-headline {
    font-family: var(--s-serif);
    font-size: clamp(2.35rem, 5.2vw, 3.7rem);
    font-weight: 400;
    line-height: 1.08;
    letter-spacing: -0.025em;
    text-wrap: balance;
  }

  .s-underlined {
    position: relative;
    display: inline-block;
  }

  .s-underlined em {
    font-style: italic;
  }

  .s-underline-svg {
    position: absolute;
    left: 0;
    right: 0;
    bottom: -0.1em;
    inline-size: 100%;
    block-size: 0.26em;
    pointer-events: none;
  }

  .s-lead {
    max-inline-size: 48ch;
    color: var(--s-muted);
    font-size: clamp(0.95rem, 1.3vw, 1.05rem);
    line-height: 1.65;
    text-wrap: pretty;
  }

  .s-cta-row {
    display: inline-flex;
    flex-wrap: wrap;
    justify-content: center;
    align-items: center;
    gap: 0.75rem;
  }

  .s-primary-btn {
    display: inline-flex;
    align-items: center;
    gap: 0.55rem;
    padding: 0.76rem 1.45rem;
    border: 1.5px solid var(--s-ink);
    border-radius: 999px;
    background: var(--s-btn-bg);
    color: var(--s-btn-ink);
    font: 500 0.88rem/1 var(--s-sans);
    box-shadow: 3px 3px 0 var(--s-terracotta);
    cursor: pointer;
    transition:
      transform 150ms cubic-bezier(0.22, 1, 0.36, 1),
      box-shadow 150ms ease;
  }

  .s-primary-btn:hover {
    transform: translate(-1px, -2px);
    box-shadow: 4px 4px 0 var(--s-terracotta);
  }

  .s-primary-btn:active {
    transform: translate(1px, 1px);
    box-shadow: 1px 1px 0 var(--s-terracotta);
  }

  .s-arrow {
    transition: transform 150ms ease;
  }

  .s-primary-btn:hover .s-arrow {
    transform: translateX(3px);
  }

  .s-ghost-btn {
    padding: 0.76rem 1.3rem;
    border: 1.5px solid var(--s-line);
    border-radius: 999px;
    background: var(--s-card);
    color: var(--s-ink);
    font: 400 0.86rem/1 var(--s-sans);
    cursor: pointer;
    transition: border-color 150ms ease, background-color 150ms ease;
  }

  .s-ghost-btn:hover {
    border-color: var(--s-border);
    background: var(--s-tint);
  }

  .s-channel-bar {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    align-items: center;
    gap: 0.55rem;
    list-style: none;
    margin: 0.25rem 0 0;
    padding: 0;
    color: var(--s-faint);
    font-size: 0.78rem;
  }

  .s-dot-sep {
    opacity: 0.5;
  }

  /* ─── Core Workspace ─── */
  .s-core {
    display: grid;
    gap: 1.15rem;
  }

  .s-core-head {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: baseline;
    gap: 0.75rem;
  }

  .s-core-head h1 {
    font-family: var(--s-serif);
    font-size: clamp(1.6rem, 3vw, 2.05rem);
    font-weight: 400;
    letter-spacing: -0.02em;
  }

  .s-core-sub {
    color: var(--s-muted);
    font-size: 0.86rem;
    margin-block-start: 0.2rem;
  }

  .s-core-grid {
    display: grid;
    grid-template-columns: minmax(0, 1.45fr) minmax(15.5rem, 0.78fr);
    gap: clamp(1rem, 2.4vw, 1.65rem);
    align-items: start;
  }

  /* Stationery Capture Sheet */
  .s-sheet {
    border: 1.5px solid var(--s-border);
    border-radius: 14px;
    background: var(--s-card);
    box-shadow: var(--s-shadow);
    overflow: hidden;
  }

  .s-sheet-header {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 0.65rem;
    padding: 0.75rem 1.15rem;
    border-block-end: 1px solid var(--s-line);
    background: var(--s-tint);
  }

  .s-tabs {
    display: inline-flex;
    gap: 0.35rem;
  }

  .s-tab {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    padding: 0.42rem 0.78rem;
    border: 1.5px solid transparent;
    border-radius: 999px;
    background: transparent;
    color: var(--s-muted);
    font: 500 0.8rem/1 var(--s-sans);
    cursor: pointer;
    transition:
      background-color 150ms ease,
      color 150ms ease,
      border-color 150ms ease;
  }

  .s-tab:hover {
    color: var(--s-ink);
  }

  .s-tab.active {
    border-color: var(--s-border);
    background: var(--s-card);
    color: var(--s-ink);
    box-shadow: 1.5px 1.5px 0 rgba(28, 27, 24, 0.12);
  }

  .s-tab-ico {
    inline-size: 14px;
    block-size: 14px;
  }

  .s-status {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    color: var(--s-muted);
    font-family: var(--s-mono);
    font-size: 0.7rem;
    font-variant-numeric: tabular-nums;
  }

  .s-status-dot {
    inline-size: 6px;
    block-size: 6px;
    border-radius: 50%;
    background: var(--s-sage);
  }

  .s-status.hot .s-status-dot {
    background: var(--s-terracotta);
  }

  .s-stage {
    display: grid;
    gap: 1.15rem;
    padding: clamp(1.1rem, 2.5vw, 1.45rem);
    min-block-size: 14.5rem;
    align-content: space-between;
  }

  .s-thread {
    display: grid;
    gap: 0.8rem;
  }

  .s-msg {
    display: grid;
    gap: 0.3rem;
    padding: 0.78rem 0.95rem;
    border-radius: 12px;
  }

  .s-msg--user {
    background: var(--s-tint);
    border: 1px solid var(--s-line);
  }

  .s-msg--bot {
    background: var(--s-card);
    border: 1px solid var(--s-line);
    border-inline-start: 3px solid var(--s-terracotta);
  }

  .s-msg-top {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 0.5rem;
  }

  .s-who {
    color: var(--s-muted);
    font-size: 0.72rem;
    font-weight: 500;
  }

  .s-msg p {
    font-size: 0.96rem;
    line-height: 1.5;
  }

  .s-receipt {
    font-family: var(--s-mono);
    font-size: 0.78rem !important;
    color: var(--s-muted);
  }

  .s-saved-badge {
    padding: 0.14rem 0.5rem;
    border-radius: 999px;
    background: rgba(45, 110, 78, 0.12);
    color: var(--s-sage);
    font-size: 0.7rem;
    font-weight: 500;
  }

  .s-saved-badge.hot {
    background: rgba(217, 93, 57, 0.15);
    color: var(--s-terracotta);
  }

  .s-composer {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 0.5rem;
  }

  .s-composer input {
    min-inline-size: 0;
    padding: 0.58rem 0.85rem;
    border: 1.5px solid var(--s-line);
    border-radius: 10px;
    background: var(--s-bg);
    color: var(--s-ink);
    font: 400 0.88rem/1.4 var(--s-sans);
    transition: border-color 140ms ease;
  }

  .s-composer input::placeholder {
    color: var(--s-faint);
  }

  .s-composer input:focus {
    outline: none;
    border-color: var(--s-border);
  }

  .s-send-btn {
    padding: 0.56rem 1.05rem;
    border: 1.5px solid var(--s-ink);
    border-radius: 10px;
    background: var(--s-btn-bg);
    color: var(--s-btn-ink);
    font: 500 0.8rem/1 var(--s-sans);
    cursor: pointer;
    transition: transform 140ms ease, opacity 140ms ease;
  }

  .s-send-btn:hover {
    opacity: 0.88;
  }

  .s-presets {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.45rem;
  }

  .s-presets-label {
    color: var(--s-faint);
    font-size: 0.76rem;
  }

  .s-preset-pill {
    padding: 0.28rem 0.65rem;
    border: 1px solid var(--s-line);
    border-radius: 999px;
    background: transparent;
    color: var(--s-muted);
    font: 400 0.76rem/1 var(--s-sans);
    cursor: pointer;
    transition: border-color 140ms ease, color 140ms ease, background-color 140ms ease;
  }

  .s-preset-pill:hover {
    border-color: var(--s-border);
    color: var(--s-ink);
  }

  .s-preset-pill.selected {
    border-color: var(--s-border);
    background: var(--s-wash);
    color: var(--s-ink);
  }

  /* Voice */
  .s-voice {
    display: grid;
    gap: 1.05rem;
  }

  .s-audio-row {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    gap: 0.9rem;
    padding: 0.72rem 0.9rem;
    border: 1px solid var(--s-line);
    border-radius: 12px;
    background: var(--s-bg);
  }

  .s-play-btn {
    display: inline-grid;
    place-items: center;
    inline-size: 2.25rem;
    block-size: 2.25rem;
    border: 1.5px solid var(--s-border);
    border-radius: 50%;
    background: var(--s-card);
    color: var(--s-ink);
    font-size: 0.68rem;
    cursor: pointer;
    box-shadow: 1.5px 1.5px 0 rgba(28, 27, 24, 0.14);
    transition: transform 140ms ease;
  }

  .s-play-btn:hover {
    transform: scale(1.05);
  }

  .s-wave {
    display: grid;
    grid-template-columns: repeat(16, minmax(0, 1fr));
    align-items: center;
    gap: 4px;
    block-size: 2.3rem;
  }

  .s-wave-bar {
    block-size: var(--h);
    border-radius: 999px;
    background: var(--s-ink);
    opacity: 0.34;
    transition: opacity 140ms ease;
  }

  .s-wave-bar.accent {
    background: var(--s-terracotta);
    opacity: 0.68;
  }

  .s-wave.playing .s-wave-bar {
    animation: s-wave-pulse 1.15s ease-in-out var(--d) infinite alternate;
  }

  @keyframes s-wave-pulse {
    from {
      transform: scaleY(0.36);
    }
    to {
      transform: scaleY(1);
    }
  }

  .s-duration {
    color: var(--s-muted);
    font-family: var(--s-mono);
    font-size: 0.74rem;
  }

  .s-quote {
    margin: 0;
    padding-inline-start: 0.95rem;
    border-inline-start: 2.5px solid var(--s-terracotta);
    font-family: var(--s-serif);
    font-style: italic;
    font-size: 1.18rem;
    line-height: 1.48;
  }

  .s-voice-meta {
    color: var(--s-muted);
    font-size: 0.78rem;
  }

  /* Vault */
  .s-vault {
    display: grid;
    gap: 0.85rem;
  }

  .s-vault-bar {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 0.5rem;
    font-size: 0.76rem;
  }

  .s-vault-path {
    font-family: var(--s-mono);
    font-weight: 500;
  }

  .s-vault-safe {
    padding: 0.14rem 0.55rem;
    border-radius: 999px;
    background: rgba(45, 110, 78, 0.12);
    color: var(--s-sage);
    font-size: 0.72rem;
    font-weight: 500;
  }

  .s-md-sheet {
    list-style: none;
    margin: 0;
    padding: 0.25rem 0;
    border: 1px solid var(--s-line);
    border-radius: 10px;
    background: var(--s-bg);
  }

  .s-md-row {
    display: grid;
    grid-template-columns: 2rem minmax(0, 1fr);
    gap: 0.65rem;
    align-items: baseline;
    padding: 0.48rem 0.7rem;
    border-block-end: 1px solid var(--s-line);
    transition: background-color 140ms ease;
  }

  .s-md-row:last-child {
    border-block-end: 0;
  }

  .s-md-row:hover {
    background: var(--s-wash);
  }

  .s-md-num {
    color: var(--s-faint);
    font-family: var(--s-mono);
    font-size: 0.7rem;
  }

  .s-md-row code {
    font-family: var(--s-mono);
    font-size: 0.77rem;
    line-height: 1.5;
    word-break: break-word;
  }

  /* Right Companion Panel */
  .s-side-panel {
    display: grid;
    justify-items: center;
    gap: 1rem;
    padding: 1.15rem 1.05rem;
    border: 1.5px solid var(--s-line);
    border-radius: 14px;
    background: var(--s-card);
  }

  .s-steps {
    inline-size: 100%;
    display: grid;
    gap: 0.45rem;
  }

  .s-steps-eyebrow {
    color: var(--s-faint);
    font-size: 0.7rem;
    font-weight: 500;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    padding-inline-start: 0.2rem;
  }

  .s-step-btn {
    display: grid;
    grid-template-columns: 1.8rem minmax(0, 1fr);
    align-items: baseline;
    gap: 0.55rem;
    text-align: left;
    padding: 0.58rem 0.72rem;
    border: 1.5px solid transparent;
    border-radius: 10px;
    background: transparent;
    color: var(--s-ink);
    cursor: pointer;
    transition:
      background-color 140ms ease,
      border-color 140ms ease;
  }

  .s-step-btn:hover {
    background: var(--s-tint);
  }

  .s-step-btn.active {
    border-color: var(--s-border);
    background: var(--s-bg);
    box-shadow: 2px 2px 0 rgba(28, 27, 24, 0.1);
  }

  .s-step-num {
    font-family: var(--s-mono);
    font-size: 0.7rem;
    color: var(--s-faint);
  }

  .s-step-btn.active .s-step-num {
    color: var(--s-terracotta);
    font-weight: 600;
  }

  .s-step-copy {
    display: grid;
    gap: 0.1rem;
  }

  .s-step-copy strong {
    font-size: 0.84rem;
    font-weight: 500;
  }

  .s-step-copy small {
    color: var(--s-muted);
    font-size: 0.74rem;
  }

  /* ─── Info Index Cards ─── */
  .s-specs {
    display: grid;
    gap: 1.4rem;
    inline-size: min(100%, 48rem);
    margin-inline: auto;
  }

  .s-specs-head {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: baseline;
    gap: 0.75rem;
  }

  .s-specs-head h1 {
    font-family: var(--s-serif);
    font-size: clamp(1.65rem, 3vw, 2.2rem);
    font-weight: 400;
    letter-spacing: -0.02em;
  }

  .s-cards-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 1rem;
  }

  .s-index-card {
    display: grid;
    gap: 0.4rem;
    padding: 1.15rem 1.2rem;
    border: 1.5px solid var(--s-border);
    border-radius: 12px;
    background: var(--s-card);
    box-shadow: var(--s-shadow);
    transition: transform 160ms ease;
  }

  .s-index-card:hover {
    transform: translateY(-2px);
  }

  .s-card-num {
    font-family: var(--s-mono);
    font-size: 0.72rem;
    color: var(--s-terracotta);
    font-weight: 600;
  }

  .s-index-card h2 {
    font-family: var(--s-serif);
    font-size: 1.2rem;
    font-weight: 400;
  }

  .s-index-card p {
    color: var(--s-muted);
    font-size: 0.88rem;
    line-height: 1.55;
  }

  /* ─── Footer ─── */
  .s-dock {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 0.75rem;
    padding-block: clamp(0.95rem, 2.4svh, 1.55rem);
    border-block-start: 1px solid var(--s-line);
  }

  .s-colophon {
    color: var(--s-faint);
    font-size: 0.78rem;
  }

  .s-controls {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
  }

  .s-ctrl {
    padding: 0.22rem 0.15rem;
    border: 0;
    background: transparent;
    color: var(--s-ink);
    font: 400 0.78rem/1 var(--s-sans);
    cursor: pointer;
    transition: opacity 150ms ease;
  }

  .s-ctrl--accent {
    color: var(--s-terracotta);
    font-weight: 500;
  }

  .s-ctrl.muted {
    color: var(--s-faint);
  }

  .s-ctrl:hover {
    opacity: 0.72;
  }

  .s-sep {
    color: var(--s-line);
  }

  button:focus-visible,
  a:focus-visible {
    outline: 1.5px solid var(--s-ink);
    outline-offset: 3px;
  }

  @media (max-width: 54rem) {
    .s-core-grid {
      grid-template-columns: minmax(0, 1fr);
    }
  }

  @media (max-width: 48rem) {
    .s-dock {
      padding-block-end: 4.5rem;
    }

    .s-cards-grid {
      grid-template-columns: minmax(0, 1fr);
    }
  }

  @media (prefers-reduced-motion: no-preference) {
    .sketch-screen[data-fx='on'] .s-splash,
    .sketch-screen[data-fx='on'] .s-core,
    .sketch-screen[data-fx='on'] .s-specs {
      animation: s-enter 320ms cubic-bezier(0.22, 1, 0.36, 1) both;
    }

    @keyframes s-enter {
      from {
        opacity: 0;
        transform: translateY(6px);
      }
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .s-wave.playing .s-wave-bar {
      animation: none;
    }
  }
</style>

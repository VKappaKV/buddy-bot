<script lang="ts">
  import CartoonMascot from './CartoonMascot.svelte';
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
  import {
    getXNormFromEvent,
    playClick,
    playHover,
    playTick,
    playToggle,
  } from '../haptics';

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
    customSent ? 'Segnato sul quaderno! · 2026-11-24.md' : PRESETS[selectedPreset].receipt
  );

  const barColors = ['var(--c-yellow)', 'var(--c-coral)', 'var(--c-mint)', 'var(--c-sky)', 'var(--c-lilac)'];

  function submitQuickNote(event: SubmitEvent) {
    event.preventDefault();
    const cleaned = draft.trim();
    if (!cleaned) return;
    onSubmitNote(cleaned, getXNormFromEvent(event));
    draft = '';
  }
</script>

<div class="cartoon-screen" data-theme={polarity} data-fx={fxEnabled ? 'on' : 'off'}>
  <!-- Playful Hand-Drawn Margin Doodles (non-interactive background decor) -->
  <svg class="doodle-bg doodle-bg--tl" viewBox="0 0 120 120" fill="none" aria-hidden="true">
    <path
      d="M18 76 C40 62, 68 38, 96 22 M96 22 L72 28 M96 22 L84 44"
      stroke="var(--c-doodle)"
      stroke-width="2.5"
      stroke-linecap="round"
      stroke-dasharray="5 6"
    />
    <path
      d="M28 24 L31 32 L39 33 L32 38 L34 46 L27 41 L20 45 L22 37 L16 32 L24 31 Z"
      stroke="var(--c-coral)"
      stroke-width="2.2"
      stroke-linejoin="round"
      opacity="0.55"
    />
  </svg>

  <svg class="doodle-bg doodle-bg--br" viewBox="0 0 140 120" fill="none" aria-hidden="true">
    <path
      d="M16 84 Q34 52 54 78 T94 68 T126 42"
      stroke="var(--c-sky)"
      stroke-width="2.8"
      stroke-linecap="round"
      opacity="0.45"
    />
    <circle cx="106" cy="92" r="14" stroke="var(--c-mint)" stroke-width="2.5" stroke-dasharray="4 5" opacity="0.5" />
  </svg>

  <!-- TOP HEADER -->
  <header class="c-pad c-topbar">
    <button
      type="button"
      class="c-brand-pill"
      onpointerenter={(e) => playHover(getXNormFromEvent(e))}
      onclick={(e) => onOpenView('splash', e)}
    >
      <span class="c-dot" class:hot={capturing} aria-hidden="true"></span>
      <span>BUDDY!</span>
      <span class="c-mini-tag">{capturing ? 'SCRIVO!!' : 'SVEGLIO'}</span>
    </button>

    <nav class="c-top-nav" aria-label="Navigazione principale">
      <button
        type="button"
        class="c-nav-btn"
        class:active={view === 'info'}
        onpointerenter={(e) => playHover(getXNormFromEvent(e))}
        onclick={(e) => onOpenView(view === 'info' ? 'splash' : 'info', e)}
      >
        {view === 'info' ? '✕ Chiudi' : '? Come fa'}
      </button>
      <a
        class="c-nav-btn c-nav-btn--sky"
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
  <main id="main-stage" class="c-pad c-main">
    {#if view === 'splash'}
      <section class="c-splash" aria-labelledby="cartoon-brand-title">
        <div class="c-hero-mascot">
          <CartoonMascot
            {view}
            mode={captureMode}
            {capturing}
            {voicePlaying}
            {fxEnabled}
            size="hero"
          />
          <span class="poke-hint" aria-hidden="true">
            <svg viewBox="0 0 64 28" fill="none">
              <path
                d="M6 22 C22 24, 38 14, 52 6 M52 6 L40 6 M52 6 L48 16"
                stroke="currentColor"
                stroke-width="2.2"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
            clicca Bud!
          </span>
        </div>

        <div class="c-hero-copy">
          <h1 id="cartoon-brand-title" class="c-title">
            <span class="c-title-word">BUDDY</span>
            <span class="c-title-bot">BOT!</span>
          </h1>
          <p class="c-tagline">
            Gli mandi un appunto o un vocale al volo, lui lo trascrive con cura nel tuo
            <mark class="c-highlight">diario Obsidian</mark> senza fare pasticci.
          </p>

          <div class="c-sticker-row" aria-label="Canali collegati">
            <span class="c-sticker c-sticker--sky">✈ Telegram</span>
            <span class="c-sticker c-sticker--mint">💬 WhatsApp</span>
            <span class="c-sticker c-sticker--lilac">💎 Obsidian</span>
          </div>
        </div>

        <button
          type="button"
          class="c-big-cta"
          onpointerenter={(e) => playHover(getXNormFromEvent(e))}
          onclick={(e) => onOpenView('core', e)}
        >
          <span>APRI IL QUADERNONE!</span>
          <span class="c-cta-arrow" aria-hidden="true">➜</span>
        </button>
      </section>
    {:else if view === 'core'}
      <section class="c-core" aria-labelledby="cartoon-core-title">
        <div class="c-core-head">
          <div class="c-core-title-wrap">
            <h1 id="cartoon-core-title">Il Quadernone di Bud</h1>
            <span class="c-stamp-pill" class:hot={capturing}>
              {capturing ? '★ SALVATO!' : `⚡ ${liveLatency}ms`}
            </span>
          </div>
          <button
            type="button"
            class="c-nav-btn"
            onpointerenter={(e) => playHover(getXNormFromEvent(e))}
            onclick={(e) => onOpenView('splash', e)}
          >
            ← Torna da Bud
          </button>
        </div>

        <div class="c-core-grid">
          <!-- LEFT: Sketchbook Notebook Card -->
          <div class="c-notebook">
            <!-- Spiral notebook rings -->
            <div class="spiral-row" aria-hidden="true">
              {#each Array.from({ length: 9 }) as _, i (i)}
                <span class="spiral-ring"></span>
              {/each}
            </div>

            <!-- Sticky-note mode tabs -->
            <div class="c-tabs" role="tablist" aria-label="Modalità del quaderno">
              <button
                type="button"
                role="tab"
                aria-selected={captureMode === 'text'}
                class="c-tab c-tab--yellow"
                class:active={captureMode === 'text'}
                onpointerenter={(e) => playHover(getXNormFromEvent(e))}
                onclick={(e) => {
                  playClick(getXNormFromEvent(e));
                  onModeChange('text');
                }}
              >
                ✎ Testo
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={captureMode === 'voice'}
                class="c-tab c-tab--coral"
                class:active={captureMode === 'voice'}
                onpointerenter={(e) => playHover(getXNormFromEvent(e))}
                onclick={(e) => {
                  playClick(getXNormFromEvent(e));
                  onModeChange('voice');
                }}
              >
                🎤 Vocale
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={captureMode === 'vault'}
                class="c-tab c-tab--lilac"
                class:active={captureMode === 'vault'}
                onpointerenter={(e) => playHover(getXNormFromEvent(e))}
                onclick={(e) => {
                  playClick(getXNormFromEvent(e));
                  onModeChange('vault');
                }}
              >
                💎 Vault
              </button>
            </div>

            <div class="c-paper-stage" role="tabpanel">
              {#if captureMode === 'text'}
                <div class="c-chat">
                  <div class="c-bubble c-bubble--user">
                    <span class="c-who">TU (su Telegram)</span>
                    <p>{activeTextNote}</p>
                  </div>

                  <div class="c-bubble c-bubble--bot">
                    <div class="c-bot-row">
                      <span class="c-who">BUDDY BOT</span>
                      <span class="c-rubber-stamp" class:pop={capturing}>
                        {capturing ? 'ZAC! SALVATO!' : '✓ ARCHIVIATO'}
                      </span>
                    </div>
                    <p class="c-receipt">{activeReceipt}</p>
                  </div>
                </div>

                <form class="c-composer" onsubmit={submitQuickNote}>
                  <input
                    type="text"
                    bind:value={draft}
                    placeholder="Scrivi un pensiero buffo o serio..."
                    aria-label="Scrivi un appunto di prova"
                    maxlength="120"
                    onkeydown={(e) => {
                      if (e.key.length === 1) playTick(draft.length, 0.35, false);
                    }}
                  />
                  <button
                    type="submit"
                    class="c-send-btn"
                    onpointerenter={(e) => playHover(getXNormFromEvent(e))}
                  >
                    MANDA! ✈
                  </button>
                </form>

                <div class="c-presets">
                  <span class="c-preset-label">Oppure prova:</span>
                  {#each PRESETS as preset, i (preset.label)}
                    <button
                      type="button"
                      class="c-chip"
                      class:selected={customSent === null && selectedPreset === i}
                      onpointerenter={(e) => playHover(getXNormFromEvent(e))}
                      onclick={(e) => onSelectPreset(i, getXNormFromEvent(e))}
                    >
                      ★ {preset.label}
                    </button>
                  {/each}
                </div>
              {:else if captureMode === 'voice'}
                <div class="c-voice">
                  <div class="c-voice-bar">
                    <button
                      type="button"
                      class="c-play-btn"
                      aria-pressed={voicePlaying}
                      onpointerenter={(e) => playHover(getXNormFromEvent(e))}
                      onclick={(e) => {
                        const xNorm = getXNormFromEvent(e);
                        playToggle(!voicePlaying, xNorm);
                        onToggleVoice(xNorm);
                      }}
                    >
                      {voicePlaying ? '❚❚ PAUSA' : '▶ ASCOLTA!'}
                    </button>
                    <span class="c-tape-badge">📼 0:14 · R2 al sicuro</span>
                  </div>

                  <div class="c-wave-box" class:playing={voicePlaying && fxEnabled} aria-hidden="true">
                    {#each EQ_BARS as height, i (i)}
                      <span
                        role="presentation"
                        class="c-wave-bar"
                        style={`--h: ${height}%; --d: ${(i % 5) * 95}ms; --bar-c: ${barColors[i % barColors.length]};`}
                        onpointerenter={(e) => playTick(i, getXNormFromEvent(e), i % 4 === 0)}
                      ></span>
                    {/each}
                  </div>

                  <div class="c-bubble c-bubble--bot">
                    <span class="c-who">BUD HA CAPITO QUESTO:</span>
                    <p class="c-quote">«{VOICE_TRANSCRIPT}»</p>
                  </div>
                </div>
              {:else}
                <div class="c-vault-page">
                  <div class="c-tape-strip" aria-hidden="true"></div>
                  <div class="c-vault-top">
                    <span class="c-vault-file">📓 vault/daily/2026-11-24.md</span>
                    <span class="c-vault-pill">Mani giù dalle tue note!</span>
                  </div>
                  <ul class="c-ruled-list" aria-label="Righe del diario Obsidian">
                    {#each VAULT_ENTRIES as entry, i (entry.line)}
                      <li
                        class="c-ruled-item"
                        onpointerenter={(e) => playTick(i + 1, getXNormFromEvent(e), i === 0)}
                      >
                        <span class="c-line-no">{entry.line}</span>
                        <code>{entry.text}</code>
                      </li>
                    {/each}
                  </ul>
                </div>
              {/if}
            </div>
          </div>

          <!-- RIGHT: Live Reactive Buddy + Hand-Drawn Flow Map -->
          <aside class="c-buddy-side" aria-label="Mappa illustrata del flusso di Buddy">
            <CartoonMascot
              {view}
              mode={captureMode}
              {capturing}
              {voicePlaying}
              {fxEnabled}
              size="side"
            />

            <div class="c-doodle-map">
              <p class="c-map-title">Il giro magico di Bud:</p>
              <div class="c-map-steps">
                <button
                  type="button"
                  class="c-map-step"
                  class:active={captureMode === 'text'}
                  onpointerenter={(e) => playHover(getXNormFromEvent(e))}
                  onclick={(e) => {
                    playClick(getXNormFromEvent(e));
                    onModeChange('text');
                  }}
                >
                  <span class="c-step-icon">✈</span>
                  <span>1. Scrivi in chat</span>
                </button>
                <span class="c-step-arrow" aria-hidden="true">↓</span>
                <button
                  type="button"
                  class="c-map-step"
                  class:active={captureMode === 'voice'}
                  onpointerenter={(e) => playHover(getXNormFromEvent(e))}
                  onclick={(e) => {
                    playClick(getXNormFromEvent(e));
                    onModeChange('voice');
                  }}
                >
                  <span class="c-step-icon">🎤</span>
                  <span>2. O manda un vocale</span>
                </button>
                <span class="c-step-arrow" aria-hidden="true">↓</span>
                <button
                  type="button"
                  class="c-map-step"
                  class:active={captureMode === 'vault'}
                  onpointerenter={(e) => playHover(getXNormFromEvent(e))}
                  onclick={(e) => {
                    playClick(getXNormFromEvent(e));
                    onModeChange('vault');
                  }}
                >
                  <span class="c-step-icon">💎</span>
                  <span>3. Tutto in Obsidian!</span>
                </button>
              </div>
            </div>
          </aside>
        </div>
      </section>
    {:else}
      <!-- INFO VIEW: Hand-Drawn Clipboard with Tilted Sticky Notes -->
      <section class="c-clipboard" aria-labelledby="cartoon-spec-title">
        <div class="c-clip-hardware" aria-hidden="true"></div>
        <header class="c-clip-header">
          <div>
            <h1 id="cartoon-spec-title">Come funziona Buddy Bot?</h1>
            <p class="c-clip-sub">Semplice fuori, tosto dentro.</p>
          </div>
          <button
            type="button"
            class="c-nav-btn"
            onpointerenter={(e) => playHover(getXNormFromEvent(e))}
            onclick={(e) => onOpenView('splash', e)}
          >
            ✕ Chiudi
          </button>
        </header>

        <div class="c-sticky-grid">
          {#each SPECS as item, idx (item.code)}
            <article
              class={`c-sticky-card c-sticky-card--${idx}`}
              onpointerenter={(e) => playTick(idx, getXNormFromEvent(e), false)}
            >
              <span class="c-sticky-num">#{item.num}</span>
              <h2>{item.cartoonTitle}</h2>
              <p>{item.text}</p>
            </article>
          {/each}
        </div>
      </section>
    {/if}
  </main>

  <!-- FOOTER SKETCHBOOK DOCK -->
  <footer class="c-pad c-dock">
    <p class="c-colophon">✏️ Buddy Bot · edizione scarabocchio</p>

    <div class="c-controls" role="toolbar" aria-label="Controlli interfaccia">
      <button
        type="button"
        class="c-action-pill"
        onpointerenter={(e) => playHover(getXNormFromEvent(e))}
        onclick={(e) => onOpenView(view === 'core' ? 'splash' : 'core', e)}
      >
        {view === 'core' ? '← Saluta Bud' : '✎ Prova il quaderno'}
      </button>

      <button
        type="button"
        class="c-mini-btn"
        class:on={sfxEnabled}
        aria-pressed={sfxEnabled}
        onpointerenter={(e) => playHover(getXNormFromEvent(e))}
        onclick={onToggleSfx}
      >
        {sfxEnabled ? '🔊 Boing' : '🔇 Muto'}
      </button>

      <button
        type="button"
        class="c-mini-btn"
        class:on={fxEnabled}
        aria-pressed={fxEnabled}
        onpointerenter={(e) => playHover(getXNormFromEvent(e))}
        onclick={onToggleFx}
      >
        {fxEnabled ? '〰 Vivo' : '— Fermo'}
      </button>

      <button
        type="button"
        class="c-mini-btn on"
        onpointerenter={(e) => playHover(getXNormFromEvent(e))}
        onclick={onTogglePolarity}
      >
        {polarity === 'light' ? '☀ Carta' : '☾ Lavagna'}
      </button>
    </div>
  </footer>
</div>

<style>
  .cartoon-screen {
    --c-paper: #fff9eb;
    --c-grid: rgba(29, 25, 39, 0.08);
    --c-card: #ffffff;
    --c-stage: #fffef9;
    --c-ink: #1d1927;
    --c-muted: #5c546e;
    --c-doodle: rgba(29, 25, 39, 0.25);
    --c-yellow: #ffd93d;
    --c-coral: #ff6b6b;
    --c-mint: #6bcb77;
    --c-sky: #4d96ff;
    --c-lilac: #c084fc;
    --c-shadow: 4px 4px 0 #1d1927;
    --c-shadow-lg: 6px 6px 0 #1d1927;
    --c-gutter: clamp(1rem, 3.6vw, 3rem);

    position: relative;
    display: grid;
    grid-template-rows: auto 1fr auto;
    min-block-size: 100vh;
    min-block-size: 100svh;
    color-scheme: light;
    color: var(--c-ink);
    background-color: var(--c-paper);
    background-image: radial-gradient(var(--c-grid) 1.5px, transparent 1.5px);
    background-size: 20px 20px;
    font-family: 'Patrick Hand', 'Fredoka', system-ui, sans-serif;
    overflow: clip;
    isolation: isolate;
    transition:
      background-color 240ms ease,
      color 240ms ease;
  }

  .cartoon-screen[data-theme='dark'] {
    --c-paper: #1d192b;
    --c-grid: rgba(255, 244, 210, 0.09);
    --c-card: #28233c;
    --c-stage: #221d33;
    --c-ink: #fff4d2;
    --c-muted: #c2b8d9;
    --c-doodle: rgba(255, 244, 210, 0.28);
    --c-yellow: #ffe066;
    --c-coral: #ff758f;
    --c-mint: #72efdd;
    --c-sky: #74c0fc;
    --c-lilac: #d0bfff;
    --c-shadow: 4px 4px 0 #0d0a16;
    --c-shadow-lg: 6px 6px 0 #0d0a16;
    color-scheme: dark;
  }

  .c-pad {
    inline-size: min(calc(100% - 2 * var(--c-gutter)), 76rem);
    margin-inline: auto;
  }

  .doodle-bg {
    position: absolute;
    z-index: -1;
    inline-size: clamp(6rem, 12vw, 9.5rem);
    pointer-events: none;
  }

  .doodle-bg--tl {
    top: 4.8rem;
    left: var(--c-gutter);
  }

  .doodle-bg--br {
    bottom: 4.5rem;
    right: var(--c-gutter);
  }

  /* ─── Header ─── */
  .c-topbar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 0.75rem;
    padding-block: clamp(0.9rem, 2.2svh, 1.5rem);
  }

  .c-brand-pill {
    display: inline-flex;
    align-items: center;
    gap: 0.45rem;
    padding: 0.38rem 0.85rem;
    border: 2.5px solid var(--c-ink);
    border-radius: 255px 15px 225px 15px / 15px 225px 15px 255px;
    background: var(--c-yellow);
    color: #1d1927;
    font-family: 'Fredoka', system-ui, sans-serif;
    font-size: 0.9rem;
    font-weight: 700;
    box-shadow: 3px 3px 0 var(--c-ink);
    cursor: pointer;
    transform: rotate(-1.2deg);
    transition: transform 180ms cubic-bezier(0.34, 1.56, 0.64, 1);
  }

  .c-brand-pill:hover {
    transform: rotate(1deg) scale(1.04);
  }

  .c-dot {
    inline-size: 9px;
    block-size: 9px;
    border-radius: 50%;
    border: 2px solid #1d1927;
    background: var(--c-mint);
  }

  .c-dot.hot {
    background: var(--c-coral);
  }

  .c-mini-tag {
    font-size: 0.66rem;
    padding: 0.1rem 0.38rem;
    border-radius: 999px;
    background: #fffdf5;
    border: 1.5px solid #1d1927;
  }

  .c-top-nav {
    display: inline-flex;
    align-items: center;
    gap: 0.55rem;
  }

  .c-nav-btn {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    padding: 0.42rem 0.85rem;
    border: 2.5px solid var(--c-ink);
    border-radius: 16px 24px 18px 22px / 22px 16px 24px 18px;
    background: var(--c-card);
    color: var(--c-ink);
    font-family: 'Fredoka', system-ui, sans-serif;
    font-size: 0.82rem;
    font-weight: 600;
    text-decoration: none;
    box-shadow: 3px 3px 0 var(--c-ink);
    cursor: pointer;
    transition: transform 160ms cubic-bezier(0.34, 1.56, 0.64, 1);
  }

  .c-nav-btn:hover {
    transform: translate(-1px, -2px) rotate(-1.5deg);
  }

  .c-nav-btn:active {
    transform: translate(2px, 2px);
    box-shadow: 1px 1px 0 var(--c-ink);
  }

  .c-nav-btn.active {
    background: var(--c-coral);
    color: #1d1927;
  }

  .c-nav-btn--sky {
    background: var(--c-sky);
    color: #1d1927;
  }

  /* ─── Main Stage ─── */
  .c-main {
    display: grid;
    align-items: center;
    padding-block: clamp(0.8rem, 2.5svh, 1.8rem);
  }

  /* ─── Splash View ─── */
  .c-splash {
    display: grid;
    justify-items: center;
    text-align: center;
    gap: clamp(1.2rem, 3.2svh, 2.2rem);
  }

  .c-hero-mascot {
    position: relative;
    display: inline-grid;
    place-items: center;
  }

  .poke-hint {
    position: absolute;
    left: -5.4rem;
    bottom: 1.4rem;
    display: inline-flex;
    align-items: center;
    gap: 0.2rem;
    color: var(--c-muted);
    font-size: 0.95rem;
    transform: rotate(-10deg);
    pointer-events: none;
  }

  .poke-hint svg {
    inline-size: 2.6rem;
    block-size: auto;
  }

  .c-hero-copy {
    display: grid;
    justify-items: center;
    gap: 0.85rem;
  }

  .c-title {
    display: inline-flex;
    align-items: baseline;
    gap: 0.25em;
    font-family: 'Fredoka', system-ui, sans-serif;
    font-size: clamp(2.8rem, 7vw, 4.8rem);
    font-weight: 700;
    line-height: 0.95;
    letter-spacing: -0.01em;
  }

  .c-title-word {
    color: var(--c-ink);
    text-shadow: 4px 4px 0 var(--c-yellow);
    transform: rotate(-1.5deg);
    display: inline-block;
  }

  .cartoon-screen[data-theme='dark'] .c-title-word {
    text-shadow: 4px 4px 0 #1d1927;
  }

  .c-title-bot {
    display: inline-block;
    padding: 0.04em 0.22em;
    border: 3px solid var(--c-ink);
    border-radius: 18px 26px 20px 14px;
    background: var(--c-coral);
    color: #1d1927;
    box-shadow: var(--c-shadow);
    transform: rotate(2.5deg);
  }

  .c-tagline {
    max-inline-size: 40ch;
    font-size: clamp(1.12rem, 1.9vw, 1.38rem);
    line-height: 1.42;
    color: var(--c-ink);
  }

  .c-highlight {
    padding: 0.05em 0.32em;
    border-radius: 8px 12px 6px 10px;
    background: var(--c-yellow);
    color: #1d1927;
  }

  .c-sticker-row {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 0.55rem;
    margin-block-start: 0.2rem;
  }

  .c-sticker {
    padding: 0.25rem 0.72rem;
    border: 2px solid var(--c-ink);
    border-radius: 999px;
    color: #1d1927;
    font-family: 'Fredoka', system-ui, sans-serif;
    font-size: 0.78rem;
    font-weight: 600;
    box-shadow: 2px 2px 0 var(--c-ink);
  }

  .c-sticker--sky {
    background: var(--c-sky);
    transform: rotate(-2deg);
  }

  .c-sticker--mint {
    background: var(--c-mint);
    transform: rotate(1.5deg);
  }

  .c-sticker--lilac {
    background: var(--c-lilac);
    transform: rotate(-1deg);
  }

  .c-big-cta {
    display: inline-flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0.92rem 1.75rem;
    border: 3px solid var(--c-ink);
    border-radius: 255px 25px 225px 25px / 25px 225px 25px 255px;
    background: var(--c-mint);
    color: #1d1927;
    font-family: 'Fredoka', system-ui, sans-serif;
    font-size: clamp(0.95rem, 1.6vw, 1.12rem);
    font-weight: 700;
    letter-spacing: 0.02em;
    box-shadow: var(--c-shadow-lg);
    cursor: pointer;
    transition: transform 180ms cubic-bezier(0.34, 1.56, 0.64, 1), box-shadow 160ms ease;
  }

  .c-big-cta:hover {
    transform: translate(-2px, -4px) rotate(-1.2deg) scale(1.03);
    box-shadow: 8px 8px 0 var(--c-ink);
  }

  .c-big-cta:active {
    transform: translate(3px, 3px) scale(0.97);
    box-shadow: 2px 2px 0 var(--c-ink);
  }

  .c-cta-arrow {
    font-size: 1.2em;
    transition: transform 180ms ease;
  }

  .c-big-cta:hover .c-cta-arrow {
    transform: translateX(4px);
  }

  /* ─── Core View ─── */
  .c-core {
    display: grid;
    gap: 1.05rem;
  }

  .c-core-head {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 0.75rem;
  }

  .c-core-title-wrap {
    display: inline-flex;
    align-items: center;
    gap: 0.7rem;
  }

  .c-core-head h1 {
    font-family: 'Fredoka', system-ui, sans-serif;
    font-size: clamp(1.5rem, 2.8vw, 2.1rem);
    font-weight: 700;
  }

  .c-stamp-pill {
    padding: 0.22rem 0.65rem;
    border: 2px solid var(--c-ink);
    border-radius: 10px;
    background: var(--c-yellow);
    color: #1d1927;
    font-family: 'Fredoka', system-ui, sans-serif;
    font-size: 0.75rem;
    font-weight: 700;
    transform: rotate(-3deg);
    box-shadow: 2px 2px 0 var(--c-ink);
  }

  .c-stamp-pill.hot {
    background: var(--c-coral);
    transform: rotate(3deg) scale(1.08);
  }

  .c-core-grid {
    display: grid;
    grid-template-columns: minmax(0, 1.45fr) minmax(16rem, 0.8fr);
    gap: clamp(1rem, 2.4vw, 1.75rem);
    align-items: start;
  }

  /* Sketchbook Notebook Card */
  .c-notebook {
    position: relative;
    display: grid;
    gap: 0.85rem;
    padding: 1.35rem clamp(1rem, 2.4vw, 1.55rem) 1.3rem;
    border: 3px solid var(--c-ink);
    border-radius: 22px 26px 24px 20px / 20px 24px 26px 22px;
    background: var(--c-card);
    box-shadow: var(--c-shadow-lg);
  }

  .spiral-row {
    position: absolute;
    top: -13px;
    left: 1.5rem;
    right: 1.5rem;
    display: flex;
    justify-content: space-between;
    pointer-events: none;
  }

  .spiral-ring {
    inline-size: 13px;
    block-size: 22px;
    border: 3px solid var(--c-ink);
    border-radius: 999px;
    background: var(--c-paper);
  }

  .c-tabs {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    padding-block-start: 0.3rem;
  }

  .c-tab {
    padding: 0.45rem 0.95rem;
    border: 2.5px solid var(--c-ink);
    border-radius: 14px 16px 12px 15px;
    background: var(--c-stage);
    color: var(--c-ink);
    font-family: 'Fredoka', system-ui, sans-serif;
    font-size: 0.86rem;
    font-weight: 600;
    cursor: pointer;
    box-shadow: 2px 2px 0 var(--c-ink);
    transition: transform 160ms cubic-bezier(0.34, 1.56, 0.64, 1);
  }

  .c-tab:hover {
    transform: translateY(-2px) rotate(-1.5deg);
  }

  .c-tab.active {
    color: #1d1927;
    transform: translateY(-3px) rotate(-1deg);
    box-shadow: 3px 4px 0 var(--c-ink);
  }

  .c-tab--yellow.active {
    background: var(--c-yellow);
  }

  .c-tab--coral.active {
    background: var(--c-coral);
  }

  .c-tab--lilac.active {
    background: var(--c-lilac);
  }

  .c-paper-stage {
    display: grid;
    gap: 0.95rem;
    padding: 1rem;
    border: 2.5px dashed var(--c-doodle);
    border-radius: 16px;
    background: var(--c-stage);
    min-block-size: 13.5rem;
    align-content: space-between;
  }

  /* Comic Speech Bubbles */
  .c-chat {
    display: grid;
    gap: 0.75rem;
  }

  .c-bubble {
    display: grid;
    gap: 0.25rem;
    padding: 0.72rem 0.95rem;
    border: 2.5px solid var(--c-ink);
    box-shadow: 3px 3px 0 var(--c-ink);
    color: #1d1927;
  }

  .c-bubble--user {
    justify-self: end;
    max-inline-size: 92%;
    border-radius: 20px 20px 4px 20px;
    background: var(--c-yellow);
    transform: rotate(0.6deg);
  }

  .c-bubble--bot {
    justify-self: start;
    max-inline-size: 94%;
    border-radius: 20px 20px 20px 4px;
    background: var(--c-mint);
    transform: rotate(-0.5deg);
  }

  .c-bot-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 0.65rem;
  }

  .c-who {
    font-family: 'Fredoka', system-ui, sans-serif;
    font-size: 0.68rem;
    font-weight: 700;
    letter-spacing: 0.04em;
    opacity: 0.75;
  }

  .c-bubble p {
    font-size: 1.12rem;
    line-height: 1.3;
  }

  .c-receipt {
    font-family: 'JetBrains Mono', ui-monospace, monospace;
    font-size: 0.82rem !important;
  }

  .c-rubber-stamp {
    padding: 0.1rem 0.45rem;
    border: 2px solid #1d1927;
    border-radius: 6px;
    background: #fffdf5;
    color: #1d1927;
    font-family: 'Fredoka', system-ui, sans-serif;
    font-size: 0.66rem;
    font-weight: 700;
    transform: rotate(-4deg);
  }

  .c-rubber-stamp.pop {
    background: var(--c-coral);
    transform: rotate(5deg) scale(1.1);
  }

  .c-composer {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 0.5rem;
  }

  .c-composer input {
    min-inline-size: 0;
    padding: 0.58rem 0.85rem;
    border: 2.5px solid var(--c-ink);
    border-radius: 14px;
    background: var(--c-card);
    color: var(--c-ink);
    font-family: 'Patrick Hand', system-ui, sans-serif;
    font-size: 1.08rem;
    box-shadow: 2px 2px 0 var(--c-ink);
  }

  .c-composer input:focus {
    outline: none;
    background: var(--c-paper);
    box-shadow: 3px 3px 0 var(--c-sky);
  }

  .c-send-btn {
    padding: 0.55rem 1rem;
    border: 2.5px solid var(--c-ink);
    border-radius: 14px;
    background: var(--c-coral);
    color: #1d1927;
    font-family: 'Fredoka', system-ui, sans-serif;
    font-size: 0.84rem;
    font-weight: 700;
    box-shadow: 3px 3px 0 var(--c-ink);
    cursor: pointer;
    transition: transform 150ms cubic-bezier(0.34, 1.56, 0.64, 1);
  }

  .c-send-btn:hover {
    transform: translateY(-2px) rotate(-2deg);
  }

  .c-presets {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.45rem;
  }

  .c-preset-label {
    color: var(--c-muted);
    font-size: 0.92rem;
  }

  .c-chip {
    padding: 0.26rem 0.65rem;
    border: 2px solid var(--c-ink);
    border-radius: 999px;
    background: var(--c-card);
    color: var(--c-ink);
    font-family: 'Fredoka', system-ui, sans-serif;
    font-size: 0.74rem;
    font-weight: 600;
    cursor: pointer;
    transition: transform 150ms cubic-bezier(0.34, 1.56, 0.64, 1);
  }

  .c-chip:hover {
    transform: translateY(-2px) rotate(-2deg);
  }

  .c-chip.selected {
    background: var(--c-sky);
    color: #1d1927;
    box-shadow: 2px 2px 0 var(--c-ink);
  }

  /* Voice Sketch */
  .c-voice {
    display: grid;
    gap: 0.85rem;
  }

  .c-voice-bar {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 0.5rem;
  }

  .c-play-btn {
    padding: 0.48rem 1rem;
    border: 2.5px solid var(--c-ink);
    border-radius: 999px;
    background: var(--c-coral);
    color: #1d1927;
    font-family: 'Fredoka', system-ui, sans-serif;
    font-size: 0.82rem;
    font-weight: 700;
    box-shadow: 3px 3px 0 var(--c-ink);
    cursor: pointer;
    transition: transform 150ms cubic-bezier(0.34, 1.56, 0.64, 1);
  }

  .c-play-btn:hover {
    transform: scale(1.05) rotate(-1.5deg);
  }

  .c-tape-badge {
    font-family: 'Fredoka', system-ui, sans-serif;
    font-size: 0.78rem;
    color: var(--c-muted);
  }

  .c-wave-box {
    display: grid;
    grid-template-columns: repeat(16, minmax(0, 1fr));
    align-items: end;
    gap: 5px;
    block-size: 4rem;
    padding: 0.5rem 0.6rem;
    border: 2.5px solid var(--c-ink);
    border-radius: 14px;
    background: var(--c-card);
  }

  .c-wave-bar {
    block-size: var(--h);
    border: 2px solid var(--c-ink);
    border-radius: 999px;
    background: var(--bar-c);
    transition: transform 150ms ease;
  }

  .c-wave-bar:hover {
    transform: scaleY(1.15);
  }

  .c-wave-box.playing .c-wave-bar {
    animation: c-bounce 0.85s ease-in-out var(--d) infinite alternate;
  }

  @keyframes c-bounce {
    from {
      transform: scaleY(0.35);
      transform-origin: bottom;
    }
    to {
      transform: scaleY(1);
      transform-origin: bottom;
    }
  }

  .c-quote {
    font-size: 1.15rem !important;
    font-style: italic;
  }

  /* Vault Ruled Paper */
  .c-vault-page {
    position: relative;
    display: grid;
    gap: 0.65rem;
    padding: 0.9rem 0.95rem 0.8rem 1.25rem;
    border: 2.5px solid var(--c-ink);
    border-radius: 12px;
    background: var(--c-card);
    box-shadow: 3px 3px 0 var(--c-ink);
  }

  .c-vault-page::before {
    content: '';
    position: absolute;
    inset: 0 auto 0 2.35rem;
    inline-size: 2px;
    background: rgba(255, 107, 107, 0.38);
  }

  .c-tape-strip {
    position: absolute;
    top: -10px;
    left: 50%;
    transform: translateX(-50%) rotate(-2deg);
    inline-size: 4.8rem;
    block-size: 18px;
    border: 2px solid var(--c-ink);
    background: rgba(192, 132, 252, 0.68);
  }

  .c-vault-top {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 0.4rem;
    padding-inline-start: 1.6rem;
  }

  .c-vault-file {
    font-family: 'Fredoka', system-ui, sans-serif;
    font-size: 0.82rem;
    font-weight: 600;
  }

  .c-vault-pill {
    padding: 0.14rem 0.5rem;
    border: 1.5px solid var(--c-ink);
    border-radius: 999px;
    background: var(--c-lilac);
    color: #1d1927;
    font-family: 'Fredoka', system-ui, sans-serif;
    font-size: 0.66rem;
    font-weight: 700;
  }

  .c-ruled-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
  }

  .c-ruled-item {
    display: grid;
    grid-template-columns: 1.7rem minmax(0, 1fr);
    gap: 0.6rem;
    align-items: baseline;
    padding: 0.38rem 0.25rem;
    border-block-end: 1.5px solid var(--c-grid);
    transition: background-color 140ms ease;
  }

  .c-ruled-item:hover {
    background: rgba(255, 217, 61, 0.25);
  }

  .c-line-no {
    color: var(--c-muted);
    font-size: 0.8rem;
    text-align: center;
  }

  .c-ruled-item code {
    font-family: 'JetBrains Mono', ui-monospace, monospace;
    font-size: 0.76rem;
    word-break: break-word;
  }

  /* Right Side: Mascot + Doodle Flow Map */
  .c-buddy-side {
    display: grid;
    justify-items: center;
    gap: 0.85rem;
    padding: 1rem;
    border: 3px solid var(--c-ink);
    border-radius: 26px 20px 24px 22px;
    background: var(--c-card);
    box-shadow: var(--c-shadow);
  }

  .c-doodle-map {
    inline-size: 100%;
    display: grid;
    gap: 0.5rem;
  }

  .c-map-title {
    text-align: center;
    font-family: 'Fredoka', system-ui, sans-serif;
    font-size: 0.84rem;
    font-weight: 700;
    color: var(--c-muted);
  }

  .c-map-steps {
    display: grid;
    justify-items: center;
    gap: 0.28rem;
  }

  .c-map-step {
    inline-size: 100%;
    display: flex;
    align-items: center;
    gap: 0.55rem;
    padding: 0.48rem 0.8rem;
    border: 2.5px solid var(--c-ink);
    border-radius: 14px;
    background: var(--c-stage);
    color: var(--c-ink);
    font-family: 'Fredoka', system-ui, sans-serif;
    font-size: 0.84rem;
    font-weight: 600;
    cursor: pointer;
    box-shadow: 2px 2px 0 var(--c-ink);
    transition: transform 160ms cubic-bezier(0.34, 1.56, 0.64, 1);
  }

  .c-map-step:hover {
    transform: translateX(3px) rotate(-0.8deg);
  }

  .c-map-step.active {
    background: var(--c-yellow);
    color: #1d1927;
    transform: rotate(-1deg);
    box-shadow: 3px 3px 0 var(--c-ink);
  }

  .c-step-icon {
    font-size: 1rem;
  }

  .c-step-arrow {
    font-size: 1rem;
    line-height: 1;
    color: var(--c-muted);
  }

  /* ─── Info Clipboard View ─── */
  .c-clipboard {
    position: relative;
    inline-size: min(100%, 48rem);
    margin-inline: auto;
    padding: 2.2rem clamp(1.1rem, 3vw, 2rem) 1.8rem;
    border: 3px solid var(--c-ink);
    border-radius: 26px 22px 28px 20px;
    background: var(--c-card);
    box-shadow: var(--c-shadow-lg);
    display: grid;
    gap: 1.35rem;
  }

  .c-clip-hardware {
    position: absolute;
    top: -16px;
    left: 50%;
    transform: translateX(-50%);
    inline-size: 7.5rem;
    block-size: 28px;
    border: 3px solid var(--c-ink);
    border-radius: 12px;
    background: var(--c-coral);
    box-shadow: 3px 3px 0 var(--c-ink);
  }

  .c-clip-header {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 0.75rem;
  }

  .c-clip-header h1 {
    font-family: 'Fredoka', system-ui, sans-serif;
    font-size: clamp(1.4rem, 3vw, 1.95rem);
    font-weight: 700;
  }

  .c-clip-sub {
    color: var(--c-muted);
    font-size: 1.05rem;
  }

  .c-sticky-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 1rem;
  }

  .c-sticky-card {
    display: grid;
    gap: 0.35rem;
    padding: 1rem 1.05rem;
    border: 2.5px solid var(--c-ink);
    border-radius: 18px 22px 16px 20px;
    color: #1d1927;
    box-shadow: 4px 4px 0 var(--c-ink);
    transition: transform 180ms cubic-bezier(0.34, 1.56, 0.64, 1);
  }

  .c-sticky-card:hover {
    transform: translateY(-4px) rotate(0deg) scale(1.02) !important;
  }

  .c-sticky-card--0 {
    background: var(--c-yellow);
    transform: rotate(-1.2deg);
  }

  .c-sticky-card--1 {
    background: var(--c-sky);
    transform: rotate(1.1deg);
  }

  .c-sticky-card--2 {
    background: var(--c-lilac);
    transform: rotate(0.9deg);
  }

  .c-sticky-card--3 {
    background: var(--c-mint);
    transform: rotate(-1deg);
  }

  .c-sticky-num {
    font-family: 'Fredoka', system-ui, sans-serif;
    font-size: 0.72rem;
    font-weight: 700;
    opacity: 0.7;
  }

  .c-sticky-card h2 {
    font-family: 'Fredoka', system-ui, sans-serif;
    font-size: 1.05rem;
    font-weight: 700;
  }

  .c-sticky-card p {
    font-size: 1.02rem;
    line-height: 1.35;
  }

  /* ─── Footer Sketchbook Dock ─── */
  .c-dock {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 0.8rem;
    padding-block: clamp(0.85rem, 2.2svh, 1.45rem);
  }

  .c-colophon {
    color: var(--c-muted);
    font-size: 0.98rem;
  }

  .c-controls {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
  }

  .c-action-pill {
    padding: 0.42rem 0.9rem;
    border: 2.5px solid var(--c-ink);
    border-radius: 999px;
    background: var(--c-yellow);
    color: #1d1927;
    font-family: 'Fredoka', system-ui, sans-serif;
    font-size: 0.78rem;
    font-weight: 700;
    box-shadow: 3px 3px 0 var(--c-ink);
    cursor: pointer;
    transition: transform 150ms cubic-bezier(0.34, 1.56, 0.64, 1);
  }

  .c-action-pill:hover {
    transform: translateY(-2px) rotate(-1.5deg);
  }

  .c-mini-btn {
    padding: 0.38rem 0.72rem;
    border: 2px solid var(--c-ink);
    border-radius: 999px;
    background: var(--c-card);
    color: var(--c-muted);
    font-family: 'Fredoka', system-ui, sans-serif;
    font-size: 0.74rem;
    font-weight: 600;
    cursor: pointer;
    box-shadow: 2px 2px 0 var(--c-ink);
    transition: transform 140ms ease;
  }

  .c-mini-btn.on {
    color: var(--c-ink);
  }

  .c-mini-btn:hover {
    transform: translateY(-2px);
  }

  @media (max-width: 54rem) {
    .c-core-grid {
      grid-template-columns: minmax(0, 1fr);
    }

    .poke-hint {
      display: none;
    }
  }

  @media (max-width: 48rem) {
    .c-dock {
      padding-block-end: 4.5rem;
    }

    .c-sticky-grid {
      grid-template-columns: minmax(0, 1fr);
    }

    .doodle-bg {
      display: none;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .c-wave-box.playing .c-wave-bar {
      animation: none;
    }
  }
</style>

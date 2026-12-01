<script lang="ts">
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
    customSent ? 'Annotazione salvata in 2026-11-24.md' : PRESETS[selectedPreset].receipt
  );

  function submitQuickNote(event: SubmitEvent) {
    event.preventDefault();
    const cleaned = draft.trim();
    if (!cleaned) return;
    onSubmitNote(cleaned, getXNormFromEvent(event));
    draft = '';
  }
</script>

<div class="minimal-screen" data-theme={polarity} data-fx={fxEnabled ? 'on' : 'off'}>
  <!-- TOP BAR -->
  <header class="m-pad m-topbar">
    <button
      type="button"
      class="m-brand"
      onpointerenter={(e) => playHover(getXNormFromEvent(e))}
      onclick={(e) => onOpenView('splash', e)}
    >
      <span class="m-live-dot" class:pulse={capturing} aria-hidden="true"></span>
      <span>Buddy Bot</span>
    </button>

    <nav class="m-nav" aria-label="Navigazione principale">
      <button
        type="button"
        class="m-link"
        class:active={view === 'info'}
        onpointerenter={(e) => playHover(getXNormFromEvent(e))}
        onclick={(e) => onOpenView(view === 'info' ? 'splash' : 'info', e)}
      >
        {view === 'info' ? 'Chiudi' : 'Specifiche'}
      </button>
      <a
        class="m-link"
        href={GITHUB_URL}
        target="_blank"
        rel="noreferrer"
        onpointerenter={(e) => playHover(getXNormFromEvent(e))}
        onclick={(e) => playClick(getXNormFromEvent(e))}
      >
        GitHub ↗
      </a>
    </nav>
  </header>

  <!-- MAIN STAGE -->
  <main id="main-stage" class="m-pad m-main">
    {#if view === 'splash'}
      <section class="m-splash" aria-labelledby="minimal-brand-title">
        <p class="m-kicker">Telegram · WhatsApp · Obsidian</p>

        <h1 id="minimal-brand-title" class="m-headline">
          Un diario personale che si scrive <em>mentre parli</em>.
        </h1>

        <p class="m-lead">
          Raccogli appunti e note vocali dalla chat di ogni giorno. Buddy Bot li trascrive, collega
          commit e attività, e aggiorna il tuo vault Obsidian preservando ogni tua modifica.
        </p>

        <div class="m-actions">
          <button
            type="button"
            class="m-primary-btn"
            onpointerenter={(e) => playHover(getXNormFromEvent(e))}
            onclick={(e) => onOpenView('core', e)}
          >
            Prova la cattura
          </button>

          <button
            type="button"
            class="m-secondary-btn"
            onpointerenter={(e) => playHover(getXNormFromEvent(e))}
            onclick={(e) => onOpenView('info', e)}
          >
            Come funziona
          </button>
        </div>
      </section>
    {:else if view === 'core'}
      <section class="m-core" aria-labelledby="minimal-core-title">
        <div class="m-core-header">
          <div>
            <h1 id="minimal-core-title">Cattura</h1>
            <p class="m-core-sub">Simulazione del flusso da chat a vault.</p>
          </div>
          <button
            type="button"
            class="m-link"
            onpointerenter={(e) => playHover(getXNormFromEvent(e))}
            onclick={(e) => onOpenView('splash', e)}
          >
            ← Indietro
          </button>
        </div>

        <div class="m-sheet">
          <div class="m-sheet-top">
            <div class="m-tabs" role="tablist" aria-label="Modalità di cattura">
              <button
                type="button"
                role="tab"
                aria-selected={captureMode === 'text'}
                class="m-tab"
                class:active={captureMode === 'text'}
                onpointerenter={(e) => playHover(getXNormFromEvent(e))}
                onclick={(e) => {
                  playClick(getXNormFromEvent(e));
                  onModeChange('text');
                }}
              >
                Testo
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={captureMode === 'voice'}
                class="m-tab"
                class:active={captureMode === 'voice'}
                onpointerenter={(e) => playHover(getXNormFromEvent(e))}
                onclick={(e) => {
                  playClick(getXNormFromEvent(e));
                  onModeChange('voice');
                }}
              >
                Vocale
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={captureMode === 'vault'}
                class="m-tab"
                class:active={captureMode === 'vault'}
                onpointerenter={(e) => playHover(getXNormFromEvent(e))}
                onclick={(e) => {
                  playClick(getXNormFromEvent(e));
                  onModeChange('vault');
                }}
              >
                Vault
              </button>
            </div>

            <span class="m-status" class:active={capturing}>
              <span class="m-status-dot" aria-hidden="true"></span>
              {capturing ? 'Sincronizzazione...' : `Pronto · ${liveLatency} ms`}
            </span>
          </div>

          <div class="m-panel" role="tabpanel">
            {#if captureMode === 'text'}
              <div class="m-dialogue">
                <div class="m-entry">
                  <span class="m-label">Tu</span>
                  <p class="m-note">{activeTextNote}</p>
                </div>

                <div class="m-entry m-entry--reply">
                  <span class="m-label">Buddy</span>
                  <div class="m-reply-body">
                    <p class="m-receipt">{activeReceipt}</p>
                    <span class="m-saved-tag">{capturing ? 'Salvataggio' : 'Salvato'}</span>
                  </div>
                </div>
              </div>

              <form class="m-composer" onsubmit={submitQuickNote}>
                <input
                  type="text"
                  bind:value={draft}
                  placeholder="Scrivi un appunto..."
                  aria-label="Scrivi un appunto di prova"
                  maxlength="120"
                  onkeydown={(e) => {
                    if (e.key.length === 1) playTick(draft.length, 0.35, false);
                  }}
                />
                <button
                  type="submit"
                  class="m-send"
                  onpointerenter={(e) => playHover(getXNormFromEvent(e))}
                >
                  Invia
                </button>
              </form>

              <div class="m-presets">
                <span>Esempi</span>
                {#each PRESETS as preset, i (preset.label)}
                  <button
                    type="button"
                    class="m-preset-btn"
                    class:selected={customSent === null && selectedPreset === i}
                    onpointerenter={(e) => playHover(getXNormFromEvent(e))}
                    onclick={(e) => onSelectPreset(i, getXNormFromEvent(e))}
                  >
                    {preset.label}
                  </button>
                {/each}
              </div>
            {:else if captureMode === 'voice'}
              <div class="m-voice">
                <div class="m-audio-strip">
                  <button
                    type="button"
                    class="m-play-circle"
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

                  <div class="m-wave" class:playing={voicePlaying && fxEnabled} aria-hidden="true">
                    {#each EQ_BARS as height, i (i)}
                      <span
                        role="presentation"
                        class="m-wave-line"
                        style={`--h: ${height}%; --d: ${(i % 5) * 140}ms;`}
                        onpointerenter={(e) => playTick(i, getXNormFromEvent(e), false)}
                      ></span>
                    {/each}
                  </div>

                  <span class="m-audio-meta">0:14</span>
                </div>

                <blockquote class="m-transcript">
                  “{VOICE_TRANSCRIPT}”
                </blockquote>

                <p class="m-voice-footnote">Audio Opus cifrato su R2 · trascritto e archiviato.</p>
              </div>
            {:else}
              <div class="m-vault">
                <div class="m-vault-meta">
                  <span class="m-file-path">vault/daily/2026-11-24.md</span>
                  <span class="m-vault-note">Modifiche manuali preservate</span>
                </div>

                <ol class="m-md-list" aria-label="Righe del diario Obsidian">
                  {#each VAULT_ENTRIES as entry, i (entry.line)}
                    <li
                      class="m-md-line"
                      onpointerenter={(e) => playTick(i, getXNormFromEvent(e), false)}
                    >
                      <span class="m-md-num">{entry.line}</span>
                      <code>{entry.text}</code>
                    </li>
                  {/each}
                </ol>
              </div>
            {/if}
          </div>
        </div>

        <!-- Quiet 3-Step Flow Rail -->
        <nav class="m-flow-rail" aria-label="Passaggi del flusso">
          <button
            type="button"
            class="m-flow-step"
            class:active={captureMode === 'text'}
            onclick={(e) => {
              playClick(getXNormFromEvent(e));
              onModeChange('text');
            }}
          >
            <span class="m-step-num">01</span>
            <span>Testo da chat</span>
          </button>
          <span class="m-flow-sep" aria-hidden="true">—</span>
          <button
            type="button"
            class="m-flow-step"
            class:active={captureMode === 'voice'}
            onclick={(e) => {
              playClick(getXNormFromEvent(e));
              onModeChange('voice');
            }}
          >
            <span class="m-step-num">02</span>
            <span>Nota vocale</span>
          </button>
          <span class="m-flow-sep" aria-hidden="true">—</span>
          <button
            type="button"
            class="m-flow-step"
            class:active={captureMode === 'vault'}
            onclick={(e) => {
              playClick(getXNormFromEvent(e));
              onModeChange('vault');
            }}
          >
            <span class="m-step-num">03</span>
            <span>Obsidian Vault</span>
          </button>
        </nav>
      </section>
    {:else}
      <!-- INFO: Calm Editorial Index -->
      <section class="m-specs" aria-labelledby="minimal-spec-title">
        <header class="m-specs-head">
          <h1 id="minimal-spec-title">Architettura essenziale</h1>
          <button
            type="button"
            class="m-link"
            onpointerenter={(e) => playHover(getXNormFromEvent(e))}
            onclick={(e) => onOpenView('splash', e)}
          >
            ← Indietro
          </button>
        </header>

        <ol class="m-spec-list">
          {#each SPECS as item, idx (item.code)}
            <li
              class="m-spec-item"
              onpointerenter={(e) => playTick(idx, getXNormFromEvent(e), false)}
            >
              <span class="m-spec-num">{item.num}</span>
              <div class="m-spec-body">
                <h2>{item.title}</h2>
                <p>{item.text}</p>
              </div>
            </li>
          {/each}
        </ol>
      </section>
    {/if}
  </main>

  <!-- QUIET FOOTER -->
  <footer class="m-pad m-dock">
    <p class="m-colophon">Buddy Bot · Diario personale</p>

    <div class="m-controls" role="toolbar" aria-label="Controlli interfaccia">
      <button
        type="button"
        class="m-ctrl"
        onpointerenter={(e) => playHover(getXNormFromEvent(e))}
        onclick={(e) => onOpenView(view === 'core' ? 'splash' : 'core', e)}
      >
        {view === 'core' ? 'Panoramica' : 'Apri cattura'}
      </button>

      <span class="m-sep" aria-hidden="true">·</span>

      <button
        type="button"
        class="m-ctrl"
        class:muted={!sfxEnabled}
        aria-pressed={sfxEnabled}
        onpointerenter={(e) => playHover(getXNormFromEvent(e))}
        onclick={onToggleSfx}
      >
        Audio {sfxEnabled ? 'on' : 'off'}
      </button>

      <span class="m-sep" aria-hidden="true">·</span>

      <button
        type="button"
        class="m-ctrl"
        class:muted={!fxEnabled}
        aria-pressed={fxEnabled}
        onpointerenter={(e) => playHover(getXNormFromEvent(e))}
        onclick={onToggleFx}
      >
        Moto {fxEnabled ? 'on' : 'off'}
      </button>

      <span class="m-sep" aria-hidden="true">·</span>

      <button
        type="button"
        class="m-ctrl"
        onpointerenter={(e) => playHover(getXNormFromEvent(e))}
        onclick={onTogglePolarity}
      >
        {polarity === 'light' ? 'Scuro' : 'Chiaro'}
      </button>
    </div>
  </footer>
</div>

<style>
  .minimal-screen {
    --m-bg: #faf9f6;
    --m-surface: #ffffff;
    --m-subtle: #f3f2ed;
    --m-ink: #171715;
    --m-muted: #6e6d68;
    --m-faint: #a1a099;
    --m-line: rgba(23, 23, 21, 0.09);
    --m-line-strong: rgba(23, 23, 21, 0.2);
    --m-sage: #2b7a53;
    --m-btn-bg: #171715;
    --m-btn-ink: #faf9f6;
    --m-gutter: clamp(1.25rem, 5vw, 4rem);
    --m-serif: 'Newsreader', Georgia, 'Times New Roman', serif;
    --m-sans: 'Geist Variable', system-ui, -apple-system, sans-serif;
    --m-mono: 'JetBrains Mono', ui-monospace, monospace;

    position: relative;
    display: grid;
    grid-template-rows: auto 1fr auto;
    min-block-size: 100vh;
    min-block-size: 100svh;
    color-scheme: light;
    background: var(--m-bg);
    color: var(--m-ink);
    font-family: var(--m-sans);
    transition:
      background-color 260ms ease,
      color 260ms ease;
  }

  .minimal-screen[data-theme='dark'] {
    --m-bg: #111110;
    --m-surface: #181816;
    --m-subtle: #1f1f1c;
    --m-ink: #ecebe6;
    --m-muted: #93918a;
    --m-faint: #5e5d58;
    --m-line: rgba(236, 235, 230, 0.09);
    --m-line-strong: rgba(236, 235, 230, 0.2);
    --m-sage: #6cc091;
    --m-btn-bg: #ecebe6;
    --m-btn-ink: #111110;
    color-scheme: dark;
  }

  .m-pad {
    inline-size: min(calc(100% - 2 * var(--m-gutter)), 68rem);
    margin-inline: auto;
  }

  /* ─── Header ─── */
  .m-topbar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 1rem;
    padding-block: clamp(1.1rem, 2.8svh, 1.9rem);
  }

  .m-brand {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.2rem 0;
    border: 0;
    background: transparent;
    color: var(--m-ink);
    font: 500 0.88rem/1 var(--m-sans);
    letter-spacing: -0.01em;
    cursor: pointer;
  }

  .m-live-dot {
    inline-size: 7px;
    block-size: 7px;
    border-radius: 50%;
    background: var(--m-sage);
    transition: transform 220ms ease;
  }

  .m-live-dot.pulse {
    transform: scale(1.45);
  }

  .m-nav {
    display: inline-flex;
    align-items: center;
    gap: 1.25rem;
  }

  .m-link {
    padding: 0.2rem 0;
    border: 0;
    background: transparent;
    color: var(--m-muted);
    font: 400 0.84rem/1 var(--m-sans);
    text-decoration: none;
    cursor: pointer;
    transition: color 160ms ease;
  }

  .m-link:hover,
  .m-link.active {
    color: var(--m-ink);
  }

  /* ─── Main Stage ─── */
  .m-main {
    display: grid;
    align-items: center;
    padding-block: clamp(1.2rem, 4svh, 2.6rem);
  }

  /* ─── Splash ─── */
  .m-splash {
    display: grid;
    justify-items: center;
    text-align: center;
    gap: clamp(1.35rem, 3.6svh, 2.1rem);
    max-inline-size: 38rem;
    margin-inline: auto;
  }

  .m-kicker {
    color: var(--m-muted);
    font-size: 0.78rem;
    letter-spacing: 0.04em;
  }

  .m-headline {
    font-family: var(--m-serif);
    font-size: clamp(2.4rem, 5.4vw, 3.85rem);
    font-weight: 400;
    line-height: 1.08;
    letter-spacing: -0.025em;
    text-wrap: balance;
  }

  .m-headline em {
    font-style: italic;
    color: var(--m-muted);
  }

  .m-lead {
    max-inline-size: 46ch;
    color: var(--m-muted);
    font-size: clamp(0.95rem, 1.3vw, 1.05rem);
    line-height: 1.65;
    text-wrap: pretty;
  }

  .m-actions {
    display: inline-flex;
    flex-wrap: wrap;
    justify-content: center;
    align-items: center;
    gap: 0.75rem;
    margin-block-start: 0.4rem;
  }

  .m-primary-btn {
    padding: 0.76rem 1.5rem;
    border: 1px solid var(--m-btn-bg);
    border-radius: 999px;
    background: var(--m-btn-bg);
    color: var(--m-btn-ink);
    font: 500 0.86rem/1 var(--m-sans);
    cursor: pointer;
    transition: opacity 160ms ease, transform 140ms ease;
  }

  .m-primary-btn:hover {
    opacity: 0.88;
  }

  .m-primary-btn:active {
    transform: scale(0.985);
  }

  .m-secondary-btn {
    padding: 0.76rem 1.35rem;
    border: 1px solid var(--m-line-strong);
    border-radius: 999px;
    background: transparent;
    color: var(--m-ink);
    font: 400 0.86rem/1 var(--m-sans);
    cursor: pointer;
    transition: border-color 160ms ease, background-color 160ms ease;
  }

  .m-secondary-btn:hover {
    background: var(--m-subtle);
  }

  /* ─── Core Sheet ─── */
  .m-core {
    display: grid;
    gap: 1.25rem;
    inline-size: min(100%, 42rem);
    margin-inline: auto;
  }

  .m-core-header {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 1rem;
  }

  .m-core-header h1 {
    font-family: var(--m-serif);
    font-size: clamp(1.65rem, 3vw, 2.1rem);
    font-weight: 400;
    letter-spacing: -0.02em;
  }

  .m-core-sub {
    color: var(--m-muted);
    font-size: 0.86rem;
    margin-block-start: 0.2rem;
  }

  .m-sheet {
    border: 1px solid var(--m-line);
    border-radius: 16px;
    background: var(--m-surface);
    overflow: hidden;
  }

  .m-sheet-top {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 0.75rem;
    padding: 0 1.35rem;
    border-block-end: 1px solid var(--m-line);
  }

  .m-tabs {
    display: inline-flex;
    gap: 1.35rem;
  }

  .m-tab {
    position: relative;
    padding: 0.95rem 0;
    border: 0;
    background: transparent;
    color: var(--m-muted);
    font: 500 0.84rem/1 var(--m-sans);
    cursor: pointer;
    transition: color 150ms ease;
  }

  .m-tab:hover,
  .m-tab.active {
    color: var(--m-ink);
  }

  .m-tab.active::after {
    content: '';
    position: absolute;
    inset: auto 0 -1px 0;
    block-size: 1.5px;
    background: var(--m-ink);
  }

  .m-status {
    display: inline-flex;
    align-items: center;
    gap: 0.42rem;
    color: var(--m-muted);
    font-size: 0.76rem;
    font-variant-numeric: tabular-nums;
  }

  .m-status-dot {
    inline-size: 6px;
    block-size: 6px;
    border-radius: 50%;
    background: var(--m-sage);
  }

  .m-panel {
    display: grid;
    gap: 1.25rem;
    padding: clamp(1.15rem, 2.8vw, 1.55rem);
    min-block-size: 14.5rem;
    align-content: space-between;
  }

  .m-dialogue {
    display: grid;
    gap: 0.95rem;
  }

  .m-entry {
    display: grid;
    grid-template-columns: 3.4rem minmax(0, 1fr);
    gap: 0.75rem;
    align-items: baseline;
  }

  .m-entry--reply {
    padding-block-start: 0.95rem;
    border-block-start: 1px solid var(--m-line);
  }

  .m-label {
    color: var(--m-faint);
    font-size: 0.78rem;
  }

  .m-note {
    font-size: 0.98rem;
    line-height: 1.55;
    color: var(--m-ink);
  }

  .m-reply-body {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: baseline;
    gap: 0.5rem;
  }

  .m-receipt {
    font-family: var(--m-mono);
    font-size: 0.78rem;
    color: var(--m-muted);
  }

  .m-saved-tag {
    color: var(--m-sage);
    font-size: 0.74rem;
    font-weight: 500;
  }

  .m-composer {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 0.5rem;
    padding: 0.35rem 0.35rem 0.35rem 0.85rem;
    border: 1px solid var(--m-line-strong);
    border-radius: 999px;
    background: var(--m-bg);
  }

  .m-composer:focus-within {
    border-color: var(--m-ink);
  }

  .m-composer input {
    min-inline-size: 0;
    border: 0;
    background: transparent;
    color: var(--m-ink);
    font: 400 0.88rem/1.4 var(--m-sans);
  }

  .m-composer input::placeholder {
    color: var(--m-faint);
  }

  .m-composer input:focus {
    outline: none;
  }

  .m-send {
    padding: 0.48rem 1rem;
    border: 0;
    border-radius: 999px;
    background: var(--m-btn-bg);
    color: var(--m-btn-ink);
    font: 500 0.78rem/1 var(--m-sans);
    cursor: pointer;
    transition: opacity 150ms ease;
  }

  .m-send:hover {
    opacity: 0.86;
  }

  .m-presets {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.75rem;
    color: var(--m-faint);
    font-size: 0.76rem;
  }

  .m-preset-btn {
    padding: 0.15rem 0;
    border: 0;
    border-block-end: 1px solid transparent;
    background: transparent;
    color: var(--m-muted);
    font: 400 0.78rem/1.2 var(--m-sans);
    cursor: pointer;
    transition: color 140ms ease, border-color 140ms ease;
  }

  .m-preset-btn:hover,
  .m-preset-btn.selected {
    color: var(--m-ink);
    border-block-end-color: var(--m-ink);
  }

  /* Voice */
  .m-voice {
    display: grid;
    gap: 1.15rem;
  }

  .m-audio-strip {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    gap: 1rem;
    padding: 0.75rem 0.9rem;
    border: 1px solid var(--m-line);
    border-radius: 12px;
    background: var(--m-bg);
  }

  .m-play-circle {
    display: inline-grid;
    place-items: center;
    inline-size: 2.2rem;
    block-size: 2.2rem;
    border: 1px solid var(--m-line-strong);
    border-radius: 50%;
    background: var(--m-surface);
    color: var(--m-ink);
    font-size: 0.68rem;
    cursor: pointer;
    transition: background-color 150ms ease;
  }

  .m-play-circle:hover {
    background: var(--m-subtle);
  }

  .m-wave {
    display: grid;
    grid-template-columns: repeat(16, minmax(0, 1fr));
    align-items: center;
    gap: 5px;
    block-size: 2.2rem;
  }

  .m-wave-line {
    block-size: var(--h);
    border-radius: 999px;
    background: var(--m-ink);
    opacity: 0.28;
    transition: opacity 160ms ease;
  }

  .m-wave-line:hover {
    opacity: 0.85;
  }

  .m-wave.playing .m-wave-line {
    opacity: 0.7;
    animation: m-breathe 1.3s ease-in-out var(--d) infinite alternate;
  }

  @keyframes m-breathe {
    from {
      transform: scaleY(0.35);
    }
    to {
      transform: scaleY(1);
    }
  }

  .m-audio-meta {
    color: var(--m-muted);
    font-family: var(--m-mono);
    font-size: 0.74rem;
    font-variant-numeric: tabular-nums;
  }

  .m-transcript {
    margin: 0;
    font-family: var(--m-serif);
    font-style: italic;
    font-size: 1.2rem;
    line-height: 1.5;
    color: var(--m-ink);
  }

  .m-voice-footnote {
    color: var(--m-muted);
    font-size: 0.78rem;
  }

  /* Vault */
  .m-vault {
    display: grid;
    gap: 0.9rem;
  }

  .m-vault-meta {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 0.5rem;
    font-size: 0.76rem;
  }

  .m-file-path {
    font-family: var(--m-mono);
    color: var(--m-ink);
  }

  .m-vault-note {
    color: var(--m-sage);
  }

  .m-md-list {
    list-style: none;
    margin: 0;
    padding: 0;
    border-block-start: 1px solid var(--m-line);
  }

  .m-md-line {
    display: grid;
    grid-template-columns: 1.8rem minmax(0, 1fr);
    gap: 0.75rem;
    align-items: baseline;
    padding: 0.55rem 0.25rem;
    border-block-end: 1px solid var(--m-line);
    transition: background-color 140ms ease;
  }

  .m-md-line:hover {
    background: var(--m-subtle);
  }

  .m-md-num {
    color: var(--m-faint);
    font-family: var(--m-mono);
    font-size: 0.7rem;
  }

  .m-md-line code {
    font-family: var(--m-mono);
    font-size: 0.78rem;
    line-height: 1.5;
    color: var(--m-ink);
    word-break: break-word;
  }

  /* Flow Rail */
  .m-flow-rail {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    align-items: center;
    gap: 0.65rem;
    padding-block-start: 0.25rem;
  }

  .m-flow-step {
    display: inline-flex;
    align-items: baseline;
    gap: 0.4rem;
    padding: 0.3rem 0.45rem;
    border: 0;
    background: transparent;
    color: var(--m-muted);
    font: 400 0.8rem/1 var(--m-sans);
    cursor: pointer;
    transition: color 150ms ease;
  }

  .m-flow-step:hover,
  .m-flow-step.active {
    color: var(--m-ink);
  }

  .m-flow-step.active {
    font-weight: 500;
  }

  .m-step-num {
    font-family: var(--m-mono);
    font-size: 0.68rem;
    color: var(--m-faint);
  }

  .m-flow-step.active .m-step-num {
    color: var(--m-sage);
  }

  .m-flow-sep {
    color: var(--m-line-strong);
    font-size: 0.75rem;
  }

  /* ─── Specs Index ─── */
  .m-specs {
    display: grid;
    gap: 1.5rem;
    inline-size: min(100%, 40rem);
    margin-inline: auto;
  }

  .m-specs-head {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 1rem;
    padding-block-end: 1rem;
    border-block-end: 1px solid var(--m-line);
  }

  .m-specs-head h1 {
    font-family: var(--m-serif);
    font-size: clamp(1.65rem, 3vw, 2.2rem);
    font-weight: 400;
    letter-spacing: -0.02em;
  }

  .m-spec-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
  }

  .m-spec-item {
    display: grid;
    grid-template-columns: 3rem minmax(0, 1fr);
    gap: 1rem;
    padding: 1.1rem 0;
    border-block-end: 1px solid var(--m-line);
    align-items: baseline;
  }

  .m-spec-item:last-child {
    border-block-end: 0;
  }

  .m-spec-num {
    font-family: var(--m-mono);
    font-size: 0.74rem;
    color: var(--m-faint);
  }

  .m-spec-body {
    display: grid;
    gap: 0.3rem;
  }

  .m-spec-body h2 {
    font-family: var(--m-serif);
    font-size: 1.15rem;
    font-weight: 400;
    color: var(--m-ink);
  }

  .m-spec-body p {
    color: var(--m-muted);
    font-size: 0.92rem;
    line-height: 1.6;
  }

  /* ─── Footer ─── */
  .m-dock {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 0.75rem;
    padding-block: clamp(1rem, 2.5svh, 1.7rem);
    border-block-start: 1px solid var(--m-line);
  }

  .m-colophon {
    color: var(--m-faint);
    font-size: 0.78rem;
  }

  .m-controls {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
  }

  .m-ctrl {
    padding: 0.2rem 0.1rem;
    border: 0;
    background: transparent;
    color: var(--m-ink);
    font: 400 0.78rem/1 var(--m-sans);
    cursor: pointer;
    transition: opacity 150ms ease;
  }

  .m-ctrl.muted {
    color: var(--m-faint);
  }

  .m-ctrl:hover {
    opacity: 0.7;
  }

  .m-sep {
    color: var(--m-line-strong);
    font-size: 0.75rem;
  }

  button:focus-visible,
  a:focus-visible {
    outline: 1.5px solid var(--m-ink);
    outline-offset: 3px;
  }

  @media (max-width: 48rem) {
    .m-dock {
      padding-block-end: 4.5rem;
    }

    .m-entry {
      grid-template-columns: minmax(0, 1fr);
      gap: 0.25rem;
    }

    .m-spec-item {
      grid-template-columns: minmax(0, 1fr);
      gap: 0.35rem;
    }
  }

  @media (prefers-reduced-motion: no-preference) {
    .minimal-screen[data-fx='on'] .m-splash,
    .minimal-screen[data-fx='on'] .m-core,
    .minimal-screen[data-fx='on'] .m-specs {
      animation: m-fade 360ms ease both;
    }

    @keyframes m-fade {
      from {
        opacity: 0;
        transform: translateY(6px);
      }
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .m-wave.playing .m-wave-line {
      animation: none;
    }
  }
</style>

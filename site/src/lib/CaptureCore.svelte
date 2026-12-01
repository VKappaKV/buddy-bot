<script lang="ts">
  import {
    EQ_BARS,
    GITHUB_URL,
    PRESETS,
    VAULT_ENTRIES,
    VOICE_TRANSCRIPT,
    type CaptureMode,
  } from './buddyData';
  import {
    getXNormFromEvent,
    playClick,
    playHover,
    playTick,
    playToggle,
  } from './haptics';

  interface Props {
    mode: CaptureMode;
    onModeChange: (next: CaptureMode) => void;
    fxEnabled: boolean;
    capturing: boolean;
    selectedPreset: number;
    customSent: string | null;
    voicePlaying: boolean;
    lastLatency: number;
    onSubmitNote: (note: string, xNorm: number) => void;
    onSelectPreset: (index: number, xNorm: number) => void;
    onToggleVoice: (xNorm: number) => void;
  }

  let {
    mode,
    onModeChange,
    fxEnabled,
    capturing,
    selectedPreset,
    customSent,
    voicePlaying,
    lastLatency,
    onSubmitNote,
    onSelectPreset,
    onToggleVoice,
  }: Props = $props();

  let draft = $state('');
  let hoveredTick = $state<number | null>(null);
  let hoveredVaultLine = $state<number | null>(null);

  const ticks = Array.from({ length: 36 }, (_, i) => i);
  const railSegments = [0, 1, 2, 3, 4];

  const activeTextNote = $derived(customSent ?? PRESETS[selectedPreset].input);
  const activeReceipt = $derived(
    customSent ? 'Annotazione salvata · 2026-11-24.md' : PRESETS[selectedPreset].receipt
  );
  const filledTicks = $derived(
    hoveredTick !== null
      ? hoveredTick + 1
      : mode === 'text'
        ? PRESETS[selectedPreset].progress
        : mode === 'voice'
          ? 30
          : 36
  );

  function switchMode(next: CaptureMode, event: MouseEvent) {
    playClick(getXNormFromEvent(event));
    onModeChange(next);
  }

  function submitQuickNote(event: SubmitEvent) {
    event.preventDefault();
    const cleaned = draft.trim();
    if (!cleaned) return;
    onSubmitNote(cleaned, getXNormFromEvent(event));
    draft = '';
  }

  function pickPreset(index: number, event: MouseEvent) {
    onSelectPreset(index, getXNormFromEvent(event));
  }

  function handleToggleVoice(event: MouseEvent) {
    const xNorm = getXNormFromEvent(event);
    playToggle(!voicePlaying, xNorm);
    onToggleVoice(xNorm);
  }

  function scrubTick(index: number, event: PointerEvent) {
    if (hoveredTick === index) return;
    hoveredTick = index;
    playTick(index, getXNormFromEvent(event), (index + 1) % 6 === 0);
  }

  function hoverVaultRow(index: number, event: PointerEvent) {
    if (hoveredVaultLine === index) return;
    hoveredVaultLine = index;
    playTick(index + 3, getXNormFromEvent(event), index === 0);
  }
</script>

<div class="dither-frame" class:fx-off={!fxEnabled}>
  <span class="edge-serial" aria-hidden="true">BUDDY.CORE // 08104810</span>

  <section class="hardware-card" aria-label="Buddy Bot Capture Core">
    <header class="card-top">
      <div class="card-title-group">
        <span class="hazard-strip" aria-hidden="true"></span>
        <h2>CAPTURE CORE</h2>
        <!-- Spaceship 6-slice radial buffer knob -->
        <span class="buffer-knob" class:busy={capturing} aria-hidden="true">
          <i class="slice-bar b1"></i>
          <i class="slice-bar b2"></i>
          <i class="slice-bar b3"></i>
        </span>
      </div>

      <div class="mode-tabs" role="tablist" aria-label="Modalità di acquisizione">
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'text'}
          class="mode-tab"
          class:active={mode === 'text'}
          data-hud="MODE // TESTO"
          onpointerenter={(e) => playHover(getXNormFromEvent(e))}
          onclick={(e) => switchMode('text', e)}
        >
          TESTO
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'voice'}
          class="mode-tab"
          class:active={mode === 'voice'}
          data-hud="MODE // VOCALE"
          onpointerenter={(e) => playHover(getXNormFromEvent(e))}
          onclick={(e) => switchMode('voice', e)}
        >
          VOCALE
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'vault'}
          class="mode-tab"
          class:active={mode === 'vault'}
          data-hud="MODE // VAULT"
          onpointerenter={(e) => playHover(getXNormFromEvent(e))}
          onclick={(e) => switchMode('vault', e)}
        >
          VAULT
        </button>
      </div>
    </header>

    <div class="card-metrics">
      <span>
        {#if mode === 'text'}
          IN: TELEGRAM · WA
        {:else if mode === 'voice'}
          DURATA: 00:14 · OPUS
        {:else}
          SYNC: OBSIDIAN HEADLESS
        {/if}
      </span>
      <span class="metric-right" class:hot={capturing}>
        {#if mode === 'text'}
          ACK: {lastLatency}MS
        {:else if mode === 'voice'}
          CONFIDENZA: 99.2%
        {:else}
          CONFLITTI: 0
        {/if}
      </span>
    </div>

    <!-- Interactive Knurled 36-Tick FUI Meter (hover sweeps haptic detents) -->
    <div
      class="tick-bar"
      role="presentation"
      data-hud="SCRUB // METER"
      onpointerleave={() => (hoveredTick = null)}
    >
      {#each ticks as tick (tick)}
        <span
          role="presentation"
          class="tick-cell"
          class:filled={tick < filledTicks}
          class:tip={tick === filledTicks - 1}
          onpointerenter={(e) => scrubTick(tick, e)}
        ></span>
      {/each}
    </div>

    <div class="stage" role="tabpanel">
      {#if mode === 'text'}
        <div class="stream">
          <div class="row">
            <span class="role">TU</span>
            <p class="msg">{activeTextNote}</p>
          </div>
          <div class="row row--ack">
            <span class="role role--bot">BOT</span>
            <p class="msg msg--ack">{activeReceipt}</p>
            <span class="ok-pill" class:hot={capturing}>● {capturing ? 'SYNC' : 'OK'}</span>
          </div>
        </div>

        <form class="composer" onsubmit={submitQuickNote}>
          <input
            type="text"
            bind:value={draft}
            placeholder="Prova un appunto qui..."
            aria-label="Scrivi un appunto di prova"
            data-hud="INPUT // NOTE"
            maxlength="120"
            onkeydown={(e) => {
              if (e.key.length === 1) playTick(draft.length, 0.35, false);
            }}
          />
          <button
            type="submit"
            class="send-btn"
            data-hud="TX // CAPTURE"
            onpointerenter={(e) => playHover(getXNormFromEvent(e))}
          >
            [ INVIA ]
          </button>
        </form>

        <div class="preset-row">
          {#each PRESETS as preset, i (preset.label)}
            <button
              type="button"
              class="preset-chip"
              class:selected={customSent === null && selectedPreset === i}
              data-hud={`PRESET // 0${i + 1}`}
              onpointerenter={(e) => playHover(getXNormFromEvent(e))}
              onclick={(e) => pickPreset(i, e)}
            >
              {preset.label}
            </button>
          {/each}
        </div>
      {:else if mode === 'voice'}
        <div class="voice-module">
          <div class="voice-top">
            <button
              type="button"
              class="play-chip"
              data-hud={voicePlaying ? 'AUDIO // STOP' : 'AUDIO // PLAY'}
              onpointerenter={(e) => playHover(getXNormFromEvent(e))}
              onclick={handleToggleVoice}
              aria-pressed={voicePlaying}
            >
              {voicePlaying ? '■ PAUSA' : '▶ RIPRODUCI'}
            </button>
            <span class="voice-meta">VOCALE · 0:14 · R2 CRITTATO</span>
          </div>

          <div
            class="eq-matrix"
            class:playing={voicePlaying && fxEnabled}
            data-hud="SPECTRUM // 48K"
            aria-hidden="true"
          >
            {#each EQ_BARS as height, i (i)}
              <span
                role="presentation"
                class="eq-bar"
                style={`--h: ${height}%; --d: ${(i % 5) * 110}ms;`}
                onpointerenter={(e) => playTick(i, getXNormFromEvent(e), i % 4 === 0)}
              ></span>
            {/each}
          </div>

          <div class="row row--ack">
            <span class="role role--bot">BOT</span>
            <p class="msg msg--ack">Vocale salvato. «{VOICE_TRANSCRIPT}»</p>
            <span class="ok-pill">● SYNC</span>
          </div>
        </div>
      {:else}
        <div class="vault-preview">
          <div class="vault-head">
            <span class="vault-file">vault/daily/2026-11-24.md</span>
            <span class="vault-badge">MODIFICHE TUTELATE</span>
          </div>

          <!-- Spaceship-inspired Telemetry Rail beside Obsidian Markdown lines -->
          <ul
            class="vault-rail-list"
            aria-label="Righe del diario Obsidian"
            onpointerleave={() => (hoveredVaultLine = null)}
          >
            {#each VAULT_ENTRIES as entry, i (entry.line)}
              <li
                class="vault-line"
                class:active={hoveredVaultLine === i}
                data-hud={`VAULT // ${entry.tag}`}
                onpointerenter={(e) => hoverVaultRow(i, e)}
              >
                <span class="v-num">{entry.line}</span>
                <span class="v-meter" aria-hidden="true">
                  {#each railSegments as seg (seg)}
                    <i class="v-seg" class:lit={seg < entry.weight}></i>
                  {/each}
                </span>
                <code class="v-text">{entry.text}</code>
              </li>
            {/each}
          </ul>
        </div>
      {/if}
    </div>

    <footer class="card-footer">
      <p class="card-caption">
        CATTURA IMMEDIATA · PRIVATO PER DESIGN<br />
        TELEGRAM · WHATSAPP · GITHUB · LINEAR · OBSIDIAN
      </p>
      <a
        class="solid-pill"
        href={GITHUB_URL}
        target="_blank"
        rel="noreferrer"
        data-hud="EXT // GITHUB"
        onpointerenter={(e) => playHover(getXNormFromEvent(e))}
        onclick={(e) => playClick(getXNormFromEvent(e))}
      >
        CODICE ↗
      </a>
    </footer>
  </section>
</div>

<style>
  .dither-frame {
    position: relative;
    padding: clamp(0.85rem, 2.2vw, 1.5rem);
    border: 1px solid var(--edge);
    background:
      radial-gradient(circle at 1px 1px, var(--dither-dot) 1px, transparent 0) 0 0 / 4px 4px,
      linear-gradient(125deg, var(--dither-wash) 0%, transparent 56%);
  }

  .dither-frame.fx-off {
    background: var(--surface-glass);
  }

  .edge-serial {
    position: absolute;
    bottom: 0.85rem;
    left: 0.3rem;
    writing-mode: vertical-rl;
    transform: rotate(180deg);
    color: var(--muted);
    font-size: 0.52rem;
    letter-spacing: 0.2em;
    opacity: 0.65;
    pointer-events: none;
    user-select: none;
  }

  .hardware-card {
    display: grid;
    gap: 0.9rem;
    padding: clamp(1rem, 2.2vw, 1.45rem);
    border: 1px solid var(--edge-strong);
    border-radius: 14px;
    background: var(--card-bg);
    box-shadow: var(--card-shadow);
  }

  .card-top {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 0.75rem;
  }

  .card-title-group {
    display: inline-flex;
    align-items: center;
    gap: 0.6rem;
  }

  .hazard-strip {
    inline-size: 26px;
    block-size: 7px;
    background: repeating-linear-gradient(
      -55deg,
      var(--accent) 0 3px,
      transparent 3px 6px
    );
    opacity: 0.9;
  }

  /* Spaceship 6-slice radial buffer knob */
  .buffer-knob {
    position: relative;
    display: inline-grid;
    place-items: center;
    inline-size: 14px;
    block-size: 14px;
    border-radius: 50%;
    background: conic-gradient(var(--accent) 0deg 300deg, var(--edge-strong) 300deg 360deg);
    transition: transform 220ms ease;
  }

  .buffer-knob::before {
    content: '';
    position: absolute;
    inset: 3px;
    border-radius: 50%;
    background: var(--card-bg);
  }

  .buffer-knob::after {
    content: '';
    position: absolute;
    inline-size: 2px;
    block-size: 2px;
    border-radius: 50%;
    background: var(--ink);
  }

  .slice-bar {
    position: absolute;
    inline-size: 16px;
    block-size: 1.5px;
    background: var(--card-bg);
  }

  .b1 { transform: rotate(90deg); }
  .b2 { transform: rotate(30deg); }
  .b3 { transform: rotate(150deg); }

  .buffer-knob.busy {
    background: conic-gradient(var(--signal-red) 0deg 270deg, transparent 270deg 360deg);
    animation: knob-spin 700ms linear infinite;
  }

  @keyframes knob-spin {
    to {
      transform: rotate(360deg);
    }
  }

  h2 {
    color: var(--ink);
    font-size: 0.92rem;
    font-weight: 600;
    letter-spacing: 0.16em;
    text-transform: uppercase;
  }

  .mode-tabs {
    display: inline-flex;
    gap: 0.25rem;
  }

  .mode-tab {
    padding: 0.38rem 0.65rem;
    border: 1px solid var(--edge);
    background: transparent;
    color: var(--muted);
    font: 600 0.62rem/1 var(--mono);
    letter-spacing: 0.12em;
    cursor: pointer;
    transition: border-color 150ms ease, color 150ms ease, background-color 150ms ease;
  }

  .mode-tab:hover {
    color: var(--ink);
    border-color: var(--edge-strong);
  }

  .mode-tab.active {
    border-color: var(--accent);
    background: var(--accent-soft);
    color: var(--accent);
  }

  .mode-tab:focus-visible,
  .preset-chip:focus-visible,
  .send-btn:focus-visible,
  .play-chip:focus-visible,
  .solid-pill:focus-visible {
    outline: 1px solid var(--accent);
    outline-offset: 2px;
  }

  .card-metrics {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 0.5rem;
    color: var(--muted);
    font-size: 0.62rem;
    letter-spacing: 0.1em;
    font-variant-numeric: tabular-nums;
  }

  .metric-right {
    color: var(--ink);
    transition: color 160ms ease;
  }

  .metric-right.hot {
    color: var(--signal-red);
  }

  .tick-bar {
    display: grid;
    grid-template-columns: repeat(36, minmax(0, 1fr));
    gap: 3px;
    block-size: 16px;
    padding: 2px;
    border: 1px solid var(--edge);
    background: var(--void);
    cursor: ew-resize;
  }

  .tick-cell {
    background: var(--edge);
    transition: background-color 120ms ease;
  }

  .tick-cell.filled {
    background: var(--ink);
    opacity: 0.85;
  }

  .tick-cell.tip {
    background: var(--accent);
    opacity: 1;
    box-shadow: 0 0 8px var(--accent);
  }

  .stage {
    display: grid;
    gap: 0.75rem;
    padding: 0.85rem;
    border: 1px solid var(--edge);
    background: var(--stage-bg);
    min-block-size: 10.6rem;
    align-content: space-between;
  }

  .stream {
    display: grid;
    gap: 0.6rem;
  }

  .row {
    display: grid;
    grid-template-columns: 2.3rem minmax(0, 1fr) auto;
    align-items: baseline;
    gap: 0.6rem;
  }

  .row--ack {
    padding-block-start: 0.6rem;
    border-block-start: 1px dashed var(--edge-strong);
  }

  .role {
    color: var(--muted);
    font-size: 0.62rem;
    font-weight: 600;
    letter-spacing: 0.1em;
  }

  .role--bot {
    color: var(--accent);
  }

  .msg {
    color: var(--ink);
    font-family: 'Geist Variable', system-ui, sans-serif;
    font-size: 0.9rem;
    line-height: 1.4;
    overflow-wrap: anywhere;
  }

  .msg--ack {
    font-family: var(--mono);
    font-size: 0.76rem;
    color: var(--ink);
  }

  .ok-pill {
    color: var(--accent);
    font-size: 0.58rem;
    font-weight: 600;
    letter-spacing: 0.1em;
    white-space: nowrap;
  }

  .ok-pill.hot {
    color: var(--signal-red);
  }

  .composer {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 0.45rem;
  }

  .composer input {
    min-inline-size: 0;
    padding: 0.45rem 0.65rem;
    border: 1px solid var(--edge);
    background: var(--card-bg);
    color: var(--ink);
    font: 400 0.74rem/1.3 var(--mono);
  }

  .composer input::placeholder {
    color: var(--muted);
  }

  .composer input:focus {
    outline: none;
    border-color: var(--accent);
  }

  .send-btn {
    padding: 0.45rem 0.7rem;
    border: 1px solid var(--edge-strong);
    background: transparent;
    color: var(--ink);
    font: 600 0.62rem/1 var(--mono);
    letter-spacing: 0.08em;
    cursor: pointer;
    transition: border-color 140ms ease, color 140ms ease;
  }

  .send-btn:hover {
    border-color: var(--accent);
    color: var(--accent);
  }

  .preset-row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
  }

  .preset-chip {
    padding: 0.25rem 0.5rem;
    border: 1px solid var(--edge);
    background: transparent;
    color: var(--muted);
    font: 500 0.58rem/1 var(--mono);
    letter-spacing: 0.08em;
    text-transform: uppercase;
    cursor: pointer;
    transition: border-color 140ms ease, color 140ms ease, background-color 140ms ease;
  }

  .preset-chip:hover {
    border-color: var(--edge-strong);
    color: var(--ink);
  }

  .preset-chip.selected {
    border-color: var(--edge-strong);
    color: var(--ink);
    background: var(--surface);
  }

  .voice-module {
    display: grid;
    gap: 0.75rem;
  }

  .voice-top {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 0.5rem;
  }

  .play-chip {
    padding: 0.3rem 0.55rem;
    border: 1px solid var(--accent);
    background: var(--accent-soft);
    color: var(--accent);
    font: 600 0.6rem/1 var(--mono);
    letter-spacing: 0.1em;
    cursor: pointer;
  }

  .voice-meta {
    color: var(--muted);
    font-size: 0.6rem;
    letter-spacing: 0.1em;
  }

  .eq-matrix {
    display: grid;
    grid-template-columns: repeat(16, minmax(0, 1fr));
    align-items: end;
    gap: 4px;
    block-size: 3.1rem;
    padding: 0.35rem 0.4rem;
    border: 1px solid var(--edge);
    background: var(--card-bg);
  }

  .eq-bar {
    block-size: var(--h);
    background: linear-gradient(180deg, var(--accent) 0%, var(--ink) 45%, var(--muted) 100%);
    opacity: 0.85;
    transition: filter 120ms ease;
  }

  .eq-bar:hover {
    filter: brightness(1.35);
  }

  .eq-matrix.playing .eq-bar {
    animation: eq-pulse 1.15s ease-in-out var(--d) infinite alternate;
  }

  @keyframes eq-pulse {
    from {
      transform: scaleY(0.35);
      transform-origin: bottom;
    }
    to {
      transform: scaleY(1);
      transform-origin: bottom;
    }
  }

  .vault-preview {
    display: grid;
    gap: 0.6rem;
  }

  .vault-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 0.5rem;
    font-size: 0.62rem;
    letter-spacing: 0.08em;
  }

  .vault-file {
    color: var(--ink);
    font-weight: 600;
  }

  .vault-badge {
    color: var(--accent);
    font-size: 0.56rem;
    letter-spacing: 0.12em;
  }

  /* Spaceship-inspired left telemetry rail inside Vault view */
  .vault-rail-list {
    list-style: none;
    margin: 0;
    padding: 0.45rem 0.55rem;
    border: 1px solid var(--edge);
    background: var(--card-bg);
    display: grid;
    gap: 0.2rem;
  }

  .vault-line {
    display: grid;
    grid-template-columns: 1.5rem 2.1rem minmax(0, 1fr);
    align-items: center;
    gap: 0.5rem;
    padding: 0.24rem 0.3rem;
    border-inline-start: 1px solid transparent;
    transition: background-color 140ms ease, border-color 140ms ease;
  }

  .vault-line.active {
    background: var(--accent-soft);
    border-inline-start-color: var(--accent);
  }

  .v-num {
    color: var(--dim);
    font-size: 0.58rem;
    font-variant-numeric: tabular-nums;
  }

  .vault-line.active .v-num {
    color: var(--accent);
  }

  .v-meter {
    display: inline-flex;
    gap: 2px;
    align-items: center;
  }

  .v-seg {
    inline-size: 4px;
    block-size: 6px;
    background: var(--edge);
    transition: background-color 140ms ease;
  }

  .v-seg.lit {
    background: var(--muted);
  }

  .vault-line.active .v-seg.lit {
    background: var(--accent);
  }

  .v-text {
    color: var(--ink);
    font: 400 0.72rem/1.45 var(--mono);
    white-space: pre-wrap;
    word-break: break-word;
  }

  .card-footer {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 0.8rem;
    padding-block-start: 0.25rem;
  }

  .card-caption {
    color: var(--muted);
    font-size: 0.56rem;
    line-height: 1.55;
    letter-spacing: 0.1em;
    text-transform: uppercase;
  }

  .solid-pill {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0.52rem 1.05rem;
    border-radius: 999px;
    background: var(--pill-bg);
    color: var(--pill-ink);
    font-size: 0.66rem;
    font-weight: 700;
    letter-spacing: 0.12em;
    text-decoration: none;
    text-transform: uppercase;
    transition: transform 160ms ease, opacity 160ms ease;
  }

  .solid-pill:hover {
    opacity: 0.9;
    transform: translateY(-1px);
  }

  @media (max-width: 40rem) {
    .edge-serial {
      display: none;
    }

    .dither-frame {
      padding: 0.55rem;
    }

    .vault-line {
      grid-template-columns: 1.35rem minmax(0, 1fr);
    }

    .v-meter {
      display: none;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .eq-matrix.playing .eq-bar,
    .buffer-knob.busy {
      animation: none;
    }
  }
</style>

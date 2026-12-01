<script lang="ts">
  import CaptureCore from '../CaptureCore.svelte';
  import PointerHUD from '../PointerHUD.svelte';
  import TelemetryDial from '../TelemetryDial.svelte';
  import {
    GITHUB_URL,
    SPECS,
    type CaptureMode,
    type Polarity,
    type View,
  } from '../buddyData';
  import { getXNormFromEvent, playClick, playHover, playTick } from '../haptics';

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

  let pointerX = $state(0);
  let pointerY = $state(0);

  const glyphCells = [
    'solid',
    'solid',
    'empty',
    'solid',
    'signal',
    'solid',
    'solid',
    'solid',
    'empty',
  ] as const;

  function pad4(n: number): string {
    return String(Math.max(0, Math.min(9999, n))).padStart(4, '0');
  }
</script>

<div class="screen" data-theme={polarity} data-fx={fxEnabled ? 'on' : 'off'} data-view={view}>
  <PointerHUD
    {fxEnabled}
    onCoordChange={(cx, cy) => {
      pointerX = cx;
      pointerY = cy;
    }}
  />

  <a
    class="skip-link"
    href="#main-stage"
    onclick={(e) => {
      e.preventDefault();
      onOpenView('core', e);
    }}
  >
    Apri Buddy Bot Core
  </a>

  <!-- Atmospheric Lefos Shadow Veil + 1-bit Dither Edge -->
  <div class="atmosphere" aria-hidden="true"></div>

  <!-- Concentric Precision FUI Reticle -->
  <svg
    class="splash-reticle"
    viewBox="0 0 400 400"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <circle cx="200" cy="200" r="184" stroke="var(--edge)" stroke-width="1" />
    <circle cx="200" cy="200" r="146" stroke="var(--edge)" stroke-width="1" stroke-dasharray="2 6" />
    <line x1="200" y1="6" x2="200" y2="26" stroke="var(--edge-strong)" stroke-width="1" />
    <line x1="200" y1="374" x2="200" y2="394" stroke="var(--edge-strong)" stroke-width="1" />
    <line x1="6" y1="200" x2="26" y2="200" stroke="var(--edge-strong)" stroke-width="1" />
    <line x1="374" y1="200" x2="394" y2="200" stroke="var(--edge-strong)" stroke-width="1" />
    <g class="reticle-orbit">
      <path d="M 200 16 A 184 184 0 0 1 258 26" stroke="var(--accent)" stroke-width="1.5" />
      <circle cx="330" cy="70" r="2.2" fill="var(--signal-red)" />
    </g>
  </svg>

  <!-- Subtle FUI Registration Marks -->
  <span class="corner-bracket corner-bracket--tl" aria-hidden="true">┌</span>
  <span class="corner-bracket corner-bracket--tr" aria-hidden="true">┐</span>
  <span class="corner-bracket corner-bracket--bl" aria-hidden="true">└</span>
  <span class="corner-bracket corner-bracket--br" aria-hidden="true">┘</span>
  <span class="margin-serial" aria-hidden="true">REV.26 // BB-04 // 08104810</span>

  <!-- TOP BAR -->
  <header class="frame-pad topbar">
    <div class="sys-tag">
      <span class="sys-knob" class:hot={capturing} aria-hidden="true"></span>
      <span>BB.04</span>
      <span class="sys-hatch" aria-hidden="true"></span>
      <span class="sys-live" class:hot={capturing}>{capturing ? 'SYNC' : 'READY'}</span>
    </div>

    <nav class="top-actions" aria-label="Navigazione principale">
      <button
        type="button"
        class="ghost-cmd"
        class:active={view === 'info'}
        data-hud="VIEW // SPEC"
        onpointerenter={(e) => playHover(getXNormFromEvent(e))}
        onclick={(e) => onOpenView(view === 'info' ? 'splash' : 'info', e)}
      >
        <span>INFO</span>
        <span class="reticle-glyph" aria-hidden="true">{view === 'info' ? '×' : '+'}</span>
      </button>
      <a
        class="ghost-cmd"
        href={GITHUB_URL}
        target="_blank"
        rel="noreferrer"
        data-hud="EXT // GITHUB"
        onpointerenter={(e) => playHover(getXNormFromEvent(e))}
        onclick={(e) => playClick(getXNormFromEvent(e))}
      >
        CODICE ↗
      </a>
    </nav>
  </header>

  <!-- MAIN VIEWPORT STAGE -->
  <main id="main-stage" class="frame-pad">
    {#if view === 'splash'}
      <section class="splash" aria-labelledby="brand-title">
        <div class="brand-lockup">
          <div class="wordmark-row">
            <div class="buddy-glyph" data-hud="GLYPH // BB" aria-hidden="true">
              {#each glyphCells as cell, idx (idx)}
                <span
                  role="presentation"
                  class="px"
                  class:px--empty={cell === 'empty'}
                  class:px--signal={cell === 'signal'}
                  onpointerenter={(e) => {
                    if (cell !== 'empty') playTick(idx, getXNormFromEvent(e), cell === 'signal');
                  }}
                ></span>
              {/each}
            </div>

            <h1 id="brand-title" class="wordmark">
              <span class="wordmark-strong">BUDDY</span><span class="wordmark-light">BOT</span>
            </h1>
          </div>

          <p class="micro-sub">DIARIO PERSONALE · VOCE · TESTO · OBSIDIAN VAULT</p>
        </div>

        <button
          type="button"
          class="enter-cmd"
          data-hud="CMD // ENTER"
          onpointerenter={(e) => playHover(getXNormFromEvent(e))}
          onclick={(e) => onOpenView('core', e)}
        >
          <span class="bkt" aria-hidden="true">[</span>
          <span class="diamond" aria-hidden="true"></span>
          <span>ENTRA IN BUDDY</span>
          <span class="diamond" aria-hidden="true"></span>
          <span class="bkt" aria-hidden="true">]</span>
        </button>
      </section>
    {:else if view === 'core'}
      <section class="core-workspace" aria-labelledby="core-title">
        <div class="core-topbar">
          <div class="core-heading">
            <h1 id="core-title">Buddy Bot Core</h1>
            <span class="core-code">SYS // ACTIVE CAPTURE</span>
          </div>
          <button
            type="button"
            class="ghost-cmd"
            data-hud="NAV // SPLASH"
            onpointerenter={(e) => playHover(getXNormFromEvent(e))}
            onclick={(e) => onOpenView('splash', e)}
          >
            [ ← SPLASH ]
          </button>
        </div>

        <div class="core-grid">
          <CaptureCore
            mode={captureMode}
            {onModeChange}
            {fxEnabled}
            {capturing}
            {selectedPreset}
            {customSent}
            {voicePlaying}
            lastLatency={liveLatency}
            {onSubmitNote}
            {onSelectPreset}
            {onToggleVoice}
          />
          <TelemetryDial
            activeMode={captureMode}
            onSelectMode={onModeChange}
            {fxEnabled}
            {capturing}
          />
        </div>
      </section>
    {:else}
      <section class="spec-panel" aria-labelledby="spec-title">
        <header class="spec-header">
          <h1 id="spec-title">SPECIFICHE // BUDDY BOT</h1>
          <button
            type="button"
            class="ghost-cmd"
            data-hud="CMD // CLOSE"
            onpointerenter={(e) => playHover(getXNormFromEvent(e))}
            onclick={(e) => onOpenView('splash', e)}
          >
            [ CHIUDI ]
          </button>
        </header>

        <dl class="spec-list">
          {#each SPECS as item, idx (item.code)}
            <div
              role="presentation"
              class="spec-row"
              data-hud={`SPEC // 0${idx + 1}`}
              onpointerenter={(e) => playTick(idx + 2, getXNormFromEvent(e), false)}
            >
              <dt>{item.code}</dt>
              <dd>{item.text}</dd>
            </div>
          {/each}
        </dl>
      </section>
    {/if}
  </main>

  <!-- BOTTOM UTILITY DOCK -->
  <footer class="frame-pad dock">
    <p class="colophon">BUDDY BOT SYSTEMS.</p>

    <div class="micro-tray" aria-label="Telemetria in tempo reale">
      <span class="tray-cell" class:hot={capturing}>
        <span>»</span>
        <strong>{liveLatency}ms</strong>
      </span>
      <span class="tray-cell">
        <span>¶</span>
        <strong>3 nodi</strong>
      </span>
      <span class="tray-cell">
        <span>sync</span>
        <strong>100%</strong>
      </span>
      <span class="tray-cell">
        <strong>{pad4(pointerX)}·{pad4(pointerY)}</strong>
      </span>
    </div>

    <div class="utility-strip" role="toolbar" aria-label="Controlli interfaccia">
      <button
        type="button"
        class="herald-btn"
        data-hud={view === 'core' ? 'NAV // SPLASH' : 'CMD // CORE'}
        onpointerenter={(e) => playHover(getXNormFromEvent(e))}
        onclick={(e) => onOpenView(view === 'core' ? 'splash' : 'core', e)}
      >
        {view === 'core' ? 'TORNA ALLA SPLASH' : 'APRI CAPTURE CORE'}
      </button>

      <button
        type="button"
        class="util-toggle"
        class:on={sfxEnabled}
        aria-pressed={sfxEnabled}
        aria-label={`Audio aptico: ${sfxEnabled ? 'attivo' : 'disattivo'}`}
        data-hud={sfxEnabled ? 'SFX // ON' : 'SFX // OFF'}
        onpointerenter={(e) => playHover(getXNormFromEvent(e))}
        onclick={onToggleSfx}
      >
        <span>♪ {sfxEnabled ? 'ON' : 'OFF'}</span>
      </button>

      <button
        type="button"
        class="util-toggle"
        class:on={fxEnabled}
        aria-pressed={fxEnabled}
        data-hud={fxEnabled ? 'FX // ON' : 'FX // OFF'}
        onpointerenter={(e) => playHover(getXNormFromEvent(e))}
        onclick={onToggleFx}
      >
        <span class="util-dot" aria-hidden="true"></span>
        <span>FX</span>
      </button>

      <button
        type="button"
        class="util-toggle on"
        aria-label={`Tema: ${polarity === 'dark' ? 'Scuro' : 'Chiaro'}`}
        data-hud={`THEME // ${polarity.toUpperCase()}`}
        onpointerenter={(e) => playHover(getXNormFromEvent(e))}
        onclick={onTogglePolarity}
      >
        <span>{polarity === 'dark' ? 'DARK' : 'LIGHT'}</span>
      </button>
    </div>
  </footer>
</div>

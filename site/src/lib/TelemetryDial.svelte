<script lang="ts">
  import { getXNormFromEvent, playClick, playHover, playTick } from './haptics';

  type Mode = 'text' | 'voice' | 'vault';

  interface Props {
    activeMode: Mode;
    onSelectMode: (next: Mode) => void;
    fxEnabled: boolean;
    capturing?: boolean;
  }

  let { activeMode, onSelectMode, fxEnabled, capturing = false }: Props = $props();

  const rulerTicks = Array.from({ length: 41 }, (_, i) => i);
  const degreeTicks = Array.from({ length: 72 }, (_, i) => i * 5);
  const vectorTicks = [0.25, 0.5, 0.75];

  let hoveredSector = $state<Mode | null>(null);
  let lastDialTick = -1;

  const displayMode = $derived(hoveredSector ?? activeMode);

  const sectorMeta: Record<
    Mode,
    { angle: number; metric: string; channel: string; strength: string; vectorEnd: [number, number] }
  > = {
    text: {
      angle: -42,
      metric: '01',
      channel: 'CAPTURE // TEXT',
      strength: '94%',
      vectorEnd: [112, 72],
    },
    voice: {
      angle: 34,
      metric: '02',
      channel: 'AUDIO // 48KHZ',
      strength: '99%',
      vectorEnd: [214, 82],
    },
    vault: {
      angle: 138,
      metric: '03',
      channel: 'SYNC // VAULT',
      strength: '100%',
      vectorEnd: [204, 182],
    },
  };

  const current = $derived(sectorMeta[displayMode]);

  function selectSector(mode: Mode, event: MouseEvent) {
    playClick(getXNormFromEvent(event));
    onSelectMode(mode);
  }

  function enterSector(mode: Mode, event: PointerEvent) {
    hoveredSector = mode;
    playHover(getXNormFromEvent(event));
  }

  function leaveSector() {
    hoveredSector = null;
  }

  function handleDialMove(event: PointerEvent) {
    const el = event.currentTarget;
    if (!(el instanceof SVGSVGElement)) return;
    const rect = el.getBoundingClientRect();
    const dx = event.clientX - (rect.left + rect.width / 2);
    const dy = event.clientY - (rect.top + rect.height / 2);
    const dist = Math.hypot(dx, dy);
    if (dist < rect.width * 0.16 || dist > rect.width * 0.44) return;
    const deg = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
    const step = Math.floor(deg / 12);
    if (step !== lastDialTick) {
      lastDialTick = step;
      playTick(step, getXNormFromEvent(event), step % 5 === 0);
    }
  }
</script>

<aside class="telemetry-panel" aria-label="Telemetria di sistema interattiva">
  <div class="ruler" aria-hidden="true">
    <div class="ruler-labels">
      <span>0</span>
      <span>20</span>
      <span>40</span>
      <span>60</span>
      <span>80</span>
    </div>
    <div class="ruler-ticks">
      {#each rulerTicks as tick (tick)}
        <span
          class="tick"
          class:major={tick % 10 === 0}
          class:mid={tick % 5 === 0 && tick % 10 !== 0}
        ></span>
      {/each}
    </div>
  </div>

  <div class="dial-stage">
    <svg
      class="dial-svg"
      class:fx-off={!fxEnabled}
      class:capturing
      viewBox="0 0 320 260"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      data-hud="STEER // DIAL"
      onpointermove={handleDialMove}
      onpointerleave={() => (lastDialTick = -1)}
      aria-hidden="true"
    >
      <!-- Coordinate crosshairs -->
      <line x1="160" y1="12" x2="160" y2="248" stroke="var(--edge)" stroke-width="1" stroke-dasharray="2 4" />
      <line x1="20" y1="130" x2="300" y2="130" stroke="var(--edge)" stroke-width="1" stroke-dasharray="2 4" />

      <!-- Concentric 25 / 50 / 75 calibration rings (Spaceship inspired) -->
      <circle cx="160" cy="130" r="96" stroke="var(--edge-strong)" stroke-width="1" />
      <circle cx="160" cy="130" r="74" stroke="var(--edge)" stroke-width="1" />
      <circle cx="160" cy="130" r="52" stroke="var(--edge-strong)" stroke-width="1" stroke-dasharray="3 3" />

      <!-- Calibration numerals 25 / 50 / 75 -->
      <text x="118" y="106" fill="var(--dim)" font-family="var(--mono)" font-size="7.5">25</text>
      <text x="100" y="90" fill="var(--dim)" font-family="var(--mono)" font-size="7.5">50</text>
      <text x="82" y="74" fill="var(--dim)" font-family="var(--mono)" font-size="7.5">75</text>

      <!-- Calibrated degree ticks -->
      {#each degreeTicks as deg (deg)}
        {@const rad = (deg * Math.PI) / 180}
        {@const isMajor = deg % 30 === 0}
        {@const r1 = isMajor ? 88 : 92}
        {@const r2 = 96}
        <line
          x1={160 + Math.cos(rad) * r1}
          y1={130 + Math.sin(rad) * r1}
          x2={160 + Math.cos(rad) * r2}
          y2={130 + Math.sin(rad) * r2}
          stroke={isMajor ? 'var(--muted)' : 'var(--edge-strong)'}
          stroke-width="1"
        />
      {/each}

      <!-- Active graduated steering vector with 25/50/75 ruler ticks -->
      <line
        x1="160"
        y1="130"
        x2={current.vectorEnd[0]}
        y2={current.vectorEnd[1]}
        stroke="var(--ink)"
        stroke-width="1"
        opacity="0.7"
      />
      {#each vectorTicks as ratio (ratio)}
        {@const vx = 160 + (current.vectorEnd[0] - 160) * ratio}
        {@const vy = 130 + (current.vectorEnd[1] - 130) * ratio}
        <circle cx={vx} cy={vy} r="1.4" fill="var(--accent)" />
      {/each}

      <!-- Active sweep arc & hot reticle tip -->
      <g
        class="sweep-group"
        style={`transform: rotate(${current.angle}deg); transform-origin: 160px 130px;`}
      >
        <path
          d="M 160 34 A 96 96 0 0 1 228 62"
          stroke="var(--accent)"
          stroke-width="2"
          stroke-linecap="square"
        />
        <line x1="160" y1="130" x2="160" y2="40" stroke="var(--signal-red)" stroke-width="1" opacity="0.85" />
        <circle cx="160" cy="40" r="3" fill="var(--signal-red)" />
      </g>

      <!-- 45° Dogleg Callout Leader Lines -->
      <polyline
        points="112,72 86,46 18,46"
        stroke={displayMode === 'text' ? 'var(--accent)' : 'var(--edge-strong)'}
        stroke-width="1"
      />
      <circle
        cx="112"
        cy="72"
        r="3"
        fill={displayMode === 'text' ? 'var(--accent)' : 'var(--muted)'}
      />

      <polyline
        points="214,82 240,56 302,56"
        stroke={displayMode === 'voice' ? 'var(--accent)' : 'var(--edge-strong)'}
        stroke-width="1"
      />
      <circle
        cx="214"
        cy="82"
        r="3"
        fill={displayMode === 'voice' ? 'var(--accent)' : 'var(--muted)'}
      />

      <polyline
        points="204,182 232,210 302,210"
        stroke={displayMode === 'vault' ? 'var(--accent)' : 'var(--edge-strong)'}
        stroke-width="1"
      />
      <circle
        cx="204"
        cy="182"
        r="3"
        fill={displayMode === 'vault' ? 'var(--accent)' : 'var(--muted)'}
      />

      <!-- Center hub with Spaceship hot pulse ring on capture -->
      <circle
        cx="160"
        cy="130"
        r="30"
        fill="var(--surface)"
        stroke={capturing ? 'var(--signal-red)' : 'var(--edge-strong)'}
        stroke-width="1"
      />
      <text
        x="160"
        y="134"
        text-anchor="middle"
        fill="var(--ink)"
        font-family="var(--mono)"
        font-size="16"
        font-weight="700"
        letter-spacing="-0.04em"
      >
        {current.metric}
      </text>
      <text
        x="160"
        y="147"
        text-anchor="middle"
        fill="var(--muted)"
        font-family="var(--mono)"
        font-size="7.5"
        letter-spacing="0.1em"
      >
        {current.strength}
      </text>
    </svg>

    <!-- Clickable Interactive FUI Sector Pills -->
    <button
      type="button"
      class="callout callout--tl"
      class:active={activeMode === 'text'}
      data-hud="NODE // TG·WA"
      onpointerenter={(e) => enterSector('text', e)}
      onpointerleave={leaveSector}
      onclick={(e) => selectSector('text', e)}
    >
      TG · WA
    </button>

    <button
      type="button"
      class="callout callout--tr"
      class:active={activeMode === 'voice'}
      data-hud="NODE // VOICE"
      onpointerenter={(e) => enterSector('voice', e)}
      onpointerleave={leaveSector}
      onclick={(e) => selectSector('voice', e)}
    >
      VOICE SYNC
    </button>

    <button
      type="button"
      class="callout callout--br"
      class:active={activeMode === 'vault'}
      data-hud="NODE // VAULT"
      onpointerenter={(e) => enterSector('vault', e)}
      onpointerleave={leaveSector}
      onclick={(e) => selectSector('vault', e)}
    >
      OBSIDIAN
    </button>
  </div>

  <div class="telemetry-footer">
    <div class="telemetry-row">
      <span class="k">NODE</span>
      <span class="v">{current.channel}</span>
    </div>
    <div class="telemetry-row">
      <span class="k">PIPELINE</span>
      <span class="v">
        <span class="live-dot" class:hot={capturing} aria-hidden="true"></span>
        {capturing ? 'SYNCING // EDGE' : 'EDGE · ZERO-LOSS'}
      </span>
    </div>
  </div>
</aside>

<style>
  .telemetry-panel {
    position: relative;
    display: grid;
    grid-template-rows: auto 1fr auto;
    gap: 0.75rem;
    padding: 1rem 1.1rem;
    border: 1px solid var(--edge);
    background: var(--surface-glass);
    backdrop-filter: blur(8px);
  }

  .telemetry-panel::before,
  .telemetry-panel::after {
    content: '';
    position: absolute;
    inline-size: 7px;
    block-size: 7px;
    border-color: var(--ink);
    border-style: solid;
    opacity: 0.45;
    pointer-events: none;
  }

  .telemetry-panel::before {
    inset: -1px auto auto -1px;
    border-width: 1px 0 0 1px;
  }

  .telemetry-panel::after {
    inset: auto -1px -1px auto;
    border-width: 0 1px 1px 0;
  }

  .ruler {
    display: grid;
    gap: 0.25rem;
  }

  .ruler-labels {
    display: flex;
    justify-content: space-between;
    color: var(--muted);
    font-size: 0.58rem;
    letter-spacing: 0.1em;
    font-variant-numeric: tabular-nums;
  }

  .ruler-ticks {
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    block-size: 8px;
    border-block-end: 1px solid var(--edge);
  }

  .tick {
    inline-size: 1px;
    block-size: 3px;
    background: var(--edge-strong);
  }

  .tick.mid {
    block-size: 5px;
    background: var(--muted);
  }

  .tick.major {
    block-size: 8px;
    background: var(--ink);
    opacity: 0.7;
  }

  .dial-stage {
    position: relative;
    display: grid;
    place-items: center;
    min-block-size: 14.5rem;
  }

  .dial-svg {
    inline-size: 100%;
    max-inline-size: 20rem;
    block-size: auto;
    overflow: visible;
    cursor: crosshair;
  }

  .sweep-group {
    transition: transform 480ms cubic-bezier(0.22, 1, 0.36, 1);
  }

  .dial-svg.fx-off .sweep-group {
    transition: none;
  }

  .callout {
    position: absolute;
    padding: 0.22rem 0.54rem;
    border: 1px solid var(--edge-strong);
    border-radius: 999px;
    background: var(--surface);
    color: var(--muted);
    font: 600 0.56rem/1 var(--mono);
    letter-spacing: 0.12em;
    text-transform: uppercase;
    white-space: nowrap;
    cursor: pointer;
    transition: border-color 150ms ease, color 150ms ease, background-color 150ms ease, transform 150ms ease;
  }

  .callout:hover {
    border-color: var(--ink);
    color: var(--ink);
    transform: translateY(-1px);
  }

  .callout.active {
    border-color: var(--accent);
    color: var(--accent-contrast);
    background: var(--accent);
  }

  .callout:focus-visible {
    outline: 1px solid var(--accent);
    outline-offset: 2px;
  }

  .callout--tl {
    inset-block-start: 0.65rem;
    inset-inline-start: 0.15rem;
  }

  .callout--tr {
    inset-block-start: 1.25rem;
    inset-inline-end: 0.15rem;
  }

  .callout--br {
    inset-block-end: 0.85rem;
    inset-inline-end: 0.15rem;
  }

  .telemetry-footer {
    display: grid;
    gap: 0.4rem;
    padding-block-start: 0.7rem;
    border-block-start: 1px solid var(--edge);
    font-size: 0.62rem;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }

  .telemetry-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 0.5rem;
  }

  .k {
    color: var(--muted);
  }

  .v {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    color: var(--ink);
    font-weight: 500;
  }

  .live-dot {
    inline-size: 5px;
    block-size: 5px;
    border-radius: 50%;
    background: var(--accent);
    box-shadow: 0 0 8px var(--accent);
    transition: background-color 160ms ease, box-shadow 160ms ease;
  }

  .live-dot.hot {
    background: var(--signal-red);
    box-shadow: 0 0 10px var(--signal-red);
  }

  @media (prefers-reduced-motion: reduce) {
    .sweep-group,
    .callout {
      transition: none;
    }
  }
</style>

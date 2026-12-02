<script lang="ts">
  interface Props {
    fxEnabled: boolean;
    onCoordChange?: (x: number, y: number) => void;
  }

  let { fxEnabled, onCoordChange }: Props = $props();

  let visible = $state(false);
  let x = $state(0);
  let y = $state(0);
  let isLive = $state(false);
  let isPressed = $state(false);
  let hudLabel = $state('');

  function handlePointerMove(event: PointerEvent) {
    if (event.pointerType !== 'mouse') return;
    visible = true;
    x = Math.round(event.clientX);
    y = Math.round(event.clientY);
    onCoordChange?.(x, y);

    const target = event.target instanceof Element ? event.target.closest('[data-hud]') : null;
    if (target) {
      isLive = true;
      hudLabel = target.getAttribute('data-hud') ?? '';
    } else {
      isLive = false;
      hudLabel = '';
    }
  }

  function handlePointerDown(event: PointerEvent) {
    if (event.pointerType !== 'mouse') return;
    isPressed = true;
  }

  function handlePointerUp() {
    isPressed = false;
  }

  function handlePointerLeave() {
    visible = false;
    isLive = false;
    isPressed = false;
    hudLabel = '';
  }

  function pad4(n: number): string {
    return String(Math.max(0, Math.min(9999, n))).padStart(4, '0');
  }
</script>

<svelte:window
  onpointermove={handlePointerMove}
  onpointerdown={handlePointerDown}
  onpointerup={handlePointerUp}
  onpointerleave={handlePointerLeave}
/>

{#if fxEnabled && visible}
  <div
    class="pointer-hud"
    class:live={isLive}
    class:pressed={isPressed}
    style={`--cx: ${x}px; --cy: ${y}px;`}
    aria-hidden="true"
  >
    <!-- Full-viewport hairline crosshair with 16px gap around cursor (Spaceship) -->
    <div class="hairline hairline--v"></div>
    <div class="hairline hairline--h"></div>

    <!-- Corner brackets & contextual readout anchored at pointer -->
    <div class="reticle-box">
      <span class="bk bk--tl"></span>
      <span class="bk bk--tr"></span>
      <span class="bk bk--bl"></span>
      <span class="bk bk--br"></span>
      <span class="reticle-readout">
        {hudLabel ? hudLabel : `${pad4(x)}·${pad4(y)}`}
      </span>
    </div>
  </div>
{/if}

<style>
  .pointer-hud {
    position: fixed;
    inset: 0;
    z-index: 40;
    pointer-events: none;
    overflow: hidden;
  }

  @media (hover: none), (pointer: coarse) {
    .pointer-hud {
      display: none;
    }
  }

  .hairline {
    position: absolute;
    background: var(--crosshair-line);
    transition: background-color 140ms ease;
  }

  .pointer-hud.live .hairline {
    background: var(--crosshair-live);
  }

  .hairline--v {
    top: 0;
    bottom: 0;
    left: var(--cx);
    width: 1px;
    mask-image: linear-gradient(
      to bottom,
      #000 0,
      #000 calc(var(--cy) - 10px),
      transparent calc(var(--cy) - 10px),
      transparent calc(var(--cy) + 10px),
      #000 calc(var(--cy) + 10px),
      #000 100%
    );
  }

  .hairline--h {
    left: 0;
    right: 0;
    top: var(--cy);
    height: 1px;
    mask-image: linear-gradient(
      to right,
      #000 0,
      #000 calc(var(--cx) - 10px),
      transparent calc(var(--cx) - 10px),
      transparent calc(var(--cx) + 10px),
      #000 calc(var(--cx) + 10px),
      #000 100%
    );
  }

  .reticle-box {
    position: absolute;
    left: var(--cx);
    top: var(--cy);
    inline-size: 20px;
    block-size: 20px;
    transform: translate(-50%, -50%) scale(0.85);
    opacity: 0.55;
    transition: transform 140ms cubic-bezier(0.22, 1, 0.36, 1), opacity 140ms ease;
  }

  .pointer-hud.live .reticle-box {
    transform: translate(-50%, -50%) scale(1.15);
    opacity: 1;
  }

  .pointer-hud.pressed .reticle-box {
    transform: translate(-50%, -50%) scale(0.88);
  }

  .bk {
    position: absolute;
    inline-size: 5px;
    block-size: 5px;
    border-color: var(--muted);
    border-style: solid;
    transition: border-color 120ms ease;
  }

  .pointer-hud.live .bk {
    border-color: var(--accent);
  }

  .bk--tl {
    inset: 0 auto auto 0;
    border-width: 1px 0 0 1px;
  }

  .bk--tr {
    inset: 0 0 auto auto;
    border-width: 1px 1px 0 0;
  }

  .bk--bl {
    inset: auto auto 0 0;
    border-width: 0 0 1px 1px;
  }

  .bk--br {
    inset: auto 0 0 auto;
    border-width: 0 1px 1px 0;
  }

  .reticle-readout {
    position: absolute;
    left: 24px;
    top: -12px;
    padding: 0.1rem 0.32rem;
    background: var(--hud-tag-bg);
    color: var(--muted);
    font: 500 0.54rem/1.2 var(--mono);
    letter-spacing: 0.12em;
    text-transform: uppercase;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
    border: 1px solid transparent;
    transition: color 120ms ease, border-color 120ms ease;
  }

  .pointer-hud.live .reticle-readout {
    color: var(--accent);
    border-color: var(--edge-strong);
  }
</style>

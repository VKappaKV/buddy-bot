<script lang="ts">
  import type { CaptureMode, View } from '../buddyData';
  import { getXNormFromEvent, playClick } from '../haptics';

  interface Props {
    view: View;
    mode: CaptureMode;
    capturing: boolean;
    voicePlaying: boolean;
    fxEnabled: boolean;
    size?: 'hero' | 'side';
  }

  let { view, mode, capturing, voicePlaying, fxEnabled, size = 'hero' }: Props = $props();

  const ADULT_QUIPS = [
    'Segnato.',
    'Ci penso io.',
    'Tutto nel vault.',
    'Le tue note restano tue.',
    'Dimmi pure, trascrivo io.',
  ] as const;

  let eyeX = $state(0);
  let eyeY = $state(0);
  let nudged = $state(false);
  let quipIndex = $state(0);
  let quip = $state<string | null>(null);
  let el = $state<HTMLButtonElement | null>(null);

  let nudgeTimer: ReturnType<typeof setTimeout> | null = null;
  let quipTimer: ReturnType<typeof setTimeout> | null = null;

  const mood = $derived.by(() => {
    if (capturing) return 'saved';
    if (view === 'info') return 'specs';
    if (view === 'core') return mode;
    return 'idle';
  });

  const activeNote = $derived.by(() => {
    if (quip) return quip;
    if (capturing) return 'Salvato nel diario.';
    return null;
  });

  function handlePointerMove(event: PointerEvent) {
    if (!el || !fxEnabled) return;
    const rect = el.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const dx = event.clientX - cx;
    const dy = event.clientY - cy;
    const angle = Math.atan2(dy, dx);
    const dist = Math.min(1, Math.hypot(dx, dy) / 260);
    eyeX = Math.cos(angle) * 2.2 * dist;
    eyeY = Math.sin(angle) * 1.8 * dist;
  }

  function handleTap(event: MouseEvent) {
    playClick(getXNormFromEvent(event));
    nudged = true;
    quip = ADULT_QUIPS[quipIndex % ADULT_QUIPS.length];
    quipIndex += 1;

    if (nudgeTimer) clearTimeout(nudgeTimer);
    if (quipTimer) clearTimeout(quipTimer);
    nudgeTimer = setTimeout(() => {
      nudged = false;
    }, 320);
    quipTimer = setTimeout(() => {
      quip = null;
    }, 2200);
  }
</script>

<svelte:window onpointermove={handlePointerMove} />

<div class="companion-wrap" class:side={size === 'side'}>
  {#if activeNote}
    <div class="margin-note" role="status" aria-live="polite">
      {activeNote}
    </div>
  {/if}

  <button
    bind:this={el}
    type="button"
    class="companion-btn"
    class:nudged
    class:saved={capturing}
    class:alive={fxEnabled}
    aria-label="Illustrazione di Buddy, il compagno di diario. Clicca per interagire."
    onclick={handleTap}
  >
    <svg
      class="companion-svg"
      viewBox="0 0 180 164"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <!-- Subtle warm watercolor wash behind character (spot color) -->
      <path
        d="M44 106 C30 78, 52 38, 92 34 C132 30, 152 60, 144 96 C136 130, 102 142, 70 134 C54 130, 50 118, 44 106 Z"
        fill="var(--s-wash)"
      />

      <!-- Ground ink baseline (loose editorial horizon stroke) -->
      <path
        d="M36 144 Q90 140 146 144"
        stroke="var(--s-ink)"
        stroke-width="1.5"
        stroke-linecap="round"
        opacity="0.32"
      />

      <!-- Little slender standing legs -->
      <path
        d="M74 126 L71 142 M66 142 L74 142"
        stroke="var(--s-ink)"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
      <path
        d="M106 126 L109 142 M106 142 L114 142"
        stroke="var(--s-ink)"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
      />

      <!-- Bookmark ribbon tuft at top (signature notebook detail) -->
      <path
        class="ribbon-tuft"
        d="M96 42 C98 28, 106 22, 114 24 C109 29, 108 35, 106 43"
        fill="var(--s-terracotta)"
        stroke="var(--s-ink)"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
      />

      <!-- Headphones in Voice Mode -->
      {#if mood === 'voice'}
        <path
          d="M52 82 C50 32, 130 32, 128 82"
          stroke="var(--s-ink)"
          stroke-width="2.2"
          stroke-linecap="round"
        />
        <rect
          x="45"
          y="72"
          width="10"
          height="22"
          rx="5"
          fill="var(--s-terracotta)"
          stroke="var(--s-ink)"
          stroke-width="1.8"
        />
        <rect
          x="125"
          y="72"
          width="10"
          height="22"
          rx="5"
          fill="var(--s-terracotta)"
          stroke="var(--s-ink)"
          stroke-width="1.8"
        />
        {#if voicePlaying}
          <g class="sound-arcs" stroke="var(--s-terracotta)" stroke-width="1.7" stroke-linecap="round">
            <path d="M142 74 Q148 82 142 90" />
            <path d="M149 69 Q157 82 149 95" opacity="0.7" />
          </g>
        {/if}
      {/if}

      <!-- Pocket-Notebook Companion Body (crisp editorial ink rect with subtle hand feel) -->
      <path
        d="M56 46 C76 42, 106 42, 122 45 C127 46, 128 52, 127 86 C126 116, 125 123, 120 125 C102 128, 76 128, 60 125 C54 124, 53 116, 53 84 C53 56, 52 47, 56 46 Z"
        fill="var(--s-card)"
        stroke="var(--s-ink)"
        stroke-width="2"
        stroke-linejoin="round"
      />

      <!-- Notebook binding spine on left -->
      <path
        d="M65 45 L64 125"
        stroke="var(--s-ink)"
        stroke-width="1.5"
        opacity="0.45"
      />
      <!-- Fine ink cross-hatch on binding spine -->
      <path
        d="M55 56 L63 54 M55 68 L63 66 M55 80 L63 78 M55 92 L63 90 M55 104 L63 102 M55 116 L63 114"
        stroke="var(--s-ink)"
        stroke-width="1.1"
        opacity="0.24"
        stroke-linecap="round"
      />

      <!-- Elastic notebook strap accent at bottom corner -->
      <path
        d="M117 45 L117 125"
        stroke="var(--s-terracotta)"
        stroke-width="2"
        opacity="0.55"
      />

      <!-- Expressive Minimalist Editorial Face -->
      {#if nudged}
        <!-- Warm content closed-eye smile -->
        <path
          d="M77 79 Q82 74 87 79"
          stroke="var(--s-ink)"
          stroke-width="2"
          stroke-linecap="round"
        />
        <path
          d="M97 79 Q102 74 107 79"
          stroke="var(--s-ink)"
          stroke-width="2"
          stroke-linecap="round"
        />
      {:else}
        <!-- Clean attentive ink dot eyes that subtly glance toward pointer -->
        <circle cx={82 + eyeX} cy={78 + eyeY} r="2.7" fill="var(--s-ink)" />
        <circle cx={102 + eyeX} cy={78 + eyeY} r="2.7" fill="var(--s-ink)" />
        <!-- Subtle expressive eyebrow -->
        <path
          d={mood === 'text' ? 'M76 70 Q82 68 87 71' : 'M77 71 Q82 68 86 70'}
          stroke="var(--s-ink)"
          stroke-width="1.4"
          stroke-linecap="round"
          opacity="0.7"
        />
        <path
          d={mood === 'specs' ? 'M97 69 Q102 66 107 69' : 'M98 71 Q102 68 107 70'}
          stroke="var(--s-ink)"
          stroke-width="1.4"
          stroke-linecap="round"
          opacity="0.7"
        />
      {/if}

      <!-- Subtle composed smile -->
      {#if mood === 'saved'}
        <path
          d="M84 91 Q92 99 101 90"
          stroke="var(--s-ink)"
          stroke-width="1.9"
          stroke-linecap="round"
        />
      {:else if mood === 'voice'}
        <path
          d="M87 92 Q92 95 97 92"
          stroke="var(--s-ink)"
          stroke-width="1.8"
          stroke-linecap="round"
        />
      {:else}
        <path
          d="M85 91 Q92 96 100 91"
          stroke="var(--s-ink)"
          stroke-width="1.8"
          stroke-linecap="round"
        />
      {/if}

      <!-- Left Arm (relaxed gesture) -->
      <path
        d="M53 92 C43 95, 38 103, 43 109"
        stroke="var(--s-ink)"
        stroke-width="2"
        stroke-linecap="round"
      />

      <!-- Right Arm + Contextual Adult Prop -->
      {#if mood === 'text'}
        <!-- Holding a sleek fountain pen -->
        <path
          d="M127 94 C138 96, 144 91, 146 84"
          stroke="var(--s-ink)"
          stroke-width="2"
          stroke-linecap="round"
        />
        <g transform="translate(148 76) rotate(28)">
          <path
            d="M-3 -22 L3 -22 L4 8 L0 18 L-4 8 Z"
            fill="var(--s-card)"
            stroke="var(--s-ink)"
            stroke-width="1.7"
            stroke-linejoin="round"
          />
          <line x1="-3" y1="-6" x2="3" y2="-6" stroke="var(--s-terracotta)" stroke-width="2.4" />
          <line x1="0" y1="8" x2="0" y2="16" stroke="var(--s-ink)" stroke-width="1.2" />
        </g>
      {:else if mood === 'vault'}
        <!-- Holding neat faceted ink Obsidian gem -->
        <path
          d="M127 94 C137 97, 143 93, 144 86"
          stroke="var(--s-ink)"
          stroke-width="2"
          stroke-linecap="round"
        />
        <polygon
          points="146,64 159,76 152,96 138,92 136,74"
          fill="var(--s-ochre)"
          stroke="var(--s-ink)"
          stroke-width="1.8"
          stroke-linejoin="round"
        />
        <polyline
          points="146,64 147,80 159,76"
          stroke="var(--s-ink)"
          stroke-width="1.3"
          stroke-linejoin="round"
        />
        <line x1="147" y1="80" x2="152" y2="96" stroke="var(--s-ink)" stroke-width="1.3" />
      {:else if mood === 'specs'}
        <!-- Holding a small folded architectural sheet -->
        <path
          d="M127 94 C137 96, 143 92, 144 86"
          stroke="var(--s-ink)"
          stroke-width="2"
          stroke-linecap="round"
        />
        <rect
          x="139"
          y="68"
          width="20"
          height="24"
          rx="2"
          fill="var(--s-card)"
          stroke="var(--s-ink)"
          stroke-width="1.7"
          transform="rotate(8 149 80)"
        />
        <path
          d="M144 75 L155 76 M143 80 L154 81 M142 85 L150 86"
          stroke="var(--s-terracotta)"
          stroke-width="1.4"
          stroke-linecap="round"
        />
      {:else}
        <!-- Holding a warm espresso cup with tiny curl of steam -->
        <path
          d="M127 94 C138 97, 144 93, 145 87"
          stroke="var(--s-ink)"
          stroke-width="2"
          stroke-linecap="round"
        />
        <path
          d="M141 79 L157 79 L155 92 C154 94, 144 94, 143 92 Z"
          fill="var(--s-card)"
          stroke="var(--s-ink)"
          stroke-width="1.8"
          stroke-linejoin="round"
        />
        <path
          d="M156 82 C161 82, 161 89, 155 89"
          stroke="var(--s-ink)"
          stroke-width="1.7"
          stroke-linecap="round"
        />
        <path
          class="steam"
          d="M146 73 C145 69, 148 67, 147 63 M152 73 C151 69, 154 67, 153 63"
          stroke="var(--s-terracotta)"
          stroke-width="1.4"
          stroke-linecap="round"
          opacity="0.8"
        />
      {/if}

      <!-- Subtle confirmation spark when saving -->
      {#if capturing}
        <g stroke="var(--s-terracotta)" stroke-width="1.8" stroke-linecap="round">
          <line x1="90" y1="16" x2="90" y2="23" />
          <line x1="74" y1="22" x2="78" y2="27" />
          <line x1="106" y1="22" x2="102" y2="27" />
        </g>
      {/if}
    </svg>
  </button>
</div>

<style>
  .companion-wrap {
    position: relative;
    display: inline-grid;
    place-items: center;
  }

  .companion-btn {
    border: 0;
    padding: 0;
    background: transparent;
    cursor: pointer;
    inline-size: clamp(8.2rem, 15vw, 10.2rem);
    transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1);
  }

  .companion-wrap.side .companion-btn {
    inline-size: clamp(7.4rem, 12vw, 9.2rem);
  }

  .companion-btn:hover {
    transform: translateY(-2px);
  }

  .companion-btn.nudged {
    transform: rotate(-3deg) scale(0.98);
  }

  .companion-btn.saved {
    transform: translateY(-4px);
  }

  .companion-btn:focus-visible {
    outline: 1.5px solid var(--s-ink);
    outline-offset: 6px;
    border-radius: 14px;
  }

  .companion-svg {
    display: block;
    inline-size: 100%;
    block-size: auto;
    overflow: visible;
  }

  .margin-note {
    position: absolute;
    z-index: 4;
    top: 0.15rem;
    right: -1.4rem;
    padding: 0.32rem 0.65rem;
    border: 1.5px solid var(--s-ink);
    border-radius: 10px 10px 10px 2px;
    background: var(--s-card);
    color: var(--s-ink);
    font-family: var(--s-sans);
    font-size: 0.74rem;
    font-weight: 500;
    white-space: nowrap;
    box-shadow: 2px 2px 0 rgba(28, 27, 24, 0.14);
    pointer-events: none;
    animation: note-in 200ms cubic-bezier(0.22, 1, 0.36, 1);
  }

  @keyframes note-in {
    from {
      opacity: 0;
      transform: translateY(4px);
    }
  }

  @media (prefers-reduced-motion: no-preference) {
    .companion-btn.alive .steam {
      animation: steam-rise 3.2s ease-in-out infinite alternate;
    }

    .companion-btn.alive .sound-arcs {
      animation: pulse-arcs 1.2s ease-in-out infinite alternate;
    }

    @keyframes steam-rise {
      from {
        transform: translateY(1px);
        opacity: 0.45;
      }
      to {
        transform: translateY(-3px);
        opacity: 0.9;
      }
    }

    @keyframes pulse-arcs {
      from {
        opacity: 0.35;
      }
      to {
        opacity: 0.95;
      }
    }
  }
</style>

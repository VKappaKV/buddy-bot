<script lang="ts">
  import type { CaptureMode, View } from '../buddyData';
  import { getXNormFromEvent, playCartoonBoing } from '../haptics';

  interface Props {
    view: View;
    mode: CaptureMode;
    capturing: boolean;
    voicePlaying: boolean;
    fxEnabled: boolean;
    size?: 'hero' | 'side';
  }

  let { view, mode, capturing, voicePlaying, fxEnabled, size = 'hero' }: Props = $props();

  const SILLY_QUIPS = [
    'Ehi! Fai il solletico!!',
    'Beep boop... cioè ciao!',
    'Scrivo tutto sul quaderno!',
    'Gnam! Un altro appunto!',
    'Giuro che non perdo nulla!',
    'Ho orecchie da radar!',
  ] as const;

  let eyeX = $state(0);
  let eyeY = $state(0);
  let poked = $state(false);
  let pokeCount = $state(0);
  let quip = $state<string | null>(null);
  let mascotEl = $state<HTMLButtonElement | null>(null);

  let pokeTimer: ReturnType<typeof setTimeout> | null = null;
  let quipTimer: ReturnType<typeof setTimeout> | null = null;

  const mood = $derived.by(() => {
    if (capturing) return 'excited';
    if (view === 'info') return 'detective';
    if (view === 'core') return mode;
    return 'happy';
  });

  const activeBubble = $derived.by(() => {
    if (quip) return quip;
    if (capturing) return 'PRESO!! ★';
    if (view === 'core' && mode === 'voice' && voicePlaying) return 'La-la-la... scrivo!';
    if (view === 'core' && mode === 'vault') return 'Ordine perfetto!';
    return null;
  });

  function handleWindowPointerMove(event: PointerEvent) {
    if (!mascotEl || !fxEnabled) return;
    const rect = mascotEl.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const dx = event.clientX - cx;
    const dy = event.clientY - cy;
    const angle = Math.atan2(dy, dx);
    const dist = Math.min(1, Math.hypot(dx, dy) / 220);
    eyeX = Math.cos(angle) * 4.2 * dist;
    eyeY = Math.sin(angle) * 3.6 * dist;
  }

  function handlePoke(event: MouseEvent) {
    playCartoonBoing(getXNormFromEvent(event));
    poked = true;
    quip = SILLY_QUIPS[pokeCount % SILLY_QUIPS.length];
    pokeCount += 1;

    if (pokeTimer) clearTimeout(pokeTimer);
    if (quipTimer) clearTimeout(quipTimer);
    pokeTimer = setTimeout(() => {
      poked = false;
    }, 460);
    quipTimer = setTimeout(() => {
      quip = null;
    }, 2200);
  }
</script>

<svelte:window onpointermove={handleWindowPointerMove} />

<div class="mascot-wrap" class:side={size === 'side'}>
  {#if activeBubble}
    <div class="speech-pop" role="status" aria-live="polite">
      {activeBubble}
    </div>
  {/if}

  <button
    bind:this={mascotEl}
    type="button"
    class="mascot-btn"
    class:poked
    class:excited={capturing}
    class:bob={fxEnabled}
    aria-label="Bud, la mascotte disegnata di Buddy Bot. Clicca per fargli il solletico!"
    onclick={handlePoke}
  >
    <svg
      class="mascot-svg"
      viewBox="0 0 220 215"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <!-- Subtle cartoon wobble shadow underneath -->
      <ellipse cx="110" cy="198" rx="58" ry="10" fill="var(--c-ink)" opacity="0.16" />

      <!-- Excitement / Music sparkles -->
      {#if capturing || poked}
        <g class="burst-marks" stroke="var(--c-coral)" stroke-width="3.2" stroke-linecap="round">
          <path d="M26 52 L14 42" />
          <path d="M22 76 L8 78" />
          <path d="M194 48 L208 38" />
          <path d="M198 76 L212 80" />
          <path d="M158 18 L166 7" />
        </g>
      {/if}

      {#if mood === 'voice' && voicePlaying}
        <g class="music-notes" fill="var(--c-coral)" stroke="var(--c-ink)" stroke-width="2">
          <path d="M182 42 L182 20 L198 16 L198 36" fill="none" stroke-linecap="round" stroke-linejoin="round" />
          <ellipse cx="178" cy="43" rx="5.5" ry="4" />
          <ellipse cx="194" cy="38" rx="5.5" ry="4" />
          <path d="M32 48 L32 30 L43 27" fill="none" stroke-linecap="round" stroke-linejoin="round" />
          <ellipse cx="28" cy="49" rx="4.5" ry="3.5" fill="var(--c-sky)" />
        </g>
      {/if}

      <!-- Little dangling rubber-hose feet -->
      <path
        d="M86 168 C82 182, 74 188, 66 189 C60 190, 62 197, 74 196 C84 195, 92 186, 94 170"
        fill="var(--c-coral)"
        stroke="var(--c-ink)"
        stroke-width="3.5"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
      <path
        d="M134 168 C138 182, 146 188, 154 189 C160 190, 158 197, 146 196 C136 195, 128 186, 126 170"
        fill="var(--c-coral)"
        stroke="var(--c-ink)"
        stroke-width="3.5"
        stroke-linecap="round"
        stroke-linejoin="round"
      />

      <!-- Waving Left Arm -->
      <path
        class="wave-arm"
        d="M52 128 C30 120, 22 104, 29 90 C32 84, 40 87, 38 95 C43 90, 48 97, 41 103 C38 109, 44 116, 55 120"
        fill="var(--c-yellow)"
        stroke="var(--c-ink)"
        stroke-width="3.5"
        stroke-linecap="round"
        stroke-linejoin="round"
      />

      <!-- Right Arm + Contextual Prop -->
      {#if mood === 'text'}
        <!-- Holding comically oversized yellow pencil -->
        <g class="prop-pencil">
          <path
            d="M168 128 C184 132, 192 124, 188 112"
            stroke="var(--c-ink)"
            stroke-width="4"
            stroke-linecap="round"
          />
          <g transform="translate(178 96) rotate(24)">
            <rect
              x="-7"
              y="-34"
              width="14"
              height="48"
              rx="3"
              fill="var(--c-yellow)"
              stroke="var(--c-ink)"
              stroke-width="3"
            />
            <rect
              x="-7"
              y="-34"
              width="14"
              height="10"
              rx="2"
              fill="var(--c-coral)"
              stroke="var(--c-ink)"
              stroke-width="3"
            />
            <polygon
              points="-7,14 7,14 0,28"
              fill="#ffe4c4"
              stroke="var(--c-ink)"
              stroke-width="3"
              stroke-linejoin="round"
            />
            <polygon points="-2.5,22 2.5,22 0,28" fill="var(--c-ink)" />
          </g>
        </g>
      {:else if mood === 'vault'}
        <!-- Holding glowing purple Obsidian gem -->
        <g class="prop-gem">
          <path
            d="M168 132 C182 135, 190 128, 186 118"
            stroke="var(--c-ink)"
            stroke-width="4"
            stroke-linecap="round"
          />
          <polygon
            points="186,88 204,104 194,132 174,126 172,102"
            fill="var(--c-lilac)"
            stroke="var(--c-ink)"
            stroke-width="3.2"
            stroke-linejoin="round"
          />
          <polyline
            points="186,88 188,110 204,104"
            stroke="var(--c-ink)"
            stroke-width="2.2"
            stroke-linejoin="round"
          />
          <line x1="188" y1="110" x2="194" y2="132" stroke="var(--c-ink)" stroke-width="2.2" />
        </g>
      {:else}
        <path
          d="M167 126 C188 132, 196 146, 184 152 C178 155, 173 149, 177 144 C174 139, 169 135, 165 135"
          fill="var(--c-yellow)"
          stroke="var(--c-ink)"
          stroke-width="3.5"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      {/if}

      <!-- Coiled Spring Antenna -->
      <g class="antenna">
        <path
          d="M110 56 C100 48, 122 44, 108 36 C98 30, 121 26, 112 18"
          stroke="var(--c-ink)"
          stroke-width="3.5"
          stroke-linecap="round"
          fill="none"
        />
        <!-- Crooked antenna star/bobble -->
        <circle
          cx="113"
          cy="14"
          r="9"
          fill={capturing || poked ? 'var(--c-coral)' : 'var(--c-mint)'}
          stroke="var(--c-ink)"
          stroke-width="3.2"
        />
        <circle cx="110" cy="11" r="2.2" fill="#fff" />
      </g>

      <!-- Goofy Headphones (Voice Mode) -->
      {#if mood === 'voice'}
        <path
          d="M46 112 C42 46, 178 46, 174 112"
          stroke="var(--c-ink)"
          stroke-width="6"
          stroke-linecap="round"
          fill="none"
        />
        <path
          d="M46 112 C42 46, 178 46, 174 112"
          stroke="var(--c-coral)"
          stroke-width="2.5"
          stroke-linecap="round"
          fill="none"
        />
        <rect
          x="36"
          y="96"
          width="18"
          height="36"
          rx="9"
          fill="var(--c-coral)"
          stroke="var(--c-ink)"
          stroke-width="3.4"
        />
        <rect
          x="166"
          y="96"
          width="18"
          height="36"
          rx="9"
          fill="var(--c-coral)"
          stroke="var(--c-ink)"
          stroke-width="3.4"
        />
      {/if}

      <!-- Squishy Hand-Drawn Toaster/Notebook Head Body -->
      <path
        d="M58 64 C88 53, 136 54, 162 63 C173 68, 175 94, 172 132 C170 158, 161 171, 146 172 C116 175, 88 174, 68 170 C54 167, 48 152, 50 120 C51 89, 50 69, 58 64 Z"
        fill="var(--c-yellow)"
        stroke="var(--c-ink)"
        stroke-width="4"
        stroke-linejoin="round"
      />

      <!-- Side comic shadow band inside body -->
      <path
        d="M154 67 C163 72, 165 96, 163 130 C161 153, 155 163, 144 165"
        stroke="var(--c-ink)"
        stroke-width="2"
        stroke-dasharray="4 4"
        opacity="0.22"
        fill="none"
      />

      <!-- Little cream face screen -->
      <path
        d="M68 78 C95 72, 131 73, 151 79 C158 82, 159 102, 157 128 C155 147, 147 154, 134 156 C109 158, 86 157, 74 153 C64 149, 61 135, 62 112 C63 92, 62 81, 68 78 Z"
        fill="#fffdf7"
        stroke="var(--c-ink)"
        stroke-width="3.2"
        stroke-linejoin="round"
      />

      <!-- Rosy silly cheeks -->
      <ellipse cx="77" cy="126" rx="7" ry="4.5" fill="var(--c-coral)" opacity="0.55" />
      <ellipse cx="143" cy="126" rx="7" ry="4.5" fill="var(--c-coral)" opacity="0.55" />

      <!-- Mismatched Googly Eyes (Left slightly bigger than Right for max silliness!) -->
      {#if poked}
        <!-- Squinty happy > < eyes when poked -->
        <path
          d="M80 100 L95 107 L80 115"
          stroke="#1d1927"
          stroke-width="3.6"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
        <path
          d="M139 101 L124 108 L139 115"
          stroke="#1d1927"
          stroke-width="3.6"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      {:else}
        <!-- Left Big Googly Eye -->
        <circle cx="91" cy="107" r="14" fill="#ffffff" stroke="#1d1927" stroke-width="3.2" />
        <circle cx={91 + eyeX} cy={107 + eyeY} r="5.6" fill="#1d1927" />
        <circle cx={89 + eyeX * 0.7} cy={104.5 + eyeY * 0.7} r="2" fill="#ffffff" />

        <!-- Right Slightly Smaller Googly Eye (crooked goofy charm) -->
        <circle cx="129" cy="109" r="11" fill="#ffffff" stroke="#1d1927" stroke-width="3.2" />
        <circle cx={129 + eyeX * 0.85} cy={109 + eyeY * 0.85} r="4.6" fill="#1d1927" />
        <circle cx={127.5 + eyeX * 0.6} cy={107 + eyeY * 0.6} r="1.6" fill="#ffffff" />

        <!-- Expressive Silly Eyebrows -->
        <path
          d={mood === 'text' ? 'M78 88 Q91 84 103 91' : 'M79 90 Q91 81 102 88'}
          stroke="#1d1927"
          stroke-width="3"
          stroke-linecap="round"
        />
        <path
          d={mood === 'detective' ? 'M118 93 Q130 85 141 91' : 'M119 94 Q130 88 140 93'}
          stroke="#1d1927"
          stroke-width="3"
          stroke-linecap="round"
        />
      {/if}

      <!-- Nerd Glasses in Vault Mode -->
      {#if mood === 'vault'}
        <g stroke="#1d1927" stroke-width="2.6" fill="rgba(192, 132, 252, 0.14)">
          <circle cx="91" cy="107" r="17" />
          <circle cx="129" cy="109" r="14.5" />
          <line x1="108" y1="108" x2="114.5" y2="108.5" />
        </g>
      {/if}

      <!-- Magnifying Glass in Info Mode -->
      {#if mood === 'detective'}
        <g>
          <circle
            cx="91"
            cy="107"
            r="20"
            fill="rgba(77, 150, 255, 0.14)"
            stroke="var(--c-ink)"
            stroke-width="3.4"
          />
          <line
            x1="75"
            y1="121"
            x2="56"
            y2="146"
            stroke="var(--c-coral)"
            stroke-width="7"
            stroke-linecap="round"
          />
          <line
            x1="75"
            y1="121"
            x2="56"
            y2="146"
            stroke="var(--c-ink)"
            stroke-width="2.5"
            stroke-linecap="round"
          />
        </g>
      {/if}

      <!-- Expressive Silly Mouth -->
      {#if capturing || poked}
        <!-- Giant excited laugh mouth -->
        <path
          d="M93 132 Q110 154 128 131 Z"
          fill="#ff6b6b"
          stroke="#1d1927"
          stroke-width="3"
          stroke-linejoin="round"
        />
        <path d="M101 132 L103 137 L116 137 L119 132" fill="#ffffff" stroke="#1d1927" stroke-width="2" />
      {:else if mood === 'text'}
        <!-- Concentrated goofy smile with little tongue sticking out -->
        <path
          d="M94 134 Q110 142 126 133"
          stroke="#1d1927"
          stroke-width="3.2"
          stroke-linecap="round"
        />
        <path
          d="M115 137 C115 147, 125 147, 124 135"
          fill="#ff6b6b"
          stroke="#1d1927"
          stroke-width="2.5"
        />
      {:else if mood === 'voice'}
        <!-- Singing / Listening O-mouth -->
        <ellipse cx="110" cy="136" rx="8.5" ry="9.5" fill="#ff6b6b" stroke="#1d1927" stroke-width="3" />
      {:else}
        <!-- Classic goofy lopsided Buddy grin -->
        <path
          d="M91 132 C98 145, 121 146, 130 131"
          stroke="#1d1927"
          stroke-width="3.4"
          stroke-linecap="round"
        />
        <!-- Single goofy buck tooth -->
        <rect
          x="105"
          y="138"
          width="8"
          height="6.5"
          rx="1.5"
          fill="#ffffff"
          stroke="#1d1927"
          stroke-width="2.2"
        />
      {/if}

      <!-- Cute sticker badge on forehead -->
      <path
        d="M104 65 L107 60 L111 65 L116 66 L112 69 L113 74 L108 71 L103 74 L104 69 L100 66 Z"
        fill="var(--c-sky)"
        stroke="var(--c-ink)"
        stroke-width="1.8"
        stroke-linejoin="round"
      />
    </svg>
  </button>
</div>

<style>
  .mascot-wrap {
    position: relative;
    display: inline-grid;
    place-items: center;
  }

  .mascot-btn {
    border: 0;
    padding: 0;
    background: transparent;
    cursor: pointer;
    inline-size: clamp(10.5rem, 23vw, 13.8rem);
    transition: transform 240ms cubic-bezier(0.34, 1.56, 0.64, 1);
  }

  .mascot-wrap.side .mascot-btn {
    inline-size: clamp(8.5rem, 15vw, 11rem);
  }

  .mascot-btn:hover {
    transform: translateY(-4px) rotate(-2deg) scale(1.04);
  }

  .mascot-btn:active,
  .mascot-btn.poked {
    transform: scaleX(1.12) scaleY(0.86) rotate(3deg);
  }

  .mascot-btn.excited {
    transform: translateY(-8px) scale(1.08) rotate(-3deg);
  }

  .mascot-btn:focus-visible {
    outline: 3px dashed var(--c-ink);
    outline-offset: 6px;
    border-radius: 24px;
  }

  .mascot-svg {
    display: block;
    inline-size: 100%;
    block-size: auto;
    overflow: visible;
  }

  .speech-pop {
    position: absolute;
    z-index: 5;
    top: -0.45rem;
    right: -1.6rem;
    max-inline-size: 13rem;
    padding: 0.42rem 0.78rem;
    border: 2.5px solid var(--c-ink);
    border-radius: 18px 18px 18px 4px;
    background: var(--c-card);
    color: var(--c-ink);
    font-family: 'Fredoka', system-ui, sans-serif;
    font-size: 0.82rem;
    font-weight: 600;
    line-height: 1.15;
    box-shadow: 3px 3px 0 var(--c-ink);
    transform: rotate(3deg);
    pointer-events: none;
    animation: pop-in 240ms cubic-bezier(0.34, 1.56, 0.64, 1);
  }

  @keyframes pop-in {
    from {
      opacity: 0;
      transform: scale(0.6) translateY(8px) rotate(-6deg);
    }
    to {
      opacity: 1;
      transform: scale(1) translateY(0) rotate(3deg);
    }
  }

  @media (prefers-reduced-motion: no-preference) {
    .mascot-btn.bob {
      animation: mascot-float 3.6s ease-in-out infinite;
    }

    .mascot-btn.bob .wave-arm {
      transform-origin: 54px 125px;
      animation: wave 2.2s ease-in-out infinite;
    }

    .mascot-btn.bob .antenna {
      transform-origin: 110px 56px;
      animation: antenna-wiggle 2.8s ease-in-out infinite;
    }

    .mascot-btn.bob .music-notes {
      animation: notes-bounce 1.1s ease-in-out infinite alternate;
    }

    @keyframes mascot-float {
      0%,
      100% {
        transform: translateY(0) rotate(-0.8deg);
      }
      50% {
        transform: translateY(-6px) rotate(1deg);
      }
    }

    @keyframes wave {
      0%,
      100% {
        transform: rotate(0deg);
      }
      30% {
        transform: rotate(12deg);
      }
      60% {
        transform: rotate(-8deg);
      }
    }

    @keyframes antenna-wiggle {
      0%,
      100% {
        transform: rotate(-5deg);
      }
      50% {
        transform: rotate(7deg);
      }
    }

    @keyframes notes-bounce {
      from {
        transform: translateY(0) rotate(-4deg);
      }
      to {
        transform: translateY(-7px) rotate(5deg);
      }
    }
  }
</style>

<script lang="ts">
  import { LANGUAGE_OPTIONS, type Polarity, type VisualLanguage } from './buddyData';
  import { getXNormFromEvent, playClick, playHover } from './haptics';

  interface Props {
    active: VisualLanguage;
    polarity: Polarity;
    onSelect: (next: VisualLanguage, event?: Event) => void;
  }

  let { active, polarity, onSelect }: Props = $props();
</script>

<nav
  class="lang-switcher"
  data-lang={active}
  data-polarity={polarity}
  aria-label="Selettore visual language"
>
  <span class="switcher-eyebrow" aria-hidden="true">UI</span>
  <div class="switcher-track" role="tablist" aria-label="Stile interfaccia">
    {#each LANGUAGE_OPTIONS as opt, idx (opt.id)}
      <button
        type="button"
        role="tab"
        aria-selected={active === opt.id}
        class="switcher-btn"
        class:active={active === opt.id}
        title={`${opt.label} — ${opt.hint} (tasto ${idx + 1})`}
        data-hud={`STYLE // ${opt.label.toUpperCase()}`}
        onpointerenter={(e) => playHover(getXNormFromEvent(e))}
        onclick={(e) => {
          playClick(getXNormFromEvent(e));
          onSelect(opt.id, e);
        }}
      >
        <span class="key-badge" aria-hidden="true">{idx + 1}</span>
        <span>{opt.label}</span>
      </button>
    {/each}
  </div>
</nav>

<style>
  .lang-switcher {
    position: fixed;
    z-index: 45;
    top: clamp(0.75rem, 2.1svh, 1.35rem);
    left: 50%;
    transform: translateX(-50%);
    display: inline-flex;
    align-items: center;
    gap: 0.45rem;
    padding: 0.28rem 0.35rem 0.28rem 0.65rem;
    transition:
      background-color 220ms ease,
      border-color 220ms ease,
      box-shadow 220ms ease,
      border-radius 220ms ease,
      transform 220ms cubic-bezier(0.34, 1.56, 0.64, 1);
  }

  .switcher-eyebrow {
    font-size: 0.56rem;
    font-weight: 700;
    letter-spacing: 0.16em;
    opacity: 0.78;
    user-select: none;
  }

  .switcher-track {
    display: inline-flex;
    align-items: center;
    gap: 0.2rem;
  }

  .switcher-btn {
    display: inline-flex;
    align-items: center;
    gap: 0.32rem;
    padding: 0.34rem 0.64rem;
    border: 1px solid transparent;
    background: transparent;
    color: inherit;
    cursor: pointer;
    white-space: nowrap;
    transition:
      background-color 150ms ease,
      color 150ms ease,
      border-color 150ms ease,
      transform 140ms cubic-bezier(0.34, 1.56, 0.64, 1);
  }

  .key-badge {
    display: inline-grid;
    place-items: center;
    inline-size: 1rem;
    block-size: 1rem;
    font-size: 0.54rem;
    line-height: 1;
    opacity: 0.62;
  }

  /* ─── Variant 1: FUI ─── */
  .lang-switcher[data-lang='fui'] {
    border: 1px solid rgba(238, 241, 244, 0.2);
    border-radius: 2px;
    background: rgba(10, 14, 19, 0.86);
    color: #97a5b0;
    backdrop-filter: blur(10px);
    font-family: 'JetBrains Mono', ui-monospace, monospace;
    box-shadow: 0 8px 28px rgba(0, 0, 0, 0.45);
  }

  .lang-switcher[data-lang='fui'][data-polarity='light'] {
    border-color: rgba(17, 20, 24, 0.22);
    background: rgba(244, 245, 247, 0.9);
    color: #5a646e;
    box-shadow: 0 8px 24px rgba(17, 20, 24, 0.1);
  }

  .lang-switcher[data-lang='fui'] .switcher-btn {
    font: 600 0.6rem/1 'JetBrains Mono', ui-monospace, monospace;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    border-radius: 1px;
  }

  .lang-switcher[data-lang='fui'] .key-badge {
    border: 1px solid currentColor;
  }

  .lang-switcher[data-lang='fui'] .switcher-btn:hover {
    color: #eef1f4;
  }

  .lang-switcher[data-lang='fui'][data-polarity='light'] .switcher-btn:hover {
    color: #111418;
  }

  .lang-switcher[data-lang='fui'] .switcher-btn.active {
    border-color: #d6ff3f;
    background: rgba(214, 255, 63, 0.12);
    color: #d6ff3f;
  }

  .lang-switcher[data-lang='fui'][data-polarity='light'] .switcher-btn.active {
    border-color: #111418;
    background: #111418;
    color: #e8ff47;
  }

  /* ─── Variant 2: CARTOON ─── */
  .lang-switcher[data-lang='cartoon'] {
    border: 2.5px solid #1d1927;
    border-radius: 999px;
    background: #fffdf5;
    color: #1d1927;
    font-family: 'Fredoka', system-ui, sans-serif;
    box-shadow: 4px 4px 0 #1d1927;
  }

  .lang-switcher[data-lang='cartoon'][data-polarity='dark'] {
    border-color: #fff4d2;
    background: #252138;
    color: #fff4d2;
    box-shadow: 4px 4px 0 #0f0c1a;
  }

  .lang-switcher[data-lang='cartoon'] .switcher-btn {
    font: 600 0.74rem/1 'Fredoka', system-ui, sans-serif;
    border-radius: 999px;
    padding: 0.36rem 0.75rem;
  }

  .lang-switcher[data-lang='cartoon'] .key-badge {
    border-radius: 50%;
    border: 1.5px solid currentColor;
    font-weight: 700;
  }

  .lang-switcher[data-lang='cartoon'] .switcher-btn:hover {
    transform: translateY(-2px) rotate(-1.5deg);
  }

  .lang-switcher[data-lang='cartoon'] .switcher-btn.active {
    border: 2px solid #1d1927;
    background: #ffd93d;
    color: #1d1927;
    box-shadow: 2px 2px 0 #1d1927;
    transform: rotate(-1deg);
  }

  .lang-switcher[data-lang='cartoon'][data-polarity='dark'] .switcher-btn.active {
    border-color: #1d1927;
    background: #ffe066;
    color: #1d1927;
    box-shadow: 2px 2px 0 #0f0c1a;
  }

  /* ─── Variant 3: SKETCH (Editorial Ink + Warm Paper) ─── */
  .lang-switcher[data-lang='sketch'] {
    border: 1.5px solid #1c1b18;
    border-radius: 999px;
    background: rgba(255, 254, 251, 0.94);
    color: #5d5950;
    font-family: 'Geist Variable', system-ui, sans-serif;
    box-shadow: 2px 2px 0 rgba(28, 27, 24, 0.16);
  }

  .lang-switcher[data-lang='sketch'][data-polarity='dark'] {
    border-color: rgba(240, 236, 227, 0.34);
    background: rgba(31, 29, 26, 0.92);
    color: #9e988c;
    box-shadow: 2px 2px 0 rgba(0, 0, 0, 0.45);
  }

  .lang-switcher[data-lang='sketch'] .switcher-btn {
    font: 500 0.72rem/1 'Geist Variable', system-ui, sans-serif;
    border-radius: 999px;
    padding: 0.36rem 0.68rem;
  }

  .lang-switcher[data-lang='sketch'] .key-badge {
    display: none;
  }

  .lang-switcher[data-lang='sketch'] .switcher-btn:hover {
    color: #1c1b18;
  }

  .lang-switcher[data-lang='sketch'][data-polarity='dark'] .switcher-btn:hover {
    color: #f0ece3;
  }

  .lang-switcher[data-lang='sketch'] .switcher-btn.active {
    background: #1c1b18;
    color: #fffefb;
  }

  .lang-switcher[data-lang='sketch'][data-polarity='dark'] .switcher-btn.active {
    background: #f0ece3;
    color: #161513;
  }

  /* ─── Variant 4: MINIMAL ─── */
  .lang-switcher[data-lang='minimal'] {
    border: 1px solid rgba(23, 23, 21, 0.1);
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.86);
    color: #6e6d68;
    backdrop-filter: blur(12px);
    font-family: 'Geist Variable', system-ui, sans-serif;
    box-shadow: 0 2px 16px rgba(23, 23, 21, 0.05);
  }

  .lang-switcher[data-lang='minimal'][data-polarity='dark'] {
    border-color: rgba(236, 235, 230, 0.12);
    background: rgba(24, 24, 22, 0.86);
    color: #93918a;
    box-shadow: 0 4px 20px rgba(0, 0, 0, 0.32);
  }

  .lang-switcher[data-lang='minimal'] .switcher-eyebrow {
    font-weight: 500;
    letter-spacing: 0.1em;
  }

  .lang-switcher[data-lang='minimal'] .switcher-btn {
    font: 500 0.72rem/1 'Geist Variable', system-ui, sans-serif;
    border-radius: 999px;
    padding: 0.36rem 0.72rem;
  }

  .lang-switcher[data-lang='minimal'] .key-badge {
    display: none;
  }

  .lang-switcher[data-lang='minimal'] .switcher-btn:hover {
    color: #171715;
  }

  .lang-switcher[data-lang='minimal'][data-polarity='dark'] .switcher-btn:hover {
    color: #ecebe6;
  }

  .lang-switcher[data-lang='minimal'] .switcher-btn.active {
    background: #171715;
    color: #faf9f6;
  }

  .lang-switcher[data-lang='minimal'][data-polarity='dark'] .switcher-btn.active {
    background: #ecebe6;
    color: #111110;
  }

  .switcher-btn:focus-visible {
    outline: 2px solid currentColor;
    outline-offset: 2px;
  }

  @media (max-width: 48rem) {
    .lang-switcher {
      top: auto;
      bottom: 0.75rem;
    }

    .switcher-eyebrow {
      display: none;
    }

    .lang-switcher {
      padding: 0.25rem;
    }
  }
</style>

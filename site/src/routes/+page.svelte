<script lang="ts">
  import '@fontsource-variable/geist';
  import { onMount } from 'svelte';
  import '../app.css';
  import JournalDemo from '../lib/JournalDemo.svelte';
  import LanguageSwitcher from '../lib/LanguageSwitcher.svelte';
  import {
    type CaptureMode,
    type Polarity,
    type View,
    type VisualLanguage,
  } from '../lib/buddyData';
  import {
    getXNormFromEvent,
    playClick,
    playSyncChord,
    playSystemAck,
    playToggle,
    setHapticsEnabled,
    setSoundProfile,
    unlockHaptics,
  } from '../lib/haptics';
  import CartoonExperience from '../lib/styles/CartoonExperience.svelte';
  import FuiExperience from '../lib/styles/FuiExperience.svelte';
  import MinimalExperience from '../lib/styles/MinimalExperience.svelte';
  import SketchExperience from '../lib/styles/SketchExperience.svelte';

  let showJournal = $state(true);
  let visualLanguage = $state<VisualLanguage>('sketch');
  let view = $state<View>('splash');
  let polarityByLanguage = $state<Record<VisualLanguage, Polarity>>({
    fui: 'dark',
    cartoon: 'light',
    sketch: 'light',
    minimal: 'light',
  });
  let fxEnabled = $state(true);
  let sfxEnabled = $state(true);
  let captureMode = $state<CaptureMode>('text');
  let selectedPreset = $state(0);
  let customSent = $state<string | null>(null);
  let voicePlaying = $state(true);
  let capturing = $state(false);
  let liveLatency = $state(12);

  let pulseTimer: ReturnType<typeof setTimeout> | null = null;

  const polarity = $derived(polarityByLanguage[visualLanguage]);

  onMount(() => {
    const params = new URLSearchParams(window.location.search);
    const paramStyle = params.get('style');
    if (
      paramStyle === 'fui' ||
      paramStyle === 'cartoon' ||
      paramStyle === 'sketch' ||
      paramStyle === 'minimal'
    ) {
      showJournal = false;
      visualLanguage = paramStyle;
      setSoundProfile(paramStyle);
    } else {
      setSoundProfile('sketch');
    }
  });

  function selectLanguage(next: VisualLanguage) {
    visualLanguage = next;
    setSoundProfile(next);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.set('style', next);
      window.history.replaceState({}, '', url);
    }
  }

  function openView(next: View, event?: Event) {
    const xNorm = getXNormFromEvent(event);
    if (next === 'core' && view !== 'core') {
      playSystemAck(xNorm, true);
    } else {
      playClick(xNorm);
    }
    view = next;
  }

  function triggerCapturePulse(latencyMs: number) {
    liveLatency = latencyMs;
    capturing = true;
    if (pulseTimer) clearTimeout(pulseTimer);
    pulseTimer = setTimeout(() => {
      capturing = false;
    }, 680);
  }

  function handleSubmitNote(note: string, xNorm: number) {
    const ms = 9 + Math.floor(Math.random() * 8);
    customSent = note;
    playSystemAck(xNorm, true);
    triggerCapturePulse(ms);
    window.setTimeout(() => {
      playSyncChord(Math.min(0.85, xNorm + 0.12));
    }, 150);
  }

  function handleSelectPreset(index: number, xNorm: number) {
    customSent = null;
    selectedPreset = index;
    const ms = index === 0 ? 12 : 14;
    playSystemAck(xNorm, false);
    triggerCapturePulse(ms);
  }

  function handleToggleVoice() {
    voicePlaying = !voicePlaying;
  }

  function toggleSfx(event: MouseEvent) {
    const next = !sfxEnabled;
    sfxEnabled = next;
    setHapticsEnabled(next);
    if (next) {
      playToggle(true, getXNormFromEvent(event));
    }
  }

  function toggleFx(event: MouseEvent) {
    fxEnabled = !fxEnabled;
    playToggle(fxEnabled, getXNormFromEvent(event));
  }

  function togglePolarity(event: MouseEvent) {
    const next: Polarity = polarity === 'dark' ? 'light' : 'dark';
    polarityByLanguage = {
      ...polarityByLanguage,
      [visualLanguage]: next,
    };
    playToggle(next === 'light', getXNormFromEvent(event));
  }

  function handleKeydown(event: KeyboardEvent) {
    unlockHaptics();

    const target = event.target;
    const isTyping =
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      (target instanceof HTMLElement && target.isContentEditable);

    if (event.key === 'Escape' && view !== 'splash') {
      playClick(0.5);
      view = 'splash';
      return;
    }

    if (!isTyping && !event.metaKey && !event.ctrlKey && !event.altKey) {
      if (event.key === '1') {
        selectLanguage('fui');
        playClick(0.3);
      } else if (event.key === '2') {
        selectLanguage('cartoon');
        playClick(0.45);
      } else if (event.key === '3') {
        selectLanguage('sketch');
        playClick(0.58);
      } else if (event.key === '4') {
        selectLanguage('minimal');
        playClick(0.72);
      }
    }
  }
</script>

<svelte:window onkeydown={showJournal ? undefined : handleKeydown} onpointerdown={showJournal ? undefined : () => unlockHaptics()} />

<svelte:head>
  <meta name="theme-color" content={showJournal ? '#fbf8f2' : '#090c10'} />
  {#if !showJournal}
    <link
      href="https://fonts.googleapis.com/css2?family=Fredoka:wght@500;600;700&family=JetBrains+Mono:wght@400;500;600;700&family=Newsreader:ital,opsz,wght@0,6..72,400;0,6..72,500;1,6..72,400&family=Patrick+Hand&display=swap"
      rel="stylesheet"
    />
  {/if}
  <title>BUDDY BOT — Diario personale · Voce · Testo · Vault</title>
  <meta
    name="description"
    content="Buddy Bot trasforma appunti e vocali da Telegram e WhatsApp in un diario vivo dentro Obsidian."
  />
  <meta property="og:title" content="BUDDY BOT — Diario personale · Voce · Testo · Vault" />
  <meta
    property="og:description"
    content="Appunti e vocali da chat direttamente nel tuo vault Obsidian."
  />
  <meta property="og:type" content="website" />
</svelte:head>

{#if showJournal}
  <JournalDemo />
{:else}
  <LanguageSwitcher active={visualLanguage} {polarity} onSelect={selectLanguage} />

  {#if visualLanguage === 'fui'}
    <FuiExperience
      {view}
      {polarity}
      {fxEnabled}
      {sfxEnabled}
      {captureMode}
      {capturing}
      {liveLatency}
      {selectedPreset}
      {customSent}
      {voicePlaying}
      onOpenView={openView}
      onModeChange={(next) => (captureMode = next)}
      onSubmitNote={handleSubmitNote}
      onSelectPreset={handleSelectPreset}
      onToggleVoice={handleToggleVoice}
      onToggleSfx={toggleSfx}
      onToggleFx={toggleFx}
      onTogglePolarity={togglePolarity}
    />
  {:else if visualLanguage === 'cartoon'}
    <CartoonExperience
      {view}
      {polarity}
      {fxEnabled}
      {sfxEnabled}
      {captureMode}
      {capturing}
      {liveLatency}
      {selectedPreset}
      {customSent}
      {voicePlaying}
      onOpenView={openView}
      onModeChange={(next) => (captureMode = next)}
      onSubmitNote={handleSubmitNote}
      onSelectPreset={handleSelectPreset}
      onToggleVoice={handleToggleVoice}
      onToggleSfx={toggleSfx}
      onToggleFx={toggleFx}
      onTogglePolarity={togglePolarity}
    />
  {:else if visualLanguage === 'sketch'}
    <SketchExperience
      {view}
      {polarity}
      {fxEnabled}
      {sfxEnabled}
      {captureMode}
      {capturing}
      {liveLatency}
      {selectedPreset}
      {customSent}
      {voicePlaying}
      onOpenView={openView}
      onModeChange={(next) => (captureMode = next)}
      onSubmitNote={handleSubmitNote}
      onSelectPreset={handleSelectPreset}
      onToggleVoice={handleToggleVoice}
      onToggleSfx={toggleSfx}
      onToggleFx={toggleFx}
      onTogglePolarity={togglePolarity}
    />
  {:else}
    <MinimalExperience
      {view}
      {polarity}
      {fxEnabled}
      {sfxEnabled}
      {captureMode}
      {capturing}
      {liveLatency}
      {selectedPreset}
      {customSent}
      {voicePlaying}
      onOpenView={openView}
      onModeChange={(next) => (captureMode = next)}
      onSubmitNote={handleSubmitNote}
      onSelectPreset={handleSelectPreset}
      onToggleVoice={handleToggleVoice}
      onToggleSfx={toggleSfx}
      onToggleFx={toggleFx}
      onTogglePolarity={togglePolarity}
    />
  {/if}
{/if}

/**
 * Procedural Web Audio haptic engine supporting 3 visual language acoustic profiles:
 * - 'fui': Bandpass noise micro-clicks, metallic FM blips (3.01 ratio), E-major pentatonic sines
 * - 'cartoon': Bouncy pitch-bend boings, rubbery bubble pops, playful cartoon squeaks & marimba chords
 * - 'minimal': Whisper-soft warm paper/wood taps and gentle low-gain sine chimes
 */

export type SoundProfile = 'fui' | 'cartoon' | 'sketch' | 'minimal';

const E_MAJOR_PENTATONIC = [
  329.63, // E4
  369.99, // F#4
  415.3, // G#4
  493.88, // B4
  554.37, // C#5
  659.25, // E5
  739.99, // F#5
  830.61, // G#5
  987.77, // B5
  1108.73, // C#6
  1318.51, // E6
] as const;

const CARTOON_SCALE = [
  523.25, // C5
  587.33, // D5
  659.25, // E5
  783.99, // G5
  880.0, // A5
  1046.5, // C6
  1174.66, // D6
] as const;

let ctx: AudioContext | null = null;
let noiseBuffer: AudioBuffer | null = null;
let enabled = true;
let soundProfile: SoundProfile = 'fui';
let lastHoverAt = 0;
let lastTickAt = 0;

function ensureContext(): AudioContext | null {
  if (!enabled || typeof window === 'undefined') return null;

  if (!ctx) {
    const AudioCtor =
      window.AudioContext ??
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtor) return null;
    try {
      ctx = new AudioCtor();
    } catch {
      return null;
    }
  }

  if (ctx.state === 'suspended') {
    void ctx.resume().catch(() => {});
  }

  return ctx;
}

function getNoiseBuffer(audio: AudioContext): AudioBuffer {
  if (noiseBuffer && noiseBuffer.sampleRate === audio.sampleRate) {
    return noiseBuffer;
  }
  const length = Math.floor(audio.sampleRate * 0.04);
  const buffer = audio.createBuffer(1, length, audio.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) {
    data[i] = Math.random() * 2 - 1;
  }
  noiseBuffer = buffer;
  return buffer;
}

function createPanOut(audio: AudioContext, xNorm = 0.5): AudioNode {
  const pan = Math.max(-0.65, Math.min(0.65, (xNorm - 0.5) * 1.3));
  if (typeof audio.createStereoPanner === 'function') {
    const panner = audio.createStereoPanner();
    panner.pan.value = pan;
    panner.connect(audio.destination);
    return panner;
  }
  return audio.destination;
}

function vibrate(ms: number) {
  if (enabled && typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(ms);
    } catch {
      // Ignore platforms that disallow vibrate
    }
  }
}

export function setHapticsEnabled(next: boolean) {
  enabled = next;
}

export function setSoundProfile(next: SoundProfile) {
  soundProfile = next;
}

export function unlockHaptics() {
  ensureContext();
}

export function getXNormFromEvent(event?: Event): number {
  if (typeof window === 'undefined' || !event) return 0.5;
  if ('clientX' in event && typeof (event as PointerEvent).clientX === 'number') {
    const cx = (event as PointerEvent).clientX;
    if (cx > 0 && window.innerWidth > 0) return cx / window.innerWidth;
  }
  const target = event.currentTarget;
  if (target instanceof HTMLElement && window.innerWidth > 0) {
    const rect = target.getBoundingClientRect();
    return (rect.left + rect.width / 2) / window.innerWidth;
  }
  return 0.5;
}

/** Playful cartoon boing/squeak for mascot pokes and silly reactions */
export function playCartoonBoing(xNorm = 0.5) {
  vibrate(10);
  const audio = ensureContext();
  if (!audio) return;

  const t = audio.currentTime;
  const out = createPanOut(audio, xNorm);

  const osc = audio.createOscillator();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(240, t);
  osc.frequency.exponentialRampToValueAtTime(640, t + 0.085);
  osc.frequency.exponentialRampToValueAtTime(360, t + 0.16);
  osc.frequency.exponentialRampToValueAtTime(520, t + 0.22);

  const gain = audio.createGain();
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.linearRampToValueAtTime(0.085, t + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);

  osc.connect(gain);
  gain.connect(out);
  osc.start(t);
  osc.stop(t + 0.26);
}

/** Hover feedback adapted to the active visual language */
export function playHover(xNorm = 0.5) {
  const nowMs = performance.now();
  if (nowMs - lastHoverAt < 42) return;
  lastHoverAt = nowMs;

  const audio = ensureContext();
  if (!audio || audio.state !== 'running') return;

  const t = audio.currentTime;
  const out = createPanOut(audio, xNorm);

  if (soundProfile === 'cartoon') {
    // Tiny bubble bloop
    const osc = audio.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(420, t);
    osc.frequency.exponentialRampToValueAtTime(620, t + 0.032);
    const gain = audio.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(0.032, t + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.036);
    osc.connect(gain);
    gain.connect(out);
    osc.start(t);
    osc.stop(t + 0.04);
    return;
  }

  if (soundProfile === 'minimal' || soundProfile === 'sketch') {
    // Almost-inaudible paper brush
    const src = audio.createBufferSource();
    src.buffer = getNoiseBuffer(audio);
    const filter = audio.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(900, t);
    const gain = audio.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(0.014, t + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.012);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(out);
    src.start(t);
    src.stop(t + 0.015);
    return;
  }

  // FUI crisp 4ms micro-detent noise click
  const src = audio.createBufferSource();
  src.buffer = getNoiseBuffer(audio);

  const filter = audio.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(2650, t);
  filter.Q.setValueAtTime(3.2, t);

  const gain = audio.createGain();
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.linearRampToValueAtTime(0.055, t + 0.0008);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.0055);

  src.connect(filter);
  filter.connect(gain);
  gain.connect(out);

  src.start(t);
  src.stop(t + 0.008);
}

/** Graduated tick feedback */
export function playTick(stepIndex = 0, xNorm = 0.5, major = false) {
  const nowMs = performance.now();
  if (nowMs - lastTickAt < 28) return;
  lastTickAt = nowMs;

  const audio = ensureContext();
  if (!audio || audio.state !== 'running') return;

  const t = audio.currentTime;
  const out = createPanOut(audio, xNorm);

  if (soundProfile === 'cartoon') {
    const freq = CARTOON_SCALE[Math.abs(stepIndex) % CARTOON_SCALE.length];
    const osc = audio.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, t);
    osc.frequency.exponentialRampToValueAtTime(freq * 1.12, t + 0.035);
    const gain = audio.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(major ? 0.055 : 0.032, t + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.045);
    osc.connect(gain);
    gain.connect(out);
    osc.start(t);
    osc.stop(t + 0.05);
    return;
  }

  if (soundProfile === 'minimal' || soundProfile === 'sketch') {
    const osc = audio.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(major ? 660 : 480, t);
    const gain = audio.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(0.015, t + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.018);
    osc.connect(gain);
    gain.connect(out);
    osc.start(t);
    osc.stop(t + 0.022);
    return;
  }

  // FUI micro noise transient + pentatonic ping
  const src = audio.createBufferSource();
  src.buffer = getNoiseBuffer(audio);
  const filter = audio.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(major ? 3400 : 2100, t);
  filter.Q.setValueAtTime(4.0, t);
  const nGain = audio.createGain();
  nGain.gain.setValueAtTime(0.0001, t);
  nGain.gain.linearRampToValueAtTime(major ? 0.08 : 0.045, t + 0.0006);
  nGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.005);

  src.connect(filter);
  filter.connect(nGain);
  nGain.connect(out);
  src.start(t);
  src.stop(t + 0.007);

  const freq = E_MAJOR_PENTATONIC[Math.abs(stepIndex) % E_MAJOR_PENTATONIC.length];
  const osc = audio.createOscillator();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(major ? freq * 1.5 : freq, t);

  const oGain = audio.createGain();
  oGain.gain.setValueAtTime(0.0001, t);
  oGain.gain.linearRampToValueAtTime(major ? 0.032 : 0.016, t + 0.002);
  oGain.gain.exponentialRampToValueAtTime(0.0001, t + (major ? 0.042 : 0.022));

  osc.connect(oGain);
  oGain.connect(out);
  osc.start(t);
  osc.stop(t + 0.05);
}

/** Tactile click adapted to visual language */
export function playClick(xNorm = 0.5) {
  vibrate(6);
  const audio = ensureContext();
  if (!audio) return;

  const t = audio.currentTime;
  const out = createPanOut(audio, xNorm);

  if (soundProfile === 'cartoon') {
    // Plucky pop!
    const osc = audio.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(340, t);
    osc.frequency.exponentialRampToValueAtTime(780, t + 0.045);
    const gain = audio.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(0.085, t + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.065);
    osc.connect(gain);
    gain.connect(out);
    osc.start(t);
    osc.stop(t + 0.075);
    return;
  }

  if (soundProfile === 'sketch') {
    // Crisp tactile stationery tap (warm wooden pen click)
    const osc = audio.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(360, t);
    osc.frequency.exponentialRampToValueAtTime(175, t + 0.022);
    const gain = audio.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(0.055, t + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.032);
    osc.connect(gain);
    gain.connect(out);
    osc.start(t);
    osc.stop(t + 0.038);
    return;
  }

  if (soundProfile === 'minimal') {
    // Soft muted wooden tap
    const osc = audio.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(240, t);
    osc.frequency.exponentialRampToValueAtTime(110, t + 0.024);
    const gain = audio.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(0.04, t + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.028);
    osc.connect(gain);
    gain.connect(out);
    osc.start(t);
    osc.stop(t + 0.032);
    return;
  }

  // FUI bandpass click transient + low mechanical body
  const src = audio.createBufferSource();
  src.buffer = getNoiseBuffer(audio);
  const filter = audio.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(3100, t);
  filter.Q.setValueAtTime(2.4, t);

  const nGain = audio.createGain();
  nGain.gain.setValueAtTime(0.0001, t);
  nGain.gain.linearRampToValueAtTime(0.11, t + 0.0008);
  nGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.007);

  src.connect(filter);
  filter.connect(nGain);
  nGain.connect(out);
  src.start(t);
  src.stop(t + 0.01);

  const body = audio.createOscillator();
  body.type = 'triangle';
  body.frequency.setValueAtTime(165, t);
  body.frequency.exponentialRampToValueAtTime(68, t + 0.022);

  const bGain = audio.createGain();
  bGain.gain.setValueAtTime(0.0001, t);
  bGain.gain.linearRampToValueAtTime(0.065, t + 0.0015);
  bGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.026);

  body.connect(bGain);
  bGain.connect(out);
  body.start(t);
  body.stop(t + 0.03);
}

/** Toggle flip adapted to visual language */
export function playToggle(on: boolean, xNorm = 0.5) {
  vibrate(5);
  const audio = ensureContext();
  if (!audio) return;

  const t = audio.currentTime;
  const out = createPanOut(audio, xNorm);

  if (soundProfile === 'cartoon') {
    const osc = audio.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(on ? 380 : 680, t);
    osc.frequency.exponentialRampToValueAtTime(on ? 740 : 340, t + 0.075);
    const gain = audio.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(0.075, t + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.095);
    osc.connect(gain);
    gain.connect(out);
    osc.start(t);
    osc.stop(t + 0.1);
    return;
  }

  if (soundProfile === 'minimal' || soundProfile === 'sketch') {
    const osc = audio.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(on ? 523.25 : 440, t);
    const gain = audio.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(0.026, t + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.07);
    osc.connect(gain);
    gain.connect(out);
    osc.start(t);
    osc.stop(t + 0.08);
    return;
  }

  const f1 = on ? 659.25 : 987.77; // E5 -> B5 or B5 -> E5
  const f2 = on ? 987.77 : 659.25;

  const osc = audio.createOscillator();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(f1, t);
  osc.frequency.setValueAtTime(f2, t + 0.032);

  const gain = audio.createGain();
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.linearRampToValueAtTime(0.055, t + 0.003);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.088);

  osc.connect(gain);
  gain.connect(out);
  osc.start(t);
  osc.stop(t + 0.095);
}

/** System ack / confirmation adapted to visual language */
export function playSystemAck(xNorm = 0.5, bright = false) {
  vibrate(8);
  const audio = ensureContext();
  if (!audio) return;

  const t = audio.currentTime;
  const out = createPanOut(audio, xNorm);

  if (soundProfile === 'cartoon') {
    // Cheerful two-note cartoon ding-pop
    const notes = bright ? [523.25, 783.99] : [440, 659.25];
    notes.forEach((f, idx) => {
      const osc = audio.createOscillator();
      osc.type = 'triangle';
      const start = t + idx * 0.055;
      osc.frequency.setValueAtTime(f * 0.92, start);
      osc.frequency.exponentialRampToValueAtTime(f, start + 0.025);
      const gain = audio.createGain();
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(0.075, start + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.11);
      osc.connect(gain);
      gain.connect(out);
      osc.start(start);
      osc.stop(start + 0.12);
    });
    return;
  }

  if (soundProfile === 'sketch') {
    // Warm two-note marimba acknowledgement
    const notes = bright ? [440, 587.33] : [392, 493.88];
    notes.forEach((f, idx) => {
      const osc = audio.createOscillator();
      osc.type = 'sine';
      const start = t + idx * 0.042;
      osc.frequency.setValueAtTime(f, start);
      const gain = audio.createGain();
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(0.042, start + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.14);
      osc.connect(gain);
      gain.connect(out);
      osc.start(start);
      osc.stop(start + 0.15);
    });
    return;
  }

  if (soundProfile === 'minimal') {
    // Calm soft bell chime
    const osc = audio.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(bright ? 587.33 : 493.88, t);
    const gain = audio.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(0.032, t + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
    osc.connect(gain);
    gain.connect(out);
    osc.start(t);
    osc.stop(t + 0.2);
    return;
  }

  const carrierFreq = bright ? 830.61 : 659.25; // G#5 or E5

  const carrier = audio.createOscillator();
  carrier.type = 'sine';
  carrier.frequency.setValueAtTime(carrierFreq, t);

  const modulator = audio.createOscillator();
  modulator.type = 'sine';
  modulator.frequency.setValueAtTime(carrierFreq * 3.01, t);

  const modGain = audio.createGain();
  modGain.gain.setValueAtTime(carrierFreq * 1.4, t);
  modGain.gain.exponentialRampToValueAtTime(1, t + 0.085);

  const outGain = audio.createGain();
  outGain.gain.setValueAtTime(0.0001, t);
  outGain.gain.linearRampToValueAtTime(0.068, t + 0.003);
  outGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.13);

  modulator.connect(modGain);
  modGain.connect(carrier.frequency);
  carrier.connect(outGain);
  outGain.connect(out);

  carrier.start(t);
  modulator.start(t);
  carrier.stop(t + 0.14);
  modulator.stop(t + 0.14);
}

/** Resolved triad chord when a note syncs cleanly */
export function playSyncChord(xNorm = 0.5) {
  const audio = ensureContext();
  if (!audio) return;

  const t = audio.currentTime;
  const out = createPanOut(audio, xNorm);

  if (soundProfile === 'cartoon') {
    const chord = [523.25, 659.25, 783.99, 1046.5]; // C5 E5 G5 C6 bouncy fanfare
    chord.forEach((freq, idx) => {
      const osc = audio.createOscillator();
      osc.type = 'triangle';
      const start = t + idx * 0.04;
      osc.frequency.setValueAtTime(freq, start);
      const gain = audio.createGain();
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(0.055, start + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.16);
      osc.connect(gain);
      gain.connect(out);
      osc.start(start);
      osc.stop(start + 0.18);
    });
    return;
  }

  if (soundProfile === 'minimal' || soundProfile === 'sketch') {
    const chord = [440, 554.37]; // Gentle A4 + C#5
    chord.forEach((freq, idx) => {
      const osc = audio.createOscillator();
      osc.type = 'sine';
      const start = t + idx * 0.045;
      osc.frequency.setValueAtTime(freq, start);
      const gain = audio.createGain();
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(0.022, start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.28);
      osc.connect(gain);
      gain.connect(out);
      osc.start(start);
      osc.stop(start + 0.3);
    });
    return;
  }

  const chord = [659.25, 830.61, 987.77]; // E5, G#5, B5

  chord.forEach((freq, idx) => {
    const osc = audio.createOscillator();
    osc.type = 'sine';
    const start = t + idx * 0.026;
    osc.frequency.setValueAtTime(freq, start);

    const gain = audio.createGain();
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.linearRampToValueAtTime(0.036, start + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.24);

    osc.connect(gain);
    gain.connect(out);
    osc.start(start);
    osc.stop(start + 0.26);
  });
}

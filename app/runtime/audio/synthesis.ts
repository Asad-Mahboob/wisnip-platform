export type Waveform = "sine" | "triangle" | "square" | "sawtooth";

export type Envelope = {
  attack: number;
  decay: number;
  sustain: number;
  release: number;
};

export type ToneOptions = {
  frequency: number;
  duration: number;

  waveform?: Waveform;

  volume?: number;
  pan?: number;

  envelope?: Partial<Envelope>;
};

export const DEFAULT_ENVELOPE: Envelope = {
  attack: 0.01,
  decay: 0.1,
  sustain: 0.7,
  release: 0.15,
};

export function midiToFrequency(note: number): number {
  return 440 * Math.pow(2, (note - 69) / 12);
}

export function createEnvelope(options: Partial<Envelope> = {}): Envelope {
  return {
    ...DEFAULT_ENVELOPE,
    ...options,
  };
}

export function scheduleTone(
  context: BaseAudioContext,
  destination: AudioNode,
  startTime: number,
  options: ToneOptions,
  panners?: Map<number, StereoPannerNode>,
): void {
  const {
    frequency,
    duration,
    waveform = "sine",
    volume = 0.2,
    pan = 0,
  } = options;

  if (
    !Number.isFinite(frequency) ||
    frequency <= 0 ||
    !Number.isFinite(duration) ||
    duration <= 0 ||
    !Number.isFinite(startTime) ||
    startTime < 0 ||
    !Number.isFinite(volume) ||
    volume < 0 ||
    !Number.isFinite(pan)
  ) {
    throw new Error("Invalid tone parameters.");
  }

  const envelope = createEnvelope(options.envelope);

  if (
    Object.values(envelope).some(
      (value) => !Number.isFinite(value) || value < 0,
    ) ||
    envelope.sustain > 1
  ) {
    throw new Error("Invalid audio envelope.");
  }

  const oscillator = context.createOscillator();

  const gain = context.createGain();

  const position = Math.max(-1, Math.min(1, pan));
  let panner = panners?.get(position);
  if (!panner) {
    panner = context.createStereoPanner();
    panner.pan.value = position;
    panner.connect(destination);
    panners?.set(position, panner);
  }

  oscillator.type = waveform;

  oscillator.frequency.setValueAtTime(frequency, startTime);

  oscillator.connect(gain);
  gain.connect(panner);

  const endTime = startTime + duration;

  const attackEnd = startTime + Math.min(envelope.attack, duration);

  const decayEnd = Math.min(endTime, attackEnd + envelope.decay);

  const releaseEnd = endTime + envelope.release;

  gain.gain.setValueAtTime(0, startTime);

  gain.gain.linearRampToValueAtTime(volume, attackEnd);

  gain.gain.linearRampToValueAtTime(volume * envelope.sustain, decayEnd);

  gain.gain.setValueAtTime(volume * envelope.sustain, endTime);

  gain.gain.linearRampToValueAtTime(0, releaseEnd);

  oscillator.start(startTime);
  oscillator.stop(releaseEnd + 0.001);

  oscillator.onended = () => {
    oscillator.disconnect();
    gain.disconnect();
    if (!panners) panner.disconnect();
  };
}

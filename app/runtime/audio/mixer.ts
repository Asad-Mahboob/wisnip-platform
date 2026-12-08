import { AUDIO_CATEGORIES, amplitudeToDb, createBusSettings } from "./types";

import type {
  AudioBusId,
  AudioBusSettings,
  AudioBusMetrics,
  AudioMixerSnapshot,
} from "./types";

type AudioBus = {
  id: AudioBusId;

  input: GainNode;
  gain: GainNode;
  panner: StereoPannerNode;
  analyser: AnalyserNode;

  settings: AudioBusSettings;

  samples: Float32Array<ArrayBuffer>;
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export class AudioMixer<Context extends BaseAudioContext = AudioContext> {
  readonly context: Context;

  private readonly ownsContext: boolean;

  private readonly buses = new Map<AudioBusId, AudioBus>();

  private readonly compressor: DynamicsCompressorNode;

  private disposed = false;

  private outputConnected = true;

  constructor(context?: Context) {
    this.ownsContext = !context;

    this.context =
      (context ?? new AudioContext({ latencyHint: "interactive" })) as Context;

    this.compressor = this.context.createDynamicsCompressor();

    this.compressor.threshold.value = -6;
    this.compressor.knee.value = 6;
    this.compressor.ratio.value = 12;
    this.compressor.attack.value = 0.003;
    this.compressor.release.value = 0.15;

    const master = this.createBus("master");

    master.input.disconnect();

    master.input.connect(this.compressor);

    this.compressor.connect(master.gain);

    master.analyser.connect(this.context.destination);

    for (const category of AUDIO_CATEGORIES) {
      const bus = this.createBus(category);

      bus.analyser.connect(master.input);
    }

    this.applySettings(true);
  }

  private assertAvailable(): void {
    if (this.disposed) {
      throw new Error("Audio Mixer has been disposed.");
    }
  }

  private createBus(id: AudioBusId): AudioBus {
    const input = this.context.createGain();

    const gain = this.context.createGain();

    const panner = this.context.createStereoPanner();

    const analyser = this.context.createAnalyser();

    analyser.fftSize = 2048;

    input.connect(gain);
    gain.connect(panner);
    panner.connect(analyser);

    const bus: AudioBus = {
      id,
      input,
      gain,
      panner,
      analyser,

      settings: createBusSettings(),

      samples: new Float32Array(analyser.fftSize),
    };

    this.buses.set(id, bus);

    return bus;
  }

  private getBus(id: AudioBusId): AudioBus {
    this.assertAvailable();

    const bus = this.buses.get(id);

    if (!bus) {
      throw new Error(`Unknown audio bus: ${id}`);
    }

    return bus;
  }

  getInput(id: AudioBusId): AudioNode {
    return this.getBus(id).input;
  }

  getSettings(id: AudioBusId): AudioBusSettings {
    return {
      ...this.getBus(id).settings,
    };
  }

  getBusMetrics(id: AudioBusId): AudioBusMetrics {
    return this.measure(this.getBus(id));
  }

  setVolume(id: AudioBusId, volume: number): void {
    if (!Number.isFinite(volume)) {
      throw new Error("Volume must be finite.");
    }

    const bus = this.getBus(id);

    bus.settings.volume = clamp(volume, 0, 2);

    this.applySettings();
  }

  setPan(id: AudioBusId, pan: number): void {
    if (!Number.isFinite(pan)) {
      throw new Error("Pan must be finite.");
    }

    const bus = this.getBus(id);

    bus.settings.pan = clamp(pan, -1, 1);

    this.applySettings();
  }

  setMuted(id: AudioBusId, muted: boolean): void {
    const bus = this.getBus(id);

    bus.settings.muted = muted;

    this.applySettings();
  }

  setSolo(id: AudioBusId, solo: boolean): void {
    if (id === "master") {
      throw new Error("Master bus cannot be soloed.");
    }

    const bus = this.getBus(id);

    bus.settings.solo = solo;

    this.applySettings();
  }

  private applySettings(immediate = false): void {
    const now = this.context.currentTime;

    const hasSolo = Array.from(this.buses.values()).some(
      (bus) => bus.id !== "master" && bus.settings.solo,
    );

    for (const bus of this.buses.values()) {
      const settings = bus.settings;

      const silenced =
        settings.muted || (bus.id !== "master" && hasSolo && !settings.solo);

      const targetGain = silenced ? 0 : settings.volume;

      const gainParam = bus.gain.gain;
      const panParam = bus.panner.pan;

      gainParam.cancelScheduledValues(now);
      panParam.cancelScheduledValues(now);

      if (immediate) {
        gainParam.setValueAtTime(targetGain, now);

        panParam.setValueAtTime(settings.pan, now);
      } else {
        gainParam.setTargetAtTime(targetGain, now, 0.015);

        panParam.setTargetAtTime(settings.pan, now, 0.015);
      }
    }
  }

  reset(): void {
    this.assertAvailable();

    for (const bus of this.buses.values()) {
      bus.settings = createBusSettings();
    }

    this.applySettings();
  }

  /**
   * Detaches this mixer from the shared destination while it is silent so a
   * page with several mounted players only renders the audible graph on the
   * audio thread. Budget devices otherwise spend audio-thread time on idle
   * compressors and analysers, which can cause buffer underruns.
   */
  setOutputConnected(connected: boolean): void {
    if (this.disposed || this.outputConnected === connected) return;
    this.outputConnected = connected;
    const master = this.buses.get("master");
    if (!master) return;
    if (connected) master.analyser.connect(this.context.destination);
    else master.analyser.disconnect();
  }

  async resume(): Promise<void> {
    this.assertAvailable();

    if ("close" in this.context && "resume" in this.context && typeof this.context.resume === "function" && this.context.state !== "running") {
      await this.context.resume();
    }
  }

  async suspend(): Promise<void> {
    this.assertAvailable();

    if ("close" in this.context && "suspend" in this.context && typeof this.context.suspend === "function" && this.context.state === "running") {
      await this.context.suspend();
    }
  }

  private measure(bus: AudioBus): AudioBusMetrics {
    bus.analyser.getFloatTimeDomainData(bus.samples);

    let peak = 0;
    let sumSquares = 0;

    for (let i = 0; i < bus.samples.length; i++) {
      const sample = bus.samples[i];

      peak = Math.max(peak, Math.abs(sample));

      sumSquares += sample * sample;
    }

    const rms = Math.sqrt(sumSquares / bus.samples.length);

    return {
      id: bus.id,

      ...bus.settings,

      peak,
      rms,

      peakDb: amplitudeToDb(peak),
      rmsDb: amplitudeToDb(rms),

      clipping: peak >= 1,
    };
  }

  getSnapshot(): AudioMixerSnapshot {
    this.assertAvailable();

    return {
      contextState: this.context.state,

      sampleRate: this.context.sampleRate,

      currentTime: this.context.currentTime,

      buses: Array.from(this.buses.values()).map((bus) => this.measure(bus)),
    };
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;

    this.disposed = true;

    for (const bus of this.buses.values()) {
      bus.input.disconnect();
      bus.gain.disconnect();
      bus.panner.disconnect();
      bus.analyser.disconnect();
    }

    this.compressor.disconnect();

    this.buses.clear();

    if (this.ownsContext && "close" in this.context && typeof this.context.close === "function" && this.context.state !== "closed") {
      await this.context.close();
    }
  }
}

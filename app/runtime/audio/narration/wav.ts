export function encodeWav(
  samples: Float32Array,
  sampleRate: number,
): ArrayBuffer {
  if (!Number.isInteger(sampleRate) || sampleRate <= 0 || sampleRate > 384000) {
    throw new Error("Invalid audio sample rate.");
  }

  const channels = 1;
  const bitsPerSample = 16;
  const bytesPerSample = bitsPerSample / 8;

  const dataSize = samples.length * bytesPerSample;

  if (dataSize > 0xffffffff - 36) {
    throw new Error("Audio exceeds WAV file size limit.");
  }

  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  function writeString(offset: number, value: string) {
    for (let i = 0; i < value.length; i++) {
      view.setUint8(offset + i, value.charCodeAt(i));
    }
  }

  writeString(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, "WAVE");

  writeString(12, "fmt ");
  view.setUint32(16, 16, true);

  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);

  view.setUint32(28, sampleRate * channels * bytesPerSample, true);

  view.setUint16(32, channels * bytesPerSample, true);

  view.setUint16(34, bitsPerSample, true);

  writeString(36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;

  for (let i = 0; i < samples.length; i++) {
    const raw = Number.isFinite(samples[i]) ? samples[i] : 0;

    const sample = Math.max(-1, Math.min(1, raw));

    const pcm = Math.round(sample < 0 ? sample * 32768 : sample * 32767);

    view.setInt16(offset, pcm, true);
    offset += bytesPerSample;
  }

  return buffer;
}

export function createWavBlob(samples: Float32Array, sampleRate: number): Blob {
  return new Blob([encodeWav(samples, sampleRate)], {
    type: "audio/wav",
  });
}

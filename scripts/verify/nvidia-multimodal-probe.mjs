// Measures what the configured NVIDIA endpoints actually accept, outside the app's orchestration:
// text, one image (a generated PNG with a known answer), and audio input (a generated tone). Records
// status, latency, the provider's error text and whether the answer is correct, so capability claims
// rest on evidence. The API key is read from the environment and never printed.
//
// Usage: node scripts/verify/nvidia-multimodal-probe.mjs [--repeat 3] [--models a,b]
import "dotenv/config";
import { deflateSync } from "node:zlib";
import { writeFileSync, mkdirSync } from "node:fs";

const arg = (name, fallback) => { const i = process.argv.indexOf("--" + name); return i < 0 ? fallback : process.argv[i + 1]; };
const base = (process.env.NVIDIA_BASE_URL || "https://integrate.api.nvidia.com/v1").replace(/\/$/, "");
const key = process.env.NVIDIA_API_KEY;
if (!key) { console.error("NVIDIA_API_KEY is not set."); process.exit(1); }
const repeat = Number(arg("repeat", 2));
const models = (arg("models", "") || [
  "nvidia/nemotron-3-ultra-550b-a55b", "nvidia/nemotron-3.5-super-vl-120b-a12b", "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
].join(",")).split(",");

// A 64×64 PNG: left half red, right half blue (answer: red, blue).
function png() {
  const w = 64, h = 64, rows = [];
  for (let y = 0; y < h; y++) { const row = [0]; for (let x = 0; x < w; x++) row.push(...(x < 32 ? [220, 30, 30] : [30, 60, 220])); rows.push(...row); }
  const crc = (buf) => { let c = ~0; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.from(rows))), chunk("IEND", Buffer.alloc(0))]);
}
// 1 s, 16 kHz mono WAV: 440 Hz tone.
function wav() {
  const rate = 16000, n = rate, data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) data.writeInt16LE(Math.round(0.4 * 32767 * Math.sin(2 * Math.PI * 440 * i / rate)), i * 2);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + data.length, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

const image = "data:image/png;base64," + png().toString("base64");
const audio = wav().toString("base64");
const probes = {
  text: { messages: [{ role: "user", content: "Reply with exactly the word: ready" }], check: (t) => /ready/i.test(t) },
  image: { messages: [{ role: "user", content: [{ type: "text", text: "This image has two halves. Name the colour of the left half and of the right half, in two words." },
    { type: "image_url", image_url: { url: image } }] }], check: (t) => /red/i.test(t) && /blue/i.test(t) },
  audio: { messages: [{ role: "user", content: [{ type: "text", text: "Describe this audio clip in a few words: is it speech, music, a pure tone, or silence?" },
    { type: "input_audio", input_audio: { data: audio, format: "wav" } }] }],
    // Perceived only if it describes a tone without admitting it cannot hear it or reading the base64 text.
    check: (t) => /tone|beep|sine|whistle/i.test(t) && !/don.t (see|hear|have)|no audio|not (see|hear)|base64|can.t (hear|listen)|attach|upload/i.test(t) },
};
// Optional: real speech (Kokoro) to test transcription, the capability narration verification needs.
if (process.argv.includes("--speech")) {
  const { KokoroTTS } = await import("kokoro-js");
  const tts = await KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-v1.0-ONNX", { dtype: "q8", device: "cpu" });
  const spoken = await tts.generate("On the Moon, a feather and a hammer hit the ground at the same moment.", { voice: "af_heart" });
  const samples = spoken.audio, rate = spoken.sampling_rate, data = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), i * 2);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + data.length, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(data.length, 40);
  probes.speech = { messages: [{ role: "user", content: [{ type: "text", text: "Transcribe this speech exactly." },
    { type: "input_audio", input_audio: { data: Buffer.concat([h, data]).toString("base64"), format: "wav" } }] }],
    check: (t) => /feather/i.test(t) && /hammer/i.test(t) && /moon/i.test(t) && !/base64/i.test(t) };
}

async function call(model, probe) {
  const started = Date.now();
  const controller = AbortSignal.timeout(120_000);
  try {
    const response = await fetch(base + "/chat/completions", { method: "POST", signal: controller,
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ model, messages: probe.messages, max_tokens: 400, temperature: 0, stream: false }) });
    const text = await response.text();
    let body; try { body = JSON.parse(text); } catch { body = null; }
    const content = body?.choices?.[0]?.message?.content ?? "";
    return { status: response.status, ms: Date.now() - started, ok: response.ok, correct: response.ok ? probe.check(String(content)) : false,
      answer: String(content).replace(/\s+/g, " ").slice(0, 120), error: response.ok ? undefined : (body?.error?.message ?? body?.detail ?? text).toString().slice(0, 200) };
  } catch (error) {
    return { status: 0, ms: Date.now() - started, ok: false, correct: false, error: String(error?.message ?? error).slice(0, 200) };
  }
}

const results = [];
const kinds = (arg("kinds", "") || Object.keys(probes).join(",")).split(",");
for (const model of models) for (const [kind, probe] of Object.entries(probes).filter(([k]) => kinds.includes(k))) for (let i = 0; i < repeat; i++) {
  const r = await call(model, probe);
  results.push({ model, kind, attempt: i + 1, ...r });
  console.log(`${model.padEnd(48)} ${kind.padEnd(5)} #${i + 1} ${String(r.status).padEnd(3)} ${String(r.ms).padStart(6)} ms ${r.ok ? (r.correct ? "correct" : "WRONG  ") : "ERROR  "} ${r.error ?? r.answer}`);
}
mkdirSync("build", { recursive: true });
writeFileSync("build/nvidia-multimodal-probe.json", JSON.stringify({ at: new Date().toISOString(), base: new URL(base).host, results }, null, 2));

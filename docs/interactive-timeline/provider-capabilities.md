# NVIDIA multimodal capabilities: measured, not assumed

Measured on 2026-12-12 with `scripts/verify/nvidia-multimodal-probe.mjs`. The probe uses no app orchestration: one direct
`/chat/completions` request per probe. Inputs:
- a generated 64×64 PNG, left half red and right half blue;
- a generated 1 s, 440 Hz tone (WAV);
- a Kokoro-spoken sentence (WAV).

Each answer is checked against the known content. Raw results are written to `build/nvidia-multimodal-probe.json`.

| Model | Text | Image input | Audio input (tone) | Speech transcription |
|---|---|---|---|---|
| nemotron-3-ultra-550b-a55b | ✓ (1.2–1.8 s) | ✗ **400**: "multimodal processing is not enabled" | ✗ not perceived. In one response it "described" the base64 text it was given, which a naive check counted as a pass | ✗ "unable to transcribe … base64" |
| nemotron-3.5-super-vl-120b-a12b | ✓ (0.4 s) | ✓ "Red blue" 2/2 (1.2–11 s) | ✗ audio silently dropped ("I don't see an audio clip") | ✗ |
| nemotron-3-nano-omni-30b-a3b-reasoning | ✓ (2.5–3.2 s) | ✓ "Red Blue" 2/2 (8.7–11 s) | ✓ "pure tone" 2/2. Frequency was right once (440 Hz) and wrong once (1 kHz) | ✓ **exact transcript 2/2** (10–17 s) |

## Conclusions

- **Vision:** Super VL (fast) and Nano Omni. Ultra is text-only on this endpoint and must never be routed images.
- **Audio perception:** only Nano Omni. It is reliable for intelligibility (transcription) and coarse in its descriptions (it gave a wrong frequency once).
  `listen_narration` therefore checks narration by transcription, and only an audio-capable model is used. The
  `audio` capability is now probed with a check that rejects "I can't hear it" answers and base64 reasoning, instead of assuming it from the model name.
- **Content-safety 503s:** no "content safety screening is temporarily unavailable" error occurred in this run. In the earlier benchmark,
  every image request failed this way for the whole session. It is an intermittent provider-side outage of the image screening path, not a
  request-format problem: the same requests succeed now.
  The gateway handles this case as follows:
  - it opens a per-model, per-medium circuit with exponential backoff (1, 2, 4, 8, then 15 minutes);
  - it does not retry a failed media path;
  - text stays available on the same model;
  - media requests fail fast with an explicit "Nothing was perceived" error once every capable model's circuit is open;
  - media requests are rate-limited to 12 per minute per process.
- **Kokoro:** this is not an NVIDIA endpoint. It runs locally (kokoro-js 1.2.1 on onnxruntime-node, q8, CPU): an 18 s first load (including
  the one-time model download) and about 2.5 s of synthesis per second of speech on this machine.

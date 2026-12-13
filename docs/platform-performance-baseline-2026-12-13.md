# Playback and Flow baseline

Captured on 2026-12-13 from the production build on the local Chrome harness.

## Flow startup (one trial)

| Visual | Cold first frame | Cold advancing frame | Warm first frame | Prepared advancing frame |
| --- | ---: | ---: | ---: | ---: |
| SVG | 750 ms | 976 ms | 381 ms | 121 ms |
| Canvas 2D | 812 ms | 934 ms | 399 ms | 135 ms |
| Raw WebGL | 828 ms | 937 ms | 404 ms | 137 ms |
| Three.js | 1,198 ms | 1,307 ms | 883 ms | 136 ms |

## Viewport and feed checks

- Inactive-card check: inactive cards stopped drawing; the newly centered card resumed drawing.
- One-round 16-card desktop soak: 0 failed activations, 3 iframes retained, 7.4 MiB heap after GC, 2 long tasks.
- Scroll host timing: p50 16.7 ms, p95 17.0 ms, p99 17.3 ms.

Commands:

```powershell
$env:WISNIP_EXPORT_CHROMIUM = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
node scripts/bench/public-startup.mjs --trials 1 --kinds svg,canvas,raw,three
node scripts/bench/public-dormancy.mjs
node scripts/bench/public-feed.mjs --rounds 1
```

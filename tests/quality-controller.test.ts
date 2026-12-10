import { describe, it, expect } from 'vitest';
import { QualityController } from '../app/runtime/performance/quality-controller';
describe('adaptive quality', () => {
 it('starts high', () => expect(new QualityController().getQuality().level).toBe('high'));
 it('reduces quality under load', () => { const q = new QualityController(); for(let t=0;t<=2100;t+=50) q.observe(t,40,0,30,1); expect(q.getQuality().level).toBe('medium'); });
 it('drops two levels within a second under severe overload', () => { const q = new QualityController(); for(let t=0;t<=1100;t+=100) q.observe(t,40,0,30,1); expect(q.getQuality().level).toBe('low'); });
 it('preserves fixed quality', () => { const q = new QualityController(); q.setMode('ultra'); for(let t=0;t<=10000;t+=100) q.observe(t,100,3,30,1); expect(q.getQuality().level).toBe('ultra'); });
 it('recovers gradually', () => { const q = new QualityController(); q.setMode('low'); q.setMode('auto'); for(let t=0;t<=8200;t+=1000/30) q.observe(t,5,0,30,1); expect(q.getQuality().level).toBe('medium'); });
 it('resets interrupted windows', () => { const q = new QualityController(); for(let t=0;t<=1900;t+=50) q.observe(t,40,0,30,1); q.resetWindow(); q.observe(2000,40,0,30,1); expect(q.getQuality().level).toBe('high'); });
 it('notifies manual changes', () => { const q = new QualityController(); let count=0; const off=q.subscribe(()=>count++); q.setMode('low'); off(); q.setMode('high'); expect(count).toBe(1); });
});

it("reduces quality at 15 acknowledged FPS with a 30 FPS target and low latency", () => {
  const quality = new QualityController();
  for (let frame = 0; frame <= 30; frame++) {
    quality.observe(frame * 1000 / 15, 5, 0, 30, 1);
  }
  expect(quality.getQuality().level).toBe("medium");
});

it("ignores a temporary interruption in an otherwise healthy stream", () => {
  const quality = new QualityController();
  for (const start of [0, 2600]) {
    for (let frame = 0; frame <= 48; frame++) {
      quality.observe(start + frame * 1000 / 30, 5, 0, 30, 1);
    }
  }
  expect(quality.getQuality().level).toBe("high");
});

describe("stall handling", () => {
  it("reduces quality immediately after a severe rendering stall", () => {
    const quality = new QualityController();
    quality.observe(0, 5, 0, 30, 1);
    quality.observe(33, 5, 0, 30, 1);
    quality.observe(2000, 5, 0, 30, 1);
    expect(quality.getQuality().level).toBe("medium");
    expect(quality.getTransitions().at(-1)?.reason).toBe("stall");
  });

  it("reduces quality after repeated moderate stalls", () => {
    const quality = new QualityController();
    let t = 0;
    quality.observe(t, 5, 0, 30, 1);
    for (const gap of [700, 33, 33, 700]) quality.observe(t += gap, 5, 0, 30, 1);
    expect(quality.getQuality().level).toBe("medium");
  });

  it("keeps stalls from different playback sessions apart", () => {
    const quality = new QualityController();
    quality.observe(0, 5, 0, 30, 1);
    quality.observe(700, 5, 0, 30, 1);
    quality.resetWindow();
    quality.observe(10_000, 5, 0, 30, 1);
    quality.observe(10_700, 5, 0, 30, 1);
    // The second stall is in a new window but within memory only if recent.
    expect(quality.getQuality().level).toBe("high");
  });
});

describe("recovery hysteresis", () => {
  it("waits longer before retrying a level that already failed", () => {
    const quality = new QualityController();
    let t = 0;
    // Overload at high -> medium.
    for (; t <= 2100; t += 50) quality.observe(t, 40, 0, 30, 1);
    expect(quality.getQuality().level).toBe("medium");
    // Eight seconds of perfect playback would normally recover, but high
    // already failed once, so it needs twice as long.
    const healthyUntil = t + 10_000;
    for (; t <= healthyUntil; t += 1000 / 30) quality.observe(t, 5, 0, 30, 1);
    expect(quality.getQuality().level).toBe("medium");
    for (; t <= healthyUntil + 10_000; t += 1000 / 30) quality.observe(t, 5, 0, 30, 1);
    expect(quality.getQuality().level).toBe("high");
  });

  it("applies an initial level once and records it", () => {
    const quality = new QualityController();
    quality.initializeAuto("low");
    quality.initializeAuto("high");
    expect(quality.getQuality().level).toBe("low");
    expect(quality.getTransitions()[0]?.reason).toBe("initial");
  });

  it("does not override a manually selected level", () => {
    const quality = new QualityController();
    quality.setMode("medium");
    quality.initializeAuto("low");
    for (let t = 0; t <= 5000; t += 700) quality.observe(t, 100, 2, 30, 1);
    expect(quality.getQuality().level).toBe("medium");
  });
});

describe("scene entry", () => {
  it("ignores stalls and slow frames while a new scene enters", () => {
    const quality = new QualityController();
    quality.enterScene(0);
    quality.observe(0, 5, 0, 30, 1);
    quality.observe(1700, 400, 0, 30, 1);
    for (let t = 1750; t < 2000; t += 50) quality.observe(t, 60, 0, 30, 1);
    expect(quality.getQuality().level).toBe("high");
    // After the grace period, a sustained overload is still handled.
    for (let t = 2000; t <= 4200; t += 50) quality.observe(t, 40, 0, 30, 1);
    expect(quality.getQuality().level).toBe("medium");
  });

  it("recovers from a stall reduction without the failed-level penalty", () => {
    const quality = new QualityController();
    quality.observe(0, 5, 0, 30, 1);
    quality.observe(2000, 5, 0, 30, 1);
    expect(quality.getQuality().level).toBe("medium");
    // Four healthy two-second windows plus the cooldown restore the level.
    for (let t = 2000; t <= 11000; t += 1000 / 30) quality.observe(t, 5, 0, 30, 1);
    expect(quality.getQuality().level).toBe("high");
  });
});

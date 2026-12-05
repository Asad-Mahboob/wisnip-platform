import { describe, it, expect } from 'vitest';
import { QualityController } from '../app/runtime/performance/quality-controller';
describe('adaptive quality', () => {
 it('starts high', () => expect(new QualityController().getQuality().level).toBe('high'));
 it('reduces quality under load', () => { const q = new QualityController(); for(let t=0;t<=2100;t+=100) q.observe(t,40,0,30,1); expect(q.getQuality().level).toBe('medium'); });
 it('preserves fixed quality', () => { const q = new QualityController(); q.setMode('ultra'); for(let t=0;t<=10000;t+=100) q.observe(t,100,3,30,1); expect(q.getQuality().level).toBe('ultra'); });
 it('recovers gradually', () => { const q = new QualityController(); q.setMode('low'); q.setMode('auto'); for(let t=0;t<=8200;t+=1000/30) q.observe(t,5,0,30,1); expect(q.getQuality().level).toBe('medium'); });
 it('resets interrupted windows', () => { const q = new QualityController(); for(let t=0;t<=1900;t+=100) q.observe(t,40,0,30,1); q.resetWindow(); q.observe(2000,40,0,30,1); expect(q.getQuality().level).toBe('high'); });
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

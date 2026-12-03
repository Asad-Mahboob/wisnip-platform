import type { PerformanceMonitor } from './performance-monitor';
export function createPerformanceReport(monitor: PerformanceMonitor, productionId: string) {
  return { format: 'wisnip-performance', version: 1, productionId, createdAt: new Date().toISOString(), metrics: monitor.snapshot() } as const;
}

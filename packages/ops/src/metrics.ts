import { performance } from "node:perf_hooks";

/** Prometheus text format, version 0.0.4 (https://prometheus.io/docs/instrumenting/exposition_formats/). Only what this service needs. */
type Labels = Record<string, string | number>;
const esc = (v: string | number) => String(v).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
const key = (l: Labels) => Object.keys(l).sort().map((k) => `${k}="${esc(l[k]!)}"`).join(",");
const line = (name: string, k: string, v: number) => `${name}${k ? `{${k}}` : ""} ${Number.isFinite(v) ? v : v > 0 ? "+Inf" : "NaN"}`;

interface Metric { name: string; render(): string[] }
type Collect = () => void | Promise<void>;

export class Metrics {
  private all = new Map<string, Metric>();
  private collectors: Collect[] = [];

  private add<M extends Metric>(name: string, make: () => M): M {
    const m = this.all.get(name) ?? make();
    this.all.set(name, m);
    return m as M;
  }
  counter(name: string, help: string) {
    return this.add(name, () => {
      const v = new Map<string, number>();
      return { name, inc: (l: Labels = {}, n = 1) => { const k = key(l); v.set(k, (v.get(k) ?? 0) + n); }, get: (l: Labels = {}) => v.get(key(l)) ?? 0, render: () => [`# HELP ${name} ${help}`, `# TYPE ${name} counter`, ...[...v].map(([k, x]) => line(name, k, x))] };
    });
  }
  /** `reset` forgets every label set, for figures that are read afresh each time. */
  gauge(name: string, help: string) {
    return this.add(name, () => {
      const v = new Map<string, number>();
      return { name, set: (l: Labels, n: number) => { v.set(key(l), n); }, reset: () => v.clear(), render: () => [`# HELP ${name} ${help}`, `# TYPE ${name} gauge`, ...[...v].map(([k, x]) => line(name, k, x))] };
    });
  }
  histogram(name: string, help: string, buckets: number[]) {
    return this.add(name, () => {
      const v = new Map<string, { b: number[]; sum: number; n: number }>();
      return {
        name,
        observe: (l: Labels, x: number) => { const k = key(l); const h = v.get(k) ?? { b: buckets.map(() => 0), sum: 0, n: 0 }; buckets.forEach((max, i) => { if (x <= max) h.b[i]!++; }); h.sum += x; h.n++; v.set(k, h); },
        render: () => [`# HELP ${name} ${help}`, `# TYPE ${name} histogram`, ...[...v].flatMap(([k, h]) => { const p = k ? `${k},` : ""; return [...buckets.map((max, i) => line(`${name}_bucket`, `${p}le="${max}"`, h.b[i]!)), line(`${name}_bucket`, `${p}le="+Inf"`, h.n), line(`${name}_sum`, k, h.sum), line(`${name}_count`, k, h.n)]; })],
      };
    });
  }
  /** Runs just before the figures are read. A failing one is left out; the rest are still reported. */
  collect(fn: Collect) { this.collectors.push(fn); }
  async render(): Promise<string> {
    await Promise.allSettled(this.collectors.map(async (c) => c()));
    return `${[...this.all.values()].flatMap((m) => m.render()).join("\n")}\n`;
  }
}

export const LATENCY_BUCKETS = [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30];

export function processMetrics(m: Metrics) {
  const mem = m.gauge("process_resident_memory_bytes", "Memory in use"), start = m.gauge("process_start_time_seconds", "When this process started"), cpu = m.gauge("process_cpu_seconds", "Processor time used so far"), lag = m.gauge("nodejs_eventloop_utilization", "Share of the time the event loop was busy since the last reading");
  let last = performance.eventLoopUtilization();
  m.collect(() => {
    mem.set({}, process.memoryUsage.rss()); start.set({}, Math.round(Date.now() / 1000 - process.uptime()));
    const c = process.cpuUsage(); cpu.set({}, (c.user + c.system) / 1e6);
    const now = performance.eventLoopUtilization(); lag.set({}, performance.eventLoopUtilization(now, last).utilization || 0); last = now;
  });
}

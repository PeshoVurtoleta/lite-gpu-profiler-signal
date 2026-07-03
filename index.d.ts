import type { Signal } from '@zakkster/lite-signal';
import type { GpuProfiler, GpuSummary, GpuGateResult, GpuRule } from '@zakkster/lite-gpu-profiler';

export interface GpuProfilerViewOptions {
    /** Throttle window in milliseconds for the recompute. Default 100 (~10Hz). */
    intervalMs?: number;
    /**
     * Drive the recompute off requestAnimationFrame instead of a timer window.
     * When rAF is unavailable (node, workers) this degrades to a timer of intervalMs.
     */
    raf?: boolean;
    /** Emit on the leading edge of each window. Default true. */
    leading?: boolean;
    /** Emit the trailing value at window end. Default true. */
    trailing?: boolean;
    /** Default workload label stamped into summaries. */
    label?: string;
    /** Default engine label stamped into summaries (e.g. 'lite-gl@1.0.0'). */
    engine?: string;
    /** Informational frame budget in ms recorded in summaries. */
    budgetMs?: number;
    /**
     * Live regression rules (metric path -> rule). Defaults to GPU_DEFAULT_RULES.
     * `exact` counter rules and `max` ceilings arm immediately; `tolerance` rules
     * arm once a baseline is captured. Re-arm at runtime with setRules().
     */
    rules?: Record<string, GpuRule>;
}

/** One reactive bundle per registered counter. Every field is a live signal. */
export interface CounterSignals {
    /** Exact running sum across the window (Float64-accumulated). */
    sum: Signal<number>;
    /** Window max. */
    max: Signal<number>;
    /** Window mean. */
    avg: Signal<number>;
    /** Most recent frame's value. */
    last: Signal<number>;
}

export interface GpuProfilerView {
    /** Mean GPU time (ms) over the sampled window. */
    readonly gpuAvg: Signal<number>;
    /** p99 GPU time (ms) over the sampled window. */
    readonly gpuP99: Signal<number>;
    /** Max GPU time (ms) over the sampled window. */
    readonly gpuMax: Signal<number>;
    /** Count of GPU-time samples in the window. */
    readonly gpuSamples: Signal<number>;
    /** Frames that recorded at least one draw. */
    readonly framesDrawn: Signal<number>;
    /** Frames that recorded no draw. */
    readonly framesSkipped: Signal<number>;
    /** True while the live rule set is tripping against the captured baseline / ceilings. */
    readonly regressed: Signal<boolean>;
    /** Reactive bundles keyed by counter tag. */
    readonly counters: Record<string, CounterSignals>;

    /** Look up a counter bundle by tag; null for an unknown tag. */
    counter(tag: string): CounterSignals | null;

    /** Snapshot the underlying profiler now; meta merges over the view's label/engine. */
    summary(meta?: Record<string, unknown>): GpuSummary;
    /** Replace the baseline used by the live gate (null clears tolerance/exact arming). */
    setBaseline(summary: GpuSummary | null): void;
    /** The current baseline, or null if none captured. */
    getBaseline(): GpuSummary | null;
    /** Replace the rule set and re-arm the live gate. */
    setRules(rules: Record<string, GpuRule>): void;
    /** Snapshot now, store it as the baseline, and return it. */
    captureBaseline(meta?: Record<string, unknown>): GpuSummary;
    /** Full gate report of the live snapshot vs the baseline; null with no baseline. */
    checkAgainstBaseline(rules?: Record<string, GpuRule>): GpuGateResult | null;

    /** Advance one frame: a single integer set. The throttle gates the recompute. */
    pulse(): void;
    /** Force a pending trailing recompute to run now. */
    flush(): void;
    /** Start a requestAnimationFrame pulse loop; returns the detach function. No-op without rAF. */
    attach(): () => void;
    /** Stop the rAF pulse loop. */
    detach(): void;

    /** Fire once each time `regressed` crosses into true; returns an unsubscribe. */
    onRegression(handler: (report: GpuGateResult) => void): () => void;

    /** Dispose every signal node, watcher, and the throttle; idempotent. */
    dispose(): void;
}

/**
 * Wrap a GpuProfiler in a reactive view. Per-frame cost is one integer signal set;
 * the summary recompute is coalesced to the throttle window, so the reactive graph
 * never runs inside the frame it measures.
 */
export function createGpuProfilerView(profiler: GpuProfiler, options?: GpuProfilerViewOptions): GpuProfilerView;

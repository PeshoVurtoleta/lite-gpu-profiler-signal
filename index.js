/**
 * @zakkster/lite-gpu-profiler-signal
 *
 * Reactive boundary for @zakkster/lite-gpu-profiler. The imperative GpuProfiler
 * hot path (recordDraw / recordUpload / recordGpuTime) stays allocation-free and
 * writes no signals; this bridge samples it on a throttled pulse and lifts coarse
 * telemetry -- GPU time plus the deterministic command counters -- into lite-signal
 * signals. Mirrors @zakkster/lite-profiler-signal (which does the same for the CPU
 * frame/phase profiler).
 *
 * The reactive-profiler trap: never call signal.set() per draw or per frame. Here
 * the only per-frame graph activity is one integer tick set; a lite-throttle window
 * gates the (bounded) recompute, so graph cost is O(1) per frame regardless of draw
 * count or frame rate. The one summary() allocation happens on the throttled pulse
 * (~10Hz by default), off the per-frame path. Proven by test/04-antitrap.test.mjs.
 *
 * The live gate mirrors checkGpuRegression's rule kinds: exact (deterministic
 * counters -- any drift is a regression, and a vanished metric is a regression, not
 * a silent pass), max (an absolute ceiling), and tolerance (noisy GPU time). Rules
 * are pre-parsed against the armed baseline once; the per-pulse evaluation reads
 * scalars only and allocates nothing.
 *
 * Copyright (c) Zahary Shinikchiev <shinikchiev@yahoo.com>
 * MIT License.
 */

import { signal, batch, dispose as disposeNode } from '@zakkster/lite-signal';
import { throttle, throttleRAF } from '@zakkster/lite-throttle';
import { watchChanged } from '@zakkster/lite-watch-ex';
import { checkGpuRegression, GPU_DEFAULT_RULES } from '@zakkster/lite-gpu-profiler';

const DEFAULT_INTERVAL = 100;     // ~10Hz telemetry

/**
 * Create a reactive view over a GpuProfiler.
 * @param {import('@zakkster/lite-gpu-profiler').GpuProfiler} profiler
 * @param {object} [options]
 * @param {number}  [options.intervalMs=100] throttle window (ms) for the recompute
 * @param {boolean} [options.raf=false]      align the pulse to requestAnimationFrame
 * @param {boolean} [options.leading=true]
 * @param {boolean} [options.trailing=true]
 * @param {string}  [options.label]   default workload label stamped into summaries
 * @param {string}  [options.engine]  default engine label stamped into summaries
 * @param {Object<string,{exact?:boolean,max?:number,tolerance?:number}>} [options.rules]
 *        default regression rules for the live gate (defaults to GPU_DEFAULT_RULES)
 */
export function createGpuProfilerView(profiler, options = {}) {
    if (!profiler || typeof profiler.beginFrame !== 'function' || typeof profiler.summary !== 'function') {
        throw new TypeError('createGpuProfilerView: a lite-gpu-profiler GpuProfiler instance is required');
    }

    const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL;
    const leading = options.leading !== false;
    const trailing = options.trailing !== false;
    const viewLabel = options.label ?? null;
    const viewEngine = options.engine ?? null;
    const viewBudgetMs = options.budgetMs ?? null;

    let baseline = null;                                 // armed GPU summary, or null
    let rules = options.rules || GPU_DEFAULT_RULES;
    let gates = null;                                    // pre-parsed gates (zero-alloc evaluation)

    // GPU-time signals -- created once; recompute only .set()s them
    const gpuAvg = signal(0);
    const gpuP99 = signal(0);
    const gpuMax = signal(0);
    const gpuSamples = signal(0);
    const framesDrawn = signal(0);
    const framesSkipped = signal(0);
    const regressed = signal(false);   // live: is the window past baseline/ceiling?

    // one bundle of signals per registered counter tag (the analog of phases)
    const tags = profiler.counterTags ? profiler.counterTags.slice() : [];
    const counters = Object.create(null);
    const counterList = [];
    for (let i = 0; i < tags.length; i++) {
        const tag = tags[i];
        const bundle = { sum: signal(0), max: signal(0), avg: signal(0), last: signal(0) };
        counters[tag] = bundle;
        counterList.push({ tag, bundle });
    }

    // recompute: one summary() (throttled), a bounded number of sets, one batched flush
    function recompute() {
        const s = profiler.summary();
        if (s.frameCount === 0) return;
        batch(() => {
            gpuAvg.set(s.gpu.avg);
            gpuP99.set(s.gpu.p99);
            gpuMax.set(s.gpu.max);
            gpuSamples.set(s.gpu.samples);
            framesDrawn.set(s.framesDrawn);
            framesSkipped.set(s.framesSkipped);
            for (let i = 0; i < counterList.length; i++) {
                const tag = counterList[i].tag;
                const b = counterList[i].bundle;
                const c = s.counters[tag];
                if (c) {
                    b.sum.set(c.sum);
                    b.max.set(c.max);
                    b.avg.set(c.avg);
                    b.last.set(c.last);
                } else {
                    b.sum.set(0); b.max.set(0); b.avg.set(0); b.last.set(0);
                }
            }
            regressed.set(gates ? evaluateBaseline(s) : false);
        });
    }

    // the pulse: one integer set per frame; the throttle gates the recompute
    const tick = signal(0);
    // raf mode drives the recompute off requestAnimationFrame; otherwise a timer.
    // throttleRAF needs rAF/caf, so pass them explicitly when present and fall back
    // to a timer when they are not (node, workers) instead of throwing at construction.
    let gated;
    if (options.raf && typeof requestAnimationFrame !== 'undefined') {
        gated = throttleRAF(() => tick(), {
            raf: requestAnimationFrame, caf: cancelAnimationFrame, leading, trailing
        });
    } else {
        gated = throttle(() => tick(), intervalMs, { leading, trailing });
    }
    const pump = gated.subscribe(recompute);   // fires on each throttled emit

    let disposed = false;
    let rafId = 0;
    const watchers = [];

    function pulse() {
        if (disposed) return;
        tick.set(tick.peek() + 1);
    }

    function flush() {
        if (disposed) return;
        gated.flush();
    }

    function detach() {
        if (rafId && typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(rafId);
        rafId = 0;
    }

    function attach() {
        if (disposed || typeof requestAnimationFrame === 'undefined') return detach;
        const loop = () => {
            pulse();
            rafId = requestAnimationFrame(loop);
        };
        rafId = requestAnimationFrame(loop);
        return detach;
    }

    function mergeMeta(meta) {
        const m = {};
        if (viewLabel != null) m.label = viewLabel;
        if (viewEngine != null) m.engine = viewEngine;
        if (viewBudgetMs != null) m.budgetMs = viewBudgetMs;
        if (meta) {
            if (meta.label != null) m.label = meta.label;
            if (meta.engine != null) m.engine = meta.engine;
            if (meta.budgetMs != null) m.budgetMs = meta.budgetMs;
            if (meta.timestamp != null) m.timestamp = meta.timestamp;
        }
        return m;
    }

    /** Snapshot the current window as a GPU summary. */
    function summary(meta) {
        return profiler.summary(mergeMeta(meta));
    }

    // ---- armed baseline gate (mirrors checkGpuRegression's rule kinds) ----

    // Resolve a metric path to its scalar in a summary. k0=0 -> gpu.<m>, k0=1 -> counter.<tag>.<m>.
    function readPath(s, k0, tag, m) {
        if (k0 === 0) { const g = s.gpu; return g ? g[m] : undefined; }
        const c = s.counters ? s.counters[tag] : undefined;
        return c ? c[m] : undefined;
    }

    function armGates() {
        const g = [];
        for (const path in rules) {
            const rule = rules[path];
            const parts = path.split('.');
            let k0, tag, m;
            if (parts[0] === 'gpu') { k0 = 0; m = parts[1]; }
            else if (parts[0] === 'counter') { k0 = 1; tag = parts[1]; m = parts[2]; }
            else continue;
            if (rule.exact) {
                if (!baseline) continue;                     // an exact gate needs a baseline value
                const bval = readPath(baseline, k0, tag, m);
                if (typeof bval !== 'number' || !isFinite(bval)) continue;
                g.push({ kind: 0, k0, tag, m, bval });
            } else if (rule.max !== undefined) {
                g.push({ kind: 1, k0, tag, m, max: rule.max }); // absolute ceiling: no baseline needed
            } else if (rule.tolerance !== undefined) {
                if (!baseline) continue;
                const bval = readPath(baseline, k0, tag, m);
                if (typeof bval !== 'number' || !isFinite(bval)) continue;
                g.push({ kind: 2, k0, tag, m, tol: rule.tolerance, bval });
            }
        }
        gates = g.length ? g : null;
    }

    // zero-allocation on the recompute path: pre-parsed gates, scalar reads only
    function evaluateBaseline(s) {
        for (let i = 0; i < gates.length; i++) {
            const g = gates[i];
            const live = readPath(s, g.k0, g.tag, g.m);
            if (g.kind === 0) {                              // exact (deterministic counters)
                // A metric the baseline tracked that the candidate no longer reports has
                // VANISHED -- a regression, not a silent pass (mirrors checkGpuRegression).
                if (typeof live !== 'number' || !isFinite(live)) return true;
                if (live !== g.bval) return true;
            } else if (g.kind === 1) {                       // absolute ceiling
                if (typeof live === 'number' && live > g.max) return true;
            } else {                                         // tolerance (noisy GPU time)
                if (typeof live !== 'number' || !isFinite(live)) continue;
                let worse;
                if (g.bval === 0) worse = live <= 0 ? -1 : Infinity;
                else worse = (live - g.bval) / g.bval;       // GPU time / counters are lower-is-better
                if (worse > g.tol) return true;
            }
        }
        return false;
    }

    /** Arm (or clear, with null) a baseline GPU summary for the live gate. */
    function setBaseline(s) {
        baseline = s || null;
        armGates();
        return baseline;
    }

    /** The armed baseline, or null. */
    function getBaseline() {
        return baseline;
    }

    /** Replace the rule map used by the live gate and checkAgainstBaseline(). */
    function setRules(r) {
        rules = r || GPU_DEFAULT_RULES;
        armGates();
        return rules;
    }

    /** Snapshot the current window and arm it as the baseline. Returns the summary. */
    function captureBaseline(meta) {
        const s = summary(meta);
        setBaseline(s);
        return s;
    }

    /** On-demand structured regression report vs the armed baseline (null if none). */
    function checkAgainstBaseline(r) {
        if (!baseline) return null;
        return checkGpuRegression(baseline, summary(), r || rules);
    }

    /** Fire once each time live telemetry crosses from within-budget to regressed. */
    function onRegression(handler) {
        const off = watchChanged(
            () => regressed(),
            (v) => v === true,
            () => handler(checkAgainstBaseline())
        );
        watchers.push(off);
        return off;
    }

    armGates();   // max-ceiling rules arm immediately; exact/tolerance arm once a baseline is set

    function destroy() {
        if (disposed) return;
        disposed = true;
        detach();
        baseline = null;
        gates = null;
        for (let i = 0; i < watchers.length; i++) watchers[i]();
        watchers.length = 0;
        pump();
        gated.dispose();
        disposeNode(tick);
        disposeNode(gpuAvg);
        disposeNode(gpuP99);
        disposeNode(gpuMax);
        disposeNode(gpuSamples);
        disposeNode(framesDrawn);
        disposeNode(framesSkipped);
        disposeNode(regressed);
        for (let i = 0; i < counterList.length; i++) {
            const b = counterList[i].bundle;
            disposeNode(b.sum);
            disposeNode(b.max);
            disposeNode(b.avg);
            disposeNode(b.last);
        }
    }

    return {
        gpuAvg, gpuP99, gpuMax, gpuSamples, framesDrawn, framesSkipped, regressed,
        counters,
        counter(tag) { return counters[tag] || null; },
        summary, setBaseline, getBaseline, setRules, captureBaseline, checkAgainstBaseline,
        pulse, flush, attach, detach,
        onRegression,
        dispose: destroy
    };
}

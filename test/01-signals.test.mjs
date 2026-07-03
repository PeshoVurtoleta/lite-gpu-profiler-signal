import test from 'node:test';
import assert from 'node:assert/strict';
import { GpuProfiler } from '@zakkster/lite-gpu-profiler';
import { createGpuProfilerView } from '../index.js';

function feed(g, view, n, floats, gpuMs, instances = 512) {
    for (let f = 0; f < n; f++) {
        g.beginFrame();
        g.recordDraw(instances);
        g.recordUpload(floats);
        if (gpuMs != null) g.recordGpuTime(gpuMs);
        g.endFrame();
        view.pulse();
    }
    view.flush();
}

test('signals mirror the summary after a pulse+flush', () => {
    const g = new GpuProfiler(64);
    const view = createGpuProfilerView(g);
    feed(g, view, 12, 4096, 2.1);
    assert.equal(view.counters.floatsUploaded.max.peek(), 4096);
    assert.equal(view.counters.floatsUploaded.sum.peek(), 4096 * 12);
    assert.equal(view.counters.drawCalls.sum.peek(), 12);
    assert.equal(view.counters.instances.last.peek(), 512);
    assert.ok(Math.abs(view.gpuP99.peek() - 2.1) < 0.01);
    assert.equal(view.framesDrawn.peek(), 12);
    assert.equal(view.framesSkipped.peek(), 0);
    view.dispose();
});

test('a skipped-draw frame is counted (framesSkipped)', () => {
    const g = new GpuProfiler(64);
    const view = createGpuProfilerView(g);
    for (let f = 0; f < 10; f++) {
        g.beginFrame();
        if (f % 2 === 0) g.recordDraw(100);
        g.endFrame();
        view.pulse();
    }
    view.flush();
    assert.equal(view.framesDrawn.peek(), 5);
    assert.equal(view.framesSkipped.peek(), 5);
    view.dispose();
});

test('anti-trap: per-frame cost is one tick set; recompute (summary) is throttled', () => {
    const g = new GpuProfiler(64);
    const view = createGpuProfilerView(g, { intervalMs: 1000 });
    let summaries = 0;
    const real = g.summary.bind(g);
    g.summary = (meta) => { summaries++; return real(meta); };
    for (let f = 0; f < 200; f++) { g.beginFrame(); g.recordDraw(1); g.recordUpload(8); g.endFrame(); view.pulse(); }
    view.flush();
    assert.ok(summaries <= 3, `recompute ran ${summaries}x for 200 frames (throttle coalesced; want <= 3)`);
    assert.ok(summaries >= 1, 'recompute ran at least once');
    view.dispose();
});

test('dispose is idempotent and pulse after dispose is a no-op', () => {
    const g = new GpuProfiler(64);
    const view = createGpuProfilerView(g);
    feed(g, view, 5, 8, 1.0);
    view.dispose();
    view.dispose();
    assert.doesNotThrow(() => { view.pulse(); view.flush(); });
});

test('summary() stamps the view label/engine, per-call meta overrides', () => {
    const g = new GpuProfiler(64);
    const view = createGpuProfilerView(g, { label: 'nudge', engine: 'lite-gl@1.0.0' });
    feed(g, view, 4, 8, 1.0);
    const s = view.summary();
    assert.equal(s.label, 'nudge');
    assert.equal(s.engine, 'lite-gl@1.0.0');
    const s2 = view.summary({ label: 'override' });
    assert.equal(s2.label, 'override');
    assert.equal(s2.engine, 'lite-gl@1.0.0');
    view.dispose();
});

test('summary() stamps view meta (label/engine/budgetMs) with per-call override', () => {
    const p = new GpuProfiler(64, { counters: ['drawCalls'] });
    const v = createGpuProfilerView(p, { intervalMs: 0, trailing: false, label: 'L', engine: 'E', budgetMs: 16.7 });
    p.beginFrame(); p.recordDraw(1); p.endFrame(); v.pulse();
    const s = v.summary();
    assert.equal(s.label, 'L');
    assert.equal(s.engine, 'E');
    assert.equal(s.budgetMs, 16.7);
    const o = v.summary({ budgetMs: 8.3, label: 'X' });
    assert.equal(o.budgetMs, 8.3);
    assert.equal(o.label, 'X');
    assert.equal(o.engine, 'E');
    v.dispose();
});

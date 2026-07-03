import test from 'node:test';
import assert from 'node:assert/strict';
import { GpuProfiler } from '@zakkster/lite-gpu-profiler';
import { createGpuProfilerView } from '../index.js';

function feed(g, view, n, floats, gpuMs) {
    for (let f = 0; f < n; f++) {
        g.beginFrame(); g.recordDraw(512); g.recordUpload(floats);
        if (gpuMs != null) g.recordGpuTime(gpuMs);
        g.endFrame(); view.pulse();
    }
    view.flush();
}

test('onRegression fires once on the crossing into regressed, with the report', () => {
    const g = new GpuProfiler(64);
    const view = createGpuProfilerView(g);
    let fired = 0, lastReport = null;
    view.onRegression((rep) => { fired++; lastReport = rep; });

    feed(g, view, 12, 4096, 2.0);
    view.captureBaseline();
    g.reset(); feed(g, view, 12, 4096, 2.0);
    assert.equal(fired, 0, 'no fire while clean');
    g.reset(); feed(g, view, 12, 8192, 2.0);
    assert.equal(fired, 1, 'fired once on the crossing');
    assert.equal(lastReport.ok, false);
    assert.equal(lastReport.regressions[0].metric, 'counter.floatsUploaded.max');
    view.dispose();
});

test('onRegression: the returned off() detaches the handler', () => {
    const g = new GpuProfiler(64);
    const view = createGpuProfilerView(g);
    let fired = 0;
    const off = view.onRegression(() => { fired++; });
    feed(g, view, 12, 4096, 2.0);
    view.captureBaseline();
    off();
    g.reset(); feed(g, view, 12, 8192, 2.0);
    assert.equal(view.regressed.peek(), true, 'still regressed');
    assert.equal(fired, 0, 'detached handler never fired');
    view.dispose();
});

test('counter(tag) returns the live signal bundle; unknown tag returns null', () => {
    const g = new GpuProfiler(64);
    const view = createGpuProfilerView(g);
    feed(g, view, 6, 4096, 2.0);
    const b = view.counter('floatsUploaded');
    assert.ok(b && typeof b.max.peek === 'function');
    assert.equal(b.max.peek(), 4096);
    assert.equal(view.counter('nope'), null);
    view.dispose();
});

test('attach/detach are safe without requestAnimationFrame (node) and idempotent', () => {
    const g = new GpuProfiler(64);
    const view = createGpuProfilerView(g, { raf: true });   // degrades to a timer in node
    assert.doesNotThrow(() => { const off = view.attach(); off(); view.detach(); view.detach(); });
    // the view still functions via manual pulses under the timer fallback
    feed(g, view, 5, 8, 1.0);
    assert.equal(view.framesDrawn.peek(), 5);
    view.dispose();
});

test('a non-GpuProfiler argument is rejected', () => {
    assert.throws(() => createGpuProfilerView({}), /GpuProfiler instance is required/);
    assert.throws(() => createGpuProfilerView(null), /GpuProfiler instance is required/);
});

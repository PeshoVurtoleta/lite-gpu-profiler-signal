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

test('no baseline: regressed stays false even under wild workload swings', () => {
    const g = new GpuProfiler(64);
    const view = createGpuProfilerView(g);
    feed(g, view, 12, 4096 * 1000, 50);
    assert.equal(view.regressed.peek(), false);
    view.dispose();
});

test('exact counter gate: equal workload passes; any drift (up OR down) trips', () => {
    const g = new GpuProfiler(64);
    const view = createGpuProfilerView(g);
    feed(g, view, 12, 4096, 2.0);
    view.captureBaseline();

    g.reset(); feed(g, view, 12, 4096, 2.0);
    assert.equal(view.regressed.peek(), false, 'equal workload is not a regression');

    g.reset(); feed(g, view, 12, 8192, 2.0);
    assert.equal(view.regressed.peek(), true, 'an increase trips the exact gate');

    g.reset(); feed(g, view, 12, 2048, 2.0);
    assert.equal(view.regressed.peek(), true, 'a decrease is drift from an exact baseline -> recapture');
    view.dispose();
});

test('tolerance gate (gpu.p99): within 15% passes, beyond trips -- counters held constant', () => {
    const g = new GpuProfiler(64);
    const view = createGpuProfilerView(g);
    feed(g, view, 30, 4096, 2.0);
    view.captureBaseline();

    g.reset(); feed(g, view, 30, 4096, 2.2);
    assert.equal(view.regressed.peek(), false, 'within tolerance');

    g.reset(); feed(g, view, 30, 4096, 3.0);
    assert.equal(view.regressed.peek(), true, 'beyond tolerance trips');
    const rep = view.checkAgainstBaseline();
    assert.equal(rep.ok, false);
    assert.equal(rep.regressions[0].metric, 'gpu.p99');
    view.dispose();
});

test('max ceiling rule arms WITHOUT a baseline and trips when exceeded', () => {
    const g = new GpuProfiler(64);
    const view = createGpuProfilerView(g, { rules: { 'gpu.max': { max: 5 } } });
    feed(g, view, 10, 8, 3.0);
    assert.equal(view.regressed.peek(), false);
    g.reset(); feed(g, view, 10, 8, 9.0);
    assert.equal(view.regressed.peek(), true);
    view.dispose();
});

test('setRules re-arms the live gate', () => {
    const g = new GpuProfiler(64);
    const view = createGpuProfilerView(g, { rules: {} });
    feed(g, view, 10, 4096, 2.0);
    view.captureBaseline();
    g.reset(); feed(g, view, 10, 9999, 2.0);
    assert.equal(view.regressed.peek(), false, 'empty rule set never trips');
    view.setRules({ 'counter.floatsUploaded.max': { exact: true } });
    g.reset(); feed(g, view, 10, 9999, 2.0);
    assert.equal(view.regressed.peek(), true, 'after setRules the exact gate is live');
    view.dispose();
});

test('checkAgainstBaseline returns null with no baseline, a report once armed', () => {
    const g = new GpuProfiler(64);
    const view = createGpuProfilerView(g);
    feed(g, view, 8, 4096, 2.0);
    assert.equal(view.checkAgainstBaseline(), null);
    view.captureBaseline();
    g.reset(); feed(g, view, 8, 4096, 2.0);
    assert.equal(view.checkAgainstBaseline().ok, true);
    view.dispose();
});

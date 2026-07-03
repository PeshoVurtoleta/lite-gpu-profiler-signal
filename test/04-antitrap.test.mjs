import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { stats } from '@zakkster/lite-signal';
import { GpuProfiler } from '@zakkster/lite-gpu-profiler';
import { createGpuProfilerView } from '../index.js';

function frameOnce(p, view, floats) {
    p.beginFrame();
    p.recordUpload(floats);
    p.recordDraw(3);
    p.recordDraw(5);
    p.recordGpuTime(1.25);
    p.endFrame();
    view.pulse();
}

describe('anti-trap: steady-state pulsing allocates no graph nodes', () => {
    it('recomputes every pulse without growing the signal pool', () => {
        const p = new GpuProfiler(256, { counters: ['drawCalls', 'instances', 'floatsUploaded'] });
        // intervalMs 0 + trailing false => a leading emit on every pulse => a full recompute each frame
        const v = createGpuProfilerView(p, { intervalMs: 0, trailing: false });

        for (let i = 0; i < 50; i++) frameOnce(p, v, 4096);   // warm up

        const s0 = stats();
        const FRAMES = 5000;
        for (let i = 0; i < FRAMES; i++) frameOnce(p, v, 4096);
        const s1 = stats();

        assert.equal(v.counters.floatsUploaded.last(), 4096, 'recompute actually ran');
        assert.equal(v.gpuSamples() > 0, true, 'gpu samples flowed');

        assert.equal(s1.signals - s0.signals, 0, 'no signals created across 5000 recomputes');
        assert.equal(s1.computeds - s0.computeds, 0, 'no computeds created');
        assert.equal(s1.effects - s0.effects, 0, 'effect count flat');
        assert.equal(s1.activeNodes - s0.activeNodes, 0, 'live node count flat');
        assert.equal(s1.nodePoolCapacity - s0.nodePoolCapacity, 0, 'node pool never grew');

        v.dispose();
    });

    it('stays flat with a baseline armed and the exact/tolerance gates evaluating every pulse', () => {
        const p = new GpuProfiler(256, { counters: ['drawCalls', 'instances', 'floatsUploaded'] });
        const v = createGpuProfilerView(p, { intervalMs: 0, trailing: false });

        for (let i = 0; i < 300; i++) frameOnce(p, v, 4096);  // fill the window with the nudge profile
        v.captureBaseline({ label: 'antitrap-base' });
        assert.equal(v.regressed(), false, 'freshly armed baseline passes');

        const s0 = stats();
        // 2000 gated frames within tolerance, then 2000 that trip the exact
        // counter gate -- regressed flips true and stays; still zero growth.
        for (let i = 0; i < 2000; i++) frameOnce(p, v, 4096);
        assert.equal(v.regressed(), false, 'identical profile stays within the exact gate');
        for (let i = 0; i < 2000; i++) frameOnce(p, v, 32768);
        assert.equal(v.regressed(), true, 'exact counter gate trips on drift');
        const s1 = stats();

        assert.equal(s1.signals - s0.signals, 0, 'no signals created across 4000 gated recomputes');
        assert.equal(s1.computeds - s0.computeds, 0, 'no computeds created');
        assert.equal(s1.activeNodes - s0.activeNodes, 0, 'live node count flat');
        assert.equal(s1.nodePoolCapacity - s0.nodePoolCapacity, 0, 'node pool never grew');

        v.dispose();
    });
});

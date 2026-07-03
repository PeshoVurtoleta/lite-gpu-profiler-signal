# Changelog

All notable changes to `@zakkster/lite-gpu-profiler-signal` are documented here.
This project adheres to [Semantic Versioning](https://semver.org/).

## [1.0.0] - 2026-07-02

Initial release. A reactive boundary for `@zakkster/lite-gpu-profiler`, mirroring the
`@zakkster/lite-profiler-signal` architecture.

### Added

- `createGpuProfilerView(profiler, options?)` -> `GpuProfilerView`.
- Output signals: `gpuAvg`, `gpuP99`, `gpuMax`, `gpuSamples`, `framesDrawn`,
  `framesSkipped`, and `regressed`, plus a `counters` record of
  `{ sum, max, avg, last }` signal bundles keyed by counter tag.
- Anti-trap design: the per-frame path is a single integer signal set (`pulse()`); a
  `lite-throttle` window coalesces the `summary()` recompute to ~10Hz, so the reactive
  graph never runs inside the frame it measures and no graph nodes are created per
  frame.
- Live rule gate over `GPU_DEFAULT_RULES`: `exact` counter rules and `max` ceilings
  arm immediately; `tolerance` rules arm once a baseline is captured. `regressed`
  reflects the armed gate; `onRegression()` fires once per crossing into regressed.
- `captureBaseline()`, `setBaseline()`, `getBaseline()`, `setRules()`,
  `checkAgainstBaseline()`, `summary()`, `pulse()`, `flush()`, `attach()`, `detach()`,
  `counter(tag)`, and an idempotent `dispose()`.
- `raf` mode drives the recompute off `requestAnimationFrame`, degrading to an
  `intervalMs` timer when rAF is unavailable (node, workers) rather than throwing at
  construction.
- Full `index.d.ts` (typechecks under `nodenext` + `strict`). 16 tests under
  `node --test`.

### Notes

- Counters are gated EXACTLY, not by tolerance: GPU command counts are deterministic
  for a fixed scene, so any drift from the baseline is meaningful. There is
  deliberately no rolling-baseline counter-spike watcher -- a rolling baseline suits
  noisy signals (phase p99), not exact counts.

# Timetable quality regression

Build TypeScript with `npx tsc`, then run

```
node scripts/benchmark-quality.js input.fet output_activities.xml conflicts.txt run.json
```

Use `-` for an unavailable conflict report. Supply a JSON metadata file containing
`fetVersion`, `seed` and `timeLimitSeconds`. Keep the original solver artifacts
alongside the report. Input SHA-256 identifies the exact dataset. Existing
`examples/official-fet` datasets include Anna, Batna and German secondary.
Use isolated projects and record the engine version and seed for each run.

The evaluator checks placement validity, duration and resource overlaps, including
nested student sets and reported real rooms. It reports daily gaps and occupied
hours by resource. Missing conflict reports and unresolved virtual room
assignments require manual review. Independent random seeds may produce different
quality scores. Compare correctness separately from stochastic quality.

Frontend integration should display completeness, report availability and weighted
conflicts separately. Partial or unverified candidates must remain ineligible
for promotion.

To generate a new run with a locally installed FET executable, supply a seed JSON
with s10, s11, s12, s20, s21 and s22, and a new output directory.

```
node scripts/run-benchmark.js /path/to/fet-cl input.fet run-001 60 seed.json
```

The runner retains raw output, logs, the engine version, seed, time limit and
input hash. Evaluate the generated activities and conflict files with the
quality evaluator. A nonzero solver exit can still leave partial artifacts for
inspection. The engine and its runtime libraries must already be available.

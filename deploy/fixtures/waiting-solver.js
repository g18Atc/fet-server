#!/usr/bin/env node
// Integration-only stand-in makes cross-container cancellation deterministic.
setInterval(() => process.stdout.write('smoke-solver is running\n'), 250);

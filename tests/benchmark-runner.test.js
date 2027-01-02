const test = require('node:test');
const assert = require('node:assert/strict');
const { buildArgs } = require('../scripts/run-benchmark');
test('benchmark passes all deterministic seed values and the time budget', () => {
  const args = buildArgs('input.fet','out',60,{s10:1,s11:2,s12:3,s20:4,s21:5,s22:6});
  assert.ok(args.includes('--timelimitseconds=60'));
  assert.ok(args.includes('--randomseeds22=6'));
  assert.equal(args.length,10);
});

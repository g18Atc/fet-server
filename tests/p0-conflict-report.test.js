const test = require('node:test');
const assert = require('node:assert/strict');
const { parseSoftConflictsTxt } = require('../dist/xml/fetParser');
test('complete totals and missing reports remain distinct', () => {
  for (const weight of [30.76, 0.95]) {
    const r = parseSoftConflictsTxt('Number of broken constraints=1\nTotal conflicts=' + weight, true);
    assert.equal(r.totalWeight, weight);
    assert.equal(r.brokenConstraintCount, 1);
    assert.equal(r.violations.length, 0);
  }
  assert.equal(parseSoftConflictsTxt('Report heading').totalWeight, null);
});
test('partial compulsory penalties are retained without claiming a soft score', () => {
  const raw = 'Number of broken constraints=551\nTime compulsory activity 27 not allocated increases the total conflicts by 20000\nTotal conflicts=3,600,422.65';
  const r = parseSoftConflictsTxt(raw);
  assert.equal(r.totalConflicts, 3600422.65);
  assert.equal(r.brokenConstraintCount, 551);
  assert.equal(r.totalWeight, null);
  assert.equal(r.violations[0].severity, 'hard');
  assert.deepEqual(r.violations[0].activityIds, [27]);
  assert.equal(r.raw, raw);
});

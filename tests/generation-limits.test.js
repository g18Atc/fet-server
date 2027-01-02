const test = require('node:test');
const assert = require('node:assert/strict');
const { candidateValidation, GENERATION_LIMITS } = require('../dist/services/generationLimits');
test('only reported conflicts can establish candidate validity', () => {
  assert.equal(GENERATION_LIMITS.maxVariants, 10);
  assert.equal(candidateValidation({schedule:[]}).hardConflictCount, undefined);
  assert.equal(candidateValidation({totalActivities:1, schedule:[{activityId:1,day:'M',hour:'8'}],
    softConflicts:{raw:'report',violations:[{severity:'hard'}]}}).hardConflictCount, 1);
});

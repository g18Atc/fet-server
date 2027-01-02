const test = require('node:test');
const assert = require('node:assert/strict');
const { promotionProblem } = require('../dist/worker/promotionValidation');
const valid = { totalActivities: 1, schedule: [{activityId: 1, day: 'Mon', hour: '8'}],
  softConflicts: {raw: 'Total soft conflicts: 0', violations: []} };
test('promotion requires complete placements and classified conflicts', () => {
  assert.equal(promotionProblem(valid), null);
  assert.match(promotionProblem({...valid, totalActivities: 589}), /incomplete/);
  assert.match(promotionProblem({...valid, schedule: [{activityId: 1, day: '', hour: ''}]}), /invalid/);
  assert.match(promotionProblem({...valid, softConflicts: {raw: 'hard', violations: [{severity: 'hard'}]}}), /conflicts/);
  assert.match(promotionProblem({...valid, softConflicts: {}}), /unavailable/);
});

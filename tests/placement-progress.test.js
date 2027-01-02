const test = require('node:test');
const assert = require('node:assert/strict');
const { createSolverProgressTracker } = require('../dist/worker/solverProgress');
test('German placement cursors survive fragmentation and backtracking', () => {
  const tracker = createSolverProgressTracker({ jobId: 'german', totalActivities: 589 });
  tracker.pushChunk('added_ac');
  tracker.pushChunk('t==409\nadded_act==409\nadded_act==405\n');
  let state = tracker.getState();
  assert.equal(state.placedActivities, 405);
  assert.equal(state.highestStage, 409);
  tracker.pushChunk('added_act==999');
  tracker.flush();
  state = tracker.getState();
  assert.equal(state.placedActivities, 589);
  assert.equal(state.highestStage, 589);
});

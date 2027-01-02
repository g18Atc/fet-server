const test = require('node:test');
const assert = require('node:assert/strict');
const { validatePlacements } = require('../dist/worker/validatePlacements');
const { parseHighestStageSnapshot } = require('../dist/worker/highestStageParser');
function input(n) {
  return { days: [{name:'Monday'}], hours: [{name:'P1'}], activities: Array.from({length:n}, (_,i) =>
    ({id:i+1, active:true, subject:'S', teachers:[], students:[], activityTags:[], duration:1})), rooms:[] };
}
const slots = n => Array.from({length:n}, (_,i) => ({activityId:i+1, day:'Monday', hour:'P1', room:null}));
test('German-sized partial output retains 180 unplaced and cannot complete', () => {
  const source = input(589);
  const partial = [...slots(409), ...slots(589).slice(409).map(s => ({...s, day:'', hour:''}))];
  const result = validatePlacements(partial, source);
  assert.equal(result.complete, false);
  assert.equal(result.valid.length, 409);
  assert.equal(result.unplaced.length, 180);
});
test('Anna and Batna sizes complete only with valid unique placements', () => {
  for (const n of [164,298]) assert.equal(validatePlacements(slots(n), input(n)).complete, true);
  const result = validatePlacements([...slots(2), slots(1)[0], {activityId:3,day:'Tuesday',hour:'P1'}], input(3));
  assert.deepEqual(result.unplaced, [3]);
  assert.equal(result.complete, false);
});

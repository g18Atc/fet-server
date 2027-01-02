const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluate } = require('../scripts/benchmark-quality');
test('detect nested student and duration overlaps and partial placements', () => {
  const input = {days:[{name:'Mon'}], hours:[{name:'8'},{name:'9'}], rooms:[],
    years:[{name:'Y',groups:[{name:'G',subgroups:[{name:'S'}]}]}],
    activities:[{id:1,teachers:['T'],students:['Y'],duration:2},
      {id:2,teachers:['U'],students:['S'],duration:1},{id:3,teachers:[],students:[],duration:1}]};
  const report = evaluate(input, [{activityId:1,day:'Mon',hour:'8',room:null},
    {activityId:2,day:'Mon',hour:'9',room:null}]);
  assert.equal(report.complete, false);
  assert.deepEqual(report.unplaced, [3]);
  assert.ok(report.overlaps.some(o => o.resource === 'student:S'));
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { recoverAvailableSnapshots } = require('../dist/worker/recoverySnapshots');
test('recover current and highest artifacts independently', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fet-recovery-'));
  try {
    const xml = ids => '<Activities_Timetable>' + ids.map(id =>
      '<Activity><Id>' + id + '</Id><Day>Mon</Day><Hour>8</Hour></Activity>').join('') + '</Activities_Timetable>';
    await fs.writeFile(path.join(dir, 'x_activities.xml'), xml([1]));
    await fs.writeFile(path.join(dir, 'x_highest_stage.xml'), xml([1, 2]));
    const input = { days: [{name:'Mon'}], hours: [{name:'8'}], rooms: [],
      activities: [1, 2, 3].map(id => ({id, subject:'Math', teachers:[], students:[], duration:1})) };
    const snapshots = await recoverAvailableSnapshots(dir, input);
    assert.equal(snapshots.current.placedActivities, 1);
    assert.equal(snapshots.highest.placedActivities, 2);
    assert.deepEqual(snapshots.highest.unplacedActivityIds, [3]);
  } finally { await fs.rm(dir, {recursive:true, force:true}); }
});

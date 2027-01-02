const test = require('node:test');
const assert = require('node:assert/strict');
const { parseFetInputXml } = require('../dist/xml/fetImporter');
const { findFetReferenceErrors, assertFetReferences } = require('../dist/xml/fetReferences');
const { buildProjectFetXml } = require('../dist/services/projectService');
function fixture(teacher) {
  return `<?xml version="1.0"?><fet version="5.41.0">
  <Days_List><Day><Name>Monday</Name></Day></Days_List>
  <Hours_List><Hour><Name>P1</Name></Hour></Hours_List>
  <Subjects_List><Subject><Name>Math</Name></Subject></Subjects_List>
  <Teachers_List><Teacher><Name>${teacher}</Name></Teacher></Teachers_List>
  <Students_List><Year><Name>Y</Name><Group><Name>G</Name><Subgroup><Name>S</Name></Subgroup></Group></Year></Students_List>
  <Rooms_List><Room><Name>R</Name><Capacity>30</Capacity></Room>
  <Room><Name>V</Name><Capacity>30</Capacity><Virtual>true</Virtual><Set_of_Real_Rooms><Number_of_Real_Rooms>1</Number_of_Real_Rooms><Real_Room>R</Real_Room></Set_of_Real_Rooms></Room></Rooms_List>
  <Activities_List>${[27,28,29,75,76,77,112,132].map(id => `<Activity><Teacher>CJ</Teacher><Subject>Math</Subject><Students>S</Students><Duration>1</Duration><Total_Duration>1</Total_Duration><Id>${id}</Id><Activity_Group_Id>0</Activity_Group_Id><Active>true</Active></Activity>`).join('')}</Activities_List>
  <Time_Constraints_List><ConstraintBasicCompulsoryTime><Weight_Percentage>100</Weight_Percentage><Active>true</Active></ConstraintBasicCompulsoryTime>
  <ConstraintActivityPreferredStartingTime><Weight_Percentage>95</Weight_Percentage><Activity_Id>27</Activity_Id><Preferred_Day>Monday</Preferred_Day><Preferred_Hour>P1</Preferred_Hour><Active>true</Active></ConstraintActivityPreferredStartingTime></Time_Constraints_List>
  </fet>`;
}
test('legacy missing CJ reports all eight references', () => {
  const doc = parseFetInputXml(fixture('Other'));
  assert.equal(findFetReferenceErrors(doc).length, 8);
  assert.throws(() => assertFetReferences(doc), /Activity 132: unknown teacher "CJ"/);
});
test('project XML export retains hierarchy, activity IDs, constraints and virtual rooms', () => {
  const d = parseFetInputXml(fixture('CJ'));
  const snap = {project:{name:'Test',mode:'Official',fetVersion:d.version,comments:''},
    days:d.days,hours:d.hours,buildings:d.buildings,rooms:d.rooms.map(r => ({...r,buildingName:r.building})),
    subjects:d.subjects,activityTags:d.activityTags,teachers:d.teachers,studentTree:d.years,
    activities:d.activities.map(a => ({...a,fetActivityId:a.id})),
    constraints:[...d.rawConstraints.time,...d.rawConstraints.space]};
  const out = parseFetInputXml(buildProjectFetXml(snap));
  assertFetReferences(out);
  assert.deepEqual(out.activities.map(a=>a.id),d.activities.map(a=>a.id));
  assert.deepEqual(out.years[0].groups[0].subgroups.map(s=>s.name), ['S']);
  assert.deepEqual(out.rooms.find(r=>r.name==='V').setsOfRealRooms, [['R']]);
  const c = out.rawConstraints.time.find(c=>c.constraintType==='ConstraintActivityPreferredStartingTime');
  assert.equal(c.weightPercentage,95);
  assert.equal(c.payload.Activity_Id,'27');
});

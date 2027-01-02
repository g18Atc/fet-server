const fs = require('node:fs');
const crypto = require('node:crypto');
const { parseFetInputXml } = require('../dist/xml/fetImporter');
const { parseActivitiesXml, parseSoftConflictsTxt } = require('../dist/xml/fetParser');
const { validatePlacements } = require('../dist/worker/validatePlacements');

function evaluate(input, slots, conflictText = '') {
  const placement = validatePlacements(slots, input);
  const activity = new Map(input.activities.map(a => [a.id, a]));
  const days = new Map(input.days.map((d, i) => [d.name, i]));
  const hours = new Map(input.hours.map((h, i) => [h.name, i]));
  const leaves = new Map();
  for (const year of input.years) {
    const yearLeaves = [];
    for (const group of year.groups) {
      const groupLeaves = group.subgroups.length ? group.subgroups.map(s => s.name) : [group.name];
      leaves.set(group.name, groupLeaves);
      for (const leaf of groupLeaves) leaves.set(leaf, [leaf]);
      yearLeaves.push(...groupLeaves);
    }
    leaves.set(year.name, yearLeaves.length ? yearLeaves : [year.name]);
  }
  const occupied = new Map(), overlaps = [], loads = new Map();
  for (const slot of placement.valid) {
    const a = activity.get(slot.activityId);
    const day = days.get(slot.day), hour = hours.get(slot.hour);
    if (day === undefined || hour === undefined || hour + a.duration > hours.size) {
      overlaps.push({activityId:a.id, reason:'duration outside calendar'}); continue;
    }
    const resources = [
      ...(a.teachers || []).map(t => 'teacher:' + t),
      ...[...new Set((a.students || []).flatMap(s => leaves.get(s) || [s]))].map(s => 'student:' + s),
      ...(slot.realRooms?.length ? slot.realRooms : slot.room ? [slot.room] : []).map(r => 'room:' + r)
    ];
    for (const resource of new Set(resources)) {
      const key = resource + ':' + day;
      const occupiedHours = loads.get(key) || new Set();
      for (let h = hour; h < hour + a.duration; h++) {
        const cell = key + ':' + h;
        if (occupied.has(cell)) overlaps.push({resource, activityIds:[occupied.get(cell), a.id]});
        else occupied.set(cell, a.id);
        occupiedHours.add(h);
      }
      loads.set(key, occupiedHours);
    }
  }
  const gaps = {teacher:0, student:0, room:0};
  const workload = {};
  for (const [key, values] of loads) {
    const kind = key.split(':')[0], sorted = [...values].sort((a,b) => a-b);
    gaps[kind] += sorted.length ? sorted.at(-1) - sorted[0] + 1 - sorted.length : 0;
    workload[key] = sorted.length;
  }
  const conflicts = parseSoftConflictsTxt(conflictText, placement.complete);
  return { total:placement.total, placed:placement.valid.length, complete:placement.complete && !overlaps.length,
    unplaced:placement.unplaced, invalid:placement.invalid, overlaps, gaps, workload, conflicts };
}
if (require.main === module) {
  const [inputFile, activitiesFile, conflictsFile, metadataFile] = process.argv.slice(2);
  if (!inputFile || !activitiesFile || !metadataFile) {
    console.error('Usage: node scripts/benchmark-quality.js input.fet activities.xml conflicts.txt metadata.json');
    process.exit(2);
  }
  const xml = fs.readFileSync(inputFile, 'utf8');
  const metadata = JSON.parse(fs.readFileSync(metadataFile, 'utf8'));
  for (const key of ['fetVersion','seed','timeLimitSeconds']) {
    if (metadata[key] == null) throw new Error('Missing metadata: ' + key);
  }
  const report = evaluate(parseFetInputXml(xml), parseActivitiesXml(fs.readFileSync(activitiesFile, 'utf8')),
    conflictsFile === '-' ? '' : fs.readFileSync(conflictsFile, 'utf8'));
  console.log(JSON.stringify({inputSha256:crypto.createHash('sha256').update(xml).digest('hex'), ...metadata, ...report}, null, 2));
  if (!report.complete) process.exitCode = 1;
}
module.exports = { evaluate };

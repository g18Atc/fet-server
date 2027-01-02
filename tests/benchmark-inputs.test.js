const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseFetInputXml } = require('../dist/xml/fetImporter');
for (const [name, count] of [
  ['anna-university-chennai',164], ['batna-university-mechanical',298],
  ['german-secondary-virtual-rooms',589]
]) test('versioned benchmark input ' + name, () => {
  const xml = fs.readFileSync(path.join(__dirname, '../examples/official-fet', name + '.fet'), 'utf8');
  const input = parseFetInputXml(xml);
  assert.equal(input.stats.activeActivitiesCount, count);
  assert.equal(new Set(input.activities.map(a => a.id)).size, input.activities.length);
});

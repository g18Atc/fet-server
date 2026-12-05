const assert = require('node:assert/strict');
const { test } = require('node:test');
const { renameConstraintReferences } = require('../dist/services/entityReferences');

test('rewrites only exact values for matching constraint keys, including nested room arrays', () => {
  const payload = {
    Preferred_Room: ['Lab', 'Lab Annex'],
    Students: 'Lab',
    Nested: [{ roomName: 'Lab', Note: 'Lab' }],
  };
  assert.deepEqual(renameConstraintReferences(payload, 'rooms', 'Lab', 'Studio'), {
    Preferred_Room: ['Studio', 'Lab Annex'],
    Students: 'Lab',
    Nested: [{ roomName: 'Studio', Note: 'Lab' }],
  });
  assert.equal(payload.Preferred_Room[0], 'Lab');
  assert.equal(renameConstraintReferences(payload, 'teachers', 'Lab', 'Studio'), payload);
});

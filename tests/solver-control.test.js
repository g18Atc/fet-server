const test = require('node:test');
const assert = require('node:assert/strict');
const { decodeStopChoice, controlKey } = require('../dist/worker/solverControl');
test('stop choice defaults safely and control keys are per job', () => {
  assert.equal(decodeStopChoice('stop:current'), 'current');
  assert.equal(decodeStopChoice('1'), 'highest');
  assert.notEqual(controlKey('a'), controlKey('b'));
});

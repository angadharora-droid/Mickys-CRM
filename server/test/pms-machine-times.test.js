/** Machine start and end time (user, 2026-12-25), the hours run worked out from them. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runTime } = require('../src/utils/runTime');
const { pmsBatchReportSchema } = require('../src/validators/pms');

test('hours run come from the start and the end', () => {
  assert.equal(runTime('09:15', '13:05'), '3:50');
  assert.equal(runTime('22:30', '02:00'), '3:30');
  assert.equal(runTime('09:15', ''), '');
  assert.equal(runTime('', ''), '');
  assert.equal(runTime('09:15', '09:15'), '');
});

test('the batch report takes both times and refuses one that is not hh:mm', () => {
  const ok = pmsBatchReportSchema.parse({ kettleKg: 10, machineStart: '09:15', machineEnd: '13:05', cycles: [] });
  assert.equal(ok.machineStart, '09:15');
  assert.equal(ok.machineEnd, '13:05');
  assert.equal(pmsBatchReportSchema.safeParse({ kettleKg: 10, machineStart: 'nine', cycles: [] }).success, false);
});

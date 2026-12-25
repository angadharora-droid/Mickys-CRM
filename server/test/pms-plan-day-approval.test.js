/** The daily plan is approved by management too (user, 2026-12-25): the floor starts only approved days. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startApp, query } = require('./helpers');
const PmsBatch = require('../src/models/PmsBatch');
const PmsPlan = require('../src/models/PmsPlan');
const planner = require('../src/services/pmsPlan.service');

const BOM = '64b000000000000000000002';
const PLAN = '/plans/64b000000000000000000001';
const plan = (over = {}) => ({
  status: 'approved', month: '2027-01', dayDecisions: [], recipes: [{ bom: BOM, bomRoot: 'a', name: 'Makhani', kg: 900, batchSizeKg: 100 }],
  days: [{ date: '2027-01-04', bomRoot: 'a', kg: 600 }, { date: '2027-01-05', bomRoot: 'a', kg: 300 }], ...over,
});
const status = (p, date) => planner.dayStates(p).get(date)?.status;

test('a day waits until it is approved, and again once its products or kilos change', () => {
  const p = plan();
  assert.equal(status(p, '2027-01-04'), 'waiting');
  planner.decideDays(p, ['2027-01-04'], 'approved', { _id: 'm' });
  assert.equal(status(p, '2027-01-04'), 'approved');
  assert.equal(status(p, '2027-01-05'), 'waiting');
  p.days[0].kg = 700;
  assert.equal(status(p, '2027-01-04'), 'waiting');
  p.days[0].kg = 600; // back to what was approved
  assert.equal(status(p, '2027-01-04'), 'approved');
  p.days.push({ date: '2027-01-04', bomRoot: 'b', kg: 50 });
  assert.equal(status(p, '2027-01-04'), 'waiting');
  p.days.reverse(); // the order they are kept in says nothing
  planner.decideDays(p, ['2027-01-04'], 'returned', { _id: 'm' }, 'Less');
  p.days.reverse();
  assert.equal(status(p, '2027-01-04'), 'returned');
  assert.equal(p.dayDecisions.length, 1);
  assert.equal(planner.dayStates({ ...p, status: 'draft' }).size, 0);
});

test('the floor sees only approved days, today and left over', async (t) => {
  let stored = { ...plan(), month: '2026-01', days: [{ date: '2026-01-04', bomRoot: 'a', kg: 600 }, { date: '2026-01-05', bomRoot: 'a', kg: 300 }] }; // days gone by
  t.mock.method(PmsPlan, 'findOne', () => query(structuredClone(stored)));
  t.mock.method(PmsBatch, 'find', () => query([]));
  let board = await planner.dayBoard('2026-01-05');
  assert.deepEqual(board.targets, []);
  assert.deepEqual(board.today, { status: 'waiting', note: '', kg: 300 });
  planner.decideDays(stored, ['2026-01-05'], 'approved', { _id: 'm' });
  board = await planner.dayBoard('2026-01-05');
  assert.equal(board.targets[0].leftKg, 300);
  assert.equal(board.today.status, 'approved');
  planner.decideDays(stored, ['2026-01-04'], 'approved', { _id: 'm' });
  board = await planner.dayBoard('2026-01-05');
  assert.equal(board.targets[0].leftKg, 900);
  assert.equal(board.targets[0].carriedKg, 600);
});

test('only management answers on a day, and only with what it saw', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const days = [{ date: '2027-01-04', sig: 'a:600' }];
  for (const who of ['planning', 'production', 'stores', 'purchase', 'qc', 'accounts']) {
    assert.equal((await app.request(who, 'POST', `${PLAN}/days/approve`, { days })).status, 403, who);
    assert.equal((await app.request(who, 'POST', `${PLAN}/days/2027-01-04/return`, { sig: 'a:600', note: 'x' })).status, 403, who);
  }
  for (const body of [{}, { days: [] }, { days: [{ date: '2027-01-04' }] }, { days: [{ date: '2027-02-31', sig: 'a' }] }]) {
    assert.equal((await app.request('management', 'POST', `${PLAN}/days/approve`, body)).status, 400);
  }
  const save = t.mock.fn(async () => {});
  t.mock.method(PmsPlan, 'findById', async () => ({ ...plan({ month: '2099-01', days: [{ date: '2099-01-05', bomRoot: 'a', kg: 600 }] }), save }));
  const res = await app.request('management', 'POST', `${PLAN}/days/approve`, { days: [{ date: '2099-01-05', sig: 'a:500' }] });
  assert.equal(res.status, 400);
  assert.match(res.json.message, /changed since you opened it/);
  assert.equal(save.mock.callCount(), 0);
});

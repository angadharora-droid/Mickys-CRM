/** Material may be asked for one day before a batch is made; the batch is finished on its own day (user, 2026-12-25). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startApp, query } = require('./helpers');
const PmsBatch = require('../src/models/PmsBatch');
const PmsBom = require('../src/models/PmsBom');
const PmsIndent = require('../src/models/PmsIndent');
const PmsItem = require('../src/models/PmsItem');
const PmsPlan = require('../src/models/PmsPlan');
const planner = require('../src/services/pmsPlan.service');
const floor = require('../src/services/pmsFloor.service');
const { dayToDate } = require('../src/config/pms');

const today = planner.today();
const tomorrow = planner.nextDay(today);
const BOM = '64b000000000000000000002';
const ITEM = '64b000000000000000000003';

test('the day after the last of a month or a year', () => {
  assert.equal(planner.nextDay('2026-12-31'), '2027-01-01');
  assert.equal(planner.nextDay('2028-02-28'), '2028-02-29');
});

test("tomorrow's list holds tomorrow's kilos alone, not what today has still to make", async (t) => {
  const plans = {};
  for (const [date, kg] of [[today, 100], [tomorrow, 300]]) {
    const month = date.slice(0, 7);
    plans[month] ??= { _id: 'p', number: 'PLAN', status: 'approved', month, dayDecisions: [], recipes: [{ bom: BOM, bomRoot: 'a', name: 'Makhani', kg: 400, batchSizeKg: 100 }], days: [] };
    plans[month].days.push({ date, bomRoot: 'a', kg });
  }
  for (const p of Object.values(plans)) planner.decideDays(p, p.days.map((d) => d.date), 'approved', { _id: 'm' });
  t.mock.method(PmsPlan, 'findOne', (f) => query(structuredClone(plans[f.month])));
  const batches = [{ _id: 'b', bomRoot: 'a', number: 'X', status: 'requested', plannedKg: 120, date: dayToDate(tomorrow) }];
  t.mock.method(PmsBatch, 'find', (f) => query(batches.filter((b) => b.date >= f.date.$gte && b.date <= f.date.$lte)));
  const next = (await planner.dayBoard(tomorrow)).targets[0];
  assert.deepEqual([next.kg, next.startedKg, next.leftKg, next.carriedKg], [300, 120, 180, 0]);
  const now = (await planner.dayBoard(today)).targets[0];
  assert.deepEqual([now.kg, now.startedKg, now.leftKg], [100, 0, 100]);
});

test('nobody asks for material more than one day ahead', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  t.mock.method(PmsBom, 'findById', () => query({ _id: BOM, kind: 'sfg', status: 'active', name: 'Makhani', outputs: [], ingredients: [], batchSizeKg: 100, rootId: 'a' }));
  t.mock.method(PmsItem, 'find', () => query([]));
  t.mock.method(require('../src/services/pmsDayClose.service'), 'assertDayOpen', async () => {});
  t.mock.method(require('../src/services/pmsStock.service'), 'postOnce', (key, fn) => fn());
  for (const who of ['production', 'management']) {
    const res = await app.request(who, 'POST', '/batches', { bom: BOM, date: planner.nextDay(tomorrow), plannedKg: 10 });
    assert.equal(res.status, 400, who);
    assert.match(res.json.message, /only one day before/, who);
  }
});

test('a batch for tomorrow cannot be filled in or finished today, whatever date is sent', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const batch = { _id: BOM, number: 'MK1', status: 'draft', date: dayToDate(tomorrow), outputs: [], uses: [] };
  t.mock.method(PmsBatch, 'findById', () => query(batch));
  t.mock.method(require('../src/models/Setting'), 'getGlobal', async () => ({ pms: {} }));
  t.mock.method(require('../src/services/pmsStock.service'), 'withStockLock', (fn) => fn());
  const body = { date: today, plannedKg: 10, uses: [{ item: ITEM, qty: 1 }], outputs: [{ item: ITEM, goodQty: 1 }] };
  for (const [method, path] of [['PUT', `/batches/${BOM}`], ['POST', `/batches/${BOM}/post`]]) {
    const res = await app.request('management', method, path, body);
    assert.equal(res.status, 400, path);
    assert.match(res.json.message, /finished only on that day/, path);
  }
});

test('the Day Store keeps what started batches use, less what a waiting one still asks the RM store for', async (t) => {
  t.mock.method(PmsBatch, 'find', () => query([
    { _id: 'b1', number: 'A', status: 'draft', date: dayToDate(today), uses: [{ item: 'x', qty: 5 }, { item: 'y', qty: 0 }] },
    { _id: 'b2', number: 'B', status: 'requested', startIndent: 'i', date: dayToDate(tomorrow), uses: [{ item: 'x', qty: 4 }, { item: 'y', qty: 2 }] },
  ]));
  t.mock.method(PmsIndent, 'find', () => query([{ _id: 'i', lines: [{ item: 'x', qty: 3 }, { item: 'y', qty: 2 }] }]));
  const kept = await floor.keptForBatches();
  assert.equal(floor.keptQty(kept, 'x'), 6);
  assert.equal(floor.keptQty(kept, 'y'), 0);
  assert.deepEqual(kept.get('x').map((b) => [b.number, b.qty]), [['A', 5], ['B', 1]]);
});

/**
 * Kilos put on a day of a draft count as kilos to make (user, 2026-12-25: a
 * plan with 450 kg on its days had nothing in "What to make", so step 3 never
 * opened). No database: the books are empty, the recipes stubbed.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { query } = require('./helpers');
const PmsBom = require('../src/models/PmsBom');
const PmsIndent = require('../src/models/PmsIndent');
const PmsItem = require('../src/models/PmsItem');
const PmsMove = require('../src/models/PmsMove');
const PmsOut = require('../src/models/PmsOut');
const PmsPo = require('../src/models/PmsPo');
const SalesOrder = require('../src/models/SalesOrder');
const floor = require('../src/services/pmsFloor.service');
const planner = require('../src/services/pmsPlan.service');
const stock = require('../src/services/pmsStock.service');

const TOFU = { _id: 'v1', rootId: 'tofu', name: 'Firm Tofu 200g', batchSizeKg: 100, expectedWastagePct: 0, ingredients: [{ item: 'soya', qty: 40 }], outputs: [{ item: 't200' }] };
const PASTE = { _id: 'v2', rootId: 'paste', name: 'Paste', batchSizeKg: 60, expectedWastagePct: 0, ingredients: [{ item: 'soya', qty: 60 }], outputs: [{ item: 'gg' }] };
const ITEMS = [
  { _id: 'soya', name: 'Soya', type: 'rm', unit: 'kg' }, { _id: 'gg', name: 'Paste', type: 'rm', unit: 'kg' },
  { _id: 't200', name: 'Firm Tofu 200 g', type: 'sfg', unit: 'pouch', packGrams: 200 },
];
/** `inUse` false: the pouch is marked not in use, so the list of products does not have it. */
function books(t, inUse) {
  t.mock.method(PmsBom, 'find', () => query([PASTE, TOFU]));
  t.mock.method(PmsItem, 'find', (f) => query(f.isActive ? (inUse ? [ITEMS[2]] : []) : ITEMS.filter((i) => f._id.$in.map(String).includes(i._id))));
  for (const M of [SalesOrder, PmsOut, PmsIndent, PmsPo]) t.mock.method(M, 'find', () => query([]));
  t.mock.method(stock, 'balances', async () => []);
  t.mock.method(floor, 'keptForBatches', async () => new Map());
  t.mock.method(PmsMove, 'aggregate', async () => []);
}
const day = (date, kg, bomRoot = 'tofu') => ({ date, bomRoot, kg });
const draft = (days, kg = 0) => ({
  month: '2027-01', status: 'draft', daysSet: true, days, products: [], materials: [], totals: { kg },
  recipes: [{ bomRoot: 'paste', kg: 0, makeKg: 0, loose: true }, { bomRoot: 'tofu', kg, makeKg: kg, loose: false }],
});
const tofu = (plan) => plan.recipes.find((r) => r.bomRoot === 'tofu');

for (const inUse of [true, false]) {
  test(`days of a product the month has nothing of become its kilos (pouch ${inUse ? '' : 'not '}in use)`, async (t) => {
    books(t, inUse);
    const plan = draft([day('2027-01-04', 150), day('2027-01-05', 150), day('2027-01-07', 150)]);
    assert.deepEqual((await planner.countDays(plan)).map((r) => r.name), ['Firm Tofu 200g']);
    assert.equal(tofu(plan).kg, 450);
    assert.equal(plan.totals.kg, 450);
    assert.equal(plan.materials.find((m) => m.item === 'soya').toBuy, 180);
    assert.equal(plan.days.length, 3, 'the days stay as they were put');
    assert.deepEqual(await planner.countDays(plan), [], 'and only once');
  });
}

test('a month figure the planner lowered stays, until more is put on a day', async (t) => {
  books(t, true);
  const plan = draft([day('2027-01-04', 150), day('2027-01-05', 200)], 300);
  assert.deepEqual(await planner.countDays(plan), []);
  assert.equal(tofu(plan).kg, 300);
  await planner.countDays(plan, new Set(['tofu']));
  assert.equal(tofu(plan).kg, 350);
});

test('only a draft is changed, and paste for other recipes is not kilos to sell', async (t) => {
  books(t, true);
  const sent = { ...draft([day('2027-01-04', 150)]), status: 'approved' };
  assert.deepEqual(await planner.countDays(sent), []);
  assert.deepEqual(await planner.countDays(draft([day('2027-01-04', 50, 'paste')])), []);
});

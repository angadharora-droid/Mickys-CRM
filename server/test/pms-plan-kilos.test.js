/**
 * The monthly plan in kilos (user, 2026-12-19): 600 kg is one cook, the kilos
 * are spread over the working days, and what other recipes use is cooked
 * before them. No database: the recipes are stubbed.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers');
const PmsBom = require('../src/models/PmsBom');
const PmsItem = require('../src/models/PmsItem');
const planner = require('../src/services/pmsPlan.service');
const Setting = require('../src/models/Setting');

const CLOCK = new Date('2026-12-19T06:00:00.000Z'); // Saturday, IST midday
const sundays = (days) => days.filter((d) => planner.isSunday(d.date));
const kgOf = (days, root) => days.filter((d) => d.bomRoot === root).reduce((s, d) => s + d.kg, 0);

// Two products for sale and the paste one of them uses, 0.05 kg a kilo.
const PASTE = { rootId: 'paste', name: 'Ginger Garlic Paste', batchSizeKg: 60, expectedWastagePct: 0, ingredients: [{ item: 'garlic', qty: 60 }], outputs: [{ item: 'gg' }] };
const MAKHANI = { rootId: 'makhani', name: 'Makhani Gravy', batchSizeKg: 100, expectedWastagePct: 0, ingredients: [{ item: 'tomato', qty: 60 }, { item: 'gg', qty: 5 }], outputs: [{ item: 'mg1' }] };
const WHITE = { rootId: 'white', name: 'White Gravy', batchSizeKg: 100, expectedWastagePct: 0, ingredients: [{ item: 'onion', qty: 70 }], outputs: [{ item: 'wg1' }] };
const ITEMS = [
  { _id: 'garlic', type: 'rm', unit: 'kg' }, { _id: 'tomato', type: 'rm', unit: 'kg' }, { _id: 'onion', type: 'rm', unit: 'kg' },
  { _id: 'gg', type: 'rm', unit: 'kg' }, { _id: 'mg1', type: 'sfg', unit: 'pouch', packGrams: 1000 }, { _id: 'wg1', type: 'sfg', unit: 'pouch', packGrams: 1000 },
];
const stubRecipes = (t, boms) => {
  t.mock.method(PmsBom, 'find', () => ({ sort: () => ({ lean: async () => boms }) }));
  t.mock.method(PmsItem, 'find', () => ({ select: () => ({ lean: async () => ITEMS }) }));
};
const recipe = (bomRoot, kg, forCookingKg = 0) => ({ bomRoot, name: bomRoot, kg, forCookingKg, expectedWastagePct: 0 });

test('a plan made in batches reads in kilos, and one in kilos is left alone', () => {
  const old = planner.inKilos({
    recipes: [{ bomRoot: 'a', batchSizeKg: 100, batches: 6, suggestedBatches: 5, batchesSet: true }],
    days: [{ date: '2027-01-04', bomRoot: 'a', batches: 2 }], totals: {},
  });
  assert.equal(old.recipes[0].kg, 600);
  assert.equal(old.recipes[0].suggestedKg, 500);
  assert.equal(old.recipes[0].kgSet, true);
  assert.equal(old.days[0].kg, 200);
  assert.equal(old.totals.kg, 600);
  const now = planner.inKilos({ recipes: [{ bomRoot: 'a', batchSizeKg: 100, batches: 9, kg: 250 }], days: [{ date: '2027-01-04', bomRoot: 'a', kg: 250 }], totals: { kg: 250 } });
  assert.equal(now.recipes[0].kg, 250);
  assert.equal(now.totals.kg, 250);
});

test('the kitchen lists a recipe that uses a paste before the recipe that makes it', async (t) => {
  stubRecipes(t, [PASTE, MAKHANI, WHITE]);
  const cook = await planner.kitchen();
  const at = (root) => cook.order.findIndex((b) => b.rootId === root);
  assert.ok(at('makhani') < at('paste'));
  assert.equal(cook.makerOf.get('gg').rootId, 'paste');
  assert.deepEqual(cook.loops, []);
});

test('600 kg is one cook; more is split into round cooks within the limit, never on a Sunday', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: CLOCK });
  stubRecipes(t, [PASTE, MAKHANI, WHITE]);
  const plan = { month: '2027-01', status: 'draft', daysSet: false, days: [], recipes: [recipe('makhani', 600), recipe('white', 1400)] };
  planner.placeDays(plan, await planner.kitchen(), 600);
  const makhani = plan.days.filter((d) => d.bomRoot === 'makhani');
  const white = plan.days.filter((d) => d.bomRoot === 'white');
  assert.deepEqual(makhani.map((d) => d.kg), [600]);
  assert.deepEqual(white.map((d) => d.kg), [500, 500, 400]);
  assert.equal(new Set(white.map((d) => d.date)).size, 3);
  assert.equal(sundays(plan.days).length, 0);

  // No limit, as the plant starts out: the whole quantity on one day.
  assert.equal(new Setting().pms.maxCookKg, 0);
  planner.placeDays(plan, await planner.kitchen(), 0);
  assert.deepEqual(plan.days.filter((d) => d.bomRoot === 'white').map((d) => d.kg), [1400]);
});

test('a paste is cooked the working day before the recipe that uses it', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: CLOCK });
  stubRecipes(t, [PASTE, MAKHANI, WHITE]);
  // 1,200 kg of makhani takes 60 kg of paste.
  const plan = { month: '2027-01', status: 'draft', daysSet: false, days: [], recipes: [recipe('makhani', 1200), recipe('paste', 60, 60), recipe('white', 600)] };
  planner.placeDays(plan, await planner.kitchen(), 600);
  const paste = plan.days.filter((d) => d.bomRoot === 'paste');
  const makhani = plan.days.filter((d) => d.bomRoot === 'makhani');
  assert.equal(kgOf(plan.days, 'paste'), 60);
  assert.equal(makhani.length, 2);
  for (const m of makhani) {
    const before = paste.filter((p) => p.date <= m.date);
    const used = makhani.filter((x) => x.date <= m.date).reduce((s, x) => s + x.kg * 0.05, 0);
    assert.ok(before.reduce((s, p) => s + p.kg, 0) >= used - 0.001, `paste for ${m.date} is made in time`);
  }
  assert.ok(paste[0].date <= makhani[0].date);
  assert.ok(paste.every((p) => p.kg >= 10), 'no cook of a few kilos');

  // A few kilos a week are cooked together.
  const little = { month: '2027-01', status: 'draft', daysSet: false, days: [], recipes: [recipe('makhani', 1200), recipe('paste', 9, 9), recipe('white', 600)] };
  planner.placeDays(little, await planner.kitchen(), 600);
  assert.deepEqual(little.days.filter((d) => d.bomRoot === 'paste').map((d) => d.kg), [9]);
});

test('no day is filled by itself, days set by hand stay, and spreading an approved month keeps the days gone by', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: CLOCK });
  stubRecipes(t, [MAKHANI, WHITE]);
  const cook = await planner.kitchen();
  const mine = [{ date: '2026-12-21', bomRoot: 'white', kg: 300 }, { date: '2026-12-22', bomRoot: 'gone', kg: 100 }];
  const set = { month: '2026-12', status: 'draft', daysSet: true, days: [...mine], recipes: [recipe('white', 1000)] };
  planner.keepDays(set);
  assert.deepEqual(set.days, [mine[0]]);
  const untouched = { ...set, daysSet: false, days: [] };
  planner.keepDays(untouched);
  assert.deepEqual(untouched.days, []);

  const running = {
    month: '2026-12', status: 'approved', daysSet: false, recipes: [recipe('white', 1000)],
    days: [{ date: '2026-12-07', bomRoot: 'white', kg: 400 }, { date: '2026-12-28', bomRoot: 'white', kg: 100 }],
  };
  planner.placeDays(running, cook, 600);
  assert.deepEqual(running.days[0], { date: '2026-12-07', bomRoot: 'white', kg: 400 });
  assert.equal(kgOf(running.days, 'white'), 1000);
  assert.ok(running.days.slice(1).every((d) => d.date >= '2026-12-19'));
});

test('only planning and management set a day, in kilos', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const path = '/plans/64b000000000000000000001/days/2027-01-04';
  const rows = [{ bom: '64b000000000000000000002', kg: 600 }];
  for (const who of ['production', 'stores', 'purchase', 'qc', 'accounts']) {
    assert.equal((await app.request(who, 'PUT', path, { rows })).status, 403, who);
    assert.equal((await app.request(who, 'POST', '/plans/64b000000000000000000001/spread')).status, 403, who);
  }
  assert.equal((await app.request('planning', 'PUT', path, { rows: [{ bom: rows[0].bom, batches: 6 }] })).status, 400);
  assert.equal((await app.request('planning', 'PUT', path, { rows: [{ bom: rows[0].bom, kg: -5 }] })).status, 400);
  const line = (kg) => ({ recipes: [{ bom: rows[0].bom, kg }] });
  assert.equal((await app.request('planning', 'PUT', '/plans/64b000000000000000000001', line(-4))).status, 400);
  assert.equal((await app.request('production', 'PUT', '/plans/64b000000000000000000001', line(4))).status, 403);
});

test('the days follow what is to be made: whole on one day stays whole, no longer made leaves', () => {
  const day = (date, bomRoot, kg) => ({ date, bomRoot, kg });
  const plan = {
    daysSet: true,
    recipes: [recipe('makhani', 900), recipe('white', 0), recipe('yellow', 600), recipe('paste', 0)],
    days: [day('2027-01-04', 'makhani', 700), day('2027-01-05', 'white', 400), day('2027-01-06', 'yellow', 100), day('2027-01-07', 'yellow', 200), day('2027-01-08', 'paste', 50)],
  };
  planner.keepDays(plan, new Map([['makhani', 700], ['white', 400], ['yellow', 300], ['paste', 0]]));
  assert.deepEqual(plan.days, [
    day('2027-01-04', 'makhani', 900), // was whole on the day, so it still is
    day('2027-01-06', 'yellow', 100), day('2027-01-07', 'yellow', 200), // on two days: the planner's to change
    day('2027-01-08', 'paste', 50), // put there without being on the month's plan
  ]);
  const untouched = { daysSet: false, recipes: [recipe('makhani', 900)], days: [day('2027-01-04', 'makhani', 900)] };
  planner.keepDays(untouched);
  assert.deepEqual(untouched.days, [], 'days nobody set are not kept');
});

test('a draft made in pouches opens in kilos, without what the system had filled in', () => {
  const size = (bomRoot, packGrams, toMake, more = {}) => ({ item: `${bomRoot}-${packGrams}`, bomRoot, packGrams, toMake, suggestedMake: 0, ...more });
  const plan = {
    recipes: [
      { ...recipe('makhani', 700), expectedWastagePct: 0 }, // typed in two sizes
      { ...recipe('yellow', 316), expectedWastagePct: 5 }, // the loss is cooked too
      { ...recipe('white', 450), makeKg: 450 }, // already in kilos
      { ...recipe('dal', 600), kgSet: true }, // kilos typed beside the pouches
      recipe('rajma', 200),
    ],
    products: [
      size('makhani', 1000, 600), size('makhani', 250, 400), size('yellow', 1000, 300), size('white', 1000, 9), size('dal', 1000, 5),
      size('rajma', 1000, 200, { suggestedMake: null }), // filled in by the system, nobody's decision
    ],
  };
  assert.deepEqual([...planner.typedKilos(plan)], [['makhani', 700], ['yellow', 316], ['white', 450], ['dal', 600], ['rajma', 0]]);
  // A plan that had been sent: somebody stood by every figure on it.
  assert.equal(planner.typedKilos({ ...plan, submittedAt: new Date() }).get('rajma'), 200);
});

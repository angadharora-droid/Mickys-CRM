/**
 * The RM store's "For production today" (user, 2026-12-25: "for day only"):
 * today's plan, plus what today's batches asked for and were not given yet.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startApp, query } = require('./helpers');
const PmsBatch = require('../src/models/PmsBatch');
const PmsIndent = require('../src/models/PmsIndent');
const PmsItem = require('../src/models/PmsItem');
const PmsMove = require('../src/models/PmsMove');
const floor = require('../src/services/pmsFloor.service');
const planner = require('../src/services/pmsPlan.service');
const stock = require('../src/services/pmsStock.service');

const SALT = '64b00000000000000000aa01';
const batches = [{ startIndent: 'mi1', date: '2026-12-25' }, { startIndent: 'mi2', date: '2026-12-26' }];

test('asked of the store: batches up to the day, summed by item', async (t) => {
  t.mock.method(PmsBatch, 'find', (f) => {
    assert.equal(f.status, 'requested');
    return query(batches.filter((b) => new Date(b.date) <= f.date.$lte));
  });
  t.mock.method(PmsIndent, 'find', (f) => query([
    { _id: 'mi1', lines: [{ item: SALT, qty: 0.4 }, { item: SALT, qty: 0.1 }] }, { _id: 'mi2', lines: [{ item: SALT, qty: 9 }] },
  ].filter((d) => f._id.$in.includes(d._id))));
  assert.deepEqual([...await floor.askedOfStore('2026-12-25')], [[SALT, 0.5]]);
});

test('the store page: the column is for today, the short box for all approved production', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const today = planner.today();
  const asked = [];
  t.mock.method(planner, 'needForRange', async (from, to) => { asked.push([from, to]); return { need: new Map([[SALT, to === today ? 0.3 : 5]]), makes: new Map(), plans: [{ number: 'PLN-1' }] }; });
  t.mock.method(planner, 'lastPlannedDay', async () => '2999-01-31');
  t.mock.method(PmsBatch, 'find', () => query([{ startIndent: 'mi1' }]));
  t.mock.method(PmsIndent, 'find', () => query([{ _id: 'mi1', lines: [{ item: SALT, qty: 0.4 }] }]));
  t.mock.method(PmsItem, 'find', () => query([{ _id: SALT, code: 'RM-1', name: 'Black Salt', unit: 'kg', type: 'rm', minLevel: 0, isActive: true }]));
  t.mock.method(PmsMove, 'aggregate', async () => [{ _id: { item: SALT, before: true, docType: 'opening', into: true }, qty: 1 }]);
  t.mock.method(stock, 'balances', async () => []);
  const res = await app.request('stores', 'GET', `/stock/status?store=rm_store&from=${today}&to=${today}`);
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.deepEqual(asked, [[today, today], [today, '2999-01-31']]);
  assert.equal(res.json.meta.waitingTo, today);
  assert.equal(res.json.data[0].waiting, 0.7);
  assert.equal(res.json.data[0].estimated, 0.3);
  assert.equal(res.json.data[0].waitingAll, 5.4);
  assert.equal(res.json.data[0].shortAll, 4.4);
});

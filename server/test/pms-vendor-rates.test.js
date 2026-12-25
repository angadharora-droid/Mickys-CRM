/** A vendor's rate is set from one date to another (user, 2026-12-25). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startApp, query } = require('./helpers');
const PmsVendorRate = require('../src/models/PmsVendorRate');
const PmsVendor = require('../src/models/PmsVendor');
const PmsItem = require('../src/models/PmsItem');
const stock = require('../src/services/pmsStock.service');

const V = '64b000000000000000000011';
const I = '64b000000000000000000012';
const day = (d) => new Date(`${d}T00:00:00.000Z`);
const iso = (d) => d && d.toISOString().slice(0, 10);

/** The rate collection as a list the routes read and write. */
async function setup(t, start = []) {
  const rows = start.map(([rate, from, to]) => new PmsVendorRate({ vendor: V, item: I, rate, validFrom: day(from), validTo: to ? new Date(to.length > 10 ? to : day(to)) : null }));
  const sorted = (dir) => [...rows].sort((a, b) => dir * (a.validFrom - b.validFrom));
  t.mock.method(PmsVendor, 'findById', () => query({ _id: V, name: 'Ganesh' }));
  t.mock.method(PmsItem, 'findById', () => query({ _id: I, name: 'Chilli', unit: 'kg', type: 'rm' }));
  t.mock.method(stock, 'withStockLock', (fn) => fn());
  t.mock.method(PmsVendorRate, 'find', () => query(sorted(1)));
  t.mock.method(PmsVendorRate, 'findById', (id) => query(rows.find((r) => String(r._id) === id) || null));
  t.mock.method(PmsVendorRate, 'findOne', (f) => query(sorted(-1).find((r) => r.validFrom < f.validFrom.$lt) || null));
  t.mock.method(PmsVendorRate.prototype, 'save', async function save() { await this.validate(); if (!rows.includes(this)) rows.push(this); return this; });
  t.mock.method(PmsVendorRate.prototype, 'deleteOne', async function del() { rows.splice(rows.indexOf(this), 1); });
  t.mock.method(PmsVendorRate.prototype, 'populate', async function populate() { return this; });
  t.mock.method(require('../src/models/ActivityLog'), 'create', async () => ({}));
  const app = await startApp();
  t.after(() => app.close());
  const set = (rate, validFrom, validTo) => app.request('purchase', 'POST', '/vendor-rates', { vendor: V, item: I, rate, validFrom, validTo });
  const list = () => sorted(1).map((r) => [r.rate, iso(r.validFrom), iso(r.validTo)]);
  return { app, set, list, rows };
}

test('both dates are needed, and To is not before From', async (t) => {
  const { set, list } = await setup(t);
  assert.equal((await set(10, '2097-01-01')).status, 400);
  assert.equal((await set(10, '2097-01-10', '2097-01-09')).status, 400);
  assert.equal((await set(10, '2097-01-10', '2097-01-10')).status, 201); // one day is a span
  assert.deepEqual(list(), [[10, '2097-01-10', '2097-01-10']]);
});

test('a new rate ends the running one the day before, and removing it gives the days back', async (t) => {
  const { app, set, list, rows } = await setup(t, [[10, '2097-01-01', '2097-03-31']]);
  assert.equal((await set(12, '2097-02-01', '2097-04-30')).status, 201);
  assert.deepEqual(list(), [[10, '2097-01-01', '2097-01-31'], [12, '2097-02-01', '2097-04-30']]);
  assert.equal((await app.request('purchase', 'DELETE', `/vendor-rates/${rows[1]._id}`)).status, 200);
  assert.deepEqual(list(), [[10, '2097-01-01', '2097-03-31']]);
});

test('rates that do not overlap leave each other alone', async (t) => {
  const { app, set, list, rows } = await setup(t, [[10, '2097-01-01', '2097-01-15']]);
  await set(12, '2097-02-01', '2097-02-28');
  assert.deepEqual(list(), [[10, '2097-01-01', '2097-01-15'], [12, '2097-02-01', '2097-02-28']]);
  await app.request('purchase', 'DELETE', `/vendor-rates/${rows[1]._id}`);
  assert.deepEqual(list(), [[10, '2097-01-01', '2097-01-15']]);
});

test('a rate cannot run into one that starts later; the same first day is a correction', async (t) => {
  const { set, list } = await setup(t, [[10, '2097-02-01', '2097-02-28']]);
  const res = await set(9, '2097-01-01', '2097-02-01');
  assert.equal(res.status, 400);
  assert.match(res.json.message, /already a rate of ₹10/);
  assert.equal((await set(9, '2097-01-01', '2097-01-31')).status, 201);
  assert.equal((await set(11, '2097-02-01', '2097-03-15')).status, 201);
  assert.deepEqual(list(), [[9, '2097-01-01', '2097-01-31'], [11, '2097-02-01', '2097-03-15']]);
});

test('rates set before there was a To date go on working', async (t) => {
  const { app, set, list, rows } = await setup(t, [[8, '2026-01-01', '2026-05-31T23:59:59.999Z'], [10, '2026-06-01', null]]);
  assert.equal((await app.request('purchase', 'DELETE', `/vendor-rates/${rows[0]._id}`)).status, 400); // ended: history
  await set(12, '2097-01-01', '2097-06-30');
  assert.deepEqual(list().slice(1), [[10, '2026-06-01', '2096-12-31'], [12, '2097-01-01', '2097-06-30']]);
  await app.request('purchase', 'DELETE', `/vendor-rates/${rows[2]._id}`);
  assert.deepEqual(list()[1], [10, '2026-06-01', null]);
  await app.request('purchase', 'DELETE', `/vendor-rates/${rows[1]._id}`);
  assert.deepEqual(list(), [[8, '2026-01-01', null]]);
});

/** Deleting an item: admin only, and never one that anything still uses. */
const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { startApp, query } = require('./helpers');
const { HOLDERS, itemPaths } = require('../src/services/pmsItemDelete.service');
const ActivityLog = require('../src/models/ActivityLog');
const PmsBom = require('../src/models/PmsBom');
const PmsItem = require('../src/models/PmsItem');
const PmsLot = require('../src/models/PmsLot');
const PmsMove = require('../src/models/PmsMove');
const PmsVendorRate = require('../src/models/PmsVendorRate');

const ID = '64b00000000000000000aa01';
let api;
test.before(async () => { api = await startApp(); });
test.after(() => api.close());

/** An item nothing uses; `held` names what does. Returns the delete's mock. */
function setUp(t, held = {}) {
  const deleteOne = t.mock.fn(async () => ({}));
  t.mock.method(PmsItem, 'findById', async () => ({ _id: ID, code: 'SFG-0001', name: 'Tofu', deleteOne }));
  for (const Model of [PmsMove, PmsLot, PmsVendorRate]) t.mock.method(Model, 'exists', async () => (held[Model.modelName] ? { _id: ID } : null));
  for (const [Model, , field] of HOLDERS) t.mock.method(Model, 'findOne', () => query(held[Model.modelName] ? { [field]: 'X-1' } : null));
  t.mock.method(PmsBom, 'find', () => query([{ name: 'Tofu', version: 1 }]));
  t.mock.method(ActivityLog, 'create', async () => ({}));
  return deleteOne;
}

test('only an admin may delete an item, not even management', async (t) => {
  const gone = setUp(t);
  for (const who of ['management', 'accounts', 'stores', 'purchase', 'production', 'planning', 'qc', 'sales']) {
    assert.equal((await api.request(who, 'DELETE', `/items/${ID}`)).status, 403, who);
  }
  assert.equal(gone.mock.callCount(), 0);
  const res = await api.request('admin', 'DELETE', `/items/${ID}`);
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.equal(gone.mock.callCount(), 1);
});

test('an item anything uses is refused, and the answer says what', async (t) => {
  for (const name of ['PmsMove', 'PmsLot', 'PmsVendorRate', ...HOLDERS.map(([M]) => M.modelName)]) {
    await t.test(name, async (tt) => {
      const gone = setUp(tt, { [name]: true });
      const res = await api.request('admin', 'DELETE', `/items/${ID}`);
      assert.equal(res.status, 400);
      assert.match(res.json.message, /cannot be deleted: (it has|the .* "X-1" uses it)/);
      assert.equal(gone.mock.callCount(), 0);
    });
  }
});

test('every record that can name an item is looked at', () => {
  const looked = new Set([...HOLDERS.map(([M]) => M.modelName), 'PmsMove', 'PmsLot', 'PmsVendorRate']);
  for (const name of mongoose.modelNames()) {
    if (itemPaths(mongoose.model(name).schema).length) assert.ok(looked.has(name), name);
  }
  assert.deepEqual(itemPaths(PmsBom.schema).sort(), ['ingredients.item', 'outputs.item', 'outputs.pouchItem', 'product']);
  assert.deepEqual(itemPaths(mongoose.model('PmsCount').schema).sort(), ['items', 'lines.item']);
  assert.ok(itemPaths(PmsItem.schema).includes('packExtras.item'));
});

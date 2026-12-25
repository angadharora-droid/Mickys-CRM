/** Deleting an approved recipe: admin only, all its versions, and never one something was made with. */
const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { startApp, query } = require('./helpers');
const { HOLDERS } = require('../src/services/pmsBomDelete.service');
const { refPaths } = require('../src/services/pmsItemDelete.service');
const ActivityLog = require('../src/models/ActivityLog');
const PmsBom = require('../src/models/PmsBom');
const PmsPlan = require('../src/models/PmsPlan');

const ID = '64b00000000000000000bb01';
const ITEM = '64b00000000000000000aa01';
let api;
test.before(async () => { api = await startApp(); });
test.after(() => api.close());

/** An approved recipe nothing uses; `held` names what does. Returns the delete's mock. */
function setUp(t, held = {}) {
  t.mock.method(PmsBom, 'findById', async () => ({ _id: ID, rootId: ID, name: 'Tofu', version: 2, status: 'active' }));
  t.mock.method(PmsBom, 'find', () => query([
    { _id: ID, version: 2, status: 'active', outputs: [{ item: ITEM }] }, { _id: '64b00000000000000000bb02', version: 1, status: 'archived', outputs: [] }]));
  t.mock.method(PmsBom, 'findOne', () => query(held.user ? { name: 'Curry' } : null));
  t.mock.method(PmsBom, 'exists', async () => (held.otherMaker ? { _id: ID } : null));
  for (const [Model] of [...HOLDERS, [PmsPlan]]) t.mock.method(Model, 'findOne', () => query(held[Model.modelName] ? { number: 'X-1' } : null));
  t.mock.method(ActivityLog, 'create', async () => ({}));
  return t.mock.method(PmsBom, 'deleteMany', async () => ({ deletedCount: 2 }));
}
const del = (who) => api.request(who, 'DELETE', `/boms/${ID}/all`);

test('only an admin may delete an approved recipe, and every version goes', async (t) => {
  const gone = setUp(t);
  for (const who of ['management', 'accounts', 'stores', 'purchase', 'production', 'planning', 'qc', 'sales']) {
    assert.equal((await del(who)).status, 403, who);
  }
  assert.equal(gone.mock.callCount(), 0);
  const res = await del('admin');
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.deepEqual(gone.mock.calls[0].arguments[0], { rootId: ID });
});

test('a recipe something uses is refused, and the answer says what', async (t) => {
  for (const name of ['PmsPlan', 'user', ...HOLDERS.map(([M]) => M.modelName)]) {
    await t.test(name, async (tt) => {
      const gone = setUp(tt, { [name]: true });
      const res = await del('admin');
      assert.equal(res.status, 400);
      assert.match(res.json.message, /^Tofu cannot be deleted: .*(X-1|"Curry")/);
      assert.equal(gone.mock.callCount(), 0);
    });
  }
});

test('it may go when another recipe makes the same thing', async (t) => {
  setUp(t, { user: true, otherMaker: true });
  assert.equal((await del('admin')).status, 200);
});

test('the desks can still delete only a draft', async (t) => {
  const gone = setUp(t);
  const res = await api.request('production', 'DELETE', `/boms/${ID}`);
  assert.equal(res.status, 400);
  assert.equal(gone.mock.callCount(), 0);
});

test('every record that can name a recipe is looked at', () => {
  const looked = new Set([...HOLDERS.map(([M]) => M.modelName), 'PmsPlan']);
  for (const name of mongoose.modelNames()) {
    if (refPaths(mongoose.model(name).schema, 'PmsBom').length) assert.ok(looked.has(name), name);
  }
});

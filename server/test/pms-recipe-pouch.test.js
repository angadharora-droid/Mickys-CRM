/** The empty pouch (packing material) of each size is picked on the recipe (user, 2026-12-25). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startApp, query } = require('./helpers');
const PmsBom = require('../src/models/PmsBom');
const PmsItem = require('../src/models/PmsItem');
const ActivityLog = require('../src/models/ActivityLog');
const PmsBatch = require('../src/models/PmsBatch');
const Setting = require('../src/models/Setting');
const stock = require('../src/services/pmsStock.service');
const planner = require('../src/services/pmsPlan.service');
const dayReport = require('../src/controllers/pmsDayReport.controller');

const id = (n) => `64b0000000000000000000${n}`;
const [CHANA, KG, SMALL, PASTE, PILLOW, STANDEE] = ['01', '02', '03', '04', '05', '06'].map(id);
const items = [
  { _id: CHANA, name: 'Chana', type: 'rm', unit: 'kg' },
  { _id: KG, name: 'Chana 1 kg', type: 'sfg', unit: 'pouch', packGrams: 1000 },
  { _id: SMALL, name: 'Chana 250 g', type: 'sfg', unit: 'pouch', packGrams: 250 },
  { _id: PASTE, name: 'Paste', type: 'rm', unit: 'kg' },
  { _id: PILLOW, name: 'Pillow pouch', type: 'pm', unit: 'pcs' },
  { _id: STANDEE, name: 'Standee pouch', type: 'pm', unit: 'pcs' },
];

test('each size keeps the empty pouch picked on the recipe', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  t.mock.method(ActivityLog, 'create', async () => null);
  let saved;
  t.mock.method(PmsItem, 'find', (f) => query(items.filter((i) => f._id.$in.map(String).includes(i._id))));
  t.mock.method(PmsBom, 'find', () => query([]));
  t.mock.method(PmsBom, 'findOne', () => query(null));
  t.mock.method(PmsBom.prototype, 'save', async function () { saved = this; });
  const post = (outputs) => app.request('production', 'POST', '/boms', {
    kind: 'sfg', name: 'Chana', batchPrefix: 'CH', batchSizeKg: 100, ingredients: [{ item: CHANA, qty: 40 }], outputs,
  });
  const pouches = () => saved.outputs.map((o) => (o.pouchItem ? String(o.pouchItem) : null));

  let res = await post([{ item: KG, pouchItem: STANDEE }, { item: SMALL, pouchItem: PILLOW }, { item: PASTE, pouchItem: PILLOW }]);
  assert.equal(res.status, 201, JSON.stringify(res.json));
  assert.deepEqual(pouches(), [STANDEE, PILLOW, null]); // kept loose: no pouch

  res = await post([{ item: KG, pouchItem: PILLOW }, { item: SMALL }]);
  assert.equal(res.status, 400);
  assert.match(res.json.message, /Choose the empty pouch/);

  res = await post([{ item: KG, pouchItem: CHANA }]);
  assert.equal(res.status, 400);
  assert.match(res.json.message, /packing material/);
});

test('an unfinished batch follows the pouches of the approved recipe, a finished one keeps its own', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const OLD = id('07');
  const ROOT = id('08');
  let batch;
  let recipe = [{ item: KG, pouchItem: STANDEE }, { item: SMALL, pouchItem: PILLOW }];
  const start = (status) => {
    batch = new PmsBatch({
      number: 'CH26L26', bom: ROOT, bomRoot: ROOT, bomName: 'Chana', status, plannedKg: 100, date: new Date(`${planner.today()}T00:00:00Z`),
      outputs: [{ item: KG, packGrams: 1000, pouchItem: OLD }, { item: SMALL, packGrams: 250, pouchItem: OLD }],
    });
  };
  t.mock.method(PmsBatch, 'findById', () => query(batch));
  t.mock.method(PmsBatch, 'find', () => query([]));
  t.mock.method(PmsBatch.prototype, 'populate', async function () { return this; });
  t.mock.method(PmsBom, 'findOne', (f) => {
    assert.equal(String(f.rootId), ROOT);
    assert.equal(f.status, 'active'); // a draft or waiting version does not count
    return query(recipe && { outputs: recipe });
  });
  t.mock.method(Setting, 'getGlobal', async () => ({ pms: {} }));
  t.mock.method(stock, 'balances', async () => []);
  t.mock.method(dayReport, 'suggestions', async () => ({}));
  const shown = async () => {
    const res = await app.request('production', 'GET', `/batches/${ROOT}`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    return res.json.data.outputs.map((o) => o.pouchItem);
  };

  for (const status of ['draft', 'requested']) {
    start(status);
    assert.deepEqual(await shown(), [STANDEE, PILLOW]);
  }
  start('posted');
  assert.deepEqual(await shown(), [OLD, OLD]);

  recipe = [{ item: SMALL, pouchItem: PILLOW }]; // a size the recipe no longer has keeps its own
  start('draft');
  assert.deepEqual(await shown(), [OLD, PILLOW]);
});

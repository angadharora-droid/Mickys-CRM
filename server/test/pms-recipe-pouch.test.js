/** The empty pouch (packing material) of each size is picked on the recipe (user, 2026-12-25). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startApp, query } = require('./helpers');
const PmsBom = require('../src/models/PmsBom');
const PmsItem = require('../src/models/PmsItem');

const id = (n) => `64b0000000000000000000${n}`;
const [CHANA, KG, SMALL, PASTE, PILLOW, STANDEE] = ['01', '02', '03', '04', '05', '06'].map(id);
const items = [
  { _id: CHANA, name: 'Chana', type: 'rm', unit: 'kg' },
  { _id: KG, name: 'Chana 1 kg', type: 'sfg', unit: 'pouch', packGrams: 1000, pouchItem: PILLOW },
  { _id: SMALL, name: 'Chana 250 g', type: 'sfg', unit: 'pouch', packGrams: 250, pouchItem: null },
  { _id: PASTE, name: 'Paste', type: 'rm', unit: 'kg' },
  { _id: PILLOW, name: 'Pillow pouch', type: 'pm', unit: 'pcs' },
  { _id: STANDEE, name: 'Standee pouch', type: 'pm', unit: 'pcs' },
];

test('each size keeps the empty pouch picked on the recipe', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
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

  res = await post([{ item: KG }]);
  assert.equal(res.status, 201);
  assert.deepEqual(pouches(), [PILLOW]); // not named: the item card's

  res = await post([{ item: SMALL }]);
  assert.equal(res.status, 400);
  assert.match(res.json.message, /Choose the empty pouch/);

  res = await post([{ item: KG, pouchItem: CHANA }]);
  assert.equal(res.status, 400);
  assert.match(res.json.message, /packing material/);
});

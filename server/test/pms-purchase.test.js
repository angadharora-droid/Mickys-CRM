const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, query } = require('./helpers');

const PmsItem = require('../src/models/PmsItem');
const PmsVendor = require('../src/models/PmsVendor');
const PmsVendorRate = require('../src/models/PmsVendorRate');
const PmsIndent = require('../src/models/PmsIndent');
const PmsPo = require('../src/models/PmsPo');
const Counter = require('../src/models/Counter');
const Setting = require('../src/models/Setting');
const ActivityLog = require('../src/models/ActivityLog');

let api;
test.before(async () => { api = await startApp(); });
test.after(async () => { await api.close(); });

const ITEM = '64b00000000000000000d001';
const VENDOR = '64b00000000000000000d002';

/** One indent line of 10 kg, `ordered` of it already on purchase orders. */
function indentWith(ordered) {
  const doc = new PmsIndent({ number: 'IND-0042', kind: 'purchase', status: ordered >= 10 ? 'done' : 'open', lines: [{ item: ITEM, qty: 10, orderedQty: ordered }] });
  doc.save = async function save() { return this; };
  return doc;
}

function stubBuying(t, indent) {
  t.mock.method(PmsVendor, 'findById', async () => ({ _id: VENDOR, name: 'Shree Traders', isActive: true, paymentTerms: '' }));
  t.mock.method(PmsItem, 'find', () => query([{ _id: ITEM, name: 'Tomato Puree', type: 'rm', unit: 'kg', isActive: true, gstPercent: 5, avgCost: 40, lastCost: 42 }]));
  t.mock.method(PmsIndent, 'find', () => query([indent]));
  t.mock.method(PmsVendorRate, 'find', () => query([]));
  t.mock.method(Counter, 'next', async () => 7);
  t.mock.method(Setting, 'getGlobal', async () => ({ pms: { approvals: { poAbove: 50000 } } }));
  t.mock.method(ActivityLog, 'create', async (doc) => doc);
  t.mock.method(PmsPo, 'find', () => query([]));
  t.mock.method(PmsPo, 'create', async (fields) => ({
    ...fields, _id: '64b00000000000000000d0ff', status: 'draft', approval: {}, save: async () => {},
  }));
}

const quickBody = (indent) => ({
  vendor: VENDOR, date: '2026-12-10',
  lines: [{ item: ITEM, qty: 10, rate: 50, indent: String(indent._id), indentLine: String(indent.lines[0]._id) }],
});

test('quick PO: an indent line already fully on an order is not ordered again', async (t) => {
  const indent = indentWith(10);
  stubBuying(t, indent);
  const res = await api.request('purchase', 'POST', '/pos/quick', quickBody(indent));
  assert.equal(res.status, 409);
  assert.match(res.json.message, /IND-0042 is already on a purchase order/);
  assert.equal(PmsPo.create.mock.callCount(), 0, 'no order was made');
});

test('quick PO: placed once, and the same tap sent again is refused', async (t) => {
  const indent = indentWith(0);
  stubBuying(t, indent);
  const body = quickBody(indent);
  const first = await api.request('purchase', 'POST', '/pos/quick', body);
  assert.equal(first.status, 201, JSON.stringify(first.json));
  assert.equal(first.json.data.number, 'PO-0007');
  assert.equal(first.json.data.status, 'approved', 'under the limit it goes to the vendor at once');
  // The server works out the money: 10 kg × ₹50 + 5% GST.
  const [fields] = PmsPo.create.mock.calls[0].arguments;
  assert.equal(fields.subtotal, 500);
  assert.equal(fields.total, 525);

  const again = await api.request('purchase', 'POST', '/pos/quick', body);
  assert.equal(again.status, 409);
  assert.equal(PmsPo.create.mock.callCount(), 1, 'the double tap made one order');
});

test('quick PO is the purchase desk\'s: the store cannot place one', async (t) => {
  const indent = indentWith(0);
  stubBuying(t, indent);
  assert.equal((await api.request('stores', 'POST', '/pos/quick', quickBody(indent))).status, 403);
  assert.equal(PmsPo.create.mock.callCount(), 0);
});

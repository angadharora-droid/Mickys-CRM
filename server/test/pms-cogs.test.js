const test = require('node:test');
const assert = require('node:assert/strict');
const { query } = require('./helpers');

const PmsItem = require('../src/models/PmsItem');
const PmsMove = require('../src/models/PmsMove');
const PmsOut = require('../src/models/PmsOut');
const SalesOrder = require('../src/models/SalesOrder');
const { cogsReport } = require('../src/services/pmsCogs.service');

/**
 * The COGS statement is read from the stock ledger alone, so it must always
 * add up the accountant's way:
 *   opening + openingEntered + made + packing
 *     − wastage − samples + count + other − closing = cogs
 * where packing = (boxes − pouchesPacked) for boxes packed the old way, plus
 * the box material (carton, tape) used by mixed-box packing papers.
 */
const S1 = '64b00000000000000000c001'; // SFG: loose pouches
const F1 = '64b00000000000000000c002'; // FG: the box
const ITEMS = [
  { _id: S1, code: 'SFG-1', name: 'Makhani Gravy 1 kg', unit: 'pouch', type: 'sfg', packGrams: 1000 },
  { _id: F1, code: 'FG-1', name: 'Makhani Gravy Box', unit: 'box', type: 'fg', packGrams: 0 },
];

// Ledger groups before the report's first day (the trend starts 6 months back).
const BEFORE = [
  { _id: { item: S1, from: 'opening', to: 'sfg_store' }, qty: 100, value: 1000 },
  // Between two places that both hold stock: not a gain or a loss.
  { _id: { item: S1, from: 'sfg_store', to: 'floor' }, qty: 5, value: 50 },
];

const g = (item, from, to, docType, day, qty, value, docId = `doc-${docType}-${day}`, docNo = docId) => ({
  _id: { item, from, to, docType, docId, docNo, day }, qty, value,
});
const FLOWS = [
  g(S1, 'production', 'sfg_store', 'production', '2026-10-05', 10, 100), // made in October
  g(F1, 'opening', 'fg_store', 'opening', '2026-12-01', 3, 150), // opening entered in the period
  g(S1, 'production', 'sfg_store', 'production', '2026-12-02', 50, 600), // made
  g(S1, 'sfg_store', 'production', 'packing', '2026-12-03', 40, 480), // pouches into boxes
  g(F1, 'production', 'fg_store', 'packing', '2026-12-03', 10, 520), // boxes out of packing
  g(S1, 'sfg_store', 'wastage', 'wastage', '2026-12-04', 2, 24),
  g(F1, 'fg_store', 'samples', 'sample', '2026-12-04', 1, 52),
  g(F1, 'count_diff', 'fg_store', 'count', '2026-12-05', 1, 52), // found at the count
  g(S1, 'sfg_store', 'count_diff', 'count', '2026-12-05', 1, 12), // short at the count
  g(F1, 'fg_store', 'customer', 'dispatch', '2026-12-06', 5, 260, 'out-1', 'DSP-0001'), // sold
  g(S1, 'qc_hold', 'sfg_store', 'qc', '2026-12-07', 1, 12), // anything else
  g(S1, 'sfg_store', 'floor', 'issue', '2026-12-07', 3, 36), // inside the plant: ignored
  g(F1, 'customer', 'fg_store', 'dispatch', '2026-12-08', 1, 52, 'out-2', 'DSP-0002'), // a dispatch taken back
];

const OUTS = [
  { _id: 'out-1', number: 'DSP-0001', date: new Date('2026-12-06'), party: 'Acme Foods', salesOrder: 'so-1', orderNo: 'SO-1', status: 'posted' },
  { _id: 'out-2', number: 'DSP-0002', date: new Date('2026-12-08'), party: 'Walk-in', salesOrder: null, orderNo: '', status: 'reversed' },
];
const ORDERS = [
  { _id: 'so-1', number: 'SO-1', customerName: 'Acme Foods', items: [{ name: 'Makhani Gravy Box', nameKey: 'MAKHANI GRAVY BOX', qty: 5, rate: 120, taxable: 500 }] },
];

/** The three ledger reads: before the period, in the period, box material used by packing. */
const ledger = ({ before = BEFORE, flows = FLOWS, boxMaterial = [] } = {}) => async (pipeline) => {
  const m = pipeline[0].$match;
  if (m.docType === 'packing') return boxMaterial;
  return m.dayKey.$lt ? before : flows;
};

function stubLedger(t) {
  t.mock.method(PmsItem, 'find', () => query(ITEMS));
  t.mock.method(PmsMove, 'aggregate', ledger());
  t.mock.method(PmsOut, 'find', () => query(OUTS));
  t.mock.method(SalesOrder, 'find', () => query(ORDERS));
}

const r2 = (n) => Math.round(n * 100) / 100;
const balanced = (s) =>
  r2(s.opening + s.openingEntered + s.made + s.packing - s.wastage - s.samples + s.count + s.other - s.closing);

test('the COGS statement adds up for the period, line by line', async (t) => {
  stubLedger(t);
  const { statement: s, products, dispatches, trend, period } = await cogsReport({ from: '2026-12-01', to: '2026-12-10' });

  assert.deepEqual(period, { from: '2026-12-01', to: '2026-12-10' });
  assert.equal(s.opening, 1100, 'opening = before the trend + October production');
  assert.equal(s.openingEntered, 150);
  assert.equal(s.made, 600);
  assert.equal(s.boxes, 520);
  assert.equal(s.pouchesPacked, 480);
  assert.equal(s.packing, 40, 'packing = boxes − the pouches inside them');
  assert.equal(s.wastage, 24);
  assert.equal(s.samples, 52);
  assert.equal(s.count, 40, 'count = found 52 − short 12');
  assert.equal(s.other, 12);
  assert.equal(s.closing, 1658);
  assert.equal(s.cogs, 208, 'cogs = dispatched 260 − taken back 52');
  assert.equal(balanced(s), s.cogs);
  assert.equal(s.available, r2(s.opening + s.openingEntered + s.made + s.packing));

  // Sales: the dispatch against SO-1 at its taxable rate (500 / 5 = 100 a box).
  assert.equal(s.sales, 500);
  assert.equal(s.pricedCost, 260);
  assert.equal(s.unpricedCost, -52);
  assert.equal(s.grossProfit, 240);
  assert.equal(s.gpPct, 48);

  assert.equal(products.length, 1);
  assert.equal(products[0].item.name, 'Makhani Gravy Box');
  assert.equal(products[0].qty, 4);
  assert.equal(products[0].cogs, 208);
  assert.equal(products[0].perUnit, 52);

  assert.deepEqual(dispatches.map((d) => d.number), ['DSP-0002', 'DSP-0001'], 'newest first');
  assert.equal(dispatches[1].party, 'Acme Foods');
  assert.equal(dispatches[1].sales, 500);

  // Every month of the trend balances too, and the months join up.
  assert.equal(trend.length, 6);
  for (const m of trend) assert.equal(balanced(m), m.cogs, m.month);
  const oct = trend.find((m) => m.month === '2026-10');
  assert.equal(oct.made, 100);
  assert.equal(oct.closing, 1100);
  assert.equal(trend.find((m) => m.month === '2026-11').opening, oct.closing);
  assert.deepEqual(trend.find((m) => m.month === '2026-12').cogs, s.cogs);
});

test('a period with no ledger lines is all zeros and still balances', async (t) => {
  t.mock.method(PmsItem, 'find', () => query(ITEMS));
  t.mock.method(PmsMove, 'aggregate', async () => []);
  t.mock.method(PmsOut, 'find', () => query([]));
  t.mock.method(SalesOrder, 'find', () => query([]));
  const { statement: s, products, dispatches } = await cogsReport({ from: '2026-12-01', to: '2026-12-10' });
  assert.equal(s.cogs, 0);
  assert.equal(s.closing, 0);
  assert.equal(s.gpPct, null, 'no sales: no percentage, not a division by zero');
  assert.equal(balanced(s), 0);
  assert.deepEqual(products, []);
  assert.deepEqual(dispatches, []);
});

test('mixed boxes: packed pouches move SFG → FG store at their cost, and the box material is a cost of the period', async (t) => {
  // Pouches packed into mixed boxes keep their item and batch: SFG store → FG
  // store, both stock-holding places, so the transfer itself is no gain or loss.
  const flows = [
    g(S1, 'production', 'sfg_store', 'production', '2026-12-02', 50, 600),
    g(S1, 'sfg_store', 'fg_store', 'packing', '2026-12-03', 24, 288, 'pck-new', 'PCK-0009'),
    g(S1, 'fg_store', 'customer', 'dispatch', '2026-12-06', 12, 144, 'out-1', 'DSP-0001'),
  ];
  // Two cartons and tape for those boxes (floor → production), then one carton
  // given back when a line was corrected (production → floor).
  const boxMaterial = [
    { _id: { docId: 'pck-new', from: 'floor', to: 'production', day: '2026-12-03' }, value: 70 },
    { _id: { docId: 'pck-new', from: 'production', to: 'floor', day: '2026-12-04' }, value: 30 },
  ];
  t.mock.method(PmsItem, 'find', () => query(ITEMS));
  t.mock.method(PmsMove, 'aggregate', ledger({ before: [], flows, boxMaterial }));
  t.mock.method(PmsOut, 'find', () => query(OUTS));
  t.mock.method(SalesOrder, 'find', () => query([]));

  const { statement: s, products } = await cogsReport({ from: '2026-12-01', to: '2026-12-10' });
  assert.equal(s.made, 600);
  assert.equal(s.boxMaterial, 40, 'cartons and tape used: 70 − 30 given back');
  assert.equal(s.packing, 40, 'packing is only the box material: the pouches were moved, not used');
  assert.equal(s.goodsCost, 144, 'the pouches that left');
  assert.equal(s.cogs, 184, 'cogs = pouches dispatched + box material');
  assert.equal(s.closing, 456, 'the 38 pouches still held, loose or packed, at cost');
  assert.equal(balanced(s), s.cogs);
  assert.equal(products[0].item.name, 'Makhani Gravy 1 kg');
  assert.equal(products[0].share, 100, 'product shares are of the pouches dispatched');
});

test('old-style packing papers do not count their box material twice', async (t) => {
  // An old paper (a boxed FG product) already carries its carton inside the box value.
  const boxMaterial = [{ _id: { docId: 'doc-packing-2026-12-03', from: 'floor', to: 'production', day: '2026-12-03' }, value: 40 }];
  stubLedger(t);
  PmsMove.aggregate.mock.mockImplementation(ledger({ boxMaterial }));
  const { statement: s } = await cogsReport({ from: '2026-12-01', to: '2026-12-10' });
  assert.equal(s.boxMaterial, 0);
  assert.equal(s.packing, 40);
  assert.equal(s.cogs, 208);
  assert.equal(balanced(s), s.cogs);
});

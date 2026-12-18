const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, query } = require('./helpers');

const PmsItem = require('../src/models/PmsItem');
const PmsMove = require('../src/models/PmsMove');
const PmsOut = require('../src/models/PmsOut');
const SalesOrder = require('../src/models/SalesOrder');
const ActivityLog = require('../src/models/ActivityLog');

let api;
test.before(async () => { api = await startApp(); });
test.after(async () => { await api.close(); });

const ITEM_ID = '64b00000000000000000aa01';

// A complete, valid material indent body: only the desk decides the answer.
const materialIndent = { lines: [{ item: ITEM_ID, qty: 5 }] };

test('every plant route needs a signed-in user at a plant desk', async () => {
  assert.equal((await api.request(null, 'GET', '/meta')).status, 401);
  const sales = await api.request('sales', 'GET', '/meta');
  assert.equal(sales.status, 403);
  assert.equal(sales.json.success, false);
});

test('POST /material-indents: the store may raise one, production may not', async () => {
  // Production asks for material by starting a batch; it cannot take it
  // itself, and is refused before the body is even looked at.
  for (const who of ['production', 'planning', 'purchase', 'qc', 'accounts']) {
    assert.equal((await api.request(who, 'POST', '/material-indents', materialIndent)).status, 403, who);
  }
  // The store, management and admin pass the desk check: an empty body then
  // fails validation (400), not permission (403).
  for (const who of ['stores', 'management', 'admin']) {
    const res = await api.request(who, 'POST', '/material-indents', {});
    assert.equal(res.status, 400, who);
    assert.equal(res.json.message, 'Validation failed');
  }
});

test('GET /costing/cogs is for management and accounts only', async (t) => {
  t.mock.method(PmsItem, 'find', () => query([]));
  t.mock.method(PmsMove, 'aggregate', async () => []);
  t.mock.method(PmsOut, 'find', () => query([]));
  t.mock.method(SalesOrder, 'find', () => query([]));

  for (const who of ['stores', 'purchase', 'qc', 'production', 'planning']) {
    assert.equal((await api.request(who, 'GET', '/costing/cogs')).status, 403, who);
  }
  for (const who of ['management', 'accounts', 'admin']) {
    const res = await api.request(who, 'GET', '/costing/cogs?from=2026-11-01&to=2026-11-30');
    assert.equal(res.status, 200, who);
    assert.equal(res.json.data.statement.cogs, 0);
    assert.deepEqual(res.json.data.period, { from: '2026-11-01', to: '2026-11-30' });
  }
  // The period is checked, not trusted.
  assert.equal((await api.request('management', 'GET', '/costing/cogs?from=2026-11-31&to=2026-12-01')).status, 400);
  assert.equal((await api.request('management', 'GET', '/costing/cogs?from=2026-12-10&to=2026-12-01')).status, 400);
  assert.equal((await api.request('management', 'GET', '/costing/cogs?from=2020-01-01&to=2026-12-01')).status, 400);
});

test('PUT /items/:id/qc is for QC and management only', async (t) => {
  const saved = [];
  t.mock.method(PmsItem, 'findById', async (id) => ({
    _id: id, name: 'Tomato Puree', type: 'rm', qcChecklist: [],
    save: async function save() { saved.push([...this.qcChecklist]); return this; },
  }));
  const logs = [];
  t.mock.method(ActivityLog, 'create', async (doc) => { logs.push(doc); return doc; });
  const body = { checks: ['Colour', 'Smell', 'colour'] };

  for (const who of ['stores', 'purchase', 'production', 'planning', 'accounts']) {
    assert.equal((await api.request(who, 'PUT', `/items/${ITEM_ID}/qc`, body)).status, 403, who);
  }
  assert.equal(saved.length, 0, 'a refused desk changes nothing');

  for (const who of ['qc', 'management']) {
    const res = await api.request(who, 'PUT', `/items/${ITEM_ID}/qc`, body);
    assert.equal(res.status, 200, who);
    // Repeats are dropped whatever their case.
    assert.deepEqual(res.json.data.checks, ['Colour', 'Smell']);
  }
  assert.equal(saved.length, 2);
  assert.equal(logs.length, 2, 'each change is on the activity log');
  assert.equal(logs[0].action, 'PMS_QC_PARAMETERS');

  // A blank check, or something that is not a list, is refused.
  assert.equal((await api.request('qc', 'PUT', `/items/${ITEM_ID}/qc`, { checks: ['  '] })).status, 400);
  assert.equal((await api.request('qc', 'PUT', `/items/${ITEM_ID}/qc`, { checks: 'Colour' })).status, 400);
  // A malformed id in the path is a bad request, not a server error.
  const bad = await api.request('qc', 'PUT', '/items/not-an-id/qc', body);
  assert.equal(bad.status, 400);
  assert.match(bad.json.message, /id is malformed/);
});

test('writes are refused by desk before anything is read', async () => {
  const cases = [
    ['qc', 'POST', '/grns'],
    ['production', 'POST', '/grns/64b00000000000000000bb01/book'],
    ['stores', 'POST', '/pos/64b00000000000000000bb01/approve'],
    ['stores', 'POST', '/boms/64b00000000000000000bb01/approve'],
    ['production', 'POST', '/counts/64b00000000000000000bb01/approve'],
    ['stores', 'PUT', '/settings'],
    ['qc', 'POST', '/vendor-rates'],
    ['purchase', 'POST', '/batches'],
    ['planning', 'POST', '/opening/64b00000000000000000bb01/post'],
  ];
  for (const [who, method, path] of cases) {
    assert.equal((await api.request(who, method, path, {})).status, 403, `${who} ${method} ${path}`);
  }
});

test('bad bodies are refused with 400 and say what is wrong', async () => {
  const cases = [
    ['stores', 'POST', '/grns', { po: ITEM_ID, lines: [] }],
    ['stores', 'POST', '/grns', { po: 'nope', lines: [{ poLine: ITEM_ID, qty: 1 }] }],
    ['stores', 'POST', '/outs', { kind: 'gift', date: '2026-12-01', lines: [{ item: ITEM_ID, location: 'fg_store', qty: 1 }] }],
    ['stores', 'POST', '/outs', { kind: 'wastage', date: '2026-12-01', lines: [{ item: ITEM_ID, location: 'roof', qty: 1 }] }],
    ['stores', 'POST', '/indents', { lines: [{ item: ITEM_ID, qty: -1 }] }],
    ['stores', 'POST', '/opening', { store: 'rm_store', date: '2026-02-31', lines: [{ item: ITEM_ID, qty: 1 }] }],
    ['purchase', 'POST', '/pos', { vendor: ITEM_ID, date: '2026-12-01', lines: [{ item: ITEM_ID, qty: 1, rate: 0 }] }],
    ['accounts', 'POST', '/grns/64b00000000000000000bb01/book', { billNo: '', billDate: '2026-12-01', billAmount: 10, tallyVoucherNo: 'P-1' }],
    ['production', 'POST', '/batches', { bom: ITEM_ID, date: '10-12-2026' }],
    ['management', 'PUT', '/settings', { approvals: { recountPct: 150 } }],
  ];
  for (const [who, method, path, body] of cases) {
    const res = await api.request(who, method, path, body);
    assert.equal(res.status, 400, `${who} ${method} ${path} ${JSON.stringify(body)}`);
    assert.equal(res.json.message, 'Validation failed');
    assert.ok(Array.isArray(res.json.details) && res.json.details.length, 'details name the field');
  }
});

test('the dispatch desk rule inside the handler: QC raises wastage, not a dispatch', async () => {
  const body = { kind: 'dispatch', date: '2026-12-01', party: 'Acme', lines: [{ item: ITEM_ID, location: 'fg_store', qty: 1 }] };
  const res = await api.request('qc', 'POST', '/outs', body);
  assert.equal(res.status, 403);
  assert.match(res.json.message, /dispatch/i);
});

test('query filters are checked: a bad date or id is a 400, a repeated key is ignored', async (t) => {
  t.mock.method(PmsMove, 'find', () => query([]));
  t.mock.method(PmsMove, 'countDocuments', async () => 0);

  const badDate = await api.request('stores', 'GET', '/stock/ledger?from=2026-02-30');
  assert.equal(badDate.status, 400);
  assert.match(badDate.json.details.join(' '), /from/);
  assert.equal((await api.request('stores', 'GET', '/stock/ledger?item=123')).status, 400);

  const ok = await api.request('stores', 'GET', '/stock/ledger?from=2026-12-01&to=2026-12-10&item=a&item=b');
  assert.equal(ok.status, 200);
  // The store does not see what stock is worth.
  assert.equal(ok.json.meta.showCost, false);
  const [filter] = PmsMove.find.mock.calls.at(-1).arguments;
  assert.deepEqual(filter.dayKey, { $gte: '2026-12-01', $lte: '2026-12-10' });
  assert.equal(filter.item, undefined, 'item given twice is dropped, not passed on as an array');

  assert.equal((await api.request('stores', 'GET', '/items/options?stockAt=moon')).status, 400);
  // A day that is not on the calendar was a server error (RangeError) before.
  assert.equal((await api.request('production', 'GET', '/day-reports/2026-13-40')).status, 400);
});

test('PMS denies phone reads and writes even for an admin', async () => {
  for (const headers of [
    { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Mobile/15E148' },
    { 'user-agent': 'Mozilla/5.0 (Linux; Android 14) Chrome/120 Mobile Safari/537.36' },
    { 'sec-ch-ua-mobile': '?1' },
  ]) {
    const read = await api.request('admin', 'GET', '/meta', undefined, headers);
    assert.equal(read.status, 403);
    assert.match(read.json.message, /computer or tablet/);
    assert.equal((await api.request('admin', 'POST', '/material-indents', {}, headers)).status, 403);
  }
});

test('tablets and computers still reach normal PMS permissions and validation', async () => {
  for (const ua of [
    'Mozilla/5.0 (iPad; CPU OS 17_0) Mobile/15E148 Safari',
    'Mozilla/5.0 (Linux; Android 14; SM-X700) Chrome/120 Safari/537.36',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
  ]) {
    const headers = { 'user-agent': ua };
    assert.equal((await api.request('production', 'POST', '/material-indents', {}, headers)).status, 403);
    assert.equal((await api.request('stores', 'POST', '/material-indents', {}, headers)).status, 400);
  }
});

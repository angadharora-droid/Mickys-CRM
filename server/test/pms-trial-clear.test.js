/** Clearing the trial entries: who may, what must be typed, and never twice by accident. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers');
const Setting = require('../src/models/Setting');
const PmsBom = require('../src/models/PmsBom');
const PmsItem = require('../src/models/PmsItem');
const PmsMove = require('../src/models/PmsMove');
const PmsOpening = require('../src/models/PmsOpening');
const PmsPlan = require('../src/models/PmsPlan');

let api;
test.before(async () => { api = await startApp(); });
test.after(() => api.close());

/** Nothing may be deleted in these cases: any delete fails the test. */
function noDeletes(t) {
  for (const Model of [PmsItem, PmsMove, PmsPlan]) {
    t.mock.method(Model, 'deleteMany', () => { throw new Error(`${Model.modelName} was deleted from`); });
  }
}

test('only an admin sees or clears the trial entries, not even management', async (t) => {
  noDeletes(t);
  for (const who of ['management', 'accounts', 'stores', 'purchase', 'production', 'planning', 'qc', 'sales']) {
    assert.equal((await api.request(who, 'GET', '/trial-entries')).status, 403, who);
    assert.equal((await api.request(who, 'POST', '/trial-entries/clear', { confirm: 'CLEAR' })).status, 403, who);
  }
  assert.equal((await api.request(null, 'POST', '/trial-entries/clear', { confirm: 'CLEAR' })).status, 401);
});

test('nothing is cleared unless CLEAR is typed and the ids are ids', async (t) => {
  noDeletes(t);
  const read = t.mock.method(Setting, 'getGlobal', async () => { throw new Error('should not get this far'); });
  for (const body of [{}, { confirm: 'clear' }, { confirm: true }, { confirm: 'CLEAR', remove: { items: ['x'] } }, { confirm: 'CLEAR', remove: { items: [{ $ne: null }] } }, { confirm: 'CLEAR', again: true }, { confirm: 'CLEAR', again: 'yes' }]) {
    assert.equal((await api.request('admin', 'POST', '/trial-entries/clear', body)).status, 400, JSON.stringify(body));
  }
  assert.equal(read.mock.callCount(), 0);
});

test('a second time is refused unless the last clearing is named', async (t) => {
  noDeletes(t);
  t.mock.method(Setting, 'getGlobal', async () => ({ pms: { trialClearedAt: new Date('2026-12-20') } }));
  for (const again of [undefined, null, '2026-12-19T00:00:00.000Z']) {
    const res = await api.request('admin', 'POST', '/trial-entries/clear', { confirm: 'CLEAR', again });
    assert.equal(res.status, 400);
    assert.match(res.json.message, /already cleared/);
  }
});

test('naming the last clearing gets past that check', async (t) => {
  noDeletes(t);
  t.mock.method(Setting, 'getGlobal', async () => ({ pms: { trialClearedAt: new Date('2026-12-20') } }));
  // Stops at the next check: no opening sheet would be left.
  for (const Model of [PmsOpening, PmsBom, PmsItem]) t.mock.method(Model, 'find', () => ({ select: () => ({ lean: async () => [] }) }));
  const res = await api.request('admin', 'POST', '/trial-entries/clear', { confirm: 'CLEAR', again: '2026-12-20T00:00:00.000Z' });
  assert.equal(res.status, 400);
  assert.match(res.json.message, /No opening stock sheet/);
});

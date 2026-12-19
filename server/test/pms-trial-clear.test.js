/** Clearing the trial entries: who may, what must be typed, and once only. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers');
const Setting = require('../src/models/Setting');
const PmsItem = require('../src/models/PmsItem');
const PmsMove = require('../src/models/PmsMove');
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
  for (const body of [{}, { confirm: 'clear' }, { confirm: true }, { confirm: 'CLEAR', remove: { items: ['x'] } }, { confirm: 'CLEAR', remove: { items: [{ $ne: null }] } }]) {
    assert.equal((await api.request('admin', 'POST', '/trial-entries/clear', body)).status, 400, JSON.stringify(body));
  }
  assert.equal(read.mock.callCount(), 0);
});

test('it can be done once only', async (t) => {
  noDeletes(t);
  t.mock.method(Setting, 'getGlobal', async () => ({ pms: { trialClearedAt: new Date('2026-12-20') } }));
  const res = await api.request('admin', 'POST', '/trial-entries/clear', { confirm: 'CLEAR' });
  assert.equal(res.status, 400);
  assert.match(res.json.message, /already cleared/);
});

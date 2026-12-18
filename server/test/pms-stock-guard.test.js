const test = require('node:test');
const assert = require('node:assert/strict');
const { postOnce, submitKey, withStockLock } = require('../src/services/pmsStock.service');
const { isDayKey, isMonthKey, isObjectId } = require('../src/config/pms');

/**
 * Papers that move stock or money run one at a time (withStockLock), and the
 * same paper sent twice by the same user within a few seconds is refused
 * (postOnce) — a double click must not post a GRN, an issue or a dispatch twice.
 */

const req = (userId, body) => ({ user: { _id: userId }, body });

test('the same paper from the same user is saved once', async () => {
  let saved = 0;
  const key = submitKey(req('u1', { lines: [{ item: 'a', qty: 5 }] }), 'test-once');
  await postOnce(key, async () => { saved += 1; return 'first'; });
  await assert.rejects(
    postOnce(key, async () => { saved += 1; return 'second'; }),
    (err) => err.statusCode === 409 && /saved a moment ago/.test(err.message)
  );
  assert.equal(saved, 1);
});

test('two taps at the same instant: one posts, the other is refused', async () => {
  let saved = 0;
  const key = submitKey(req('u2', { qty: 1 }), 'test-race');
  const slow = async () => { await new Promise((r) => setTimeout(r, 20)); saved += 1; return saved; };
  const results = await Promise.allSettled([postOnce(key, slow), postOnce(key, slow)]);
  assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(saved, 1);
});

test('a different paper, kind or user is not a repeat', async () => {
  const body = { qty: 1 };
  await postOnce(submitKey(req('u3', body), 'test-kind-a'), async () => 1);
  await postOnce(submitKey(req('u3', body), 'test-kind-b'), async () => 1);
  await postOnce(submitKey(req('u4', body), 'test-kind-a'), async () => 1);
  await postOnce(submitKey(req('u3', { qty: 2 }), 'test-kind-a'), async () => 1);
});

test('a paper that failed can be sent again at once', async () => {
  const key = submitKey(req('u5', { qty: 9 }), 'test-retry');
  await assert.rejects(postOnce(key, async () => { throw new Error('Not enough stock'); }), /Not enough stock/);
  assert.equal(await postOnce(key, async () => 'saved'), 'saved');
});

test('the stock queue runs papers one after the other, and a failure does not jam it', async () => {
  const order = [];
  const a = withStockLock(async () => { await new Promise((r) => setTimeout(r, 15)); order.push('a'); });
  const b = withStockLock(async () => { order.push('b'); throw new Error('refused'); });
  const c = withStockLock(async () => { order.push('c'); });
  await Promise.allSettled([a, b, c]);
  assert.deepEqual(order, ['a', 'b', 'c']);
});

test('day, month and id checks', () => {
  assert.ok(isDayKey('2026-12-10'));
  assert.ok(isDayKey('2028-02-29'));
  for (const bad of ['2026-02-29', '2026-13-01', '2026-12-32', '10-12-2026', '', null, ['2026-12-10']]) assert.equal(isDayKey(bad), false, String(bad));
  assert.ok(isMonthKey('2026-12'));
  assert.equal(isMonthKey('2026-13'), false);
  assert.ok(isObjectId('64b00000000000000000c001'));
  assert.equal(isObjectId('64b00000000000000000c00'), false);
  assert.equal(isObjectId({ $ne: null }), false);
});

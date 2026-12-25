const ApiError = require('../utils/ApiError');
const PmsIndent = require('../models/PmsIndent');
const PmsIssue = require('../models/PmsIssue');
const PmsBatch = require('../models/PmsBatch');
const stock = require('./pmsStock.service');
const { round2, round3, dayToDate } = require('../config/pms');

/**
 * Material going from the RM store to production's Day Store (`floor`).
 *
 * A batch asks the RM store for what it needs when production starts it
 * (a material indent, MI-…, waiting for the store); the store gives it and
 * the material moves on an issue slip (ISS-…). The store's own issue (a
 * material indent typed at the store) moves at once.
 *
 * Both functions must run inside stock.withStockLock (or postOnce).
 */

/**
 * Moves `lines` ([{ item, qty, note }], item = id) from the RM store to the
 * floor. `items` maps each item id to its PmsItem. Throws, with nothing
 * moved, when the store is short of any line. Returns { indent, issue }.
 */
async function issueToFloor({ lines, items, user, note = '', bom = null, batches = 0, neededBy, hint = 'ask purchase for it, or enter less', indent: waiting = null, askedBy = '' }) {
  const list = lines.filter((l) => round3(l.qty) > 0);
  if (!list.length) throw ApiError.badRequest('Enter at least one quantity');

  // Draw every line first, so a short item stops the whole paper cleanly.
  const taken = new Map();
  const moves = [];
  const drawn = [];
  for (const l of list) {
    const lines2 = await stock.drawLines({ item: items.get(String(l.item)) || l.item, location: 'rm_store', qty: round3(l.qty), to: 'floor', taken, note: l.note, hint });
    moves.push(...lines2);
    drawn.push(lines2);
  }

  // A request that was waiting for the store is filled in; otherwise the
  // indent is made here, already done.
  const lineOf = (ind, itemId) => ind.lines.find((x) => String(x.item) === String(itemId));
  const indent = waiting || new PmsIndent({
    number: await stock.nextNumber('MI'),
    kind: 'material',
    neededBy: dayToDate(neededBy),
    note,
    bom: bom?._id || null,
    bomName: bom?.name || '',
    batches: bom ? batches || 1 : 0,
    // Taken at once, so every line is issued in full and the indent is done.
    lines: list.map((l) => ({ item: l.item, qty: round3(l.qty), issuedQty: round3(l.qty), note: l.note })),
    status: 'done',
    raisedBy: user._id,
  });
  if (waiting) {
    for (const l of list) {
      const line = lineOf(indent, l.item);
      if (line) line.issuedQty = round3(l.qty);
    }
    indent.status = 'done';
    indent.approval = { by: user._id, at: new Date(), note: '' };
  }
  await indent.validate();
  const number = await stock.nextNumber('ISS');
  const issue = new PmsIssue({
    number, kind: 'issue', date: new Date(), indent: indent._id, indentNumber: indent.number,
    askedBy: askedBy || user.name || '', note,
    lines: list.map((l, i) => ({
      item: l.item, qty: round3(l.qty), picks: stock.picksOf(drawn[i]), indentLine: (waiting ? lineOf(indent, l.item) : indent.lines[i])?._id,
      value: round2(drawn[i].reduce((s, d) => s + d.value, 0)), note: l.note,
    })),
    postedBy: user._id,
    status: 'received', receivedBy: user._id, receivedAt: new Date(),
  });
  await issue.validate();
  await stock.postMoves(moves, { docType: 'issue', docId: issue._id, docNo: number, date: issue.date, user });
  await indent.save();
  await issue.save();
  return { indent, issue };
}

/**
 * Puts the material of an issue slip back in the RM store and cancels the
 * slip and its indent — for a batch cancelled before it was made. Returns
 * false, changing nothing, when some of it has been used on the floor since.
 */
async function takeBackIssue(slipId, user, note = '') {
  const slip = await PmsIssue.findById(slipId);
  if (!slip || slip.status === 'cancelled') return true;
  try {
    await stock.reverseDoc({ docType: 'issue', docId: slip._id, docNo: slip.number, user, note });
  } catch (err) {
    if (err.statusCode === 400) return false;
    throw err;
  }
  slip.status = 'cancelled';
  slip.cancelledBy = user._id;
  slip.cancelledAt = new Date();
  slip.cancelNote = note;
  await slip.save();
  if (slip.indent) {
    await PmsIndent.updateOne(
      { _id: slip.indent, kind: 'material' },
      { $set: { status: 'cancelled', 'lines.$[].issuedQty': 0, closedBy: user._id, closedAt: new Date(), closeNote: note } }
    );
  }
  return true;
}

/**
 * What the Day Store keeps for batches that are not finished: everything a
 * started batch uses, and for one still waiting for the RM store the part it
 * did not ask for because it is here already. Map(itemId → [{ _id, number,
 * name, date, status, qty }]), the earliest batch first.
 */
async function keptForBatches() {
  const batches = await PmsBatch.find({ status: { $in: ['requested', 'draft'] } }).select('number bomName date status uses startIndent').sort({ date: 1, number: 1 }).lean();
  const waiting = batches.filter((b) => b.status === 'requested' && b.startIndent).map((b) => b.startIndent);
  const asked = new Map();
  if (waiting.length) {
    for (const d of await PmsIndent.find({ _id: { $in: waiting } }).select('lines').lean()) {
      for (const l of d.lines) asked.set(`${d._id}|${l.item}`, l.qty);
    }
  }
  const out = new Map();
  for (const b of batches) {
    for (const u of b.uses || []) {
      const qty = round3(u.qty - (b.status === 'requested' ? asked.get(`${b.startIndent}|${u.item}`) || 0 : 0));
      if (!(qty > 0)) continue;
      const id = String(u.item);
      if (!out.has(id)) out.set(id, []);
      out.get(id).push({ _id: b._id, number: b.number, name: b.bomName, date: b.date, status: b.status, qty });
    }
  }
  return out;
}
/** How much of an item `kept` (from keptForBatches) holds. */
const keptQty = (kept, id) => round3((kept.get(String(id)) || []).reduce((s, b) => s + b.qty, 0));

/**
 * What batches up to `day` have asked of the RM store and not been given yet,
 * so it is still on its shelves. Map(itemId → qty).
 */
async function askedOfStore(day) {
  const batches = await PmsBatch.find({ status: 'requested', date: { $lte: dayToDate(day) } }).select('startIndent').lean();
  const ids = batches.map((b) => b.startIndent).filter(Boolean);
  const out = new Map();
  if (!ids.length) return out;
  for (const d of await PmsIndent.find({ _id: { $in: ids } }).select('lines').lean()) {
    for (const l of d.lines) out.set(String(l.item), round3((out.get(String(l.item)) || 0) + l.qty));
  }
  return out;
}

module.exports = {
  issueToFloor, takeBackIssue, keptForBatches, keptQty, askedOfStore,
};

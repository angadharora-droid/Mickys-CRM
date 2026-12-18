const PmsIndent = require('../models/PmsIndent');
const PmsPo = require('../models/PmsPo');
const { round3 } = require('../config/pms');

/**
 * The two bits of bookkeeping the buying papers share: how much of an indent
 * is on order, and whether an order has fully come in. Both are worked out
 * from the papers themselves each time, never nudged up and down.
 */

const EPS = 0.0005;

/**
 * Recounts how much of each indent line is on purchase orders, and with it
 * whether the indent still has something to order. Called after anything
 * that changes an order's lines or status.
 */
async function syncIndents(ids) {
  const list = [...new Set(ids.filter(Boolean).map(String))];
  if (!list.length) return;
  const orders = await PmsPo.find({ 'lines.indent': { $in: list }, status: { $ne: 'cancelled' } }).select('status lines');
  const ordered = new Map();
  for (const po of orders) {
    for (const l of po.lines) {
      if (!l.indentLine) continue;
      // An order closed short only counts for what actually came in.
      const qty = po.status === 'closed' ? Math.min(l.qty, l.receivedQty) : l.qty;
      ordered.set(String(l.indentLine), round3((ordered.get(String(l.indentLine)) || 0) + qty));
    }
  }
  for (const indent of await PmsIndent.find({ _id: { $in: list } })) {
    for (const l of indent.lines) l.orderedQty = ordered.get(String(l._id)) || 0;
    // An indent that is waiting for approval, or was turned down, stays so.
    if (!['cancelled', 'pending', 'rejected'].includes(indent.status) && !indent.closedAt) {
      indent.status = indent.lines.every((l) => l.orderedQty + EPS >= l.qty) ? 'done' : 'open';
    }
    await indent.save();
  }
}

/** received when every line has come in, approved while something is still due. */
function refreshPoStatus(po) {
  if (!['approved', 'received'].includes(po.status)) return;
  po.status = po.lines.every((l) => l.receivedQty + EPS >= l.qty) ? 'received' : 'approved';
}

module.exports = { syncIndents, refreshPoStatus };

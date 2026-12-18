const PmsItem = require('../models/PmsItem');
const PmsMove = require('../models/PmsMove');
const PmsOut = require('../models/PmsOut');
const SalesOrder = require('../models/SalesOrder');
const { VALUED } = require('./pmsStock.service');
const { matcher, monthLabel, addMonths } = require('./pmsPlan.service');
const { orderRates } = require('./pmsCosting.service');
const { round2, round3 } = require('../config/pms');

/**
 * Cost of goods sold (COGS) for management, the way an accountant writes it:
 *
 *     opening stock of finished goods (SFG pouches + FG boxes), at cost
 *   + cost of production   pouches made by posted batches
 *   + packing              the cartons, tape and leaflets used at packing
 *                          (a box holds any pouches, mixed, so its material is
 *                          a cost of the period, not added to the pouches)
 *   − wastage, free samples and stock-count differences
 *   − closing stock of finished goods, at cost
 *   = cost of goods sold   what was dispatched, at what it cost to make
 *
 * Every figure is read from the stock ledger, so the statement always adds
 * up: the COGS line is the cost of the pouches dispatched in the period plus
 * the box material used. (Boxes packed before mixed boxes carried their
 * material inside the box's value — the "boxes − pouches" lines below.)
 * Sales are each dispatched line at its sales-order rate before GST; a
 * dispatch with no order rate counts in COGS but has no sale beside it.
 */

const TREND_MONTHS = 6;
const held = (loc) => VALUED.includes(loc);
const sum = (list, pick) => list.reduce((s, x) => s + (Number(pick(x)) || 0), 0);
const pct = (part, whole) => (whole > 0 ? round2((part / whole) * 100) : null);
const lastDayOf = (month) => {
  const [y, m] = month.split('-').map(Number);
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
};

/** A ledger group as stock gained (+) or lost (−) by the places that hold stock; null if it only moved between them. */
function signed(g) {
  const into = held(g._id.to) && !held(g._id.from);
  const outOf = held(g._id.from) && !held(g._id.to);
  if (!into && !outOf) return null;
  const s = into ? 1 : -1;
  return { qty: s * g.qty, value: s * g.value, other: into ? g._id.from : g._id.to };
}

/** Which line of the statement a finished-goods ledger line belongs to. */
function lineOf(docType, other, type) {
  if (other === 'customer') return 'sold';
  if (docType === 'packing' && other === 'production') return type === 'fg' ? 'boxes' : 'pouchesPacked';
  if (other === 'production') return 'made';
  if (other === 'wastage') return 'wastage';
  if (other === 'samples') return 'samples';
  if (other === 'count_diff') return 'count';
  if (other === 'opening') return 'openingEntered';
  return 'other';
}

async function cogsReport({ from, to }) {
  const months = [];
  for (let i = TREND_MONTHS - 1; i >= 0; i -= 1) months.push(addMonths(to.slice(0, 7), -i));
  const start = from < `${months[0]}-01` ? from : `${months[0]}-01`;

  const items = await PmsItem.find({ type: { $in: ['sfg', 'fg'] } }).select('code name unit type tallyName packGrams').lean();
  const byId = new Map(items.map((i) => [String(i._id), i]));
  const ids = items.map((i) => i._id);

  const [before, flows] = await Promise.all([
    PmsMove.aggregate([
      { $match: { item: { $in: ids }, dayKey: { $lt: start } } },
      { $group: { _id: { item: '$item', from: '$from', to: '$to' }, qty: { $sum: '$qty' }, value: { $sum: '$value' } } },
    ]),
    PmsMove.aggregate([
      { $match: { item: { $in: ids }, dayKey: { $gte: start, $lte: to } } },
      {
        $group: {
          _id: { item: '$item', from: '$from', to: '$to', docType: '$docType', docId: '$docId', docNo: '$docNo', day: '$dayKey' },
          qty: { $sum: '$qty' }, value: { $sum: '$value' },
        },
      },
    ]),
  ]);

  // Box material used by packing papers (carton, tape, leaflet): held → production.
  const boxMaterial = await PmsMove.aggregate([
    { $match: { docType: 'packing', item: { $nin: ids }, dayKey: { $gte: start, $lte: to } } },
    { $group: { _id: { docId: '$docId', from: '$from', to: '$to', day: '$dayKey' }, value: { $sum: '$value' } } },
  ]);

  // Stock of finished goods before the first day this report reads.
  let openValue = 0;
  for (const g of before) {
    const n = signed(g);
    if (n) openValue += n.value;
  }

  const lines = [];
  for (const g of flows) {
    const n = signed(g);
    if (!n) continue;
    const item = String(g._id.item);
    lines.push({
      item, day: g._id.day, docType: g._id.docType, docId: String(g._id.docId), docNo: g._id.docNo,
      line: lineOf(g._id.docType, n.other, byId.get(item)?.type), qty: n.qty, value: n.value,
    });
  }

  // Old-style packing papers (a boxed FG product) already carry their box
  // material inside the box value; only the new papers add it here.
  const oldStyle = new Set(lines.filter((l) => l.line === 'boxes').map((l) => l.docId));
  const material = [];
  for (const g of boxMaterial) {
    const n = signed(g);
    if (!n || oldStyle.has(String(g._id.docId))) continue;
    material.push({ day: g._id.day, value: -n.value }); // stock that left the stores = material used
  }

  // ---- What each dispatched line sold for, from its sales order ----
  const soldLines = lines.filter((l) => l.line === 'sold');
  const outIds = [...new Set(soldLines.map((l) => l.docId))];
  const outs = outIds.length ? await PmsOut.find({ _id: { $in: outIds } }).select('number date party salesOrder orderNo status').lean() : [];
  const outOf = new Map(outs.map((o) => [String(o._id), o]));
  const orderIds = [...new Set(outs.filter((o) => o.salesOrder).map((o) => String(o.salesOrder)))];
  const orders = orderIds.length
    ? await SalesOrder.find({ _id: { $in: orderIds } }).select('number customerName items.name items.nameKey items.tallyItem items.qty items.rate items.taxable').lean()
    : [];
  const match = matcher(items);
  const ratesOf = new Map(orders.map((o) => [String(o._id), { order: o, rates: orderRates(o, match) }]));
  for (const l of soldLines) {
    const out = outOf.get(l.docId);
    const order = out?.salesOrder ? ratesOf.get(String(out.salesOrder)) : null;
    const rate = order?.rates.get(l.item);
    // A sale is the quantity that left (positive), less any taken back.
    l.cost = -l.value;
    l.soldQty = -l.qty;
    l.sales = rate ? round2(rate * l.soldQty) : null;
    l.party = out?.party || order?.order.customerName || 'Not named';
    l.orderNo = out?.orderNo || order?.order.number || '';
  }

  /** The statement for one slice of time (both days included). */
  const statement = (a, b) => {
    const opening = openValue + sum(lines.filter((l) => l.day < a), (l) => l.value);
    const inside = lines.filter((l) => l.day >= a && l.day <= b);
    const total = (key) => sum(inside.filter((l) => l.line === key), (l) => l.value);
    const sold = inside.filter((l) => l.line === 'sold');
    const priced = sold.filter((l) => l.sales !== null);
    const sales = sum(priced, (l) => l.sales);
    const pricedCost = sum(priced, (l) => l.cost);
    const boxMat = sum(material.filter((m) => m.day >= a && m.day <= b), (m) => m.value);
    const s = {
      opening: round2(opening),
      openingEntered: round2(total('openingEntered')),
      made: round2(total('made')),
      boxes: round2(total('boxes')),
      pouchesPacked: round2(-total('pouchesPacked')),
      wastage: round2(-total('wastage')),
      samples: round2(-total('samples')),
      count: round2(total('count')),
      other: round2(total('other')),
      closing: round2(opening + sum(inside, (l) => l.value)),
      goodsCost: round2(-total('sold')), // the pouches (and old boxes) that left
      boxMaterial: round2(boxMat),
      cogs: round2(-total('sold') + boxMat),
      sales: round2(sales),
      pricedCost: round2(pricedCost),
      unpricedCost: round2(sum(sold.filter((l) => l.sales === null), (l) => l.cost)),
    };
    s.packing = round2(s.boxes - s.pouchesPacked + s.boxMaterial);
    s.available = round2(s.opening + s.openingEntered + s.made + s.packing);
    // Box material is a cost of the period's sales: gross profit is after it.
    const costOfSales = pricedCost + (sales > 0 ? boxMat : 0);
    s.grossProfit = round2(sales - costOfSales);
    s.gpPct = pct(sales - costOfSales, sales);
    s.cogsPct = pct(costOfSales, sales);
    return s;
  };

  const period = statement(from, to);
  const sold = soldLines.filter((l) => l.day >= from && l.day <= to);

  // ---- Product by product ----
  const group = (list, keyOf) => {
    const map = new Map();
    for (const l of list) {
      const k = keyOf(l);
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(l);
    }
    return [...map.entries()];
  };
  const figures = (list) => {
    const priced = list.filter((l) => l.sales !== null);
    const sales = sum(priced, (l) => l.sales);
    const pricedCost = sum(priced, (l) => l.cost);
    return {
      qty: round3(sum(list, (l) => l.soldQty)),
      cogs: round2(sum(list, (l) => l.cost)),
      sales: priced.length ? round2(sales) : null,
      grossProfit: priced.length ? round2(sales - pricedCost) : null,
      gpPct: priced.length ? pct(sales - pricedCost, sales) : null,
      unpriced: list.some((l) => l.sales === null),
    };
  };
  const products = group(sold, (l) => l.item)
    .map(([id, list]) => {
      const i = byId.get(id);
      const f = figures(list);
      return {
        item: { _id: id, code: i?.code || '', name: i?.name || 'Item', unit: i?.unit || '', type: i?.type || '' },
        ...f,
        perUnit: f.qty > 0 ? round2(f.cogs / f.qty) : null,
        share: pct(f.cogs, period.goodsCost),
      };
    })
    .filter((p) => p.qty !== 0 || p.cogs !== 0)
    .sort((a, b) => b.cogs - a.cogs);

  // ---- Dispatch by dispatch ----
  const dispatches = group(sold, (l) => l.docId)
    .map(([id, list]) => {
      const out = outOf.get(id);
      return {
        _id: id, number: list[0].docNo, date: out?.date || list[0].day, day: list[0].day, party: list[0].party, orderNo: list[0].orderNo,
        cancelled: out?.status === 'cancelled',
        items: list.map((l) => ({ name: byId.get(l.item)?.name || 'Item', unit: byId.get(l.item)?.unit || '', qty: round3(l.soldQty) })).filter((x) => x.qty !== 0),
        ...figures(list),
      };
    })
    .filter((d) => d.cogs !== 0 || d.qty !== 0)
    .sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : a.number < b.number ? 1 : -1));

  // ---- Month by month ----
  const trend = months.map((month) => {
    const last = lastDayOf(month);
    return { month, label: monthLabel(month), ...statement(`${month}-01`, last < to ? last : to) };
  });

  return { period: { from, to }, statement: period, products, dispatches, trend };
}

module.exports = { cogsReport };

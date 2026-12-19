const PmsItem = require('../models/PmsItem');
const PmsBatch = require('../models/PmsBatch');
const PmsPacking = require('../models/PmsPacking');
const PmsOut = require('../models/PmsOut');
const PmsCount = require('../models/PmsCount');
const PmsMove = require('../models/PmsMove');
const SalesOrder = require('../models/SalesOrder');
const TallyInvoice = require('../models/TallyInvoice');
const stock = require('./pmsStock.service');
const { matcher, monthLabel, addMonths } = require('./pmsPlan.service');
const { SALES_VOUCHER_TYPE } = require('./tallyStock.service');
const { VALUED } = stock;
const { round2, round3, dayToDate, locationLabel, isLooseBatch } = require('../config/pms');

/**
 * Costing. Nothing is typed for it: every figure is read from papers that are
 * already posted.
 *
 *   cost of production   posted batches — material and pouches drawn from the
 *                        floor at what was paid for them, plus the making
 *                        cost per kg from the plant settings
 *   cost of goods sold   dispatches, at the cost of the batches they came from
 *   sales                each dispatched line at the rate on its sales order,
 *                        before GST (Tally invoices carry no item lines here,
 *                        so they cannot be split by product; their total is
 *                        shown beside it as a check)
 *   gross profit         sales − cost of goods sold, on the lines that have a
 *                        sales-order rate
 *   losses               wastage notes from the stores and shortages found at
 *                        a stock count. Pouches rejected on the line, and the
 *                        ones QC keeps, are not a second loss: what went into
 *                        them is carried by the batch's good pouches, so it
 *                        is already in the cost of goods sold. They are shown
 *                        for what they cost, and taken off only for a batch
 *                        that gave no good pouch at all.
 *   free samples         kept out of cost of goods sold — a marketing cost
 *
 * A paper counts in the period its own date falls in (the production day of a
 * batch, the day on a dispatch or a wastage note, the count day).
 */

const iso = (d) => new Date(d).toISOString().slice(0, 10);
const sum = (list, pick) => list.reduce((s, x) => s + (Number(pick(x)) || 0), 0);
const pct = (part, whole) => (whole > 0 ? round2((part / whole) * 100) : 0);
const lastDayOf = (month) => {
  const [y, m] = month.split('-').map(Number);
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
};
/** A batch is off standard when its yield is more than this many points under the recipe's. */
const YIELD_TOLERANCE = 2;
const TREND_MONTHS = 6;
/** What one lost pouch of a batch took to fill (older batches kept only one figure). */
const lostCost = (o) => o.filledCost || o.unitCost || 0;
/** True when the batch's good pouches carry what its lost pouches cost. */
const carriesLoss = (b) => (b.totals?.goodKg || 0) > 0;

/** Rate before GST of each plant item on a sales order: Map(itemId → rate). */
function orderRates(order, match) {
  const rates = new Map();
  for (const line of order.items || []) {
    const item = match(line);
    if (!item || !(line.qty > 0)) continue;
    const rate = line.taxable > 0 ? line.taxable / line.qty : line.rate || 0;
    if (rate > 0 && !rates.has(String(item._id))) rates.set(String(item._id), rate);
  }
  return rates;
}

/** Totals of a set of posted batches. */
function productionOf(list) {
  // Material cooked here for other recipes is inside the batches that used it.
  const batches = list.filter((b) => !isLooseBatch(b));
  const plannedKg = round3(sum(batches, (b) => b.plannedKg));
  const goodKg = round3(sum(batches, (b) => b.totals?.goodKg));
  const totalCost = round2(sum(batches, (b) => b.totals?.totalCost));
  return {
    batches: batches.length,
    plannedKg,
    goodKg,
    materialCost: round2(sum(batches, (b) => b.totals?.materialCost)),
    pouchCost: round2(sum(batches, (b) => b.totals?.pouchCost)),
    makingCost: round2(sum(batches, (b) => b.totals?.makingCost)),
    totalCost,
    costPerKg: goodKg > 0 ? round2(totalCost / goodKg) : 0,
    yieldPct: pct(goodKg, plannedKg),
    // What the recipes expected, weighted by the size of each batch.
    expectedYieldPct: plannedKg > 0 ? round2(sum(batches, (b) => (b.totals?.expectedYieldPct || 0) * b.plannedKg) / plannedKg) : 0,
    qcSamples: round2(sum(batches, (b) => sum(b.outputs || [], (o) => (o.sampleQty || 0) * lostCost(o)))),
    // QC's pouches from a batch that gave no good pouch: no one else carries them.
    qcOutside: round2(sum(batches.filter((b) => !carriesLoss(b)), (b) => sum(b.outputs || [], (o) => (o.sampleQty || 0) * lostCost(o)))),
  };
}

/** Sales, cost of goods sold and gross profit of a set of priced dispatch lines. */
function profitOf(lines) {
  const priced = lines.filter((l) => l.sales !== null);
  const sales = round2(sum(priced, (l) => l.sales));
  const cogs = round2(sum(priced, (l) => l.cost));
  return {
    sales,
    cogs,
    grossProfit: round2(sales - cogs),
    gpPct: pct(sales - cogs, sales),
    unpricedCost: round2(sum(lines.filter((l) => l.sales === null), (l) => l.cost)),
    unpricedLines: lines.filter((l) => l.sales === null).length,
  };
}

/**
 * The costing report for a period ('YYYY-MM-DD' to 'YYYY-MM-DD', both days
 * included), with a month-by-month trend of the six months ending in it.
 */
async function report({ from, to }) {
  const months = [];
  for (let i = TREND_MONTHS - 1; i >= 0; i -= 1) months.push(addMonths(to.slice(0, 7), -i));
  const loadFrom = from < `${months[0]}-01` ? from : `${months[0]}-01`;
  const loadTo = lastDayOf(to.slice(0, 7));
  const range = { $gte: dayToDate(loadFrom), $lte: dayToDate(loadTo) };
  const dayRange = { $gte: loadFrom, $lte: loadTo };
  // Tally vouchers carry their own day at midnight UTC, as the Day End Report reads them.
  const tallyRange = { $gte: dayToDate(loadFrom), $lt: new Date(dayToDate(loadTo).getTime() + 86400000) };

  const [batches, packings, outs, counts, purchaseDays, invoiceDays, items, stockRows] = await Promise.all([
    PmsBatch.find({ status: 'posted', date: range }).select('number date bomName plannedKg totals outputs').sort({ date: -1, number: -1 }).lean(),
    PmsPacking.find({ status: 'posted', date: range }).select('number date lines').lean(),
    PmsOut.find({ status: 'posted', date: range }).select('number kind date lines party salesOrder orderNo lead').sort({ date: -1 }).lean(),
    PmsCount.find({ status: 'posted', date: range }).select('number date location totals').lean(),
    // Goods QC accepted into a store, at the order rate, on the day QC passed them.
    PmsMove.aggregate([
      { $match: { docType: 'qc', from: 'qc_hold', to: { $ne: 'vendor_return' }, reversal: false, reversedBy: null, dayKey: dayRange } },
      { $group: { _id: '$dayKey', value: { $sum: '$value' } } },
    ]),
    TallyInvoice.aggregate([
      { $match: { voucherType: SALES_VOUCHER_TYPE, date: tallyRange } },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$date' } },
          value: { $sum: { $cond: [{ $gt: ['$basicValue', 0] }, '$basicValue', '$amount'] } },
          count: { $sum: 1 },
        },
      },
    ]),
    PmsItem.find({}).select('name unit type tallyName packGrams').lean(),
    stock.stockRows({}),
  ]);
  const products = items.filter((i) => i.type === 'sfg' || i.type === 'fg');
  const names = new Map(items.map((i) => [String(i._id), i]));

  // Empty boxes used by packing, on the day of the packing entry.
  const packingDay = new Map(packings.map((p) => [String(p._id), iso(p.date)]));
  const boxDays = packings.length
    ? (await PmsMove.aggregate([
        { $match: { docType: 'packing', from: 'floor', reversal: false, reversedBy: null, docId: { $in: packings.map((p) => p._id) } } },
        { $group: { _id: '$docId', value: { $sum: '$value' } } },
      ])).map((m) => ({ _id: packingDay.get(String(m._id)), value: m.value }))
    : [];

  // ---- Every dispatched line with its cost and, where an order prices it, its sale ----
  const match = matcher(products);
  const dispatches = outs.filter((o) => o.kind === 'dispatch');
  const orderIds = [...new Set(dispatches.filter((o) => o.salesOrder).map((o) => String(o.salesOrder)))];
  const orders = orderIds.length
    ? await SalesOrder.find({ _id: { $in: orderIds } }).select('number customerName items.name items.nameKey items.tallyItem items.qty items.rate items.taxable').lean()
    : [];
  const orderOf = new Map(orders.map((o) => [String(o._id), { ...o, rates: orderRates(o, match) }]));
  const soldLines = [];
  for (const d of dispatches) {
    const order = d.salesOrder ? orderOf.get(String(d.salesOrder)) : null;
    for (const l of d.lines) {
      const rate = order?.rates.get(String(l.item));
      soldLines.push({
        day: iso(d.date), doc: d._id, number: d.number, item: String(l.item), qty: l.qty, cost: l.value || 0,
        party: d.party || order?.customerName || 'Not named', orderNo: d.orderNo || order?.number || '',
        sales: rate ? round2(rate * l.qty) : null,
      });
    }
  }

  // ---- Stock that left without a sale ----
  const lostLines = [];
  for (const b of batches) {
    for (const o of b.outputs || []) {
      if (o.rejectedQty > 0) {
        lostLines.push({
          day: iso(b.date), where: 'line', item: String(o.item), qty: o.rejectedQty, value: round2(o.rejectedQty * lostCost(o)),
          reason: o.rejectReason || 'Rejected on the line', carried: carriesLoss(b),
        });
      }
    }
  }
  const sampleLines = [];
  // A batch's rejected and QC pouches wait on the production floor until
  // someone writes them off on a note. The batch already counts them (above,
  // and in qcSamples), so the note that clears them is not counted again.
  const fromBatchFloor = (l) => l.location === 'floor' && ['sfg', 'fg'].includes(names.get(String(l.item))?.type);
  for (const o of outs) {
    for (const l of o.lines) {
      if (fromBatchFloor(l)) continue;
      if (o.kind === 'wastage') lostLines.push({ day: iso(o.date), where: 'store', item: String(l.item), qty: l.qty, value: l.value || 0, reason: l.reason || 'No reason given' });
      if (o.kind === 'sample') sampleLines.push({ day: iso(o.date), party: o.party || 'Not named', lead: Boolean(o.lead), item: String(l.item), qty: l.qty, value: l.value || 0, number: o.number });
    }
  }

  const within = (day) => day >= from && day <= to;
  const inMonth = (month) => (day) => day.slice(0, 7) === month;
  const dayValue = (rows, test, field = 'value') => round2(sum(rows.filter((r) => test(r._id)), (r) => r[field]));

  /** One slice of time: the period itself, or one month of the trend. */
  const slice = (test) => {
    const made = batches.filter((b) => test(iso(b.date)));
    const production = productionOf(made);
    const sold = soldLines.filter((l) => test(l.day));
    const lost = lostLines.filter((l) => test(l.day));
    const given = sampleLines.filter((l) => test(l.day));
    const counted = counts.filter((c) => test(iso(c.date)));
    const losses = {
      // What the rejected pouches cost to fill. All but `rejectsOutside` is
      // inside the cost of the good pouches of the same batches.
      rejects: round2(sum(lost.filter((l) => l.where === 'line'), (l) => l.value)),
      rejectsOutside: round2(sum(lost.filter((l) => l.where === 'line' && !l.carried), (l) => l.value)),
      storeWastage: round2(sum(lost.filter((l) => l.where === 'store'), (l) => l.value)),
      countLoss: round2(sum(counted, (c) => c.totals?.lossValue)),
      countGain: round2(sum(counted, (c) => c.totals?.gainValue)),
    };
    // What comes off after gross profit.
    losses.total = round2(losses.rejectsOutside + losses.storeWastage + losses.countLoss - losses.countGain);
    return {
      production: { ...production, boxCost: dayValue(boxDays, test) },
      purchases: dayValue(purchaseDays, test),
      sales: {
        ...profitOf(sold),
        dispatches: new Set(sold.map((l) => String(l.doc))).size,
        tallyInvoiced: dayValue(invoiceDays, test),
        tallyInvoices: sum(invoiceDays.filter((r) => test(r._id)), (r) => r.count),
      },
      losses,
      samples: { free: round2(sum(given, (l) => l.value)), qc: production.qcSamples, qcOutside: production.qcOutside, notes: new Set(given.map((l) => l.number)).size },
      made, sold, lost, given,
    };
  };

  const period = slice(within);
  const itemOf = (id) => {
    const i = names.get(String(id));
    return i ? { _id: i._id, name: i.name, unit: i.unit, type: i.type } : { _id: id, name: 'Item', unit: '', type: '' };
  };
  /** Groups rows by a key and hands each group to `make`. */
  const groupBy = (rows, keyOf, make) => {
    const groups = new Map();
    for (const r of rows) {
      const key = keyOf(r);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }
    return [...groups.entries()].map(([key, list]) => make(key, list));
  };

  // ---- Cost of production by product: pouches from the batches, boxes from packing ----
  const pouchRows = period.made.flatMap((b) => (b.outputs || []).filter((o) => o.goodQty > 0 && !o.loose).map((o) => ({ item: String(o.item), qty: o.goodQty, unitCost: o.unitCost || 0 })));
  const boxRows = packings.filter((p) => within(iso(p.date))).flatMap((p) => p.lines.map((l) => ({ item: String(l.fg), qty: l.boxes, unitCost: l.unitCost || 0 })));
  const madeProducts = groupBy([...pouchRows, ...boxRows], (r) => r.item, (id, list) => {
    const qty = round3(sum(list, (r) => r.qty));
    const cost = round2(sum(list, (r) => r.qty * r.unitCost));
    const item = names.get(id);
    const avgCost = qty > 0 ? round2(cost / qty) : 0;
    return {
      item: itemOf(id), qty, cost, avgCost,
      minCost: Math.min(...list.map((r) => r.unitCost)), maxCost: Math.max(...list.map((r) => r.unitCost)),
      perKg: item?.type === 'sfg' && item.packGrams > 0 ? round2((avgCost * 1000) / item.packGrams) : null,
      lots: list.length,
    };
  }).sort((a, b) => b.cost - a.cost);

  // ---- Gross profit by product and by customer ----
  const profitRow = (list) => {
    const p = profitOf(list);
    // The quantity is what the sales figure covers; what went out with no rate is counted apart.
    return {
      qty: round3(sum(list.filter((l) => l.sales !== null), (l) => l.qty)), sales: p.sales, cogs: p.cogs, grossProfit: p.grossProfit, gpPct: p.gpPct,
      unpricedQty: round3(sum(list.filter((l) => l.sales === null), (l) => l.qty)), unpricedCost: p.unpricedCost,
    };
  };
  const byProduct = groupBy(period.sold, (l) => l.item, (id, list) => ({ item: itemOf(id), ...profitRow(list) })).sort((a, b) => b.sales - a.sales || b.cogs - a.cogs);
  const byCustomer = groupBy(period.sold, (l) => l.party, (name, list) => ({ name, dispatches: new Set(list.map((l) => String(l.doc))).size, ...profitRow(list) }))
    .sort((a, b) => b.sales - a.sales || b.cogs - a.cogs);
  const unpriced = groupBy(period.sold.filter((l) => l.sales === null), (l) => String(l.doc), (id, list) => ({
    _id: id, number: list[0].number, date: list[0].day, party: list[0].party, orderNo: list[0].orderNo, cost: round2(sum(list, (l) => l.cost)),
  }));

  // ---- Gross profit by product and by customer, month by month (the trend months) ----
  const monthOf = (l) => l.day.slice(0, 7);
  const trendSold = soldLines.filter((l) => months.includes(monthOf(l)));
  const byMonth = (keyOf, head) => groupBy(trendSold, keyOf, (key, list) => {
    const all = profitRow(list);
    return {
      ...head(key), sales: all.sales, cogs: all.cogs, grossProfit: all.grossProfit, gpPct: all.gpPct,
      months: months.map((month) => {
        const m = profitRow(list.filter((l) => monthOf(l) === month));
        return { month, sales: m.sales, grossProfit: m.grossProfit, gpPct: m.gpPct };
      }),
    };
  })
    // Only what was sold at a rate has a margin to show.
    .filter((r) => r.sales > 0)
    .sort((a, b) => b.sales - a.sales)
    .slice(0, 40);
  const profitMonths = {
    months: months.map((month) => ({ month, label: monthLabel(month) })),
    products: byMonth((l) => l.item, (id) => ({ item: itemOf(id) })),
    customers: byMonth((l) => l.party, (name) => ({ name })),
  };

  // ---- Wastage by reason and by item; samples by who got them ----
  const reasons = groupBy(period.lost, (l) => `${l.where}|${l.reason}`, (key, list) => ({
    where: list[0].where, reason: list[0].reason, lines: list.length, value: round2(sum(list, (l) => l.value)),
  })).sort((a, b) => b.value - a.value);
  const lostItems = groupBy(period.lost, (l) => l.item, (id, list) => ({ item: itemOf(id), qty: round3(sum(list, (l) => l.qty)), value: round2(sum(list, (l) => l.value)) }))
    .sort((a, b) => b.value - a.value)
    .slice(0, 15);
  const sampleParties = groupBy(period.given, (l) => l.party, (name, list) => ({
    name, lead: list.some((l) => l.lead), notes: new Set(list.map((l) => l.number)).size, value: round2(sum(list, (l) => l.value)),
  })).sort((a, b) => b.value - a.value);

  // ---- What the stock is worth right now ----
  const places = VALUED.map((key) => ({ key, label: locationLabel(key), value: round2(sum(stockRows.filter((r) => r.location === key && r.qty > 0), (r) => r.value)) }));

  const strip = ({ made, sold, lost, given, ...rest }) => rest;
  return {
    period: { from, to },
    statement: { ...strip(period), stock: { places, total: round2(sum(places, (p) => p.value)) } },
    batches: period.made.map((b) => ({
      _id: b._id, number: b.number, date: b.date, bomName: b.bomName, plannedKg: b.plannedKg,
      goodKg: b.totals?.goodKg || 0, yieldPct: b.totals?.yieldPct || 0, expectedYieldPct: b.totals?.expectedYieldPct || 0,
      off: (b.totals?.yieldPct || 0) < (b.totals?.expectedYieldPct || 0) - YIELD_TOLERANCE,
      materialCost: b.totals?.materialCost || 0, pouchCost: b.totals?.pouchCost || 0, makingCost: b.totals?.makingCost || 0,
      totalCost: b.totals?.totalCost || 0, costPerKg: b.totals?.costPerKg || 0, wastageValue: b.totals?.wastageValue || 0,
    })),
    products: madeProducts,
    profit: { products: byProduct, customers: byCustomer, unpriced },
    profitMonths,
    wastage: { reasons, items: lostItems },
    samples: { parties: sampleParties },
    trend: months.map((month) => {
      const m = strip(slice(inMonth(month)));
      return {
        month, label: monthLabel(month),
        batches: m.production.batches, goodKg: m.production.goodKg, cost: m.production.totalCost, costPerKg: m.production.costPerKg,
        yieldPct: m.production.yieldPct, expectedYieldPct: m.production.expectedYieldPct,
        purchases: m.purchases, sales: m.sales.sales, cogs: m.sales.cogs, grossProfit: m.sales.grossProfit, gpPct: m.sales.gpPct,
        wastage: round2(m.losses.rejects + m.losses.storeWastage), countNet: round2(m.losses.countGain - m.losses.countLoss), samples: m.samples.free,
      };
    }),
    yieldTolerance: YIELD_TOLERANCE,
  };
}

module.exports = { report, orderRates };

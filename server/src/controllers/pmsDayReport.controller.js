const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../utils/ApiError');
const { runTime } = require('../utils/runTime');
const PmsDayReport = require('../models/PmsDayReport');
const PmsBatch = require('../models/PmsBatch');
const Setting = require('../models/Setting');
const { logActivity } = require('../services/activity.service');
const planner = require('../services/pmsPlan.service');
const dayClose = require('../services/pmsDayClose.service');
const { hasDesk, round2, round3, dayToDate, isDayKey, isMonthKey } = require('../config/pms');

/**
 * Daily Production Report — one sheet per production day, as the plant keeps
 * it on paper. The production lines and retort cycles start from the day's
 * finished batches — one still being made comes on once it is posted (user,
 * 2026-12-19): the retort picked while a batch was made, and the batch report
 * production fills once it is posted (machine, kettle output, run time,
 * operators, retort cycles — user, 2026-12-15). Saving a batch report writes
 * it onto the day's sheet if one is already saved. The shift executive fills
 * in the rest. A record only: nothing here moves stock.
 */

// A day that is not on the calendar (2026-13-40) is refused, not a server error.
const isDay = isDayKey;
const SECTIONS = ['RM / Packing', 'Kitchen', 'Filling / Retort M/c', 'HK', 'Boiler'];
const minutes = (t) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t || '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : 0;
};
const sum = (list, pick) => list.reduce((s, x) => s + (Number(pick(x)) || 0), 0);
const nul = (v) => (v === undefined ? null : v);

const canEdit = (user) => hasDesk(user, 'production', 'planning', 'management');

/** Each line's kg filled and loss, and the sheet's totals. */
function workOut(doc) {
  for (const l of doc.lines) {
    l.runTime = runTime(l.machineStart, l.machineEnd) || l.runTime;
    l.totalKg = l.pouchQty !== null && l.pouchKg !== null ? round3(l.pouchQty * l.pouchKg) : null;
    l.lossKg = l.totalKg !== null && l.kettleKg !== null ? round3(l.kettleKg - l.totalKg) : null;
    l.lossPct = l.lossKg !== null && l.kettleKg > 0 ? round2((l.lossKg / l.kettleKg) * 100) : null;
  }
  // Units used = today's meter reading less the previous day's.
  const known = (v) => v !== null && v !== undefined;
  if (known(doc.power?.kwh) && known(doc.power?.prevKwh)) doc.power.perDay = round3(doc.power.kwh - doc.power.prevKwh);
  const counted = doc.lines.filter((l) => l.lossKg !== null);
  const kettle = sum(counted, (l) => l.kettleKg);
  const loss = sum(counted, (l) => l.lossKg);
  doc.totals = {
    kettleKg: round3(sum(doc.lines, (l) => l.kettleKg)),
    pouchQty: round3(sum(doc.lines, (l) => l.pouchQty)),
    totalKg: round3(sum(doc.lines, (l) => l.totalKg)),
    lossKg: round3(loss),
    lossPct: kettle > 0 ? round2((loss / kettle) * 100) : 0,
    pouchWastage: round3(sum(doc.lines, (l) => l.pouchWastage)),
    breakdownMinutes: sum(doc.breakdowns, (b) => minutes(b.hours)),
    manpower: sum(doc.manpower, (m) => m.count),
  };
  return doc;
}

const BATCH_FIELDS = 'number bomName plannedKg status outputs shift line date retort retortCycle report';

/** The day's finished batches, one sheet line per pouch size. */
async function dayBatches(day) {
  return PmsBatch.find({ date: dayToDate(day), status: 'posted' })
    .sort({ number: 1 })
    .select(`${BATCH_FIELDS} uses.item uses.qty`)
    .populate([{ path: 'outputs.item', select: 'name packGrams' }, { path: 'outputs.pouchItem', select: 'name unit type' }, { path: 'uses.item', select: 'name unit type' }])
    .lean();
}

/** What the day's summary says of a batch beyond its sheet lines. */
function detailsOf(b) {
  const outs = (b.outputs || []).filter((o) => o.item);
  return {
    _id: b._id, number: b.number, name: b.bomName, shift: b.shift || '', line: b.line || '', plannedKg: b.plannedKg,
    looseKg: round3(sum(outs.filter((o) => o.loose), (o) => o.goodQty)),
    rejected: sum(outs, (o) => o.rejectedQty), sample: sum(outs, (o) => o.sampleQty),
    reasons: [...new Set(outs.filter((o) => o.rejectedQty > 0).map((o) => o.rejectReason).filter(Boolean))].join(', '),
    reportFilled: Boolean(b.report?.at),
  };
}

/** Everything the day's finished batches used, empty pouches included. Quantities only, no cost. */
function materialOf(batches) {
  const out = new Map();
  const add = (item, qty) => {
    if (!item || !(qty > 0)) return;
    const id = String(item._id);
    const row = out.get(id) || { _id: id, name: item.name, unit: item.unit, type: item.type, qty: 0 };
    row.qty = round3(row.qty + qty);
    out.set(id, row);
  };
  for (const b of batches) {
    for (const u of b.uses || []) add(u.item, u.qty);
    for (const o of b.outputs || []) add(o.pouchItem, o.pouchQty);
  }
  const rank = { rm: 0, sfg: 1 };
  return [...out.values()].sort((a, b) => (rank[a.type] ?? 2) - (rank[b.type] ?? 2) || a.name.localeCompare(b.name));
}

/** Asked for or being made, not posted yet: these are not on the sheet. */
const UNFINISHED = ['requested', 'draft'];

// Loose material (ginger garlic paste for other recipes) is in no pouch: it has kilos, not a pouch size.
const gramsOf = (o) => (o.loose ? 0 : o.packGrams || o.item?.packGrams || 0);

/** A batch's sheet lines: one per pouch size, with its batch report's figures. */
function linesOf(batch) {
  const r = batch.report || {};
  const floor = {
    machine: r.machine || '', machineStart: r.machineStart || '', machineEnd: r.machineEnd || '', runTime: r.runTime || '', machineOperator: r.machineOperator || '',
    kettleOperator: r.kettleOperator || '', lot: r.lot || '',
  };
  const kettle = r.kettleKg ?? null;
  // Only the sizes that were filled: the recipe's other sizes have nothing to say.
  const outs = (batch.outputs || []).filter((o) => o.item && (o.goodQty || 0) + (o.rejectedQty || 0) + (o.sampleQty || 0) > 0);
  if (!outs.length) {
    return [{ batch: batch._id, ...floor, product: batch.bomName, batchNo: batch.number, pouchKg: null, kettleKg: kettle, batches: '1', pouchQty: null, pouchWastage: null, plannedKg: batch.plannedKg }];
  }
  // The kettle output is one weight for the batch; with more than one pouch
  // size it is shared out by the kg each size filled (my call).
  const filledKg = (o) => (((o.goodQty || 0) + (o.rejectedQty || 0) + (o.sampleQty || 0)) * (o.packGrams || o.item?.packGrams || 0)) / 1000;
  const allKg = outs.reduce((s, o) => s + filledKg(o), 0);
  return outs.map((o) => {
    const grams = gramsOf(o);
    return {
      batch: batch._id,
      ...floor,
      product: o.item.name,
      batchNo: batch.number,
      pouchKg: grams ? round3(grams / 1000) : null,
      // Weighed on the floor and written on the batch report.
      kettleKg: kettle === null ? null : outs.length === 1 ? kettle : allKg > 0 ? round3((kettle * filledKg(o)) / allKg) : null,
      batches: '1',
      pouchQty: o.loose ? null : (o.goodQty || 0) + (o.sampleQty || 0) || null,
      pouchWastage: o.rejectedQty || null,
      plannedKg: outs.length === 1 ? batch.plannedKg : null,
    };
  });
}

/**
 * A batch's retort cycles for the sheet: the ones on its batch report, else
 * the retort and cycle picked while it was made (times left to fill).
 */
function retortRowsOf(batch) {
  const outs = (batch.outputs || []).filter((o) => o.item);
  const sizeOf = (itemId) => outs.find((o) => String(o.item._id) === String(itemId)) || (outs.length === 1 ? outs[0] : null);
  const row = (c) => {
    const o = sizeOf(c.item);
    const grams = o ? gramsOf(o) : 0;
    return {
      retort: c.retort || '', cycleNo: c.cycleNo || '', product: o ? o.item.name : batch.bomName, batchNo: batch.number,
      pouchKg: grams ? round3(grams / 1000) : null, start: c.start || '', end: c.end || '', pouches: c.pouches ?? null,
    };
  };
  const cycles = batch.report?.cycles || [];
  if (cycles.length) return cycles.map(row);
  return batch.retort || batch.retortCycle ? [row({ retort: batch.retort, cycleNo: batch.retortCycle, item: null })] : [];
}

const LINE_FLOOR_KEYS = ['machine', 'kettleKg', 'machineStart', 'machineEnd', 'runTime', 'machineOperator', 'kettleOperator', 'lot'];
const blank = (v) => v === null || v === undefined || v === '';

/**
 * Writes a batch's report onto its day's sheet, when that sheet is already
 * saved (a sheet not saved yet starts from the batch reports anyway). The
 * batch's lines are rebuilt where they stood; a figure the report leaves
 * blank keeps what the sheet had. Its retort rows are replaced by the
 * report's cycles.
 */
async function syncBatchIntoDayReport(batchId) {
  const batch = await PmsBatch.findById(batchId).select(BATCH_FIELDS).populate('outputs.item', 'name packGrams').lean();
  if (!batch || batch.status !== 'posted') return null;
  const doc = await PmsDayReport.findOne({ date: batch.date.toISOString().slice(0, 10) });
  if (!doc) return null;
  const mine = (l) => String(l.batch || '') === String(batch._id) || l.batchNo === batch.number;
  const old = doc.lines.filter(mine);
  const fresh = linesOf(batch).map(({ plannedKg, ...l }) => {
    const was = old.find((x) => x.product === l.product);
    if (was) for (const k of LINE_FLOOR_KEYS) if (blank(l[k]) && !blank(was[k])) l[k] = was[k];
    return l;
  });
  const at = doc.lines.findIndex(mine);
  const lines = doc.lines.filter((l) => !mine(l)).map((l) => (l.toObject ? l.toObject() : l));
  lines.splice(at >= 0 ? at : lines.length, 0, ...fresh);
  doc.lines = lines;
  const cycles = retortRowsOf(batch);
  const ownRetort = (r) => r.batchNo === batch.number;
  if (batch.report?.cycles?.length || !doc.retort.some(ownRetort)) {
    const rAt = doc.retort.findIndex(ownRetort);
    const retort = doc.retort.filter((r) => !ownRetort(r)).map((r) => (r.toObject ? r.toObject() : r));
    retort.splice(rAt >= 0 ? rAt : retort.length, 0, ...cycles);
    doc.retort = retort;
  }
  workOut(doc);
  await doc.save();
  return doc;
}

/** A reversed batch was not made after all: it leaves its day's sheet, unless that day is closed. */
async function dropBatchFromDayReport(batch) {
  const day = batch.date.toISOString().slice(0, 10);
  const upTo = await dayClose.closedUpTo();
  if (upTo && day <= upTo) return null;
  const doc = await PmsDayReport.findOne({ date: day });
  if (!doc) return null;
  const mine = (l) => String(l.batch || '') === String(batch._id) || l.batchNo === batch.number;
  doc.lines = doc.lines.filter((l) => !mine(l));
  doc.retort = doc.retort.filter((r) => r.batchNo !== batch.number);
  workOut(doc);
  return doc.save();
}

/** The last meter reading written before a day, and the day it was read. */
async function lastReading(day) {
  const last = await PmsDayReport.findOne({ date: { $lt: day }, 'power.kwh': { $ne: null } }).sort({ date: -1 }).select('date power').lean();
  return last ? { date: last.date, prevKwh: last.power.kwh, prevKvarh: nul(last.power.kvarh), prevKvah: nul(last.power.kvah) } : null;
}

/** Names typed on earlier sheets, offered again so they are spelt the same way. */
async function suggestions() {
  const [recent, setting] = await Promise.all([
    PmsDayReport.find({}).sort({ date: -1 }).limit(60).select('lines retort boiler manpower breakdowns executive shift').lean(),
    Setting.getGlobal(),
  ]);
  const pick = (fn) => [...new Set(recent.flatMap(fn).map((s) => (s || '').trim()).filter(Boolean))].sort().slice(0, 60);
  return {
    machines: pick((r) => [...r.lines.map((l) => l.machine), ...r.breakdowns.map((b) => b.machine)]),
    operators: pick((r) => [...r.lines.flatMap((l) => [l.machineOperator, l.kettleOperator]), ...r.boiler.map((b) => b.operator)]),
    executives: pick((r) => [r.executive]),
    shifts: pick((r) => [r.shift, ...r.manpower.map((m) => m.shift), ...r.breakdowns.map((b) => b.shift)]),
    sections: [...new Set([...SECTIONS, ...pick((r) => r.manpower.map((m) => m.section))])],
    retorts: [...new Set([...(setting.pms.retorts || []), ...pick((r) => (r.retort || []).map((x) => x.retort))])],
  };
}

// GET /api/pms/day-reports?month=YYYY-MM — every day of the month that has a
// sheet or a batch; `batches` are the finished ones, `making` the rest.
const listDayReports = asyncHandler(async (req, res) => {
  const today = planner.today();
  const month = isMonthKey(req.query.month) ? req.query.month : today.slice(0, 7);
  const days = planner.daysOf(month);
  const [reports, batches] = await Promise.all([
    PmsDayReport.find({ date: { $gte: days[0], $lte: days[days.length - 1] } }).select('date shift executive totals lines.batchNo updatedAt updatedBy').populate('updatedBy', 'name').lean(),
    PmsBatch.aggregate([
      { $match: { status: { $in: [...UNFINISHED, 'posted'] }, date: { $gte: dayToDate(days[0]), $lte: dayToDate(days[days.length - 1]) } } },
      { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$date' } }, done: { $sum: { $cond: [{ $eq: ['$status', 'posted'] }, 1, 0] } }, n: { $sum: 1 } } },
    ]),
  ]);
  const byDay = new Map(reports.map((r) => [r.date, r]));
  const count = new Map(batches.map((b) => [b._id, { done: b.done, making: b.n - b.done }]));
  const rows = days
    .filter((d) => d <= today && (byDay.has(d) || count.has(d)))
    .reverse()
    .map((d) => {
      const r = byDay.get(d);
      return {
        date: d,
        batches: count.get(d)?.done || 0,
        making: count.get(d)?.making || 0,
        report: r ? { shift: r.shift, executive: r.executive, totals: r.totals, lines: r.lines.length, updatedAt: r.updatedAt, updatedBy: r.updatedBy?.name || '' } : null,
      };
    });
  res.json({ success: true, data: rows, meta: { month, today, canEdit: canEdit(req.user) } });
});

// GET /api/pms/day-reports/:date — the saved sheet, or a fresh one started
// from the day's finished batches.
const getDayReport = asyncHandler(async (req, res) => {
  const day = req.params.date;
  if (!isDay(day)) throw ApiError.badRequest('Date must be YYYY-MM-DD');
  if (day > planner.today()) throw ApiError.badRequest('That day has not come yet');
  const [saved, batches, making, before, hints] = await Promise.all([
    PmsDayReport.findOne({ date: day }).populate('updatedBy', 'name').lean(),
    dayBatches(day),
    PmsBatch.find({ date: dayToDate(day), status: { $in: UNFINISHED } }).sort({ number: 1 }).select('number bomName status').lean(),
    lastReading(day),
    suggestions(),
  ]);
  const onSheet = new Set((saved?.lines || []).map((l) => l.batchNo));
  const report = saved || {
    date: day,
    shift: '',
    executive: '',
    lines: batches.flatMap(linesOf),
    retort: batches.flatMap(retortRowsOf),
    boiler: [{ start: '', stop: '', briquetKg: null, operator: '' }],
    manpower: SECTIONS.map((section) => ({ section, count: null, shift: '', activities: '' })),
    power: { prevKwh: null, prevKvarh: null, prevKvah: null, kwh: null, kvarh: null, kvah: null, pfInst: null, pfCommon: null, perDay: null },
    breakdowns: [],
    note: '',
  };
  // The previous day's reading is already on that day's report, so it is not
  // asked for twice. It can be changed, and is kept when this sheet is saved.
  const power = report.power || {};
  const noneBefore = ['prevKwh', 'prevKvarh', 'prevKvah', 'perDay'].every((k) => power[k] === null || power[k] === undefined);
  if (before && noneBefore) report.power = { ...power, prevKwh: before.prevKwh, prevKvarh: before.prevKvarh, prevKvah: before.prevKvah };
  res.json({
    success: true,
    data: {
      report,
      readOn: before?.date || '', // the day the last reading was taken
      details: batches.map(detailsOf),
      material: materialOf(batches),
      exists: Boolean(saved),
      batches: batches.map((b) => ({ _id: b._id, number: b.number, bomName: b.bomName, status: b.status, plannedKg: b.plannedKg })),
      // Still being made: they come onto the sheet once they are posted.
      making: making.map((b) => ({ _id: b._id, number: b.number, bomName: b.bomName, status: b.status })),
      // Finished batches of the day not on the saved sheet yet, ready to add.
      missing: saved ? batches.filter((b) => !onSheet.has(b.number)).flatMap(linesOf) : [],
      missingRetort: saved ? batches.filter((b) => !onSheet.has(b.number)).flatMap(retortRowsOf) : [],
    },
    meta: { canEdit: canEdit(req.user), hints, today: planner.today() },
  });
});

// PUT /api/pms/day-reports/:date
const saveDayReport = asyncHandler(async (req, res) => {
  const day = req.params.date;
  if (!isDay(day)) throw ApiError.badRequest('Date must be YYYY-MM-DD');
  if (day > planner.today()) throw ApiError.badRequest('That day has not come yet');
  await dayClose.assertDayOpen(day);
  const b = req.body;
  const clean = (row, keys) => Object.fromEntries(keys.map((k) => [k, nul(row[k])]));
  const fields = {
    shift: b.shift,
    executive: b.executive,
    note: b.note,
    lines: b.lines
      .map((l) => clean(l, ['batch', 'machine', 'product', 'batchNo', 'pouchKg', 'kettleKg', 'batches', 'pouchQty', 'machineStart', 'machineEnd', 'runTime', 'machineOperator', 'kettleOperator', 'pouchWastage', 'lot']))
      .filter((l) => l.product || l.batchNo || l.machine || l.kettleKg !== null || l.pouchQty !== null),
    retort: b.retort.map((r) => clean(r, ['retort', 'cycleNo', 'product', 'batchNo', 'pouchKg', 'start', 'end', 'pouches'])).filter((r) => Object.values(r).some((v) => v !== null && v !== '')),
    boiler: b.boiler.map((r) => clean(r, ['start', 'stop', 'briquetKg', 'operator'])).filter((r) => Object.values(r).some((v) => v !== null && v !== '')),
    manpower: b.manpower.map((r) => clean(r, ['section', 'count', 'shift', 'activities'])).filter((r) => r.section || r.count !== null),
    power: clean(b.power, ['prevKwh', 'prevKvarh', 'prevKvah', 'kwh', 'kvarh', 'kvah', 'pfInst', 'pfCommon', 'perDay']),
    breakdowns: b.breakdowns.map((r) => clean(r, ['shift', 'machine', 'hours', 'details'])).filter((r) => Object.values(r).some((v) => v !== null && v !== '')),
  };
  for (const [now, was, label] of [['kwh', 'prevKwh', 'KWH'], ['kvarh', 'prevKvarh', 'KVARH'], ['kvah', 'prevKvah', 'KVAH']]) {
    const p = fields.power;
    if (p[now] !== null && p[was] !== null && p[now] < p[was]) {
      throw ApiError.badRequest(`Power: today's ${label} reading (${p[now]}) is less than the previous day's (${p[was]}). Check both readings`);
    }
  }
  let doc = await PmsDayReport.findOne({ date: day });
  let fresh = !doc;
  if (!doc) doc = new PmsDayReport({ date: day, createdBy: req.user._id });
  Object.assign(doc, fields, { updatedBy: req.user._id });
  workOut(doc);
  try {
    await doc.save();
  } catch (err) {
    // Two first saves of the day at once: one sheet per day (unique date), so
    // the second writes onto the sheet the first just made.
    if (!(fresh && err.code === 11000)) throw err;
    doc = await PmsDayReport.findOne({ date: day });
    if (!doc) throw err;
    fresh = false;
    Object.assign(doc, fields, { updatedBy: req.user._id });
    workOut(doc);
    await doc.save();
  }
  if (fresh) {
    await logActivity({
      userId: req.user._id, action: 'PMS_DAY_REPORT_SAVED', entity: 'PmsDayReport', entityId: doc._id,
      details: `Daily production report for ${day} started`, ip: req.ip,
    });
  }
  res.json({ success: true, message: 'Report saved', data: doc });
});

module.exports = { listDayReports, getDayReport, saveDayReport, syncBatchIntoDayReport, dropBatchFromDayReport, suggestions };

const PmsDayClose = require('../models/PmsDayClose');
const PmsBatch = require('../models/PmsBatch');
const PmsDayReport = require('../models/PmsDayReport');
const PmsMove = require('../models/PmsMove');
const ApiError = require('../utils/ApiError');
const { istDateKey, istDateLabel } = require('../utils/istDate');
const { dayToDate, isDayKey } = require('../config/pms');

/**
 * Closing the plant for the day (user, 2026-12-15): management closes a day
 * once its production work is finished, and the day is locked — nothing can
 * be dated on it or on any day before it. Management can reopen it.
 *
 * The close is blocked while production work of that day is still open
 * (user's answer, 2026-12-15: "Block the close"): material asked for and not
 * given, batches started and not posted, batch reports not filled, and the
 * Daily Production Report of a day that made batches. Work of the other desks
 * (indents, orders, deliveries in QC…) runs over days and is only listed, as
 * carried to the next day.
 */

const DAY_MS = 86400000;
const shiftDay = (day, n) => new Date(dayToDate(day).getTime() + n * DAY_MS).toISOString().slice(0, 10);
const nextDay = (day) => shiftDay(day, 1);
const prevDay = (day) => shiftDay(day, -1);
const dayLabel = (day) => istDateLabel(dayToDate(day));
const today = () => istDateKey(new Date());

/** The last day the plant is closed up to ('' = no day closed). */
async function closedUpTo() {
  const last = await PmsDayClose.findOne({ status: 'closed' }).sort({ day: -1 }).select('day').lean();
  return last?.day || '';
}

/**
 * Refuses an entry dated on a closed day. `when` is a 'YYYY-MM-DD' day or an
 * instant (stock moves are dated when they are posted).
 */
async function assertDayOpen(when) {
  const day = typeof when === 'string' && isDayKey(when) ? when : istDateKey(when || new Date());
  const upTo = await closedUpTo();
  if (!upTo || day > upTo) return;
  if (day === today()) {
    throw ApiError.badRequest(
      `The plant is closed for today (${dayLabel(day)}) — nothing more can be entered for today. Management can reopen the day if something was missed.`
    );
  }
  throw ApiError.badRequest(
    `${dayLabel(day)} is closed — the plant is closed up to ${dayLabel(upTo)}, so nothing can be dated on that day. Management can reopen it if something was missed.`
  );
}

const batchRow = (b) => ({ _id: b._id, number: b.number, name: b.bomName, date: istDateKey(b.date), to: `/plant/batches/${b._id}` });

/**
 * Production work that stops `day` from being closed. Open batches count
 * whatever their date up to `day`; reports only for the days this close
 * covers (the days after the last closed day).
 */
async function blockersFor(day, upTo) {
  const end = dayToDate(nextDay(day));
  const range = upTo ? { $gte: dayToDate(nextDay(upTo)), $lt: end } : { $lt: end };
  const fields = 'number bomName date';
  const [requested, drafts, reports, posted] = await Promise.all([
    PmsBatch.find({ status: 'requested', date: { $lt: end } }).select(fields).sort({ date: 1, number: 1 }).lean(),
    PmsBatch.find({ status: 'draft', date: { $lt: end } }).select(fields).sort({ date: 1, number: 1 }).lean(),
    PmsBatch.find({ status: 'posted', 'report.at': null, date: range }).select(fields).sort({ date: 1, number: 1 }).lean(),
    PmsBatch.find({ status: 'posted', date: range }).select('date').lean(),
  ]);
  const madeOn = [...new Set(posted.map((b) => istDateKey(b.date)))].sort();
  const saved = new Set((await PmsDayReport.find({ date: { $in: madeOn } }).select('date').lean()).map((r) => r.date));
  const sheets = madeOn.filter((d) => !saved.has(d));

  return [
    {
      key: 'material_requests',
      desk: 'stores',
      label: 'Material asked for, not given yet',
      hint: 'The RM store gives the material or says why it cannot — or production cancels the batch.',
      to: '/plant/material-requests',
      rows: requested.map(batchRow),
    },
    {
      key: 'batches_draft',
      desk: 'production',
      label: 'Batches started, not posted',
      hint: 'Post each batch, or cancel it — material not used goes back to the RM store.',
      to: '/plant/batches?tab=draft',
      rows: drafts.map(batchRow),
    },
    {
      key: 'batch_reports',
      desk: 'production',
      label: 'Batch reports not filled',
      hint: 'Kettle output, machine, operators and retort cycles of each posted batch.',
      to: '/plant/batches?tab=report',
      rows: reports.map(batchRow),
    },
    {
      key: 'day_reports',
      desk: 'production',
      label: 'Daily Production Report not saved',
      hint: 'Open the day’s sheet, check what the batches filled in and save it.',
      to: sheets.length ? `/plant/day-report/${sheets[0]}` : '/plant/day-report',
      rows: sheets.map((d) => ({ _id: d, number: dayLabel(d), name: 'Daily Production Report', date: d, to: `/plant/day-report/${d}` })),
    },
  ]
    .filter((b) => b.rows.length)
    .map((b) => ({ ...b, count: b.rows.length }));
}

/** The papers that moved stock between `from` and `day`, by kind. */
async function summaryFor(from, day) {
  const rows = await PmsMove.aggregate([
    { $match: { dayKey: { $gte: from || day, $lte: day }, reversal: false } },
    { $group: { _id: { t: '$docType', d: '$docId' } } },
    { $group: { _id: '$_id.t', papers: { $sum: 1 } } },
    { $sort: { papers: -1, _id: 1 } },
  ]);
  return rows.map((r) => ({ docType: r._id, papers: r.papers }));
}

/** What the other desks still have open — carried to the next day. */
async function carriedOver() {
  const SKIP = ['material_requests', 'batches_draft', 'batch_reports', 'day_close'];
  const all = await require('./pmsTasks.service').everyDesk();
  return all.filter((t) => !SKIP.includes(t.key));
}

/** The first day a close on `day` would cover. */
function coverFrom(upTo, goLive) {
  if (upTo) return nextDay(upTo);
  return goLive || '';
}

module.exports = {
  closedUpTo, assertDayOpen, blockersFor, summaryFor, carriedOver, coverFrom,
  nextDay, prevDay, dayLabel, today,
};

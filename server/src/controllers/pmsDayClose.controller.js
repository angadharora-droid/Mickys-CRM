const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../utils/ApiError');
const PmsDayClose = require('../models/PmsDayClose');
const Setting = require('../models/Setting');
const { logActivity } = require('../services/activity.service');
const stock = require('../services/pmsStock.service');
const close = require('../services/pmsDayClose.service');
const { hasDesk, isDayKey } = require('../config/pms');

/**
 * Close the plant for the day: one sheet that shows what is still open, and
 * management's button that closes the day once production work is finished.
 * See services/pmsDayClose.service for the rules.
 */

const byName = { path: 'closedBy reopenedBy history.by', select: 'name' };

// GET /api/pms/day-close?day=YYYY-MM-DD — the day's close sheet (default today).
const getDayClose = asyncHandler(async (req, res) => {
  const today = close.today();
  const day = isDayKey(req.query.day) && req.query.day <= today ? req.query.day : today;
  const [setting, upTo, history] = await Promise.all([
    Setting.getGlobal(),
    close.closedUpTo(),
    PmsDayClose.find({}).sort({ day: -1 }).limit(30).populate(byName).lean(),
  ]);
  const goLive = setting.pms.goLiveDate || '';
  const isClosed = Boolean(upTo) && day <= upTo;
  // A day inside a close that covered several days shows that close.
  const record = isClosed
    ? await PmsDayClose.findOne({ status: 'closed', day: { $gte: day } }).sort({ day: 1 }).populate(byName).lean()
    : await PmsDayClose.findOne({ day }).populate(byName).lean();
  const from = isClosed ? record?.from || day : close.coverFrom(upTo, goLive);

  const [blockers, carried, summary] = isClosed
    ? [[], record?.carried || [], record?.summary || []]
    : await Promise.all([close.blockersFor(day, upTo), close.carriedOver(), close.summaryFor(from, day)]);

  res.json({
    success: true,
    data: {
      today,
      day,
      goLiveDate: goLive,
      closedUpTo: upTo,
      isClosed,
      from,
      record,
      blockers,
      carried,
      summary,
      history,
    },
    meta: {
      canClose: hasDesk(req.user, 'management'),
      // The first day that can still be closed, for the date picker.
      firstOpen: close.coverFrom(upTo, goLive),
    },
  });
});

// POST /api/pms/day-close { day, note } — management closes the plant up to that day.
const closeDay = asyncHandler(async (req, res) => {
  const { day, note = '' } = req.body;
  const today = close.today();
  if (day > today) throw ApiError.badRequest('A day can be closed only once it has started — pick today or an earlier day');
  const setting = await Setting.getGlobal();
  const goLive = setting.pms.goLiveDate;
  if (!goLive) throw ApiError.badRequest('The plant is not live yet — post the opening stock first');
  if (day < goLive) throw ApiError.badRequest(`The plant went live on ${close.dayLabel(goLive)} — there is nothing to close before that`);

  // In the stock queue: nothing can post while the day is being closed.
  const doc = await stock.withStockLock(async () => {
    const upTo = await close.closedUpTo();
    if (upTo && day <= upTo) throw ApiError.conflict(`${close.dayLabel(day)} is already closed`);
    const blockers = await close.blockersFor(day, upTo);
    if (blockers.length) {
      throw ApiError.badRequest(`Finish these first: ${blockers.map((b) => `${b.label.toLowerCase()} (${b.count})`).join('; ')}`);
    }
    const from = close.coverFrom(upTo, goLive);
    const [summary, carried] = await Promise.all([close.summaryFor(from, day), close.carriedOver()]);
    const now = new Date();
    const record = (await PmsDayClose.findOne({ day })) || new PmsDayClose({ day });
    Object.assign(record, {
      from, status: 'closed', closedBy: req.user._id, closedAt: now, note,
      summary, carried: carried.map(({ key, label, count }) => ({ key, label, count })),
    });
    record.history.push({ action: 'closed', by: req.user._id, at: now, note });
    await record.save();
    return record;
  });

  const span = doc.from && doc.from < day ? `${close.dayLabel(doc.from)} to ${close.dayLabel(day)}` : close.dayLabel(day);
  await logActivity({
    userId: req.user._id, action: 'PMS_DAY_CLOSED', entity: 'PmsDayClose', entityId: doc._id,
    details: `Closed the plant for ${span}${note ? ` — ${note}` : ''}`, ip: req.ip,
  });
  res.json({
    success: true,
    message: `The plant is closed for ${span}. Nothing more can be entered for ${doc.from && doc.from < day ? 'those days' : 'that day'}.`,
    data: doc,
  });
});

// POST /api/pms/day-close/reopen { day, note } — management opens a closed day
// again; every closed day after it opens too.
const reopenDay = asyncHandler(async (req, res) => {
  const { day, note } = req.body;
  const done = await stock.withStockLock(async () => {
    const upTo = await close.closedUpTo();
    if (!upTo || day > upTo) throw ApiError.badRequest(`${close.dayLabel(day)} is not closed`);
    const records = await PmsDayClose.find({ status: 'closed', day: { $gte: day } }).sort({ day: 1 });
    const now = new Date();
    for (const r of records) {
      Object.assign(r, { status: 'reopened', reopenedBy: req.user._id, reopenedAt: now, reopenNote: note });
      r.history.push({ action: 'reopened', by: req.user._id, at: now, note });
      await r.save();
    }
    return { records, upTo, nowUpTo: await close.closedUpTo() };
  });

  const span = done.upTo > day ? `${close.dayLabel(day)} to ${close.dayLabel(done.upTo)}` : close.dayLabel(day);
  await logActivity({
    userId: req.user._id, action: 'PMS_DAY_REOPENED', entity: 'PmsDayClose', entityId: done.records[0]?._id,
    details: `Reopened the plant for ${span} — ${note}`, ip: req.ip,
  });
  res.json({
    success: true,
    message: `The plant is open again for ${span}. Close it again once the missed entries are in.`,
    data: { closedUpTo: done.nowUpTo },
  });
});

module.exports = { getDayClose, closeDay, reopenDay };

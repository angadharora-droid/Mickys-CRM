const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../utils/ApiError');
const PmsPlan = require('../models/PmsPlan');
const PmsItem = require('../models/PmsItem');
const PmsIndent = require('../models/PmsIndent');
const PmsBatch = require('../models/PmsBatch');
const PmsBom = require('../models/PmsBom');
const Setting = require('../models/Setting');
const { logActivity } = require('../services/activity.service');
const stock = require('../services/pmsStock.service');
const planner = require('../services/pmsPlan.service');
const { istDateLabel } = require('../utils/istDate');
const { hasDesk, canSeeCost, round3, dayToDate, isDayKey } = require('../config/pms');

/**
 * The monthly plan: planning prepares it around the 25th, management
 * approves it, and approving raises the indent to purchase. The working is in
 * services/pmsPlan.service.js.
 */

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const kgText = (n) => `${round3(n).toLocaleString('en-IN')} kg`;

const PLAN_REFS = [
  { path: 'products.item', select: 'code name unit type' },
  { path: 'materials.item', select: 'code name unit type' },
  { path: 'purchaseIndent', select: 'number status lines.qty lines.orderedQty' },
  { path: 'createdBy', select: 'name' },
  { path: 'submittedBy', select: 'name' },
  { path: 'decidedBy', select: 'name' },
  { path: 'dayDecisions.by', select: 'name' },
];

const planMeta = (user) => ({
  canPlan: hasDesk(user, 'planning', 'management'),
  canApprove: hasDesk(user, 'management'),
  canAsk: hasDesk(user, 'production', 'planning', 'management'),
  showCost: canSeeCost(user),
});

/** The plan as a desk sees it: money only for the desks that work with it. */
function presentPlan(doc, user) {
  const o = doc.toObject ? doc.toObject() : doc;
  const showCost = canSeeCost(user);
  const indent = o.purchaseIndent && o.purchaseIndent.number
    ? {
        _id: o.purchaseIndent._id, number: o.purchaseIndent.number, status: o.purchaseIndent.status,
        lines: o.purchaseIndent.lines.length,
        ordered: o.purchaseIndent.lines.filter((l) => l.orderedQty + 0.0005 >= l.qty).length,
      }
    : null;
  return {
    ...o,
    monthLabel: planner.monthLabel(o.month),
    historyLabels: (o.historyMonths || []).map((m) => planner.monthLabel(m).slice(0, 3)),
    purchaseIndent: indent,
    materials: o.materials.map((m) => (showCost ? m : { ...m, rate: undefined, value: undefined })),
    totals: showCost ? o.totals : { ...o.totals, toBuyValue: undefined },
    dayEndFeed: undefined,
    dayDecisions: undefined,
    dayStates: Object.fromEntries(planner.dayStates(o)),
    fedDays: (o.dayEndFeed || []).length,
  };
}

/** A short line for the list. */
const summary = (doc, user) => {
  const o = doc.toObject ? doc.toObject() : doc;
  return {
    _id: o._id, number: o.number, month: o.month, monthLabel: planner.monthLabel(o.month), status: o.status, note: o.note,
    returnNote: o.returnNote,
    totals: canSeeCost(user) ? o.totals : { ...o.totals, toBuyValue: undefined },
    warnings: (o.warnings || []).length,
    createdBy: o.createdBy, submittedAt: o.submittedAt, decidedBy: o.decidedBy, decidedAt: o.decidedAt,
    purchaseIndent: o.purchaseIndent?.number ? { _id: o.purchaseIndent._id, number: o.purchaseIndent.number, status: o.purchaseIndent.status } : null,
  };
};

const livePlanFor = (month) => PmsPlan.findOne({ month, status: { $ne: 'cancelled' } });

// GET /api/pms/plans
const listPlans = asyncHandler(async (req, res) => {
  const docs = (await PmsPlan.find({}).sort({ month: -1, createdAt: -1 }).limit(60).populate(PLAN_REFS)).map(planner.inKilos);
  const now = planner.currentMonth();
  // The months a plan can be started for: this one and the three after it.
  const months = [];
  for (let i = 0; i <= 3; i += 1) {
    const month = planner.addMonths(now, i);
    const taken = docs.find((d) => d.month === month && d.status !== 'cancelled');
    months.push({ month, label: planner.monthLabel(month), plan: taken ? { _id: taken._id, number: taken.number, status: taken.status } : null });
  }
  const next = months[1];
  res.json({
    success: true,
    data: docs.map((d) => summary(d, req.user)),
    meta: {
      ...planMeta(req.user),
      months,
      // From the 25th the plan for next month is due.
      due: Number(planner.today().slice(8)) >= 25 && !next.plan ? next : null,
      pending: docs.filter((d) => d.status === 'pending').length,
    },
  });
});

/** `asStored`: the days are not counted yet, for a save that brings its own kilos (see countDays). */
async function loadPlan(id, { asStored = false } = {}) {
  const doc = await PmsPlan.findById(id);
  if (!doc) throw ApiError.notFound('Plan not found');
  planner.inKilos(doc);
  // A draft made in pouches opens in kilos, the way plans are made now (user,
  // 2026-12-19). Saved with the planner's next change.
  if (doc.status === 'draft' && doc.recipes.some((r) => r.makeKg === null)) await planner.workOut(doc);
  if (!asStored) await planner.countDays(doc);
  return doc;
}

/** A page left open since the plan was made in pouches would lose what was typed on it. */
function assertInKilos(body) {
  if (body.products) throw ApiError.badRequest('The plan is made in kilos now. Refresh this page, then type the kilos');
}

async function respond(res, doc, user, message, status = 200) {
  await doc.populate(PLAN_REFS);
  const [live, setting] = await Promise.all([planner.progress(doc), Setting.getGlobal()]);
  res.status(status).json({
    success: true,
    message,
    data: { ...presentPlan(doc, user), progress: live, calendar: planner.daysOf(doc.month).map((d) => ({ date: d, off: planner.isSunday(d) })) },
    meta: {
      ...planMeta(user), today: planner.today(), feedsDayEnd: Boolean(setting.pms.planFeedsDayEnd), maxCookKg: setting.pms.maxCookKg || 0,
    },
  });
}

// GET /api/pms/plans/:id
const getPlan = asyncHandler(async (req, res) => {
  await respond(res, await loadPlan(req.params.id), req.user);
});

// POST /api/pms/plans — start the plan for a month: sales, orders, stock and a
// suggestion to look at; what to make is empty until the planner fills it in.
const startPlan = asyncHandler(async (req, res) => {
  const { month, note } = req.body;
  const now = planner.currentMonth();
  if (month < now) throw ApiError.badRequest(`${planner.monthLabel(month)} is over — a plan is made for this month or one ahead`);
  if (month > planner.addMonths(now, 3)) throw ApiError.badRequest('That is too far ahead — plan at most three months out');

  // Checked and saved in one queue: two taps at once must not make two plans for the month.
  const doc = await stock.withStockLock(async () => {
    const taken = await livePlanFor(month);
    if (taken) throw ApiError.badRequest(`${taken.number} is already the plan for ${planner.monthLabel(month)} — open that one`);
    const plan = new PmsPlan({ number: await stock.nextNumber('PLN'), month, note, createdBy: req.user._id });
    await planner.workOut(plan);
    await plan.save();
    return plan;
  });
  await logActivity({
    userId: req.user._id, action: 'PMS_PLAN_STARTED', entity: 'PmsPlan', entityId: doc._id,
    details: `Started ${doc.number}, the production plan for ${planner.monthLabel(month)}`, ip: req.ip,
  });
  await respond(res, doc, req.user, `${doc.number} started for ${planner.monthLabel(month)}`, 201);
});

// PUT /api/pms/plans/:id — save what the planner typed and work the figures
// out again from the live stock.
const savePlan = asyncHandler(async (req, res) => {
  const doc = await loadPlan(req.params.id, { asStored: true });
  if (doc.status !== 'draft') throw ApiError.badRequest(doc.status === 'pending' ? 'This plan is with management — it cannot be changed until it comes back' : 'This plan is closed');
  assertInKilos(req.body);
  if (req.body.note !== undefined) doc.note = req.body.note;
  await planner.workOut(doc, req.body);
  await planner.countDays(doc);
  await doc.save();
  await respond(res, doc, req.user, 'Plan saved');
});

// POST /api/pms/plans/:id/submit — to management.
const submitPlan = asyncHandler(async (req, res) => {
  const doc = await loadPlan(req.params.id, { asStored: true });
  if (doc.status !== 'draft') throw ApiError.badRequest('This plan has already been sent');
  assertInKilos(req.body);
  if (req.body.note !== undefined) doc.note = req.body.note;
  await planner.workOut(doc, req.body);
  await planner.countDays(doc);
  if (!(doc.totals.kg > 0)) {
    await doc.save();
    throw ApiError.badRequest('There is nothing to make on this plan — fill in what to make first');
  }
  doc.status = 'pending';
  doc.submittedBy = req.user._id;
  doc.submittedAt = new Date();
  doc.returnNote = '';
  await doc.save();
  await logActivity({
    userId: req.user._id, action: 'PMS_PLAN_SUBMITTED', entity: 'PmsPlan', entityId: doc._id,
    details: `Sent ${doc.number} (${planner.monthLabel(doc.month)}) for approval — ${kgText(doc.totals.kg)} to cook`, ip: req.ip,
  });
  await respond(res, doc, req.user, `${doc.number} sent to management`);
});

/** The indent to purchase for everything the plan is short of. */
async function raisePurchaseIndent(doc, user) {
  const short = doc.materials.filter((m) => m.toBuy > 0);
  if (!short.length) return null;
  const buyable = new Set(
    (await PmsItem.find({ _id: { $in: short.map((m) => m.item) }, type: { $in: ['rm', 'pm'] }, isActive: true }).select('_id').lean()).map((i) => String(i._id))
  );
  const lines = short.filter((m) => buyable.has(String(m.item))).map((m) => ({ item: m.item, qty: round3(m.toBuy), note: '' }));
  if (!lines.length) return null;
  const first = `${doc.month}-01`;
  const neededBy = first > planner.today() ? first : planner.today();
  return PmsIndent.create({
    number: await stock.nextNumber('IND'),
    kind: 'purchase',
    source: 'plan',
    neededBy: dayToDate(neededBy),
    note: `Monthly plan ${doc.number} — ${planner.monthLabel(doc.month)}`,
    lines,
    raisedBy: user._id,
    // Management approved the plan this indent comes from, so it needs no second approval.
    approval: { by: user._id, at: new Date(), note: 'Approved with the monthly plan' },
  });
}

// POST /api/pms/plans/:id/approve — management agrees; the indent goes to purchase.
const approvePlan = asyncHandler(async (req, res) => {
  // One queue: approving twice at once would raise the purchase indent twice.
  const { doc, indent } = await stock.withStockLock(async () => {
    const plan = await loadPlan(req.params.id);
    if (plan.status !== 'pending') throw ApiError.badRequest('This plan is not waiting for approval');
    const raised = await raisePurchaseIndent(plan, req.user);
    plan.status = 'approved';
    plan.purchaseIndent = raised?._id || null;
    plan.decidedBy = req.user._id;
    plan.decidedAt = new Date();
    plan.decisionNote = req.body.note || '';
    await planner.feedDayEnd(plan, req.user);
    await plan.save();
    return { doc: plan, indent: raised };
  });
  await logActivity({
    userId: req.user._id, action: 'PMS_PLAN_APPROVED', entity: 'PmsPlan', entityId: doc._id,
    details: `Approved ${doc.number} (${planner.monthLabel(doc.month)})${indent ? ` — ${indent.number} raised for ${plural(indent.lines.length, 'item')}` : ''}`, ip: req.ip,
  });
  await respond(
    res, doc, req.user,
    indent ? `${doc.number} approved — ${indent.number} sent to purchase for ${plural(indent.lines.length, 'item')}` : `${doc.number} approved — nothing needs buying`
  );
});

// POST /api/pms/plans/:id/return — back to the planner with a reason.
const returnPlan = asyncHandler(async (req, res) => {
  const doc = await loadPlan(req.params.id);
  if (doc.status !== 'pending') throw ApiError.badRequest('This plan is not waiting for approval');
  if (!req.body.note) throw ApiError.badRequest('Say what should change');
  doc.status = 'draft';
  doc.returnNote = req.body.note;
  await doc.save();
  await logActivity({
    userId: req.user._id, action: 'PMS_PLAN_RETURNED', entity: 'PmsPlan', entityId: doc._id,
    details: `Sent ${doc.number} (${planner.monthLabel(doc.month)}) back for changes — ${doc.returnNote}`, ip: req.ip,
  });
  await respond(res, doc, req.user, `${doc.number} sent back for changes`);
});

// POST /api/pms/plans/:id/cancel — the planner while it is theirs, management
// once it is approved. Papers already raised from it stay as they are.
const cancelPlan = asyncHandler(async (req, res) => {
  const doc = await loadPlan(req.params.id);
  if (doc.status === 'cancelled') throw ApiError.badRequest('This plan is already cancelled');
  if (doc.status === 'approved' && !hasDesk(req.user, 'management')) throw ApiError.forbidden('Only management can cancel an approved plan');
  if (doc.status === 'approved' && !req.body.note) throw ApiError.badRequest('Say why the approved plan is being cancelled');
  const wasApproved = doc.status === 'approved';
  doc.status = 'cancelled';
  doc.decidedBy = req.user._id;
  doc.decidedAt = new Date();
  doc.decisionNote = req.body.note || '';
  await planner.feedDayEnd(doc, req.user); // takes its day targets off the Day End Report
  await doc.save();
  const raised = wasApproved && doc.purchaseIndent ? await PmsIndent.findById(doc.purchaseIndent).select('number status').lean() : null;
  await logActivity({
    userId: req.user._id, action: 'PMS_PLAN_CANCELLED', entity: 'PmsPlan', entityId: doc._id,
    details: `Cancelled ${doc.number} (${planner.monthLabel(doc.month)})`, ip: req.ip,
  });
  const indent = raised?.status === 'open' ? raised.number : '';
  await respond(res, doc, req.user, indent ? `${doc.number} cancelled — ${indent} is still open with purchase, close it there if it should not be bought` : `${doc.number} cancelled`);
});

/** Days of an approved plan management has not agreed to yet. */
const waitingDays = (doc) => [...planner.dayStates(doc)].filter(([, s]) => s.status === 'waiting').map(([date]) => date);

/** The days can be moved while the planner works on the plan, and once it is approved. */
function assertDaysOpen(doc) {
  if (!['draft', 'approved'].includes(doc.status)) {
    throw ApiError.badRequest(doc.status === 'pending' ? 'This plan is with management — the day targets can be moved once it is back' : 'This plan is closed');
  }
}

// POST /api/pms/plans/:id/spread — the planner asks for the kilos to be spread
// over the working days, in place of the days as they stand. Allowed on an
// approved plan too: the month's quantities are fixed, the days are not.
const spreadPlan = asyncHandler(async (req, res) => {
  const doc = await loadPlan(req.params.id);
  assertDaysOpen(doc);
  if (doc.month < planner.currentMonth()) throw ApiError.badRequest(`${planner.monthLabel(doc.month)} is over`);
  await planner.spreadDays(doc);
  // Management's own days need no second look, as with its indents.
  const own = doc.status === 'approved' && hasDesk(req.user, 'management');
  if (own) planner.decideDays(doc, waitingDays(doc).filter((d) => d >= planner.today()), 'approved', req.user);
  if (doc.status === 'approved') await planner.feedDayEnd(doc, req.user);
  await doc.save();
  // The day targets of an approved plan are what the floor works to: a change is recorded.
  if (doc.status === 'approved') {
    await logActivity({
      userId: req.user._id, action: 'PMS_PLAN_DAYS_MOVED', entity: 'PmsPlan', entityId: doc._id,
      details: `Spread the days again on approved ${doc.number} (${planner.monthLabel(doc.month)})`, ip: req.ip,
    });
  }
  const waiting = waitingDays(doc).length;
  await respond(res, doc, req.user, `Spread over the working days of the month${waiting ? ` — ${plural(waiting, 'day')} waiting for management to approve` : ''}`);
});

// PUT /api/pms/plans/:id/days/:date — everything cooked on one day (user,
// 2026-12-19: a daily plan). Only that day changes; the others stay.
const saveDay = asyncHandler(async (req, res) => {
  const { date } = req.params;
  const doc = await loadPlan(req.params.id);
  assertDaysOpen(doc);
  if (!planner.daysOf(doc.month).includes(date)) throw ApiError.badRequest(`That day is not in ${planner.monthLabel(doc.month)}`);
  if (date < planner.today()) throw ApiError.badRequest('That day is over — what it did not make is on today’s list already');
  const recipes = new Map(doc.recipes.map((r) => [String(r.bomRoot), r]));
  const rows = new Map();
  for (const r of req.body.rows) {
    if (!recipes.has(r.bom)) throw ApiError.badRequest('A product on this day is not on the plan');
    if (rows.has(r.bom)) throw ApiError.badRequest(`${recipes.get(r.bom).name} is on this day twice — put the kilos on one line`);
    if (r.kg > 0) rows.set(r.bom, { date, bomRoot: r.bom, kg: round3(r.kg) });
  }
  const was = new Map(doc.days.filter((d) => d.date === date).map((d) => [String(d.bomRoot), d.kg]));
  const before = [...was.values()].reduce((s, kg) => s + kg, 0);
  const more = new Set([...rows].filter(([root, r]) => r.kg > (was.get(root) || 0)).map(([root]) => root));
  doc.days = [...doc.days.filter((d) => d.date !== date), ...rows.values()].sort((a, b) => a.date.localeCompare(b.date));
  doc.daysSet = true;
  const raised = await planner.countDays(doc, more);
  if (doc.status === 'approved' && hasDesk(req.user, 'management')) planner.decideDays(doc, [date], 'approved', req.user);
  if (doc.status === 'approved') await planner.feedDayEnd(doc, req.user);
  await doc.save();
  const total = [...rows.values()].reduce((s, r) => s + r.kg, 0);
  if (doc.status === 'approved') {
    await logActivity({
      userId: req.user._id, action: 'PMS_PLAN_DAYS_MOVED', entity: 'PmsPlan', entityId: doc._id,
      details: `Changed ${istDateLabel(dayToDate(date))} on approved ${doc.number} — ${kgText(total)}, was ${kgText(before)}`, ip: req.ip,
    });
  }
  const waits = planner.dayStates(doc).get(date)?.status === 'waiting';
  await respond(
    res, doc, req.user,
    rows.size ? `${istDateLabel(dayToDate(date))} saved — ${plural(rows.size, 'product')}, ${kgText(total)}${waits ? '. Management has to approve it' : ''}${raised.map((r) => `. The month’s plan now has ${kgText(r.kg)} of ${r.name}`).join('')}` : `Nothing is planned for ${istDateLabel(dayToDate(date))} now`
  );
});

/** The plan as management answers on its days: approved for the month, and not over. */
async function loadForDays(id) {
  const doc = await loadPlan(id);
  if (doc.status !== 'approved') throw ApiError.badRequest('Approve the monthly plan first, then its days');
  if (doc.month < planner.currentMonth()) throw ApiError.badRequest(`${planner.monthLabel(doc.month)} is over`);
  return doc;
}
/** A day is answered as it was seen: one changed meanwhile has to be read again. */
function assertAsSeen(states, { date, sig }) {
  const day = istDateLabel(dayToDate(date));
  if (!states.has(date)) throw ApiError.badRequest(`Nothing is planned for ${day} now. Refresh the page`);
  if (states.get(date).sig !== sig) throw ApiError.badRequest(`${day} was changed since you opened it. Refresh the page and look at it again`);
}

// POST /api/pms/plans/:id/days/approve — management agrees to one or more
// days (user, 2026-12-25). Production starts only from approved days.
const approveDays = asyncHandler(async (req, res) => {
  const { days } = req.body;
  const doc = await stock.withStockLock(async () => {
    const plan = await loadForDays(req.params.id);
    const states = planner.dayStates(plan);
    days.forEach((d) => assertAsSeen(states, d));
    planner.decideDays(plan, days.map((d) => d.date), 'approved', req.user);
    await plan.save();
    return plan;
  });
  const what = days.length === 1 ? istDateLabel(dayToDate(days[0].date)) : plural(new Set(days.map((d) => d.date)).size, 'day');
  await logActivity({
    userId: req.user._id, action: 'PMS_PLAN_DAYS_APPROVED', entity: 'PmsPlan', entityId: doc._id,
    details: `Approved ${what} of ${doc.number} (${planner.monthLabel(doc.month)})`, ip: req.ip,
  });
  await respond(res, doc, req.user, `${what} approved — production can start ${days.length === 1 ? 'it' : 'them'} on the day`);
});

// POST /api/pms/plans/:id/days/:date/return — one day back to the planner, with a reason.
const returnDay = asyncHandler(async (req, res) => {
  const { date } = req.params;
  if (!isDayKey(date)) throw ApiError.badRequest('That is not a day');
  if (!req.body.note) throw ApiError.badRequest('Say what should change');
  const doc = await stock.withStockLock(async () => {
    const plan = await loadForDays(req.params.id);
    assertAsSeen(planner.dayStates(plan), { date, sig: req.body.sig });
    if (date < planner.today()) throw ApiError.badRequest('That day is over, so the planner cannot change it any more');
    planner.decideDays(plan, [date], 'returned', req.user, req.body.note);
    await plan.save();
    return plan;
  });
  const day = istDateLabel(dayToDate(date));
  await logActivity({
    userId: req.user._id, action: 'PMS_PLAN_DAY_RETURNED', entity: 'PmsPlan', entityId: doc._id,
    details: `Sent ${day} of ${doc.number} back for changes — ${req.body.note}`, ip: req.ip,
  });
  await respond(res, doc, req.user, `${day} sent back for changes`);
});

// GET /api/pms/plans/:id/material?from=&to= — what a day, or a week, of the
// plan takes out of the stores, and whether it will be there.
const planMaterial = asyncHandler(async (req, res) => {
  const doc = planner.inKilos(await PmsPlan.findById(req.params.id).lean());
  if (!doc) throw ApiError.notFound('Plan not found');
  const days = planner.daysOf(doc.month);
  const from = isDayKey(req.query.from) && req.query.from > days[0] ? req.query.from : days[0];
  const last = days[days.length - 1];
  const to = isDayKey(req.query.to) && req.query.to < last ? req.query.to : last;
  if (to < from) throw ApiError.badRequest('The last day is before the first day');
  res.json({ success: true, data: await planner.materialFor(doc, from, to), meta: { from, to, today: planner.today() } });
});

// GET /api/pms/plans/today — what the approved plan asks of the floor today.
// The floor starts its batches from this list, in kilos: what is planned for
// today, what is left over from earlier days of the month, and what is on the go.
const todayTargets = asyncHandler(async (req, res) => {
  // `tomorrow` is there to ask the RM store for its material one day ahead.
  const day = planner.today();
  const [board, tomorrow] = await Promise.all([planner.dayBoard(day), planner.dayBoard(planner.nextDay(day))]);
  const [data, ahead] = await Promise.all([presentBoard(board), presentBoard(tomorrow)]);
  return res.json({
    success: true,
    data,
    meta: { date: day, tomorrow: ahead, tomorrowDate: tomorrow.date, canStart: hasDesk(req.user, 'production', 'management'), canStartUnplanned: hasDesk(req.user, 'planning', 'management') },
  });
});

/** A day's list for the screens; null when no approved plan covers the day. */
async function presentBoard(board) {
  if (!board.plan) return null;
  // A recipe revised since the plan was approved is started from the version in use now.
  const live = new Map(
    (await PmsBom.find({ rootId: { $in: board.targets.map((t) => t.bomRoot) }, status: 'active' }).select('rootId name batchSizeKg batchPrefix').lean())
      .map((b) => [String(b.rootId), b])
  );
  return {
    _id: board.plan._id, number: board.plan.number, monthLabel: board.plan.monthLabel, date: board.date, today: board.today,
    targets: board.targets.map((t) => {
      const bom = live.get(String(t.bomRoot));
      return { ...t, bom: bom?._id || null, name: bom?.name || t.name, batchSizeKg: bom?.batchSizeKg || t.batchSizeKg, batchPrefix: bom?.batchPrefix || '' };
    }),
  };
}

module.exports = {
  listPlans, getPlan, startPlan, savePlan, submitPlan, approvePlan, returnPlan, cancelPlan, spreadPlan, saveDay, approveDays, returnDay, planMaterial, todayTargets,
};

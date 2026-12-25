const PmsBom = require('../models/PmsBom');
const PmsOpening = require('../models/PmsOpening');
const PmsIndent = require('../models/PmsIndent');
const PmsPo = require('../models/PmsPo');
const PmsVendorRate = require('../models/PmsVendorRate');
const PmsGrn = require('../models/PmsGrn');
const PmsIssue = require('../models/PmsIssue');
const PmsBatch = require('../models/PmsBatch');
const PmsOut = require('../models/PmsOut');
const PmsCount = require('../models/PmsCount');
const PmsPlan = require('../models/PmsPlan');
const { istDateKey } = require('../utils/istDate');
const Setting = require('../models/Setting');
const PmsItem = require('../models/PmsItem');
const PmsLot = require('../models/PmsLot');
const { hasDesk, isExpired, dayToDate } = require('../config/pms');
const planner = require('./pmsPlan.service');

/**
 * "Waiting on you": the papers each plant desk has to act on, as counts with
 * the screen that clears them. The plant overview shows the ones for the
 * signed-in user's desks, so a store keeper or an approver opens the app and
 * sees their work, not a menu.
 *
 * Each entry: { key, desk, label, hint, to, count }. Entries with nothing
 * waiting are dropped.
 */
const SOURCES = [
  {
    key: 'recipes_pending',
    desks: ['management'],
    label: 'Recipes to approve',
    hint: 'A new or changed recipe is waiting for you',
    to: '/plant/recipes',
    count: () => PmsBom.countDocuments({ status: 'pending' }),
  },
  {
    key: 'opening_drafts',
    desks: ['management'],
    label: 'Opening stock to post',
    hint: 'A count sheet is saved but not yet in stock',
    to: '/plant/opening',
    count: () => PmsOpening.countDocuments({ status: 'draft' }),
  },
  {
    key: 'pos_pending',
    desks: ['management'],
    label: 'Purchase orders to approve',
    hint: 'Orders above the approval limit wait for you',
    to: '/plant/purchase-orders?tab=pending',
    count: () => PmsPo.countDocuments({ status: 'pending' }),
  },
  {
    key: 'indents_pending',
    desks: ['management'],
    label: 'Purchase indents to approve',
    hint: 'The store asked to buy — approve it before it goes to purchase',
    to: '/plant/indents?view=list&tab=pending',
    count: () => PmsIndent.countDocuments({ kind: 'purchase', status: 'pending' }),
  },
  {
    key: 'indents_open',
    desks: ['purchase'],
    label: 'Indents to order',
    hint: 'Split vendor-wise — make one PO per vendor',
    to: '/plant/indents',
    count: () => PmsIndent.countDocuments({ kind: 'purchase', status: 'open' }),
  },
  {
    key: 'rates_ending',
    desks: ['purchase'],
    label: 'Vendor rates to renew',
    hint: 'Ended, or ending within 7 days — set the new rate',
    to: '/plant/vendors?tab=rates',
    count: () => PmsVendorRate.countEnding(7),
  },
  {
    key: 'pos_returned',
    desks: ['purchase'],
    label: 'Orders sent back to you',
    hint: 'Management wants a change before approving',
    to: '/plant/purchase-orders?tab=draft',
    count: () => PmsPo.countDocuments({ status: 'draft', 'approval.returnNote': { $ne: '' } }),
  },
  {
    key: 'pos_to_receive',
    desks: ['stores'],
    label: 'Deliveries expected',
    hint: 'Approved orders the vendor has yet to bring',
    to: '/plant/receiving',
    count: () => PmsPo.countDocuments({ status: 'approved' }),
  },
  {
    key: 'grn_qc',
    desks: ['qc'],
    label: 'Deliveries to check',
    hint: 'Received and waiting in QC hold',
    to: '/plant/qc',
    count: () => PmsGrn.countDocuments({ status: 'received' }),
  },
  {
    key: 'grn_book',
    desks: ['accounts'],
    label: 'Purchases to book in Tally',
    hint: 'Checked by QC — match the bill and book it',
    to: '/plant/papers',
    count: () => PmsGrn.countDocuments({ status: 'qc_done', 'accounts.status': 'pending' }),
  },
  {
    key: 'orders_to_send',
    desks: ['stores'],
    label: 'Sales orders to dispatch',
    hint: 'Invoiced and waiting to leave the FG store',
    to: '/plant/dispatch',
    count: async () => {
      const setting = await Setting.getGlobal();
      if (!setting.pms.dispatchLink) return 0;
      return (await require('../controllers/pmsOut.controller').ordersToSend()).length;
    },
  },
  {
    key: 'material_requests',
    desks: ['stores'],
    label: 'Material asked for by production',
    hint: 'For batches of today and tomorrow — they cannot start until you give it',
    to: '/plant/material-requests',
    count: () => PmsBatch.countDocuments({ status: 'requested' }),
  },
  {
    key: 'batches_draft',
    desks: ['production'],
    label: 'Batches to finish',
    hint: 'Started, not yet posted',
    to: '/plant/batches',
    // One whose material is only kept ready for tomorrow is not to be finished yet.
    count: () => PmsBatch.countDocuments({ status: 'draft', date: { $lte: dayToDate(planner.today()) } }),
  },
  {
    key: 'batch_reports',
    desks: ['production'],
    label: 'Batch reports to fill',
    hint: 'Posted batches — kettle output, machine, operators and retort cycles',
    to: '/plant/batches?tab=report',
    count: () => PmsBatch.countDocuments({ status: 'posted', 'report.at': null }),
  },
  {
    key: 'batches_to_approve',
    desks: ['planning', 'management'],
    label: 'Production forms to sign off',
    hint: 'Posted by the floor — check what was used and what came out',
    to: '/plant/batches?tab=to_approve',
    count: () => PmsBatch.countDocuments({ status: 'posted', 'approval.status': 'pending' }),
  },
  {
    key: 'outs_pending',
    desks: ['management'],
    label: 'Wastage and sample notes to approve',
    hint: 'Above the limit — no stock moves until you decide',
    to: '/plant/wastage?tab=pending',
    count: () => PmsOut.countDocuments({ status: 'pending' }),
  },
  {
    key: 'floor_pouches',
    desks: ['production', 'qc', 'management'],
    label: 'Pouches in the Day Store to clear',
    hint: 'Rejected or QC pouches from a batch — put them in wastage or samples',
    to: '/plant/floor',
    count: async () => {
      const held = (await require('./pmsStock.service').balances({ locations: ['floor'] })).filter((b) => b.qty > 0);
      return held.length ? sfgLots(held) : 0;
    },
  },
  {
    key: 'expired_stock',
    desks: ['stores', 'management'],
    label: 'Expired stock to put in wastage',
    hint: 'Expired batches stay in the store until a wastage note takes them out',
    to: '/plant/store/rm?view=expiry',
    // The store with expired batches (RM first), so the tile opens the right list.
    count: async () => {
      const held = (await require('./pmsStock.service').balances({ locations: ['rm_store', 'sfg_store', 'fg_store'] })).filter((b) => b.qty > 0 && b.lot);
      if (!held.length) return 0;
      const lots = new Map(
        (await PmsLot.find({ _id: { $in: [...new Set(held.map((b) => b.lot))] }, expiryDate: { $ne: null } }).select('expiryDate').lean()).map((l) => [String(l._id), l])
      );
      const dead = held.filter((b) => isExpired(lots.get(b.lot)?.expiryDate));
      if (!dead.length) return 0;
      const store = ['rm_store', 'sfg_store', 'fg_store'].find((loc) => dead.some((b) => b.location === loc));
      return { count: dead.length, to: `/plant/store/${store.replace('_store', '')}?view=expiry` };
    },
  },
  {
    key: 'counts_open',
    desks: ['stores', 'production'],
    label: 'Stock counts to finish',
    hint: 'Started, or sent back to be counted again',
    to: '/plant/counts',
    // The store keeper counts every place; production only its own floor.
    count: (user) =>
      PmsCount.countDocuments({ status: { $in: ['counting', 'recount'] }, ...(hasDesk(user, 'stores') ? {} : { location: 'floor' }) }),
  },
  {
    key: 'counts_review',
    desks: ['management'],
    label: 'Stock counts to approve',
    hint: 'The count and the book do not agree',
    to: '/plant/counts?tab=review',
    count: () => PmsCount.countDocuments({ status: 'review' }),
  },
  {
    key: 'day_close',
    desks: ['management'],
    label: 'Days to close',
    hint: 'A past day is still open — close the plant for it once its production work is finished',
    to: '/plant/day-close',
    // Past days since the last close (today is closed in the evening, so it is not counted).
    count: async () => {
      const goLive = (await Setting.getGlobal()).pms.goLiveDate;
      if (!goLive) return 0;
      const close = require('./pmsDayClose.service');
      const yesterday = close.prevDay(close.today());
      const from = close.coverFrom(await close.closedUpTo(), goLive);
      if (!from || from > yesterday) return 0;
      const days = Math.round((Date.parse(yesterday) - Date.parse(from)) / 86400000) + 1;
      return { count: days, to: `/plant/day-close?day=${yesterday}` };
    },
  },
  {
    key: 'plans_pending',
    desks: ['management'],
    label: 'Monthly plan to approve',
    hint: 'Approving it sends the indent to purchase',
    to: '/plant/plan',
    count: () => PmsPlan.countDocuments({ status: 'pending' }),
  },
  {
    key: 'plan_days_pending',
    desks: ['management'],
    label: 'Daily plan to approve',
    hint: 'Production starts only from days you have approved',
    to: '/plant/plan',
    count: () => daysStanding('waiting'),
  },
  {
    key: 'plan_days_returned',
    desks: ['planning'],
    label: 'Daily plan sent back to you',
    hint: 'Management wants a change on a day before approving it',
    to: '/plant/plan',
    count: () => daysStanding('returned'),
  },
  {
    key: 'plans_returned',
    desks: ['planning'],
    label: 'Plan sent back to you',
    hint: 'Management wants a change before approving',
    to: '/plant/plan',
    count: () => PmsPlan.countDocuments({ status: 'draft', returnNote: { $ne: '' } }),
  },
  {
    key: 'plan_due',
    desks: ['planning'],
    label: "Next month's plan is due",
    hint: 'Made on the 25th from sales, stock and the recipes',
    to: '/plant/plan',
    // From the 25th, until a plan for next month exists.
    count: async () => {
      const day = istDateKey(new Date());
      if (Number(day.slice(8)) < 25) return 0;
      const [y, m] = day.split('-').map(Number);
      const next = new Date(Date.UTC(y, m, 1));
      const month = `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}`;
      return (await PmsPlan.exists({ month, status: { $ne: 'cancelled' } })) ? 0 : 1;
    },
  },
];

/** Days of the running and coming plans that stand so with management; opens the first of them. */
async function daysStanding(status) {
  const month = planner.currentMonth();
  const plans = (await PmsPlan.find({ status: 'approved', month: { $gte: month } }).sort({ month: 1 }).lean()).map(planner.inKilos);
  const days = plans.flatMap((p) => [...planner.dayStates(p)].filter(([, s]) => s.status === status).map(([date]) => ({ plan: p._id, date })));
  if (!days.length) return 0;
  days.sort((a, b) => a.date.localeCompare(b.date));
  const [first] = days;
  return { count: days.length, to: `/plant/plan/${first.plan}?view=${days.length === 1 ? `day&date=${first.date}` : 'month'}` };
}

/** How many batches of loose or boxed pouches sit on the floor. */
async function sfgLots(held) {
  const types = new Map((await PmsItem.find({ _id: { $in: [...new Set(held.map((b) => b.item))] } }).select('type').lean()).map((i) => [String(i._id), i.type]));
  return held.filter((b) => ['sfg', 'fg'].includes(types.get(b.item))).length;
}

/** Later stages add their queues here (GRNs awaiting QC, indents to issue…). */
function register(source) {
  SOURCES.push(source);
}

async function forUser(user) {
  return countAll(SOURCES.filter((s) => hasDesk(user, ...s.desks)), user);
}

/** Every desk's open work, for the day-close sheet (counted as an admin sees it). */
function everyDesk() {
  return countAll(SOURCES, { role: 'admin', modules: [] });
}

async function countAll(mine, user) {
  const counts = await Promise.all(mine.map((s) => s.count(user).catch(() => 0)));
  // A source may answer { count, to } when where to go depends on what it found.
  return mine
    .map((s, i) => {
      const r = counts[i];
      const n = r && typeof r === 'object' ? r.count : r;
      return { key: s.key, desk: s.desks[0], label: s.label, hint: s.hint, to: (r && r.to) || s.to, count: n || 0 };
    })
    .filter((t) => t.count > 0);
}

module.exports = { forUser, everyDesk, register };

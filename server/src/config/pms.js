/**
 * Plant (PMS) constants: the item types, the places stock can be, and the
 * desks a user can be given. The client mirrors these in lib/plant.js.
 *
 * The one rule of the plant side: nobody types a stock figure. Every change is
 * a paper (GRN, issue slip, production form, wastage note…) that moves a
 * quantity from one place to another, and the stock of a place is what came in
 * less what went out (models/PmsMove.js, services/pmsStock.service.js).
 */

const { istDateKey } = require('../utils/istDate');

// Raw material, packing material, loose pouches (SFG) and boxed pouches (FG).
const ITEM_TYPES = ['rm', 'pm', 'sfg', 'fg'];
const ITEM_TYPE_LABELS = {
  rm: 'Raw material',
  pm: 'Packing material',
  sfg: 'SFG (loose pouches)',
  fg: 'FG (boxed)',
};

const UNITS = ['kg', 'g', 'ltr', 'ml', 'pcs', 'pouch', 'box', 'pkt', 'roll', 'bag', 'tin', 'nos'];

/**
 * Places. `stock: true` are inside the plant and hold stock; the rest are the
 * outside world or a reason stock left (or arrived) — they only ever appear as
 * the other end of a move.
 */
const LOCATIONS = {
  rm_store: { label: 'RM Store', stock: true, store: true },
  sfg_store: { label: 'SFG Store', stock: true, store: true },
  fg_store: { label: 'FG Store', stock: true, store: true },
  qc_hold: { label: 'QC hold', stock: true },
  // The production side's own store: what the RM store gave for the batches of
  // today and tomorrow, until they use it (user, 2026-12-25).
  floor: { label: 'Day Store', stock: true },
  vendor: { label: 'Vendor' },
  customer: { label: 'Customer' },
  production: { label: 'Production' },
  wastage: { label: 'Wastage' },
  samples: { label: 'Free samples' },
  count_diff: { label: 'Count difference' },
  vendor_return: { label: 'Back to vendor' },
  opening: { label: 'Opening stock' },
};
const LOCATION_KEYS = Object.keys(LOCATIONS);
const STOCK_LOCATIONS = LOCATION_KEYS.filter((k) => LOCATIONS[k].stock);
const STORES = LOCATION_KEYS.filter((k) => LOCATIONS[k].store);
/** The places inside the plant in the order goods travel through them. */
const PLANT_FLOW = ['qc_hold', 'rm_store', 'floor', 'sfg_store', 'fg_store'];
const locationLabel = (key) => LOCATIONS[key]?.label || key;

/** The store an item of each type lives in. */
const HOME_STORE = { rm: 'rm_store', pm: 'rm_store', sfg: 'sfg_store', fg: 'fg_store' };

// Papers that move stock (PmsMove.docType).
const DOC_TYPES = [
  'opening', 'grn', 'qc', 'issue', 'return', 'production', 'packing',
  'wastage', 'sample', 'dispatch', 'count',
];
const DOC_LABELS = {
  opening: 'Opening stock',
  grn: 'GRN',
  qc: 'QC',
  issue: 'Issue',
  return: 'Return to store',
  production: 'Production',
  packing: 'Packing',
  wastage: 'Wastage',
  sample: 'Free sample',
  dispatch: 'Dispatch',
  count: 'Stock count',
};

/**
 * Plant desks, as tick-boxes on the user's account (User.modules). Admins
 * pass every desk check, the same way the sales modules work.
 */
const PMS_DESKS = ['planning', 'purchase', 'stores', 'qc', 'production', 'accounts', 'management'];
const PMS_MODULES = PMS_DESKS.map((d) => `pms_${d}`);

/** Does this user sit at any of these desks? Admins always do. */
const hasDesk = (user, ...desks) =>
  Boolean(user) && (user.role === 'admin' || desks.some((d) => user.modules?.includes(`pms_${d}`)));

/** Rates and stock values are shown to the desks that work with money. */
const canSeeCost = (user) => hasDesk(user, 'management', 'purchase', 'accounts', 'planning');

/**
 * QC ticks are mandatory (user, 2026-12-15): material is accepted, and a
 * batch's good pouches go into stock, only with every check ticked. An item
 * with no QC parameters yet still gets this one check, so nothing passes
 * unlooked-at. The client mirrors it (lib/plant.js qcChecksFor).
 */
const QC_DEFAULT_CHECK = 'Checked and found OK';
const qcChecksFor = (item) => (item?.qcChecklist?.length ? [...item.qcChecklist] : [QC_DEFAULT_CHECK]);
/**
 * The checks of one line as stored: every required check, ticked or not as
 * sent. Returns { checks, missing } — `missing` are the labels not ticked.
 */
function qcResult(item, sent = []) {
  const ticked = new Set((sent || []).filter((c) => c && c.ok).map((c) => String(c.label || '').trim().toLowerCase()));
  const checks = qcChecksFor(item).map((label) => ({ label, ok: ticked.has(label.trim().toLowerCase()) }));
  return { checks, missing: checks.filter((c) => !c.ok).map((c) => c.label) };
}

/**
 * A batch that fills no pouches: it only makes material other recipes use
 * (ginger garlic paste, kept loose). Its cost comes back inside the batches
 * that use it, so totals of production leave it out.
 */
const isLooseBatch = (b) => Boolean(b?.outputs?.length) && b.outputs.every((o) => o.loose);

/** Quantities are kept to 3 decimals (grams on a kg item), money to paise. */
const round3 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** "Tomato  Puree" and "tomato puree" are one item. */
const nameKey = (name) => String(name || '').trim().toUpperCase().replace(/\s+/g, ' ');

/**
 * A day typed in a form ('YYYY-MM-DD') as the stored date: that day's own
 * midnight, the same convention as utils/istDate istDayStart, so it reads
 * back as the day that was typed.
 */
const dayToDate = (day) => (day ? new Date(`${day}T00:00:00.000Z`) : null);

/** A real calendar day as 'YYYY-MM-DD' (so 2026-02-31 and 2026-13-01 are not). */
const isDayKey = (s) => {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
/**
 * Expiry is a day, not an instant: a batch that expires on the 14th can still
 * be used all through the 14th, and is expired from the 15th (IST). Expired
 * stock stays where it is until someone writes it off on a wastage note;
 * nothing else may draw on it.
 */
const isExpired = (expiryDate, today = istDateKey(new Date())) =>
  Boolean(expiryDate) && new Date(expiryDate).toISOString().slice(0, 10) < today;
/** Days from today (IST) to an expiry day: 0 = expires today, negative = expired. */
const daysToExpiry = (expiryDate, today = istDateKey(new Date())) =>
  expiryDate ? Math.round((new Date(new Date(expiryDate).toISOString().slice(0, 10)).getTime() - new Date(today).getTime()) / 86400000) : null;
/** A month as 'YYYY-MM'. */
const isMonthKey = (s) => typeof s === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
/** A Mongo id as a client sends it. */
const isObjectId = (s) => typeof s === 'string' && /^[0-9a-fA-F]{24}$/.test(s);

module.exports = {
  ITEM_TYPES, ITEM_TYPE_LABELS, UNITS,
  LOCATIONS, LOCATION_KEYS, STOCK_LOCATIONS, STORES, PLANT_FLOW, HOME_STORE, locationLabel,
  DOC_TYPES, DOC_LABELS,
  PMS_DESKS, PMS_MODULES, hasDesk, canSeeCost,
  QC_DEFAULT_CHECK, qcChecksFor, qcResult, isLooseBatch,
  round3, round2, nameKey, dayToDate, isDayKey, isMonthKey, isObjectId, isExpired, daysToExpiry,
};

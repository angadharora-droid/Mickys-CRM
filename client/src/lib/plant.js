import { ROLES } from '@/lib/constants';

/**
 * Plant (PMS) constants and small helpers — mirrors server/src/config/pms.js.
 * The words on screen are the plant's own: indent, issue, GRN, RM, SFG, FG.
 */

export const ITEM_TYPES = ['rm', 'pm', 'sfg', 'fg'];
export const ITEM_TYPE_LABELS = {
  rm: 'Raw material',
  pm: 'Packing material',
  sfg: 'SFG (loose pouches)',
  fg: 'FG (boxed)',
};
export const ITEM_TYPE_SHORT = { rm: 'RM', pm: 'Packing', sfg: 'SFG', fg: 'FG' };
/** Chip colours per item type (text + tint, readable in both themes). */
export const ITEM_TYPE_STYLES = {
  rm: 'bg-amber-50 text-amber-800 ring-amber-300/70 dark:bg-amber-950 dark:text-amber-300 dark:ring-amber-800',
  pm: 'bg-stone-100 text-stone-700 ring-stone-300/70 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700',
  sfg: 'bg-sky-50 text-sky-800 ring-sky-300/70 dark:bg-sky-950 dark:text-sky-300 dark:ring-sky-800',
  fg: 'bg-emerald-50 text-emerald-800 ring-emerald-300/70 dark:bg-emerald-950 dark:text-emerald-300 dark:ring-emerald-800',
};

export const UNITS = ['kg', 'g', 'ltr', 'ml', 'pcs', 'pouch', 'box', 'pkt', 'roll', 'bag', 'tin', 'nos'];

export const LOCATION_LABELS = {
  rm_store: 'RM Store',
  sfg_store: 'SFG Store',
  fg_store: 'FG Store',
  qc_hold: 'QC hold',
  floor: 'Day Store',
  vendor: 'Vendor',
  customer: 'Customer',
  production: 'Production',
  wastage: 'Wastage',
  samples: 'Free samples',
  count_diff: 'Count difference',
  vendor_return: 'Back to vendor',
  opening: 'Opening stock',
};
export const locationLabel = (key) => LOCATION_LABELS[key] || key;

/** Places inside the plant, in the order goods travel through them. */
export const STOCK_LOCATIONS = ['qc_hold', 'rm_store', 'floor', 'sfg_store', 'fg_store'];
export const STORES = ['rm_store', 'sfg_store', 'fg_store'];
export const STORE_HINTS = {
  rm_store: 'Raw and packing material',
  sfg_store: 'Loose pouches',
  fg_store: 'Boxed pouches',
  qc_hold: 'Received, waiting for QC',
  floor: 'Ready for production',
};
/** The store an item of each type lives in. */
export const HOME_STORE = { rm: 'rm_store', pm: 'rm_store', sfg: 'sfg_store', fg: 'fg_store' };
/** Item types a store holds. */
// The FG store holds packed pouches (any product, mixed in boxes); 'fg' = boxes packed the old way.
export const STORE_TYPES = { rm_store: ['rm', 'pm'], sfg_store: ['sfg'], fg_store: ['sfg', 'fg'] };

export const DOC_LABELS = {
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
 * What each paper's status reads as on screen: [tone, words]. The words say
 * what happens next, not the state's internal name.
 */
export const PAPER_STATUS = {
  indent: {
    pending: ['warn', 'Waiting for approval'],
    rejected: ['bad', 'Not approved'],
    open: ['warn', 'To be ordered'],
    done: ['good', 'Ordered'],
    cancelled: ['neutral', 'Cancelled'],
  },
  po: {
    draft: ['neutral', 'Draft'],
    pending: ['warn', 'Waiting for approval'],
    approved: ['info', 'Approved · to receive'],
    received: ['good', 'Received in full'],
    closed: ['neutral', 'Closed short'],
    cancelled: ['bad', 'Cancelled'],
  },
  grn: {
    received: ['warn', 'Waiting for QC'],
    qc_done: ['good', 'Checked by QC'],
    cancelled: ['bad', 'Cancelled'],
  },
  // Material indent: the floor asking the RM store.
  mi: {
    open: ['warn', 'To be issued'],
    done: ['good', 'Issued'],
    cancelled: ['neutral', 'Cancelled'],
  },
  // Issue and return slips.
  slip: {
    posted: ['warn', 'To be confirmed'],
    received: ['good', 'Confirmed'],
    cancelled: ['bad', 'Cancelled'],
  },
  batch: {
    requested: ['warn', 'Waiting for the RM store'],
    draft: ['warn', 'In progress'],
    posted: ['good', 'Posted'],
    cancelled: ['neutral', 'Cancelled'],
    reversed: ['bad', 'Reversed'],
  },
  packing: {
    posted: ['good', 'Posted'],
    reversed: ['bad', 'Reversed'],
  },
  // Wastage notes, free-sample notes and dispatches.
  out: {
    pending: ['warn', 'Waiting for approval'],
    posted: ['good', 'Posted'],
    rejected: ['bad', 'Rejected'],
    cancelled: ['neutral', 'Cancelled'],
    reversed: ['bad', 'Reversed'],
  },
  // The monthly production plan.
  plan: {
    draft: ['neutral', 'Draft'],
    pending: ['warn', 'Waiting for approval'],
    approved: ['good', 'Approved'],
    cancelled: ['neutral', 'Cancelled'],
  },
  // Physical stock counts.
  count: {
    counting: ['warn', 'Being counted'],
    recount: ['warn', 'Count again'],
    review: ['info', 'Waiting for approval'],
    posted: ['good', 'Settled'],
    cancelled: ['neutral', 'Cancelled'],
    reversed: ['bad', 'Reversed'],
  },
};

export const OUT_KINDS = {
  wastage: { label: 'Wastage note', short: 'Wastage', tone: 'bad' },
  sample: { label: 'Free sample note', short: 'Free sample', tone: 'violet' },
  dispatch: { label: 'Dispatch', short: 'Dispatch', tone: 'info' },
};

/** Why stock is written off — one tap on the wastage note. */
export const WASTAGE_REASONS = ['Expired', 'Spoiled', 'Damaged', 'Spilt', 'Pouch leak', 'Failed QC'];
/** Why a filled pouch is rejected on the line. */
export const REJECT_REASONS_POUCH = ['Seal leak', 'Under weight', 'Pouch burst', 'Print or date wrong'];

/** "12 Dec" — a short day for batch lines. */
export const fmtDay = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', timeZone: 'UTC' }) : '');

// ---------------------------------------------------------------------------
// Desks (User.modules pms_*)
// ---------------------------------------------------------------------------

export const PMS_DESKS = ['planning', 'purchase', 'stores', 'qc', 'production', 'accounts', 'management'];
export const PMS_MODULES = PMS_DESKS.map((d) => `pms_${d}`);
export const DESK_LABELS = {
  planning: 'Planning',
  purchase: 'Purchase',
  stores: 'Stores',
  qc: 'QC',
  production: 'Production',
  accounts: 'Accounts',
  management: 'Management',
};

/** Does this user sit at any of these plant desks? Admins always do. */
export const hasDesk = (user, ...desks) =>
  Boolean(user) && (user.role === ROLES.ADMIN || desks.some((d) => user.modules?.includes(`pms_${d}`)));

/** Any plant desk at all — the Plant section opens for these users. */
export const hasPlant = (user) => hasDesk(user, ...PMS_DESKS);

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

/** "480 kg" / "1,250 pouch" / "0.25 kg" — up to 3 decimals, no trailing zeros. */
export const fmtQty = (n, unit) => {
  const s = Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 });
  return unit ? `${s} ${unit}` : s;
};

/** Whole rupees for totals ("₹1,24,500"), paise only when asked. */
export const fmtMoney = (n, { paise = false } = {}) =>
  `₹${Number(n || 0).toLocaleString('en-IN', {
    minimumFractionDigits: paise ? 2 : 0,
    maximumFractionDigits: paise ? 2 : 0,
  })}`;

/**
 * The date on a stock entry. A paper dated by the day (opening stock, a
 * back-dated count) is stored at that day's midnight and shows the day alone;
 * everything else shows the time it was entered too.
 */
export const fmtPaperDate = (d) => {
  if (!d) return '—';
  const date = new Date(d);
  const dayOnly = date.getUTCHours() === 0 && date.getUTCMinutes() === 0 && date.getUTCSeconds() === 0 && date.getUTCMilliseconds() === 0;
  return date.toLocaleString('en-IN', {
    timeZone: dayOnly ? 'UTC' : undefined, day: '2-digit', month: 'short', year: 'numeric',
    ...(dayOnly ? {} : { hour: '2-digit', minute: '2-digit' }),
  });
};

/** Today as the value <input type="date"> wants, in the plant's own time (IST). */
export const todayIst = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
export const tomorrowIst = () => new Date(Date.now() + 29.5 * 3600 * 1000).toISOString().slice(0, 10);
/** Is this day (a date from the server) still to come? */
export const isAhead = (date) => String(date || '').slice(0, 10) > todayIst();

/** A stored date as the value <input type="date"> wants. */
export const dayInput = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');

/**
 * Days from today (IST) to a stored day (negative = already past). Expiry is
 * a day: a batch that expires on the 14th is good all through the 14th and
 * expired from the 15th — the same rule the server uses.
 */
export const daysUntil = (d) =>
  d ? Math.round((Date.parse(new Date(d).toISOString().slice(0, 10)) - Date.parse(todayIst())) / 86400000) : null;

/** "expired 3 days ago" / "expires today" / "12 days left". */
export const expiryText = (d) => {
  const days = daysUntil(d);
  if (days === null) return '';
  if (days < 0) return `expired ${-days} day${days === -1 ? '' : 's'} ago`;
  if (days === 0) return 'expires today';
  return `${days} day${days === 1 ? '' : 's'} left`;
};

/** A number typed in a form, or '' kept as "not given". */
export const numOrBlank = (v) => (v === '' || v === null || v === undefined ? '' : Number(v));

/**
 * QC ticks are a must (user, 2026-12-15): material is accepted, and a batch's
 * good pouches are posted, only with every check ticked. An item with no QC
 * parameters set still gets this one check. Mirrors server config/pms.js.
 */
export const QC_DEFAULT_CHECK = 'Checked and found OK';
export const qcChecksFor = (item) => (item?.qcChecklist?.length ? [...item.qcChecklist] : [QC_DEFAULT_CHECK]);

const clockMins = (t) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t || '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/**
 * How long a machine ran, 'h:mm', from its start and end time; an end before
 * the start is the next morning. Mirrors server/src/utils/runTime.js.
 */
export function runTime(start, end) {
  const [a, b] = [clockMins(start), clockMins(end)];
  if (a === null || b === null || a === b) return '';
  const ran = (b - a + 1440) % 1440;
  return `${Math.floor(ran / 60)}:${String(ran % 60).padStart(2, '0')}`;
}

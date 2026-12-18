const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../utils/ApiError');
const costing = require('../services/pmsCosting.service');
const { cop, BASES } = require('../services/pmsCop.service');
const { cogsReport } = require('../services/pmsCogs.service');
const { today, addMonths, monthLabel } = require('../services/pmsPlan.service');

/**
 * Costing reports: cost of production, gross profit, wastage and samples for
 * a period. Read-only, and for management and accounts alone — it is the one
 * plant screen that puts cost beside the selling price.
 */

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (s) => DAY.test(s) && !Number.isNaN(new Date(`${s}T00:00:00Z`).getTime()) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const lastDay = (month) => {
  const [y, m] = month.split('-').map(Number);
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
};
/** The longest period one report covers. */
const MAX_DAYS = 800;

/** The ready-made periods the screen offers, worked out on the plant's (IST) calendar. */
function presets() {
  const day = today();
  const month = day.slice(0, 7);
  const last = addMonths(month, -1);
  const [y, m] = month.split('-').map(Number);
  const fyStart = m >= 4 ? y : y - 1; // the financial year runs April to March
  return [
    { key: 'this_month', label: 'This month', from: `${month}-01`, to: day },
    { key: 'last_month', label: monthLabel(last), from: `${last}-01`, to: lastDay(last) },
    { key: 'last_3', label: 'Last 3 months', from: `${addMonths(month, -2)}-01`, to: day },
    { key: 'fy', label: `FY ${fyStart}-${String(fyStart + 1).slice(2)}`, from: `${fyStart}-04-01`, to: day },
  ];
}

// GET /api/pms/costing?from=YYYY-MM-DD&to=YYYY-MM-DD — no dates = this month so far
const getCosting = asyncHandler(async (req, res) => {
  const ready = presets();
  const from = String(req.query.from || ready[0].from);
  const to = String(req.query.to || ready[0].to);
  if (!isDay(from) || !isDay(to)) throw ApiError.badRequest('Dates must be YYYY-MM-DD');
  if (from > to) throw ApiError.badRequest('The period ends before it starts');
  const days = (new Date(`${to}T00:00:00Z`) - new Date(`${from}T00:00:00Z`)) / 86400000 + 1;
  if (days > MAX_DAYS) throw ApiError.badRequest('Pick a period of two years or less');

  const data = await costing.report({ from, to });
  const preset = ready.find((p) => p.from === from && p.to === to);
  res.json({ success: true, data, meta: { presets: ready, preset: preset?.key || 'custom', today: today() } });
});

const shift = (day, n) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** COP's ready-made periods: weeks run Monday to Sunday. */
function copPresets() {
  const day = today();
  const month = day.slice(0, 7);
  const last = addMonths(month, -1);
  const monday = shift(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
  return [
    { key: 'this_week', label: 'This week', from: monday, to: day },
    { key: 'last_week', label: 'Last week', from: shift(monday, -7), to: shift(monday, -1) },
    { key: 'this_month', label: 'This month', from: `${month}-01`, to: day },
    { key: 'last_month', label: monthLabel(last), from: `${last}-01`, to: lastDay(last) },
  ];
}

// GET /api/pms/costing/cop?from=&to=&basis=average|lowest|highest|last
// — no dates = this month so far.
const getCop = asyncHandler(async (req, res) => {
  const ready = copPresets();
  const month = ready.find((p) => p.key === 'this_month');
  const from = String(req.query.from || month.from);
  const to = String(req.query.to || month.to);
  if (!isDay(from) || !isDay(to)) throw ApiError.badRequest('Dates must be YYYY-MM-DD');
  if (from > to) throw ApiError.badRequest('The period ends before it starts');
  const days = (new Date(`${to}T00:00:00Z`) - new Date(`${from}T00:00:00Z`)) / 86400000 + 1;
  if (days > MAX_DAYS) throw ApiError.badRequest('Pick a period of two years or less');
  const basis = BASES.includes(req.query.basis) ? req.query.basis : 'average';
  const data = await cop({ from, to, basis });
  const preset = ready.find((p) => p.from === from && p.to === to);
  res.json({ success: true, data, meta: { presets: ready, preset: preset?.key || 'custom', today: today() } });
});

/** Checks a from–to period from the query, or falls back to this month so far. */
function periodOf(query, ready) {
  const month = ready.find((p) => p.key === 'this_month');
  const from = String(query.from || month.from);
  const to = String(query.to || month.to);
  if (!isDay(from) || !isDay(to)) throw ApiError.badRequest('Dates must be YYYY-MM-DD');
  if (from > to) throw ApiError.badRequest('The period ends before it starts');
  const days = (new Date(`${to}T00:00:00Z`) - new Date(`${from}T00:00:00Z`)) / 86400000 + 1;
  if (days > MAX_DAYS) throw ApiError.badRequest('Pick a period of two years or less');
  return { from, to };
}

// GET /api/pms/costing/cogs?from=&to= — cost of goods sold; no dates = this month so far.
const getCogs = asyncHandler(async (req, res) => {
  const ready = copPresets();
  const { from, to } = periodOf(req.query, ready);
  const data = await cogsReport({ from, to });
  const preset = ready.find((p) => p.from === from && p.to === to);
  res.json({ success: true, data, meta: { presets: ready, preset: preset?.key || 'custom', today: today() } });
});

module.exports = { getCosting, getCop, getCogs };

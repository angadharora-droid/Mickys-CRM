const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../utils/ApiError');
const Lead = require('../models/Lead');
const CifRate = require('../models/CifRate');
const ExchangeRate = require('../models/ExchangeRate');
const cifRates = require('../services/cifRate.service');
const { getPagination, buildMeta } = require('../utils/pagination');
const { logActivity } = require('../services/activity.service');

/**
 * Only the CIF rate user enters rates. Unlike every other module check this
 * one has no admin bypass: an admin decides who the rate user is (Users →
 * CIF Rate Desk) but cannot type a rate unless that box is ticked on their
 * own account.
 */
const requireRateUser = (req, _res, next) => {
  if (!req.user) return next(ApiError.unauthorized());
  if (!cifRates.isRateUser(req.user)) {
    return next(ApiError.forbidden('Only the CIF rate user can enter CIF rates'));
  }
  next();
};

// GET /api/cif-rates/lookup?fromPort=&toPort=&loadOption=&currency=
// What the export step shows for a route: the rate in force (with the amount
// in the quote currency), the open request, or the last expired rate.
const lookupRate = asyncHandler(async (req, res) => {
  const { fromPort, toPort, loadOption, currency } = req.query;
  const found = await cifRates.lookup({ fromPort, toPort, loadOption });
  let charge = null;
  if (found.live && currency) {
    charge = cifRates.convertAmount(found.live.amount, found.live.currency, currency, await ExchangeRate.getGlobal());
  }
  res.json({
    success: true,
    data: { ...found, charge, chargeCurrency: charge === null ? null : currency, validHours: CifRate.VALID_HOURS },
  });
});

// GET /api/cif-rates/desk — who enters CIF rates, and whether the caller is
// one of them. The export step says so before a route is even chosen.
const deskInfo = asyncHandler(async (req, res) => {
  res.json({
    success: true,
    data: { deskUsers: await cifRates.deskUserNames(), canEnter: cifRates.isRateUser(req.user), validHours: CifRate.VALID_HOURS },
  });
});

// GET /api/cif-rates/ports — port names already used (type-ahead).
const listPorts = asyncHandler(async (_req, res) => {
  res.json({ success: true, data: await cifRates.listPorts() });
});

// POST /api/cif-rates/requests — a sales executive asks for a route's rate.
const requestRate = asyncHandler(async (req, res) => {
  const { fromPort, toPort, loadOption, leadId } = req.body;
  let lead = null;
  if (leadId) {
    lead = await Lead.findById(leadId).select('refNumber businessName assignedExecId');
    if (!lead) throw ApiError.notFound('Lead not found');
    if (req.user.role !== 'admin' && String(lead.assignedExecId) !== String(req.user._id)) {
      throw ApiError.forbidden('You can only access your own leads');
    }
  }

  const result = await cifRates.requestRate({ fromPort, toPort, loadOption, user: req.user, lead });
  if (result.created) {
    await logActivity({
      userId: req.user._id, action: 'CIF_RATE_REQUESTED', entity: 'CifRate', entityId: result.pending._id,
      details: `Requested a CIF rate for ${cifRates.routeLabel(result.pending)}${lead ? ` (${lead.refNumber})` : ''}`, ip: req.ip,
    });
  }
  res.status(result.created ? 201 : 200).json({
    success: true,
    message: result.live
      ? 'A valid CIF rate already exists for this route'
      : result.deskUsers?.length
        ? 'CIF rate requested — you will be notified when it is entered'
        : 'CIF rate requested, but no CIF rate user is assigned yet — the admins have been told',
    data: result,
  });
});

// GET /api/cif-rates?tab=pending|live|history&search=&page=&limit=
const listRates = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination(req.query);
  const { rows, total, tab, counts } = await cifRates.listRates({
    tab: req.query.tab, search: req.query.search, page, limit, skip,
  });
  res.json({
    success: true,
    data: rows,
    meta: {
      ...buildMeta(total, page, limit),
      tab,
      counts,
      canEnter: cifRates.isRateUser(req.user),
      validHours: CifRate.VALID_HOURS,
    },
  });
});

// POST /api/cif-rates — the CIF rate user enters (or renews) a rate.
const enterRate = asyncHandler(async (req, res) => {
  const rate = await cifRates.enterRate({ ...req.body, user: req.user });
  await logActivity({
    userId: req.user._id, action: 'CIF_RATE_ENTERED', entity: 'CifRate', entityId: rate._id,
    details:
      `CIF rate ${rate.currency} ${rate.amount} for ${cifRates.routeLabel(rate)} — ` +
      `valid until ${cifRates.dateTimeLabel(rate.validUntil)}`,
    ip: req.ip,
  });
  res.status(201).json({
    success: true,
    message: `Rate saved — valid until ${cifRates.dateTimeLabel(rate.validUntil)}`,
    data: rate,
  });
});

module.exports = { requireRateUser, lookupRate, deskInfo, listPorts, requestRate, listRates, enterRate };

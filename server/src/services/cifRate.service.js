/**
 * CIF rates — who may quote ocean freight + insurance, and for how long.
 *
 * A sales executive quoting CIF names the route (port of loading → destination
 * port) and the load option. They can no longer type the freight themselves:
 * the amount comes from the CIF rate user (the account holding the
 * `cif_rates` module — admins included only if it is ticked on their account),
 * and an entered rate is usable by every executive for 48 hours. After that a
 * new CIF kit for the route needs a fresh rate.
 *
 * Rates are keyed per route + load option, not per lead, and are stored in the
 * currency the forwarder quoted; the export engine converts to the quote
 * currency at the day's exchange rate.
 */
const CifRate = require('../models/CifRate');
const User = require('../models/User');
const ExchangeRate = require('../models/ExchangeRate');
const ApiError = require('../utils/ApiError');
const { currencyDecimals } = require('../config/currencies');
const { INDIAN_PORTS, OVERSEAS_PORTS, findIndianPort, findOverseasPort } = require('../config/ports');
const { searchRegex } = require('../utils/sanitize');
const { notifyUser } = require('./push.service');

const MODULE = 'cif_rates';
// The FOB prices are costed to Nhava Sheva, so that is the default port of loading.
const DEFAULT_FROM_PORT = 'Nhava Sheva';
const LOAD_LABELS = { ft20: '20 ft FCL', ft40: '40 ft FCL', ton5: '5 Ton Mixed Load' };
const HOUR_MS = 60 * 60 * 1000;

/** Which freight rate a shipment needs (mirrors exportKit's fobVariantKey). */
const loadOptionFor = (loadingType, containerSize) => (loadingType === 'part' ? 'ton5' : containerSize);

/**
 * Entering a rate is the one thing an admin does NOT get by default: the
 * module has to be ticked on the account itself.
 */
const isRateUser = (user) => Boolean(user && (user.modules || []).includes(MODULE));

/** "06 Dec 2026, 3:40 pm IST" — plain ASCII so it prints in the PDF fonts too. */
const dateTimeLabel = (d) =>
  `${new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  })
    .format(new Date(d))
    .replace(/[  ]/g, ' ')} IST`;

/** Collapses spacing; an all-lowercase or ALL-CAPS name is put in Title Case. */
function tidyPort(name) {
  const s = String(name || '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  if (s !== s.toLowerCase() && s !== s.toUpperCase()) return s;
  return s.toLowerCase().replace(/(^|[\s\-/(])([a-z])/g, (_m, sep, ch) => sep + ch.toUpperCase());
}

/**
 * Validated route for a lookup, a request or a rate entry: an Indian port of
 * loading and a destination port outside India. A listed port (or one of its
 * other names) is stored under its one listed spelling; a port that is not on
 * either list is accepted as typed.
 */
function routeOf({ fromPort, toPort, loadOption }) {
  const typedFrom = tidyPort(fromPort) || DEFAULT_FROM_PORT;
  const typedTo = tidyPort(toPort);
  if (!CifRate.portKey(typedTo)) throw ApiError.badRequest('Choose the CIF destination port');
  if (!CifRate.portKey(typedFrom)) throw ApiError.badRequest('Choose the port of loading');
  if (findOverseasPort(typedFrom)) throw ApiError.badRequest(`${typedFrom} is not an Indian port — choose the Indian port the shipment loads at`);
  if (findIndianPort(typedTo)) throw ApiError.badRequest(`${typedTo} is an Indian port — choose the destination port outside India`);
  const from = findIndianPort(typedFrom)?.name || typedFrom;
  const to = findOverseasPort(typedTo)?.name || typedTo;
  if (!CifRate.LOAD_OPTIONS.includes(loadOption)) throw ApiError.badRequest('Unknown load option for the CIF rate');
  if (CifRate.portKey(from) === CifRate.portKey(to)) {
    throw ApiError.badRequest('The port of loading and the destination port are the same');
  }
  return { fromPort: from, toPort: to, loadOption, routeKey: CifRate.routeKey(from, to, loadOption) };
}

const routeLabel = (r) => `${r.fromPort} → ${r.toPort} · ${LOAD_LABELS[r.loadOption] || r.loadOption}`;

const liveFilter = (at = new Date()) => ({ status: 'quoted', supersededAt: null, validUntil: { $gt: at } });

/** The rate in force for a route right now, or null. */
function findLiveRate(route, at = new Date()) {
  return CifRate.findOne({ routeKey: route.routeKey, ...liveFilter(at) })
    .sort({ quotedAt: -1 })
    .populate('quotedBy', 'name');
}

/** Active accounts that may enter rates. */
const rateUsers = () => User.find({ isActive: true, modules: MODULE }).select('_id name').lean();

/** Converts a rate into the quote currency at the stored daily exchange rate. */
function convertAmount(amount, from, to, fxDoc) {
  const f = 10 ** currencyDecimals(to);
  const round = (n) => Math.round((Number(n) || 0) * f) / f;
  if (from === to) return round(amount);
  const inrPer = (code) => {
    if (code === 'INR') return 1;
    const rate = Number(fxDoc?.inrPer?.[code]);
    if (!(rate > 0)) throw ApiError.badRequest(`No stored exchange rate for ${code} — refresh or set rates first`);
    return rate;
  };
  return round((Number(amount) * inrPer(from)) / inrPer(to));
}

/** Names of the accounts that enter CIF rates (may be none). */
const deskUserNames = async () => (await rateUsers()).map((u) => u.name);

/**
 * What the export step shows for a route: the rate in force, else the open
 * request, else the last (expired) rate for reference.
 */
async function lookup(input) {
  const route = routeOf(input);
  const now = new Date();
  const [live, pending, last, desk] = await Promise.all([
    findLiveRate(route, now),
    CifRate.findOne({ routeKey: route.routeKey, status: 'pending' }).populate('requests.by', 'name'),
    CifRate.findOne({ routeKey: route.routeKey, status: 'quoted' }).sort({ quotedAt: -1 }).populate('quotedBy', 'name'),
    rateUsers(),
  ]);
  return {
    route,
    live,
    pending: live ? null : pending,
    last: live ? null : last,
    deskUsers: desk.map((u) => u.name),
  };
}

/**
 * A sales executive asks for a route's rate. Returns the live rate when there
 * already is one; otherwise opens the request (or joins the open one) and
 * tells the CIF rate user.
 */
async function requestRate({ fromPort, toPort, loadOption, user, lead }) {
  const route = routeOf({ fromPort, toPort, loadOption });
  const live = await findLiveRate(route);
  if (live) return { route, live, pending: null, created: false };

  const requester = { by: user._id, lead: lead?._id, leadRef: lead?.refNumber || '', at: new Date() };
  let pending = await CifRate.findOne({ routeKey: route.routeKey, status: 'pending' });
  let created = false;
  if (!pending) {
    // Keep one spelling per route: reuse the names it was last quoted under.
    const prior = await CifRate.findOne({ routeKey: route.routeKey }).sort({ createdAt: -1 }).select('fromPort toPort');
    try {
      pending = await CifRate.create({
        fromPort: prior?.fromPort || route.fromPort,
        toPort: prior?.toPort || route.toPort,
        loadOption: route.loadOption,
        routeKey: route.routeKey,
        status: 'pending',
        requests: [requester],
      });
      created = true;
    } catch (err) {
      // Two executives asked at the same moment — share the request that won.
      if (err.code !== 11000) throw err;
      pending = await CifRate.findOne({ routeKey: route.routeKey, status: 'pending' });
      if (!pending) throw err;
    }
  }

  let joined = false;
  if (!created) {
    const same = (r) =>
      String(r.by) === String(user._id) && String(r.lead || '') === String(lead?._id || '');
    if (!pending.requests.some(same)) {
      pending.requests.push(requester);
      await pending.save();
      joined = true;
    }
  }

  const desk = await rateUsers();
  if (created || joined) {
    const payload = {
      title: `CIF rate needed: ${pending.fromPort} → ${pending.toPort}`,
      body:
        `${LOAD_LABELS[pending.loadOption]} · asked by ${user.name}` +
        (lead ? ` for ${lead.businessName} (${lead.refNumber})` : ''),
      url: '/cif-rates',
      tag: `cif-request-${pending._id}`,
    };
    if (desk.length) {
      desk.forEach((u) => notifyUser(u._id, payload));
    } else {
      // Nobody can answer it yet — tell the admins so they assign someone.
      const admins = await User.find({ isActive: true, role: 'admin' }).select('_id').lean();
      admins.forEach((a) =>
        notifyUser(a._id, {
          ...payload,
          title: 'CIF rate requested — no CIF rate user assigned',
          body: `${routeLabel(pending)}. Tick "CIF Rate Desk" on a user under Users so the rate can be entered.`,
          url: '/users',
        })
      );
    }
  }

  await pending.populate('requests.by', 'name');
  return { route, live: null, pending, created, deskUsers: desk.map((u) => u.name) };
}

/**
 * The CIF rate user enters a rate: answers the open request for the route if
 * there is one (telling everyone who asked), otherwise records a new rate.
 * `rateId` points at the request being answered or the earlier rate being
 * renewed — the route is taken from it. Any rate still in force for the route
 * is superseded, so one route never has two live rates.
 */
async function enterRate({ rateId, fromPort, toPort, loadOption, amount, currency, note, user }) {
  let source = null;
  if (rateId) {
    source = await CifRate.findById(rateId);
    if (!source) throw ApiError.notFound('That CIF rate request no longer exists');
  }
  const route = source
    ? { fromPort: source.fromPort, toPort: source.toPort, loadOption: source.loadOption, routeKey: source.routeKey }
    : routeOf({ fromPort, toPort, loadOption });
  if (!(Number(amount) > 0)) throw ApiError.badRequest('Enter the freight + insurance amount');

  const now = new Date();
  const fields = {
    status: 'quoted',
    amount: Number(amount),
    currency,
    note: note || '',
    quotedBy: user._id,
    quotedAt: now,
    validUntil: new Date(now.getTime() + CifRate.VALID_HOURS * HOUR_MS),
    supersededAt: null,
  };

  await CifRate.updateMany({ routeKey: route.routeKey, ...liveFilter(now) }, { $set: { supersededAt: now } });

  let doc = await CifRate.findOne({ routeKey: route.routeKey, status: 'pending' });
  if (doc) {
    Object.assign(doc, fields);
    await doc.save();
  } else {
    doc = await CifRate.create({
      fromPort: route.fromPort,
      toPort: route.toPort,
      loadOption: route.loadOption,
      routeKey: route.routeKey,
      ...fields,
    });
  }

  // Everyone who was waiting on this route, once each, with the lead they asked from.
  const told = new Set([String(user._id)]);
  doc.requests.forEach((r) => {
    const id = String(r.by);
    if (told.has(id)) return;
    told.add(id);
    notifyUser(r.by, {
      title: `CIF rate ready: ${doc.fromPort} → ${doc.toPort}`,
      body:
        `${LOAD_LABELS[doc.loadOption]} · ${doc.currency} ${Number(doc.amount).toLocaleString('en-US')} ` +
        `freight + insurance · valid until ${dateTimeLabel(doc.validUntil)}`,
      url: r.lead ? `/leads/${r.lead}` : '/leads',
      tag: `cif-rate-${doc._id}`,
    });
  });

  await doc.populate([
    { path: 'quotedBy', select: 'name' },
    { path: 'requests.by', select: 'name' },
  ]);
  return doc;
}

/** The CIF Rates screen: waiting requests, rates in force, and the history. */
async function listRates({ tab, search, page, limit, skip }) {
  const now = new Date();
  const TABS = {
    pending: { filter: { status: 'pending' }, sort: { createdAt: 1 } },
    live: { filter: liveFilter(now), sort: { validUntil: 1 } },
    history: {
      filter: { status: 'quoted', $or: [{ supersededAt: { $ne: null } }, { validUntil: { $lte: now } }] },
      sort: { quotedAt: -1 },
    },
  };
  const key = Object.hasOwn(TABS, tab) ? tab : 'pending';
  const filter = { ...TABS[key].filter };
  if (search) {
    const rx = searchRegex(search);
    filter.$and = [{ $or: [{ fromPort: rx }, { toPort: rx }] }];
  }

  const [rows, total, counts] = await Promise.all([
    CifRate.find(filter)
      .sort(TABS[key].sort)
      .skip(skip)
      .limit(limit)
      .populate('quotedBy', 'name')
      .populate('requests.by', 'name'),
    CifRate.countDocuments(filter),
    Promise.all(Object.entries(TABS).map(async ([k, def]) => [k, await CifRate.countDocuments(def.filter)])),
  ]);
  return { rows, total, tab: key, counts: Object.fromEntries(counts) };
}

/**
 * The two port dropdowns: Indian ports of loading and destination ports
 * outside India. Each is the listed ports (config/ports.js) followed by any
 * unlisted port a rate has already been asked for, so a port typed once is a
 * choice from then on.
 */
async function listPorts() {
  const [from, to] = await Promise.all([CifRate.distinct('fromPort'), CifRate.distinct('toPort')]);
  const build = (listed, used, find) => {
    const out = listed.map((p) => ({
      name: p.name,
      region: p.region,
      // Other names for the same port (typing one selects the port) and the
      // cities it serves (typing one finds the port).
      aliases: p.aliases || [],
      search: p.search || '',
    }));
    const seen = new Set();
    used
      .filter((name) => CifRate.portKey(name) && !find(name))
      .sort((a, b) => a.localeCompare(b))
      .forEach((name) => {
        const k = CifRate.portKey(name);
        if (seen.has(k)) return;
        seen.add(k);
        out.push({ name, region: '', aliases: [], search: '' });
      });
    return out;
  };
  return {
    indian: build(INDIAN_PORTS, from, findIndianPort),
    overseas: build(OVERSEAS_PORTS, to, findOverseasPort),
  };
}

/**
 * The CIF part of a shipment being previewed or confirmed: the rate in force
 * for its route, converted into the quote currency. Throws when there is no
 * valid rate — a CIF kit cannot be priced without one.
 */
async function resolveForShipment({ fromPort, toPort, loadingType, containerSize, currency }, fxDoc) {
  const route = routeOf({ fromPort, toPort, loadOption: loadOptionFor(loadingType, containerSize) });
  const rate = await findLiveRate(route);
  if (!rate) {
    throw ApiError.badRequest(
      `There is no valid CIF rate for ${routeLabel(route)}. Request it from the CIF rate desk — rates are valid for ${CifRate.VALID_HOURS} hours once entered.`
    );
  }
  const fx = fxDoc || (await ExchangeRate.getGlobal());
  return {
    rate,
    fromPort: rate.fromPort,
    port: rate.toPort,
    charge: convertAmount(rate.amount, rate.currency, currency, fx),
    rateAmount: rate.amount,
    rateCurrency: rate.currency,
    validUntil: rate.validUntil,
    rateBy: rate.quotedBy?.name || '',
  };
}

module.exports = {
  MODULE,
  DEFAULT_FROM_PORT,
  LOAD_LABELS,
  loadOptionFor,
  isRateUser,
  deskUserNames,
  dateTimeLabel,
  routeOf,
  routeLabel,
  convertAmount,
  findLiveRate,
  lookup,
  requestRate,
  enterRate,
  listRates,
  listPorts,
  resolveForShipment,
};

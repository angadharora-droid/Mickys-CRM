const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../utils/ApiError');
const PmsItem = require('../models/PmsItem');
const PmsLot = require('../models/PmsLot');
const PmsMove = require('../models/PmsMove');
const PmsCount = require('../models/PmsCount');
const Setting = require('../models/Setting');
const { getPagination, buildMeta } = require('../utils/pagination');
const { logActivity } = require('../services/activity.service');
const stock = require('../services/pmsStock.service');
const dayClose = require('../services/pmsDayClose.service');
const { monthLabel, addMonths, currentMonth } = require('../services/pmsPlan.service');
const { HOME_STORE, locationLabel, hasDesk, canSeeCost, round2, round3, dayToDate } = require('../config/pms');

const { COUNT_PLACES } = PmsCount;

/**
 * Physical stock counts (models/PmsCount.js): a blind count of one place, a
 * second count of the lines that are far from the book, and management's
 * approval before any difference touches the stock.
 */

const OPEN = ['counting', 'recount', 'review'];
const BLIND = ['counting', 'recount'];
/** Item types a place holds. The floor only ever holds what the store issued. */
const PLACE_TYPES = { rm_store: ['rm', 'pm'], sfg_store: ['sfg'], fg_store: ['sfg', 'fg'], floor: ['rm', 'pm'] }; // FG store: packed pouches
/** The store keeper counts the stores; the floor is counted by whoever works it. */
const countDesks = (location) => (location === 'floor' ? ['production', 'stores', 'management'] : ['stores', 'management']);
const canCount = (user, location) => hasDesk(user, ...countDesks(location));

const COUNT_REFS = [
  { path: 'lines.item', select: 'code name unit type category sellingPrice' },
  { path: 'startedBy', select: 'name' },
  { path: 'submittedBy', select: 'name' },
  { path: 'decidedBy', select: 'name' },
];

const idOf = (v) => String(v?._id || v);
const lineKey = (item, lot) => `${idOf(item)}|${lot ? idOf(lot) : ''}`;
const rupees = (n) => `₹${Math.abs(Number(n || 0)).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Pouches and boxes are sold; raw and packing material is not. */
const SOLD = ['sfg', 'fg'];
/**
 * What one unit on a count line sells for: the price kept on the line when the
 * count was handed in or approved, else the item's price now. Raw and packing
 * material has none. `item` is the line's item (its type and price), if known.
 */
const priceOf = (l, item) => {
  if (item && !SOLD.includes(item.type)) return 0;
  return l.unitPrice > 0 ? l.unitPrice : item?.sellingPrice || 0;
};

/**
 * A sheet's figures three ways — by count (lines), at purchase cost and at
 * selling price — over the lines that were counted. For SFG and FG "cost" is
 * what they cost to make.
 */
function moneyTotals(lines, itemOf) {
  const t = { bookValue: 0, countValue: 0, bookSale: 0, countSale: 0, lossSale: 0, gainSale: 0, sellable: 0, unpriced: 0 };
  for (const l of lines) {
    if (l.countQty === null || l.countQty === undefined) continue;
    const item = itemOf(l);
    const price = priceOf(l, item);
    t.bookValue += (l.bookQty || 0) * (l.unitCost || 0);
    t.countValue += l.countQty * (l.unitCost || 0);
    if (item ? SOLD.includes(item.type) : price > 0) {
      t.sellable += 1;
      if (!price) t.unpriced += 1;
    }
    t.bookSale += (l.bookQty || 0) * price;
    t.countSale += l.countQty * price;
    const v = (l.diff || 0) * price;
    if (v < 0) t.lossSale -= v;
    else t.gainSale += v;
  }
  for (const k of ['bookValue', 'countValue', 'bookSale', 'countSale', 'lossSale', 'gainSale']) t[k] = round2(t[k]);
  t.netSale = round2(t.gainSale - t.lossSale);
  return t;
}
const populated = (l) => (l.item && l.item.type ? l.item : null);

const countMeta = (user, doc) => ({
  canStart: hasDesk(user, 'stores', 'production', 'management'),
  canCount: doc ? canCount(user, doc.location) : undefined,
  canApprove: hasDesk(user, 'management'),
  showCost: canSeeCost(user),
});

/**
 * A sheet as a user may see it. While it is being counted nobody is shown the
 * book or the differences — that is what makes the count blind. Money is for
 * the desks that work with it.
 */
function presentCount(doc, user) {
  const o = doc.toObject ? doc.toObject() : doc;
  const blind = BLIND.includes(o.status);
  const showCost = canSeeCost(user);
  const lines = o.lines.map((l) => {
    const line = { ...l };
    if (blind) {
      for (const k of ['bookQty', 'diff', 'firstQty', 'moved', 'unitCost', 'value', 'unitPrice']) delete line[k];
    } else if (!showCost) {
      delete line.unitCost;
      delete line.value;
      delete line.unitPrice;
    } else {
      line.unitPrice = priceOf(l, populated(l));
      line.saleValue = round2((l.diff || 0) * line.unitPrice);
    }
    if (line.item && line.item.type && !showCost) line.item = { ...line.item, sellingPrice: undefined };
    return line;
  });
  let totals;
  if (blind) totals = { counted: o.lines.filter((l) => l.countQty !== null && l.countQty !== undefined).length };
  else if (showCost) totals = { ...o.totals, ...moneyTotals(o.lines, populated) };
  else totals = { counted: o.totals.counted, matched: o.totals.matched, short: o.totals.short, over: o.totals.over };
  return { ...o, lines, totals };
}

/**
 * What the place holds now, one row per item and batch, in shelf order.
 * `only` narrows the sheet to hand-picked items.
 */
async function bookLines(location, types, only = []) {
  const picked = new Set(only.map(String));
  const held = (await stock.balances({ locations: [location] })).filter((b) => b.qty > 0 && (!picked.size || picked.has(String(b.item))));
  if (!held.length) return [];
  const items = new Map(
    (await PmsItem.find({ _id: { $in: [...new Set(held.map((b) => b.item))] } }).select('name type').lean()).map((i) => [String(i._id), i])
  );
  const lots = new Map(
    (await PmsLot.find({ _id: { $in: held.filter((b) => b.lot).map((b) => b.lot) } }).select('lotNo expiryDate').lean()).map((l) => [String(l._id), l])
  );
  const far = 8.64e15;
  return held
    .filter((b) => items.has(b.item) && (!types.length || types.includes(items.get(b.item).type)))
    .map((b) => ({ b, item: items.get(b.item), lot: b.lot ? lots.get(b.lot) : null }))
    .sort(
      (x, y) =>
        x.item.name.localeCompare(y.item.name) ||
        (x.lot?.expiryDate ? new Date(x.lot.expiryDate).getTime() : far) - (y.lot?.expiryDate ? new Date(y.lot.expiryDate).getTime() : far) ||
        String(x.lot?.lotNo || '').localeCompare(String(y.lot?.lotNo || ''))
    )
    .map(({ b, lot }) => ({ item: b.item, lot: b.lot || null, lotNo: lot?.lotNo || '', expiryDate: lot?.expiryDate || null }));
}

// GET /api/pms/counts?status=open|review|done|all&page=&limit=
const listCounts = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination({ ...req.query, limit: req.query.limit || '30' });
  const filter = {};
  const { status } = req.query;
  if (status === 'open') filter.status = { $in: OPEN };
  else if (status === 'review') filter.status = 'review';
  else if (status === 'done') filter.status = { $in: ['posted', 'cancelled', 'reversed'] };
  if (COUNT_PLACES.includes(req.query.location)) filter.location = req.query.location;

  const [docs, total, openDocs, held] = await Promise.all([
    PmsCount.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).populate('startedBy', 'name').lean(),
    PmsCount.countDocuments(filter),
    PmsCount.find({ status: { $in: OPEN } }).select('number location status').lean(),
    stock.balances({ locations: COUNT_PLACES }),
  ]);
  const showCost = canSeeCost(req.user);
  const openAt = new Map(openDocs.map((d) => [d.location, d]));
  // Item types and prices, to show each finished count at selling price too.
  const itemInfo = showCost
    ? new Map((await PmsItem.find({ _id: { $in: [...new Set(docs.flatMap((d) => d.lines.map((l) => String(l.item))))] } }).select('type sellingPrice').lean()).map((i) => [String(i._id), i]))
    : new Map();
  res.json({
    success: true,
    data: docs.map((d) => {
      const blind = BLIND.includes(d.status);
      return {
        _id: d._id, number: d.number, location: d.location, date: d.date, status: d.status, round: d.round, note: d.note,
        types: d.types, picked: (d.items || []).length, startedBy: d.startedBy, createdAt: d.createdAt, postedAt: d.postedAt,
        lineCount: d.lines.length,
        counted: d.lines.filter((l) => l.countQty !== null && l.countQty !== undefined).length,
        toRecount: d.lines.filter((l) => l.recount).length,
        short: blind ? undefined : d.totals.short,
        over: blind ? undefined : d.totals.over,
        netValue: blind || !showCost ? undefined : d.totals.netValue,
        netSale: blind || !showCost ? undefined : moneyTotals(d.lines, (l) => itemInfo.get(String(l.item))).netSale,
      };
    }),
    meta: {
      ...buildMeta(total, page, limit),
      ...countMeta(req.user),
      open: openDocs.length,
      review: openDocs.filter((d) => d.status === 'review').length,
      // For the "start a count" dialog: what each place holds and whether a sheet is already open there.
      places: COUNT_PLACES.map((key) => ({
        key,
        label: locationLabel(key),
        lines: held.filter((b) => b.location === key && b.qty > 0).length,
        open: openAt.get(key)?.number || null,
        mine: canCount(req.user, key),
      })),
    },
  });
});

// GET /api/pms/counts/:id
const getCount = asyncHandler(async (req, res) => {
  const doc = await PmsCount.findById(req.params.id).populate(COUNT_REFS);
  if (!doc) throw ApiError.notFound('Stock count not found');
  const setting = await Setting.getGlobal();
  res.json({
    success: true,
    data: presentCount(doc, req.user),
    meta: { ...countMeta(req.user, doc), recountPct: setting.pms.approvals.recountPct },
  });
});

// POST /api/pms/counts — open a count sheet for one place. It lists every
// item and batch the book holds there, without the quantities.
const startCount = asyncHandler(async (req, res) => {
  const { location, date, note } = req.body;
  await dayClose.assertDayOpen(date);
  if (!canCount(req.user, location)) throw ApiError.forbidden(`Your desk does not count the ${locationLabel(location)}`);
  const types = [...new Set(req.body.types || [])];
  const allowed = PLACE_TYPES[location];
  if (types.some((t) => !allowed.includes(t))) throw ApiError.badRequest(`The ${locationLabel(location)} does not hold that kind of item`);
  // Naming every type the place holds is the same as naming none.
  const scope = types.length === allowed.length ? [] : types;

  // A few hand-picked items: each must be something this place holds.
  const pickedIds = [...new Set(req.body.items || [])];
  const picked = pickedIds.length ? await PmsItem.find({ _id: { $in: pickedIds } }).select('name type').lean() : [];
  if (picked.length !== pickedIds.length) throw ApiError.badRequest('An item you picked no longer exists');
  for (const item of picked) {
    if (!allowed.includes(item.type)) {
      throw ApiError.badRequest(`${item.name} is kept in the ${locationLabel(HOME_STORE[item.type])}, not the ${locationLabel(location)}`);
    }
  }

  const doc = await stock.withStockLock(async () => {
    const open = await PmsCount.findOne({ location, status: { $in: OPEN } }).select('number');
    if (open) throw ApiError.badRequest(`${open.number} is still open for the ${locationLabel(location)} — finish or cancel it before starting another`);
    const lines = await bookLines(location, pickedIds.length ? [] : scope, pickedIds);
    // A picked raw or packing item the book shows none of still gets a line,
    // so "none there" is a count and not a gap. (Pouches and boxes are found
    // by their batch number, under "found on the shelf".)
    const onSheet = new Set(lines.map((l) => String(l.item)));
    for (const item of picked) {
      if (!onSheet.has(String(item._id)) && (item.type === 'rm' || item.type === 'pm')) lines.push({ item: item._id, lot: null, lotNo: '', expiryDate: null });
    }
    return PmsCount.create({
      number: await stock.nextNumber('CNT'),
      location,
      date: dayToDate(date),
      types: pickedIds.length ? [] : scope,
      items: pickedIds,
      note,
      lines,
      startedBy: req.user._id,
    });
  });
  await doc.populate(COUNT_REFS);
  await logActivity({
    userId: req.user._id, action: 'PMS_COUNT_STARTED', entity: 'PmsCount', entityId: doc._id,
    details: `Started stock count ${doc.number} of the ${locationLabel(location)} — ${plural(doc.lines.length, 'line')}`, ip: req.ip,
  });
  res.status(201).json({
    success: true,
    message: doc.lines.length
      ? `${doc.number} started — ${plural(doc.lines.length, 'line')} to count`
      : `${doc.number} started — the book shows nothing here, add whatever you find`,
    data: presentCount(doc, req.user),
  });
});

/** Writes what was typed onto the sheet. Lines not sent keep what they had. */
async function applyCounts(doc, body) {
  const recounting = doc.status === 'recount';
  for (const { line, qty } of body.lines || []) {
    const l = doc.lines.id(line);
    if (!l) continue;
    // In a recount only the lines sent back are open; the rest are settled.
    if (recounting && !l.recount) continue;
    l.countQty = qty === null ? null : round3(qty);
  }
  if (body.note !== undefined) doc.note = body.note;
  if (recounting || body.added === undefined) return;

  // "Found on the shelf" lines are sent whole each time and replace the old ones.
  const found = body.added.filter((a) => a.item);
  const items = new Map((await PmsItem.find({ _id: { $in: found.map((a) => a.item) } }).select('name type')).map((i) => [String(i._id), i]));
  const allowed = doc.types.length ? doc.types : PLACE_TYPES[doc.location];
  const onBook = new Set(doc.lines.filter((l) => !l.added).map((l) => `${idOf(l.item)}|${l.lotNo}`));
  const seen = new Set();
  const lines = [];
  for (const a of found) {
    const item = items.get(a.item);
    if (!item) throw ApiError.badRequest('An item you added no longer exists');
    if (!PLACE_TYPES[doc.location].includes(item.type)) {
      throw ApiError.badRequest(`${item.name} is kept in the ${locationLabel(HOME_STORE[item.type])}, not the ${locationLabel(doc.location)}`);
    }
    if (!allowed.includes(item.type)) throw ApiError.badRequest(`${item.name} is outside what this sheet is counting`);
    if (doc.items.length && !doc.items.some((id) => String(id) === String(a.item))) {
      throw ApiError.badRequest(`${item.name} is not one of the items picked for this count`);
    }
    const lotNo = String(a.lotNo || '').trim().toUpperCase();
    if (!lotNo && (item.type === 'sfg' || item.type === 'fg')) {
      throw ApiError.badRequest(`Type the batch number printed on the ${item.type === 'fg' ? 'box' : 'pouch'} for ${item.name}`);
    }
    const key = `${a.item}|${lotNo}`;
    if (onBook.has(key)) throw ApiError.badRequest(`${item.name}${lotNo ? ` batch ${lotNo}` : ''} is already on the sheet — type its count there`);
    if (seen.has(key)) throw ApiError.badRequest(`${item.name}${lotNo ? ` batch ${lotNo}` : ''} is added twice`);
    seen.add(key);
    const lot = lotNo ? await PmsLot.findOne({ item: a.item, lotNo }).select('expiryDate') : null;
    lines.push({
      item: a.item, lot: lot?._id || null, lotNo, expiryDate: lot?.expiryDate || null, added: true,
      countQty: a.qty === null ? null : round3(a.qty),
    });
  }
  doc.lines = [...doc.lines.filter((l) => !l.added), ...lines];
}

/** Book, difference and value for the lines just counted. Call inside the stock lock. */
async function measure(doc, lines) {
  if (!lines.length) return;
  const itemIds = [...new Set(lines.map((l) => idOf(l.item)))];
  const [held, items, lots, moved] = await Promise.all([
    stock.balances({ items: itemIds, locations: [doc.location] }),
    PmsItem.find({ _id: { $in: itemIds } }).select('avgCost type sellingPrice').lean(),
    PmsLot.find({ _id: { $in: lines.filter((l) => l.lot).map((l) => l.lot) } }).select('unitCost').lean(),
    // Papers posted for these items in this place since the sheet was opened.
    PmsMove.find({
      item: { $in: itemIds }, createdAt: { $gt: doc.createdAt }, $or: [{ from: doc.location }, { to: doc.location }],
    }).select('item lot').lean(),
  ]);
  const book = new Map(held.map((b) => [lineKey(b.item, b.lot), b.qty]));
  const avg = new Map(items.map((i) => [String(i._id), i.avgCost || 0]));
  const price = new Map(items.map((i) => [String(i._id), SOLD.includes(i.type) ? i.sellingPrice || 0 : 0]));
  const lotCost = new Map(lots.map((l) => [String(l._id), l.unitCost || 0]));
  const touched = new Set(moved.map((m) => lineKey(m.item, m.lot)));
  for (const l of lines) {
    l.bookQty = round3(book.get(lineKey(l.item, l.lot)) || 0);
    l.diff = round3(l.countQty - l.bookQty);
    l.unitCost = round2((l.lot && lotCost.get(idOf(l.lot)) > 0 ? lotCost.get(idOf(l.lot)) : avg.get(idOf(l.item))) || 0);
    l.value = round2(l.diff * l.unitCost);
    l.unitPrice = price.get(idOf(l.item)) || 0;
    l.moved = touched.has(lineKey(l.item, l.lot));
  }
}

function setTotals(doc) {
  const counted = doc.lines.filter((l) => l.countQty !== null && l.countQty !== undefined);
  const short = counted.filter((l) => l.diff < 0);
  const over = counted.filter((l) => l.diff > 0);
  const lossValue = round2(short.reduce((s, l) => s - l.value, 0));
  const gainValue = round2(over.reduce((s, l) => s + l.value, 0));
  doc.totals = {
    counted: counted.length, matched: counted.length - short.length - over.length, short: short.length, over: over.length,
    lossValue, gainValue, netValue: round2(gainValue - lossValue),
  };
}

/** The lines management has to look at: counted, and off the book. */
const differing = (doc) => doc.lines.filter((l) => l.countQty !== null && l.countQty !== undefined && l.diff !== 0);

// PUT /api/pms/counts/:id — save the count so far (a store takes hours).
const saveCount = asyncHandler(async (req, res) => {
  const doc = await PmsCount.findById(req.params.id);
  if (!doc) throw ApiError.notFound('Stock count not found');
  if (!BLIND.includes(doc.status)) throw ApiError.badRequest('This count has been handed in — it cannot be changed');
  if (!canCount(req.user, doc.location)) throw ApiError.forbidden(`Your desk does not count the ${locationLabel(doc.location)}`);
  await applyCounts(doc, req.body);
  await doc.save();
  await doc.populate(COUNT_REFS);
  res.json({ success: true, message: 'Count saved — carry on when you are ready', data: presentCount(doc, req.user) });
});

// POST /api/pms/counts/:id/submit — hand the count in. The book is read now,
// lines far from it go back for one more count, and the rest wait for
// management (or the sheet closes by itself when everything matched).
const submitCount = asyncHandler(async (req, res) => {
  const setting = await Setting.getGlobal();
  const limit = setting.pms.approvals.recountPct || 0;
  const doc = await stock.withStockLock(async () => {
    const d = await PmsCount.findById(req.params.id);
    if (!d) throw ApiError.notFound('Stock count not found');
    if (!BLIND.includes(d.status)) throw ApiError.badRequest('This count has already been handed in');
    if (!canCount(req.user, d.location)) throw ApiError.forbidden(`Your desk does not count the ${locationLabel(d.location)}`);
    await applyCounts(d, req.body);
    const done = (l) => l.countQty !== null && l.countQty !== undefined;

    if (d.status === 'counting') {
      const counted = d.lines.filter(done);
      if (!counted.length) throw ApiError.badRequest('Count at least one item before handing the sheet in');
      await measure(d, counted);
      // A line is counted again when it is off the book by more than the limit.
      const far = counted.filter((l) => l.diff !== 0 && (l.bookQty > 0 ? (Math.abs(l.diff) / l.bookQty) * 100 : 100) > limit);
      if (far.length) {
        for (const l of far) {
          l.firstQty = l.countQty;
          l.countQty = null;
          l.recount = true;
        }
        d.status = 'recount';
        d.round = 2;
        d.recountNote = '';
      }
    } else {
      const again = d.lines.filter((l) => l.recount);
      if (again.some((l) => !done(l))) throw ApiError.badRequest('Count every item on the list — type 0 where there is none');
      await measure(d, again);
      for (const l of again) {
        l.recount = false;
        l.recounted = true;
      }
      d.status = 'review';
    }

    if (d.status !== 'recount') {
      if (differing(d).length) d.status = 'review';
      else {
        // Nothing to adjust: the sheet closes without waiting for anyone.
        d.status = 'posted';
        d.postedAt = new Date();
        d.decisionNote = 'Matched the book';
      }
    }
    d.submittedBy = req.user._id;
    d.submittedAt = new Date();
    setTotals(d);
    await d.save();
    return d;
  });

  const again = doc.lines.filter((l) => l.recount).length;
  await logActivity({
    userId: req.user._id, action: 'PMS_COUNT_SUBMITTED', entity: 'PmsCount', entityId: doc._id,
    details: `Handed in stock count ${doc.number} (${locationLabel(doc.location)}) — ${
      doc.status === 'recount' ? `${plural(again, 'line')} to count again` : doc.status === 'review' ? `${plural(differing(doc).length, 'difference')} for management` : 'matched the book'
    }`, ip: req.ip,
  });
  await doc.populate(COUNT_REFS);
  res.json({
    success: true,
    message:
      doc.status === 'recount'
        ? `${plural(again, 'item')} did not match — count ${again === 1 ? 'it' : 'them'} once more`
        : doc.status === 'review'
          ? `${doc.number} handed in — ${plural(differing(doc).length, 'difference')} waiting for management`
          : `${doc.number} matched the book — nothing to adjust`,
    data: presentCount(doc, req.user),
  });
});

// POST /api/pms/counts/:id/recount — management wants lines counted again.
const recountCount = asyncHandler(async (req, res) => {
  const doc = await PmsCount.findById(req.params.id);
  if (!doc) throw ApiError.notFound('Stock count not found');
  if (doc.status !== 'review') throw ApiError.badRequest('Only a count waiting for approval can be sent back');
  const wanted = new Set(req.body.lines || []);
  const lines = differing(doc).filter((l) => !wanted.size || wanted.has(String(l._id)));
  if (!lines.length) throw ApiError.badRequest('Choose at least one line that is off the book');
  for (const l of lines) {
    if (l.firstQty === null || l.firstQty === undefined) l.firstQty = l.countQty;
    l.countQty = null;
    l.recount = true;
  }
  doc.status = 'recount';
  doc.round += 1;
  doc.recountNote = req.body.note || '';
  await doc.save();
  await logActivity({
    userId: req.user._id, action: 'PMS_COUNT_SENT_BACK', entity: 'PmsCount', entityId: doc._id,
    details: `Sent ${doc.number} back — ${plural(lines.length, 'line')} to count again`, ip: req.ip,
  });
  await doc.populate(COUNT_REFS);
  res.json({ success: true, message: `${doc.number} sent back — ${plural(lines.length, 'line')} to count again`, data: presentCount(doc, req.user) });
});

// POST /api/pms/counts/:id/approve — the differences become stock entries.
const approveCount = asyncHandler(async (req, res) => {
  const doc = await stock.withStockLock(async () => {
    const d = await PmsCount.findById(req.params.id);
    if (!d) throw ApiError.notFound('Stock count not found');
    if (d.status !== 'review') throw ApiError.badRequest('This count is not waiting for approval');
    const lines = differing(d);
    const items = new Map((await PmsItem.find({ _id: { $in: lines.map((l) => l.item) } }).select('name unit type trackExpiry')).map((i) => [String(i._id), i]));
    // Selling prices were kept on the sheet when it was handed in. A line that
    // had none then keeps today's price — the one management saw on review.
    const unpriced = d.lines.filter((l) => !(l.unitPrice > 0));
    const prices = new Map((await PmsItem.find({ _id: { $in: unpriced.map((l) => l.item) } }).select('type sellingPrice').lean()).map((i) => [String(i._id), i]));
    for (const l of unpriced) {
      const it = prices.get(idOf(l.item));
      if (it && SOLD.includes(it.type) && it.sellingPrice > 0) l.unitPrice = it.sellingPrice;
    }
    const moves = [];
    for (const l of lines) {
      const item = items.get(idOf(l.item));
      if (!item) throw ApiError.badRequest('An item on this sheet no longer exists');
      // Something found with a batch number the book has never seen gets its batch now.
      if (!l.lot && l.diff > 0 && (item.type === 'sfg' || item.type === 'fg' || item.trackExpiry || l.lotNo)) {
        const lot = await stock.ensureLot({ item: item._id, lotNo: l.lotNo || 'COUNT', unitCost: l.unitCost, sourceType: 'count', sourceNo: d.number });
        l.lot = lot._id;
        l.lotNo = lot.lotNo;
      }
      const note = `Counted ${l.countQty} ${item.unit}, book ${l.bookQty} ${item.unit}`;
      moves.push(
        l.diff > 0
          ? { item: item._id, qty: l.diff, from: 'count_diff', to: d.location, lot: l.lot, unitCost: l.unitCost, reason: 'Count difference', note }
          : { item: item._id, qty: -l.diff, from: d.location, to: 'count_diff', lot: l.lot, unitCost: l.unitCost, reason: 'Count difference', note }
      );
    }
    try {
      await stock.postMoves(moves, { docType: 'count', docId: d._id, docNo: d.number, user: req.user });
    } catch (err) {
      // A shortage that is no longer there to write off: the stock was used after the count.
      if (err.statusCode === 400 && /^Not enough/.test(err.message)) {
        throw ApiError.badRequest(`${err.message}. That stock has moved since the count — send the line back to be counted again`);
      }
      throw err;
    }
    d.status = 'posted';
    d.decidedBy = req.user._id;
    d.decidedAt = new Date();
    d.decisionNote = req.body.note || '';
    d.postedAt = new Date();
    await d.save();
    return d;
  });
  await logActivity({
    userId: req.user._id, action: 'PMS_COUNT_APPROVED', entity: 'PmsCount', entityId: doc._id,
    details: `Approved stock count ${doc.number} (${locationLabel(doc.location)}) — short ${rupees(doc.totals.lossValue)}, over ${rupees(doc.totals.gainValue)}`, ip: req.ip,
  });
  await doc.populate(COUNT_REFS);
  res.json({
    success: true,
    message: `${doc.number} approved — the book now matches the count`,
    data: presentCount(doc, req.user),
  });
});

// POST /api/pms/counts/:id/cancel — give the sheet up. Nothing has moved.
const cancelCount = asyncHandler(async (req, res) => {
  const doc = await PmsCount.findById(req.params.id);
  if (!doc) throw ApiError.notFound('Stock count not found');
  if (!OPEN.includes(doc.status)) throw ApiError.badRequest('Only a count that is still open can be cancelled');
  const management = hasDesk(req.user, 'management');
  // Once it is handed in, throwing a count away is management's call.
  if (!management && (doc.status === 'review' || !canCount(req.user, doc.location))) {
    throw ApiError.forbidden(doc.status === 'review' ? 'Only management can cancel a count that has been handed in' : 'Your desk cannot cancel this count');
  }
  doc.status = 'cancelled';
  doc.decidedBy = req.user._id;
  doc.decidedAt = new Date();
  doc.decisionNote = req.body.note || '';
  for (const l of doc.lines) l.recount = false;
  await doc.save();
  await logActivity({
    userId: req.user._id, action: 'PMS_COUNT_CANCELLED', entity: 'PmsCount', entityId: doc._id,
    details: `Cancelled stock count ${doc.number}${doc.decisionNote ? ` — ${doc.decisionNote}` : ''}`, ip: req.ip,
  });
  res.json({ success: true, message: `${doc.number} cancelled — no stock has changed`, data: presentCount(doc, req.user) });
});

// POST /api/pms/counts/:id/reverse — an approved count that was wrong: every
// adjustment is taken back.
const reverseCount = asyncHandler(async (req, res) => {
  const doc = await stock.withStockLock(async () => {
    const d = await PmsCount.findById(req.params.id);
    if (!d) throw ApiError.notFound('Stock count not found');
    if (d.status !== 'posted') throw ApiError.badRequest('Only an approved count can be reversed');
    if (!(await PmsMove.exists({ docType: 'count', docId: d._id }))) {
      throw ApiError.badRequest('This count matched the book — it changed nothing, so there is nothing to reverse');
    }
    await stock.reverseDoc({ docType: 'count', docId: d._id, docNo: d.number, user: req.user, note: req.body.note || '' });
    d.status = 'reversed';
    d.decidedBy = req.user._id;
    d.decidedAt = new Date();
    d.decisionNote = req.body.note || '';
    await d.save();
    return d;
  });
  await logActivity({
    userId: req.user._id, action: 'PMS_COUNT_REVERSED', entity: 'PmsCount', entityId: doc._id,
    details: `Reversed stock count ${doc.number}${doc.decisionNote ? ` — ${doc.decisionNote}` : ''}`, ip: req.ip,
  });
  res.json({ success: true, message: `${doc.number} reversed — the stock is as it was before the count`, data: presentCount(doc, req.user) });
});

// GET /api/pms/counts/variance?months=3|6|12 — what the approved counts found,
// by store, item and month. Quantities for every desk; rupees for the desks
// that work with money.
const variance = asyncHandler(async (req, res) => {
  const span = [3, 6, 12].includes(Number(req.query.months)) ? Number(req.query.months) : 6;
  const last = currentMonth();
  const months = [];
  for (let i = span - 1; i >= 0; i -= 1) months.push(addMonths(last, -i));
  const from = dayToDate(`${months[0]}-01`);
  const until = dayToDate(`${addMonths(last, 1)}-01`);
  const showCost = canSeeCost(req.user);

  const counts = await PmsCount.find({ status: 'posted', date: { $gte: from, $lt: until } })
    .select('number location date lines.item lines.countQty lines.diff lines.value lines.unitPrice').lean();
  const priceInfo = showCost
    ? new Map((await PmsItem.find({ _id: { $in: [...new Set(counts.flatMap((c) => c.lines.map((l) => String(l.item))))] } }).select('type sellingPrice').lean()).map((i) => [String(i._id), i]))
    : new Map();
  // Each line's difference at selling price (pouches and boxes only).
  for (const c of counts) for (const l of c.lines) l.sale = round2((l.diff || 0) * priceOf(l, priceInfo.get(String(l.item))));
  const monthOf = (d) => new Date(d).toISOString().slice(0, 7);
  const blank = () => ({ counts: 0, counted: 0, off: 0, short: 0, over: 0, lossValue: 0, gainValue: 0, lossSale: 0, gainSale: 0 });
  const add = (cell, l) => {
    cell.counted += 1;
    if (l.diff === 0) return;
    cell.off += 1;
    if (l.diff < 0) { cell.short += 1; cell.lossValue += -l.value; cell.lossSale += -l.sale; } else { cell.over += 1; cell.gainValue += l.value; cell.gainSale += l.sale; }
  };
  const finish = (cell) => {
    const out = { counts: cell.counts, counted: cell.counted, off: cell.off, short: cell.short, over: cell.over };
    if (showCost) {
      Object.assign(out, {
        lossValue: round2(cell.lossValue), gainValue: round2(cell.gainValue), netValue: round2(cell.gainValue - cell.lossValue),
        lossSale: round2(cell.lossSale), gainSale: round2(cell.gainSale), netSale: round2(cell.gainSale - cell.lossSale),
      });
    }
    return out;
  };

  // ---- by store and month ----
  const places = new Map(COUNT_PLACES.map((key) => [key, { total: blank(), months: new Map(months.map((m) => [m, blank()])) }]));
  // ---- by item (in a store) and month ----
  const rows = new Map();
  for (const c of counts) {
    const month = monthOf(c.date);
    const place = places.get(c.location);
    const cell = place?.months.get(month);
    if (!cell) continue;
    cell.counts += 1;
    place.total.counts += 1;
    for (const l of c.lines) {
      if (l.countQty === null || l.countQty === undefined) continue;
      add(cell, l);
      add(place.total, l);
      if (l.diff === 0) continue;
      const key = `${c.location}|${l.item}`;
      if (!rows.has(key)) rows.set(key, { item: String(l.item), location: c.location, diff: 0, value: 0, sale: 0, times: 0, months: new Map() });
      const row = rows.get(key);
      row.diff += l.diff;
      row.value += l.value;
      row.sale += l.sale;
      row.times += 1;
      const m = row.months.get(month) || { diff: 0, value: 0, sale: 0 };
      m.diff += l.diff;
      m.value += l.value;
      m.sale += l.sale;
      row.months.set(month, m);
    }
  }

  const items = new Map(
    (await PmsItem.find({ _id: { $in: [...new Set([...rows.values()].map((r) => r.item))] } }).select('name unit type').lean()).map((i) => [String(i._id), i])
  );
  const total = blank();
  for (const p of places.values()) for (const k of Object.keys(total)) total[k] += p.total[k];

  res.json({
    success: true,
    data: {
      months: months.map((month) => ({ month, label: monthLabel(month) })),
      places: [...places.entries()].map(([key, p]) => ({
        key, label: locationLabel(key), ...finish(p.total),
        months: months.map((month) => ({ month, ...finish(p.months.get(month)) })),
      })),
      items: [...rows.values()]
        .filter((r) => items.has(r.item))
        // The biggest money first; by quantity where the desk does not see money.
        .sort((a, b) => (showCost ? Math.abs(b.value) - Math.abs(a.value) : 0) || b.times - a.times || Math.abs(b.diff) - Math.abs(a.diff))
        .slice(0, 100)
        .map((r) => ({
          item: items.get(r.item), location: r.location, locationLabel: locationLabel(r.location), times: r.times,
          diff: round3(r.diff), value: showCost ? round2(r.value) : undefined, sale: showCost ? round2(r.sale) : undefined,
          sold: SOLD.includes(items.get(r.item).type),
          months: months.map((month) => {
            const m = r.months.get(month);
            return { month, diff: m ? round3(m.diff) : 0, value: showCost ? round2(m?.value || 0) : undefined, sale: showCost ? round2(m?.sale || 0) : undefined };
          }),
        })),
      total: finish(total),
    },
    meta: { ...countMeta(req.user), span },
  });
});

module.exports = {
  listCounts, getCount, startCount, saveCount, submitCount, recountCount, approveCount, cancelCount, reverseCount, variance,
};

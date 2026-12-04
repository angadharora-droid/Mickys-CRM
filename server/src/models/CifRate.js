const mongoose = require('mongoose');
const { EXPORT_CURRENCIES } = require('../config/currencies');

// The load options a freight rate is quoted for — the same three the FOB
// price list is costed on (exportKit.service fobVariantKey).
const LOAD_OPTIONS = ['ft20', 'ft40', 'ton5'];

// How long an entered rate can be used on a new CIF kit.
const VALID_HOURS = 48;

/** A sales executive (and the lead they were quoting) waiting on a rate. */
const requesterSchema = new mongoose.Schema(
  {
    by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    lead: { type: mongoose.Schema.Types.ObjectId, ref: 'Lead' },
    leadRef: { type: String, default: '' },
    at: { type: Date, default: Date.now },
  },
  { _id: false }
);

/**
 * One CIF freight + insurance rate for a route and load option, or the open
 * request for one.
 *
 * A sales executive asks for a route (status 'pending'); the CIF rate user
 * answers it (status 'quoted') and the rate is then usable by every executive
 * for VALID_HOURS. Every entry is its own document, so the collection is also
 * the history: a correction or a renewal is a new document that supersedes
 * the one before it, never an edit.
 */
const cifRateSchema = new mongoose.Schema(
  {
    fromPort: { type: String, required: true, trim: true },
    toPort: { type: String, required: true, trim: true },
    loadOption: { type: String, enum: LOAD_OPTIONS, required: true },
    // from > to | load, spelling-insensitive (see routeKey) — what a lookup matches on.
    routeKey: { type: String, required: true },

    status: { type: String, enum: ['pending', 'quoted'], default: 'pending', index: true },
    requests: { type: [requesterSchema], default: [] },

    // The rate: one freight + insurance amount for the shipment, in the
    // currency the forwarder quoted. Converted to the quote currency at use.
    amount: { type: Number, min: 0, default: 0 },
    currency: { type: String, enum: EXPORT_CURRENCIES, default: 'USD' },
    note: { type: String, trim: true, default: '' },
    quotedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    quotedAt: { type: Date, default: null },
    validUntil: { type: Date, default: null },
    // Set when a newer rate for the same route replaced this one early.
    supersededAt: { type: Date, default: null },
  },
  { timestamps: true }
);

cifRateSchema.index({ routeKey: 1, status: 1, quotedAt: -1 });
// One open request per route: two executives asking for the same route share it.
cifRateSchema.index(
  { routeKey: 1 },
  { name: 'one_pending_per_route', unique: true, partialFilterExpression: { status: 'pending' } }
);

/** "Jebel Ali", "JEBEL-ALI" and "jebel ali " are one port. */
const portKey = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');

cifRateSchema.statics.portKey = portKey;
cifRateSchema.statics.routeKey = (fromPort, toPort, loadOption) =>
  `${portKey(fromPort)}>${portKey(toPort)}|${loadOption}`;

const CifRate = mongoose.model('CifRate', cifRateSchema);
CifRate.LOAD_OPTIONS = LOAD_OPTIONS;
CifRate.VALID_HOURS = VALID_HOURS;
module.exports = CifRate;

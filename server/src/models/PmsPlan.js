const mongoose = require('mongoose');

/**
 * The monthly production plan (PLN-0001), made around the 25th for the month
 * that follows. It answers three questions in order:
 *
 *   what will we sell      demand per saleable item — the average of the last
 *                          three months plus the open orders
 *   what must we make      the planner decides and types it, in kilos of each
 *                          product (user, 2026-12-19); demand + what to keep,
 *                          less what is in the store, is shown beside it as a
 *                          suggestion and never filled in
 *   what must we buy       the recipes give the material those kilos need;
 *                          less what is in the plant and already on its way →
 *                          the indent to purchase
 *
 * Pouch sizes are no part of the plan (user, 2026-12-19): production fills
 * them in while the batch is made. So the empty pouches to buy are not known
 * here either; the plan only shows how many there are.
 *
 * Everything is planned in kilos, not batches (user, 2026-12-19): 600 kg of a
 * product is made in one go. Plans made before that carry `batches`; they are
 * read as kilos (services/pmsPlan.service.js inKilos).
 *
 * A recipe can also cook what other recipes use — ginger garlic paste, say.
 * Such material is planned to be made, not bought.
 *
 *  draft      the planner is working on it; every save works the figures out
 *             again from the live stock.
 *  pending    sent to management. The figures are frozen as they were sent.
 *  approved   management agreed: the indent to purchase is raised and the day
 *             targets stand. The quantities are locked; the day targets can
 *             still be moved around the month. Each day is approved by
 *             management as well before the floor may start it (user,
 *             2026-12-25), and again when it is changed.
 *  cancelled  given up. Papers already raised from it are not touched.
 *
 * Every figure on the plan is a copy taken when it was last worked out, so an
 * approved plan keeps reading as it was approved while the stock moves on.
 */

const productSchema = new mongoose.Schema(
  {
    item: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsItem', required: true },
    type: { type: String, enum: ['sfg', 'fg'], required: true },
    // FG: the loose pouch it is packed from, and how many go in one box.
    madeFrom: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsItem', default: null },
    unitsPerPack: { type: Number, default: 0 },
    // SFG: net weight of a pouch, and the recipe that fills it.
    packGrams: { type: Number, default: 0 },
    bomRoot: { type: mongoose.Schema.Types.ObjectId, default: null },

    history: { type: [Number], default: [] }, // sold in each of the three months, oldest first
    avgQty: { type: Number, default: 0 },
    openQty: { type: Number, default: 0 }, // on sales orders not yet dispatched
    suggested: { type: Number, default: 0 }, // avgQty + openQty
    demand: { type: Number, default: 0 }, // the same; typed over on older plans
    demandSet: { type: Boolean, default: false }, // older plans: typed by the planner
    safety: { type: Number, default: 0 }, // to keep in the store at the end: the item's minimum level
    safetySet: { type: Boolean, default: false }, // older plans: typed by the planner
    stock: { type: Number, default: 0 }, // in its own store when worked out
    // SFG: pouches that will go into boxes this month.
    forPacking: { type: Number, default: 0 },
    // SFG: pouches other recipes on this plan take as an ingredient.
    forCooking: { type: Number, default: 0 },
    suggestedMake: { type: Number, default: null }, // pouches that would cover it; null on plans where toMake was filled in by the system
    // Older plans, made in pouches: what to fill, and what the kilos then give.
    toMake: { type: Number, default: 0 },
    planned: { type: Number, default: 0 },
  },
  { _id: false }
);

const recipeSchema = new mongoose.Schema(
  {
    bom: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsBom', required: true }, // the version in use
    bomRoot: { type: mongoose.Schema.Types.ObjectId, required: true },
    name: { type: String, default: '' },
    version: { type: Number, default: 1 },
    batchSizeKg: { type: Number, default: 0 },
    expectedWastagePct: { type: Number, default: 0 },
    kgNeeded: { type: Number, default: 0 }, // good kg the plan asks of it
    // Kilos to cook the planner typed; null on older plans, made in pouches.
    makeKg: { type: Number, default: null },
    suggestedKg: { type: Number, default: 0 }, // what would cover demand and what to keep, the loss included
    // Kilos to cook in the month: what was typed, or for material other
    // recipes use, what they need of it.
    kg: { type: Number, default: null },
    kgSet: { type: Boolean, default: false }, // older plans: typed by the planner
    plannedKg: { type: Number, default: 0 }, // good kg those kilos should give
    // Part of kgNeeded that goes into other recipes, not into sales.
    forCookingKg: { type: Number, default: 0 },
    loose: { type: Boolean, default: false }, // makes only material for other recipes

    // Plans made in batches, before 2026-12-19.
    goodKgPerBatch: { type: Number, default: 0 },
    suggestedBatches: { type: Number, default: 0 },
    batches: { type: Number, default: 0 },
    batchesSet: { type: Boolean, default: false },
  },
  { _id: false }
);

const materialSchema = new mongoose.Schema(
  {
    item: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsItem', required: true },
    need: { type: Number, default: 0 },
    inStore: { type: Number, default: 0 }, // RM store
    onFloor: { type: Number, default: 0 },
    inQc: { type: Number, default: 0 }, // received, waiting for QC
    onOrder: { type: Number, default: 0 }, // on purchase orders, not yet received
    onIndent: { type: Number, default: 0 }, // asked of purchase, not yet ordered
    madeHere: { type: Boolean, default: false }, // a recipe makes it: cooked, not bought
    toMake: { type: Number, default: 0 }, // madeHere: what the plan has to cook of it
    toBuy: { type: Number, default: 0 },
    rate: { type: Number, default: 0 }, // what the item costs today
    value: { type: Number, default: 0 }, // toBuy at that rate
    // An empty pouch one of the products can go into. How many is production's
    // choice of size, so only the stock is shown and none is asked for.
    pouch: { type: Boolean, default: false },
    fills: { type: [String], default: [] }, // the sizes on the plan it is filled with, by name
  },
  { _id: false }
);

const pmsPlanSchema = new mongoose.Schema(
  {
    number: { type: String, required: true, unique: true },
    month: { type: String, required: true, index: true }, // 'YYYY-MM' — the month being planned
    note: { type: String, trim: true, default: '' },
    status: { type: String, enum: ['draft', 'pending', 'approved', 'cancelled'], default: 'draft', index: true },

    // The three months the average was taken over, oldest first ('YYYY-MM').
    historyMonths: { type: [String], default: [] },
    products: { type: [productSchema], default: [] },
    recipes: { type: [recipeSchema], default: [] },
    materials: { type: [materialSchema], default: [] },
    // Things the planner should know: a pouch with no recipe, a box with no pouch…
    warnings: { type: [String], default: [] },
    totals: {
      batches: { type: Number, default: 0 }, // plans made in batches
      kg: { type: Number, default: 0 }, // kilos to cook in the month
      recipes: { type: Number, default: 0 }, // products cooked
      toBuyLines: { type: Number, default: 0 },
      toBuyValue: { type: Number, default: 0 },
    },
    computedAt: { type: Date, default: null },

    // Day targets: the kilos of each recipe to cook on each day of the month.
    days: {
      type: [
        {
          _id: false,
          date: { type: String, required: true }, // IST 'YYYY-MM-DD'
          bomRoot: { type: mongoose.Schema.Types.ObjectId, required: true },
          kg: { type: Number, default: null, min: 0 },
          batches: { type: Number, default: undefined, min: 0 }, // plans made in batches
        },
      ],
      default: [],
    },
    daysSet: { type: Boolean, default: false }, // placed by the planner, not spread by the system
    // Management's answer on a day. It holds only for the products and kilos
    // it was given for (`sig`): a day changed since waits again.
    dayDecisions: {
      type: [
        {
          _id: false,
          date: { type: String, required: true },
          status: { type: String, enum: ['approved', 'returned'], required: true },
          sig: { type: String, required: true },
          note: { type: String, trim: true, default: '' }, // why it was sent back
          by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
          at: { type: Date, default: null },
        },
      ],
      default: [],
    },

    // What the plan wrote on the Day End Report's "planned production", so it
    // can be taken off again without touching a figure somebody else typed.
    dayEndFeed: {
      type: [{ _id: false, date: String, item: String, qty: Number }],
      default: [],
    },

    purchaseIndent: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsIndent', default: null },

    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    submittedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    submittedAt: { type: Date, default: null },
    returnNote: { type: String, trim: true, default: '' }, // why management sent it back
    decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, // approved or cancelled it
    decidedAt: { type: Date, default: null },
    decisionNote: { type: String, trim: true, default: '' },
  },
  { timestamps: true }
);

pmsPlanSchema.index({ month: -1, status: 1 });

module.exports = mongoose.model('PmsPlan', pmsPlanSchema);

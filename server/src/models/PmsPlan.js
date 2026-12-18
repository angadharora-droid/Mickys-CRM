const mongoose = require('mongoose');

/**
 * The monthly production plan (PLN-0001), made around the 25th for the month
 * that follows. It answers three questions in order:
 *
 *   what will we sell      demand per saleable item — the average of the last
 *                          three months plus the open orders, edited by the
 *                          planner
 *   what must we make      demand + what to keep, less what is in the store →
 *                          pouches to fill → batches of each recipe
 *   what must we buy       the recipes give the raw and packing material the
 *                          batches need; less what is in the plant and already
 *                          on its way → the indent to purchase
 *
 *  draft      the planner is working on it; every save works the figures out
 *             again from the live stock.
 *  pending    sent to management. The figures are frozen as they were sent.
 *  approved   management agreed: the indent to purchase is raised and the day
 *             targets stand. The quantities are locked; the day targets can
 *             still be moved around the month.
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
    demand: { type: Number, default: 0 }, // what the planner settled on
    demandSet: { type: Boolean, default: false }, // typed by the planner, not the suggestion
    safety: { type: Number, default: 0 }, // to keep in the store at the end
    safetySet: { type: Boolean, default: false },
    stock: { type: Number, default: 0 }, // in its own store when worked out
    // SFG: pouches that will go into boxes this month.
    forPacking: { type: Number, default: 0 },
    // SFG: pouches to fill. FG: boxes to pack.
    toMake: { type: Number, default: 0 },
    // SFG: good pouches the planned batches are expected to give (whole batches
    // are cooked, so this is toMake or a little over).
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
    goodKgPerBatch: { type: Number, default: 0 },
    kgNeeded: { type: Number, default: 0 },
    suggestedBatches: { type: Number, default: 0 },
    batches: { type: Number, default: 0 },
    batchesSet: { type: Boolean, default: false }, // typed by the planner
    plannedKg: { type: Number, default: 0 }, // good kg the batches should give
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
    toBuy: { type: Number, default: 0 },
    rate: { type: Number, default: 0 }, // what the item costs today
    value: { type: Number, default: 0 }, // toBuy at that rate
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
      batches: { type: Number, default: 0 },
      kg: { type: Number, default: 0 },
      toBuyLines: { type: Number, default: 0 },
      toBuyValue: { type: Number, default: 0 },
    },
    computedAt: { type: Date, default: null },

    // Day targets: how many batches of each recipe on each day of the month.
    days: {
      type: [
        {
          _id: false,
          date: { type: String, required: true }, // IST 'YYYY-MM-DD'
          bomRoot: { type: mongoose.Schema.Types.ObjectId, required: true },
          batches: { type: Number, required: true, min: 0 },
        },
      ],
      default: [],
    },
    daysSet: { type: Boolean, default: false }, // placed by the planner, not spread by the system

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

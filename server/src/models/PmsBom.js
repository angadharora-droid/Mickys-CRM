const mongoose = require('mongoose');

const STATUSES = ['draft', 'pending', 'active', 'archived'];

/**
 * A recipe (bill of material). Every recipe is tagged with what it makes:
 *
 *  - 'sfg': a cooked product — the raw material for one batch, and the pouch
 *    sizes (SKUs, SFG items) the batch is filled into. Batches are made from it.
 *  - 'fg':  one box of a finished product (an FG item) — how many pouches of
 *    one SFG go in, plus any raw or packing material (carton, leaflet, tape),
 *    all per one box. Packing and the plan follow it once it is approved.
 *
 * A recipe is never changed in place once it is in use. Revising it makes a
 * new version (same `rootId`, next `version`) that waits for approval; when it
 * is approved the version before it is archived, and every batch keeps
 * pointing at the version it was made with.
 */
const pmsBomSchema = new mongoose.Schema(
  {
    // Shared by every version of the same recipe (the first version's _id).
    rootId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    version: { type: Number, required: true, default: 1 },
    status: { type: String, enum: STATUSES, default: 'draft', index: true },

    kind: { type: String, enum: ['sfg', 'fg'], default: 'sfg', index: true },
    // FG recipes: the box (FG item) this recipe makes, one box at a time.
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsItem', default: null, index: true },

    name: { type: String, required: true, trim: true },
    // SFG recipes: batch numbers are this prefix plus a running number: MG-0412.
    batchPrefix: { type: String, trim: true, uppercase: true, default: '' },
    // Cooked quantity one batch gives, in kg, before filling.
    batchSizeKg: { type: Number, required: true, min: 0 },
    // Loss expected between cooking and good pouches, as % of the batch.
    expectedWastagePct: { type: Number, default: 0, min: 0, max: 100 },

    ingredients: {
      type: [
        {
          _id: false,
          item: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsItem', required: true },
          qty: { type: Number, required: true, min: 0 }, // per batch (SFG) or per box (FG), in the item's unit
        },
      ],
      default: [],
    },
    // SFG recipes: the pouch sizes (SKUs) the batch is filled into.
    outputs: {
      type: [{ _id: false, item: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsItem', required: true } }],
      default: [],
    },
    notes: { type: String, trim: true, default: '' },

    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    submittedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    submittedAt: { type: Date, default: null },
    approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    approvedAt: { type: Date, default: null },
    // Why a version was sent back to draft.
    returnNote: { type: String, trim: true, default: '' },
  },
  { timestamps: true }
);

pmsBomSchema.index({ rootId: 1, version: 1 }, { unique: true });

const PmsBom = mongoose.model('PmsBom', pmsBomSchema);
PmsBom.STATUSES = STATUSES;
module.exports = PmsBom;

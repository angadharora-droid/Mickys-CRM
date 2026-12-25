const mongoose = require('mongoose');

/**
 * A production batch: one cook of one recipe, filled into pouches.
 *
 * The batch number (recipe prefix + running number, MG-0412) is given the
 * moment the batch is started, because it is printed on the pouches. It then
 * follows them everywhere: the loose pouches enter the SFG store as a lot
 * with this number, and the boxes packed from them carry it too.
 *
 * Starting a batch asks the RM store for its material (status `requested`,
 * with a material indent waiting for the store). Only when the store gives
 * it — the material moves to the production floor — is the batch started
 * (user, 2026-12-15: "without approve they cant start"). A store that cannot
 * give it refuses, and the batch is cancelled with the store's reason.
 *
 * The form is filled through the shift (status `draft`) and then posted,
 * which is when the stock moves:
 *   - what was used leaves the production floor (oldest expiry first),
 *   - good pouches enter the SFG store carrying the whole cost of the batch,
 *   - rejected pouches and QC's retained pouches stay on the production
 *     floor (at no value of their own: what they cost is on the good pouches)
 *     until someone puts them in wastage or samples on a note — nothing is
 *     written off by itself.
 * A posted batch is locked; only management can reverse it. The production
 * head then signs it off (`approval`) — a check on the form, not a gate on
 * the stock.
 */
const pickSchema = new mongoose.Schema(
  {
    lot: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsLot', default: null },
    lotNo: { type: String, default: '' },
    expiryDate: { type: Date, default: null },
    qty: { type: Number, required: true, min: 0 },
  },
  { _id: false }
);

const useSchema = new mongoose.Schema({
  item: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsItem', required: true },
  // What the recipe says for this batch size; 0 on a line added by hand.
  plannedQty: { type: Number, default: 0, min: 0 },
  qty: { type: Number, default: 0, min: 0 },
  picks: { type: [pickSchema], default: [] },
  value: { type: Number, default: 0 },
});

const outputSchema = new mongoose.Schema({
  item: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsItem', required: true }, // the SFG pouch size
  // Kept loose in kilos for other recipes (ginger garlic paste): a raw
  // material item, counted in kg and put in the RM store, not in pouches.
  loose: { type: Boolean, default: false },
  packGrams: { type: Number, default: 0 },
  goodQty: { type: Number, default: 0, min: 0 },
  rejectedQty: { type: Number, default: 0, min: 0 },
  rejectReason: { type: String, trim: true, default: '' },
  // Pouches QC keeps back from the batch.
  sampleQty: { type: Number, default: 0, min: 0 },
  // The SKU's finished-batch QC parameters (Admin › QC Parameters), ticked
  // when the batch is entered. A copy, so a later change to the list does not
  // rewrite what was checked on this batch.
  checks: { type: [{ _id: false, label: { type: String, trim: true }, ok: { type: Boolean, default: false } }], default: [] },
  // Empty pouches used, including any spoiled on the machine.
  pouchItem: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsItem', default: null },
  pouchQty: { type: Number, default: 0, min: 0 },
  lot: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsLot', default: null },
  // What one good pouch of this size is worth in the store: its share of the
  // whole batch, rejects and QC's pouches included.
  unitCost: { type: Number, default: 0 },
  // What one pouch took to fill, before the lost ones were loaded on the good
  // ones — only used to say what the rejects and QC's pouches cost.
  filledCost: { type: Number, default: 0 },
});

const pmsBatchSchema = new mongoose.Schema(
  {
    number: { type: String, required: true, unique: true },
    bom: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsBom', required: true },
    bomRoot: { type: mongoose.Schema.Types.ObjectId, index: true },
    bomName: { type: String, default: '' },
    bomVersion: { type: Number, default: 1 },
    date: { type: Date, required: true, index: true }, // the production day
    // Which shift made it and on which line (the lists are in the plant settings).
    shift: { type: String, trim: true, default: '' },
    line: { type: String, trim: true, default: '' },
    // The retort its pouches go into and the cycle number, picked while the
    // batch is being made (user, 2026-12-19) — the Daily Production Report's
    // retort section starts from these.
    retort: { type: String, trim: true, default: '' },
    retortCycle: { type: String, trim: true, default: '' },
    // Cooked quantity this batch was planned at (the recipe's size unless changed).
    plannedKg: { type: Number, required: true, min: 0 },
    expectedWastagePct: { type: Number, default: 0 },
    uses: { type: [useSchema], default: [] },
    outputs: { type: [outputSchema], default: [] },
    note: { type: String, trim: true, default: '' },
    // The material taken from the RM store when the batch was started (the
    // material indent and its issue slip), given back if the batch is cancelled.
    startIndent: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsIndent', default: null },
    startSlip: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsIssue', default: null },
    // The RM store's answer to the material request: who gave (or refused) it, and when.
    store: {
      by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
      at: { type: Date, default: null },
      note: { type: String, trim: true, default: '' },
    },
    status: { type: String, enum: ['requested', 'draft', 'posted', 'cancelled', 'reversed'], default: 'draft', index: true },

    // The batch report, filled by production once the batch is posted (user,
    // 2026-12-15): the floor's figures for the Daily Production Report — that
    // day's sheet takes this batch's lines and retort cycles from here. A
    // record only; nothing here moves stock. `at` empty = not filled yet.
    report: {
      machine: { type: String, trim: true, default: '' }, // filling machine
      kettleKg: { type: Number, default: null }, // kettle output, weighed
      machineStart: { type: String, trim: true, default: '' }, // hh:mm
      machineEnd: { type: String, trim: true, default: '' },
      runTime: { type: String, trim: true, default: '' }, // hours run h:mm, worked out from the two (typed until 2026-12-25)
      machineOperator: { type: String, trim: true, default: '' },
      kettleOperator: { type: String, trim: true, default: '' },
      lot: { type: String, trim: true, default: '' },
      note: { type: String, trim: true, default: '' },
      cycles: {
        type: [new mongoose.Schema({
          retort: { type: String, trim: true, default: '' },
          cycleNo: { type: String, trim: true, default: '' },
          item: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsItem', default: null }, // which pouch size
          start: { type: String, trim: true, default: '' },
          end: { type: String, trim: true, default: '' },
          pouches: { type: Number, default: null },
        }, { _id: false })],
        default: [],
      },
      by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
      at: { type: Date, default: null },
    },

    // Worked out when the batch is posted.
    totals: {
      materialCost: { type: Number, default: 0 }, // what was used from the floor, bar the pouches
      pouchCost: { type: Number, default: 0 },
      makingRate: { type: Number, default: 0 }, // Rs. per cooked kg, as set when posted
      makingCost: { type: Number, default: 0 },
      totalCost: { type: Number, default: 0 },
      filledKg: { type: Number, default: 0 },
      goodKg: { type: Number, default: 0 },
      rejectedKg: { type: Number, default: 0 },
      sampleKg: { type: Number, default: 0 },
      yieldPct: { type: Number, default: 0 }, // good kg against the planned batch
      expectedYieldPct: { type: Number, default: 0 },
      costPerKg: { type: Number, default: 0 }, // total cost over good kg
      // What went into the rejected pouches and into QC's — inside totalCost,
      // and carried by the good pouches.
      wastageValue: { type: Number, default: 0 },
      sampleValue: { type: Number, default: 0 },
    },

    // The production head's sign-off on a posted form.
    approval: {
      status: { type: String, enum: ['', 'pending', 'approved'], default: '' },
      by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
      at: { type: Date, default: null },
      note: { type: String, trim: true, default: '' },
    },

    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    postedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    postedAt: { type: Date, default: null },
    closedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, // who cancelled or reversed it
    closedAt: { type: Date, default: null },
    closeNote: { type: String, trim: true, default: '' },
  },
  { timestamps: true }
);

pmsBatchSchema.index({ status: 1, date: -1 });
pmsBatchSchema.index({ status: 1, 'approval.status': 1 });

module.exports = mongoose.model('PmsBatch', pmsBatchSchema);

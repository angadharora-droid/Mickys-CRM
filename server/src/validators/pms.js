const { z } = require('zod');
const { ITEM_TYPES, UNITS, STORES, isDayKey } = require('../config/pms');

/** Request shapes for the Plant (PMS) section. */

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id');
const optionalId = objectId.nullable().optional().or(z.literal('').transform(() => null));
const text = (max) => z.string().trim().max(max).optional().default('');
// Numbers arrive from form inputs as strings; blank means "not given".
const num = (schema = z.number().min(0)) =>
  z.preprocess((v) => (v === '' || v === null || v === undefined ? undefined : Number(v)), schema);
const optNum = (schema = z.number().min(0)) => num(schema.optional());
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD')
  .refine(isDayKey, 'That date is not on the calendar');
const optDay = day.nullable().optional().or(z.literal('').transform(() => null));

// ---------- Items ----------
const pmsItemSchema = z
  .object({
    code: z.string().trim().max(30).optional().or(z.literal('')),
    name: z.string().trim().min(2, 'Give the item a name').max(120),
    type: z.enum(ITEM_TYPES),
    unit: z.enum(UNITS),
    category: text(60),
    minLevel: optNum(),
    tallyName: text(160),
    trackExpiry: z.boolean().optional(),
    shelfLifeDays: optNum(z.number().int().min(0).max(3650)),
    packGrams: optNum(),
    pouchItem: optionalId,
    madeFrom: optionalId,
    unitsPerPack: optNum(),
    boxItem: optionalId,
    primaryVendor: optionalId,
    gstPercent: optNum(z.number().min(0).max(100)),
    hsn: text(20),
    sellingPrice: optNum(z.number().min(0).max(10000000)),
    qcChecklist: z.array(z.string().trim().min(1).max(160)).max(30).optional(),
    isActive: z.boolean().optional(),
  })
  .superRefine((d, ctx) => {
    if (d.type === 'fg' && d.madeFrom && !(d.unitsPerPack > 0)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['unitsPerPack'], message: 'Say how many pouches go in one box' });
    }
  });

// Rows pasted from Excel: only the name is required, the rest falls back to
// the type and unit chosen for the whole paste.
const pmsItemBulkSchema = z.object({
  type: z.enum(ITEM_TYPES),
  unit: z.enum(UNITS),
  rows: z
    .array(
      z.object({
        name: z.string().trim().min(2).max(120),
        unit: z.enum(UNITS).optional(),
        category: text(60),
        minLevel: optNum(),
        tallyName: text(160),
      })
    )
    .min(1, 'Nothing to import')
    .max(1000),
});

// ---------- Vendors and rates ----------
const pmsVendorSchema = z.object({
  name: z.string().trim().min(2, 'Give the vendor a name').max(160),
  tallyName: text(160),
  contactPerson: text(80),
  phone: text(30),
  email: z.string().trim().email('Enter a valid email').optional().or(z.literal('')),
  gstin: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[0-9A-Z]{15}$/, 'GSTIN is 15 letters and digits')
    .optional()
    .or(z.literal('')),
  address: text(400),
  paymentTerms: text(160),
  notes: text(400),
  isActive: z.boolean().optional(),
});

const pmsVendorRateSchema = z.object({
  vendor: objectId,
  item: objectId,
  rate: num(z.number().positive('Enter the rate')),
  validFrom: day,
  validTo: day,
  moq: optNum(),
  leadDays: optNum(z.number().int().min(0).max(365)),
  note: text(200),
}).refine((b) => b.validTo >= b.validFrom, { path: ['validTo'], message: 'The To date cannot be before the From date' });

// ---------- Recipes ----------
// SFG recipe: what so many kilos take, and the pouch sizes it is filled into
// (or the raw material it is kept as, loose, for other recipes).
const pmsSfgBomSchema = z.object({
  kind: z.literal('sfg'),
  name: z.string().trim().min(2, 'Give the recipe a name').max(120),
  batchPrefix: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2,5}$/, 'Batch prefix is 2 to 5 letters, e.g. MG'),
  batchSizeKg: num(z.number().positive('Enter how many kilos these quantities are for')),
  expectedWastagePct: optNum(z.number().min(0).max(100)),
  ingredients: z
    .array(z.object({ item: objectId, qty: num(z.number().positive('Enter a quantity')) }))
    .min(1, 'Add at least one ingredient')
    .max(100),
  outputs: z.array(z.object({ item: objectId, pouchItem: optionalId })).min(1, 'Choose what it is filled into').max(20),
  notes: text(600),
});
// FG recipe = a box recipe: what one box takes (carton, tape, leaflet…).
// Any SFG pouches can go into a box, mixed (user, 2026-12-10), so it names no product.
const pmsFgBomSchema = z.object({
  kind: z.literal('fg'),
  name: z.string().trim().min(2, 'Give the box a name, e.g. Carton 12 × 1 kg').max(120),
  ingredients: z
    .array(z.object({ item: objectId, qty: num(z.number().positive('Enter a quantity')) }))
    .min(1, 'Add the carton one box takes')
    .max(30),
  notes: text(600),
});
// A body without a kind is an SFG recipe (the only kind there used to be).
const pmsBomSchema = z.preprocess(
  (b) => (b && typeof b === 'object' && !b.kind ? { ...b, kind: 'sfg' } : b),
  z.discriminatedUnion('kind', [pmsSfgBomSchema, pmsFgBomSchema])
);

const pmsNoteSchema = z.object({ note: text(300) });
const pmsQcParametersSchema = z.object({ checks: z.array(z.string().trim().min(1, 'A check cannot be blank').max(160)).max(30) });

// ---------- Opening stock ----------
const pmsOpeningSchema = z.object({
  store: z.enum(STORES),
  date: day,
  note: text(300),
  lines: z
    .array(
      z.object({
        item: objectId,
        qty: num(z.number().positive('Enter a quantity')),
        rate: optNum(),
        lotNo: text(40),
        expiryDate: optDay,
      })
    )
    .min(1, 'Add at least one item')
    .max(1000),
});

// ---------- Purchase indents and orders ----------
const pmsIndentSchema = z.object({
  neededBy: optDay,
  note: text(300),
  source: z.enum(['manual', 'low_stock', 'plan']).optional(),
  lines: z
    .array(z.object({ item: objectId, qty: num(z.number().positive('Enter a quantity')), note: text(200) }))
    .min(1, 'Add at least one item')
    .max(300),
});

const pmsLineVendorSchema = z.object({
  vendor: optionalId,
  lines: z.array(z.object({ indent: objectId, line: objectId })).min(1).max(100),
});

const pmsPoSchema = z.object({
  vendor: objectId,
  date: day,
  expectedDate: optDay,
  paymentTerms: text(160),
  notes: text(600),
  lines: z
    .array(
      z.object({
        item: objectId,
        qty: num(z.number().positive('Enter a quantity')),
        rate: num(z.number().positive('Enter the rate')),
        gstPercent: optNum(z.number().min(0).max(100)),
        indent: optionalId,
        indentLine: optionalId,
        note: text(200),
      })
    )
    .min(1, 'Add at least one item')
    .max(200),
});

// ---------- Receiving, QC, accounts ----------
const pmsGrnSchema = z.object({
  po: objectId,
  billNo: text(60),
  billDate: optDay,
  vehicleNo: text(20),
  note: text(300),
  lines: z
    .array(
      z.object({
        poLine: objectId,
        qty: num(z.number().positive('Enter the quantity received')),
        lotNo: text(40),
        mfgDate: optDay,
        expiryDate: optDay,
      })
    )
    .min(1, 'Enter what was received')
    .max(200),
});

const pmsQcSchema = z.object({
  note: text(300),
  lines: z
    .array(
      z.object({
        line: objectId,
        acceptedQty: num(z.number().min(0)),
        rejectReason: text(200),
        checks: z.array(z.object({ label: z.string().trim().max(160), ok: z.boolean() })).max(30).optional(),
      })
    )
    .min(1)
    .max(200),
});

const pmsBookSchema = z.object({
  billNo: z.string().trim().min(1, 'Enter the bill number').max(60),
  billDate: day,
  billAmount: num(z.number().positive('Enter the bill amount')),
  tallyVoucherNo: z.string().trim().min(1, 'Enter the Tally voucher number').max(60),
  note: text(300),
});

// ---------- Material to the floor and back ----------
const pmsMaterialIndentSchema = z.object({
  neededBy: optDay,
  note: text(300),
  // The recipe and number of batches the quantities were worked out from.
  bom: optionalId,
  batches: optNum(z.number().positive().max(100)),
  lines: z
    .array(z.object({ item: objectId, qty: num(z.number().positive('Enter a quantity')), note: text(200) }))
    .min(1, 'Add at least one item')
    .max(300),
});

const slipLines = z
  .array(z.object({ item: objectId, qty: num(z.number().positive('Enter a quantity')), indentLine: optionalId, lot: optionalId, note: text(200) }))
  .min(1, 'Enter at least one quantity')
  .max(300);

const pmsReturnSchema = z.object({ note: text(300), lines: slipLines });

// ---------- Production batches and packing ----------
const pmsBatchStartSchema = z.object({
  bom: objectId,
  date: day,
  plannedKg: optNum(z.number().positive('Enter the kilos to make')),
  shift: text(40),
  line: text(40),
  // Management only: the running number to start this recipe's batches from.
  startAt: optNum(z.number().int().min(1).max(999999)),
  // What production is using of each recipe line ("the indent"): it leaves
  // the RM store as the batch starts. Left out = the recipe's quantities.
  uses: z.array(z.object({ item: objectId, qty: num(z.number().min(0, 'A quantity cannot be below zero')) })).max(150).optional(),
});

const pmsBatchSchema = z.object({
  date: day,
  shift: text(40),
  line: text(40),
  // The retort its pouches went into, and the cycle number (not sent = left as it was).
  retort: text(40),
  retortCycle: z.string().trim().max(20).optional(),
  plannedKg: num(z.number().positive('Enter the kilos made')),
  note: text(600),
  uses: z.array(z.object({ item: objectId, qty: num(z.number().min(0)) })).max(150),
  outputs: z
    .array(
      z.object({
        item: objectId,
        goodQty: optNum(),
        rejectedQty: optNum(),
        rejectReason: text(200),
        sampleQty: optNum(),
        pouchQty: optNum(),
        checks: z.array(z.object({ label: z.string().trim().min(1).max(160), ok: z.boolean() })).max(30).optional(),
      })
    )
    .max(20),
});

// Packing: loose pouches of any products (mixed in a box) go into the FG
// store, and so many boxes of each box recipe are used for them.
const pmsPackingSchema = z.object({
  date: day,
  note: text(300),
  pouches: z
    .array(
      z.object({
        item: objectId,
        lot: objectId,
        qty: num(z.number().int('Pouches are whole numbers').positive('Enter the pouches packed')),
      })
    )
    .min(1, 'Enter the pouches packed')
    .max(200),
  boxes: z
    .array(
      z.object({
        bom: objectId,
        boxes: num(z.number().int('Boxes are whole numbers').positive('Enter the boxes used')),
        spoiled: optNum(z.number().int('Spoiled cartons are whole numbers').min(0)),
      })
    )
    .min(1, 'Say how many boxes were used')
    .max(20),
});

// ---------- Wastage, free samples, dispatch ----------
const pmsOutSchema = z.object({
  kind: z.enum(['wastage', 'sample', 'dispatch']),
  date: day,
  note: text(300),
  party: text(160),
  takenBy: text(80),
  lead: optionalId,
  salesOrder: optionalId,
  orderNo: text(40),
  invoiceNo: text(60),
  vehicleNo: text(20),
  lines: z
    .array(
      z.object({
        item: objectId,
        location: z.enum(['rm_store', 'sfg_store', 'fg_store', 'qc_hold', 'floor']),
        lot: optionalId,
        qty: num(z.number().positive('Enter a quantity')),
        reason: text(200),
      })
    )
    .min(1, 'Add at least one item')
    .max(200),
});

// ---------- Stock counts ----------
// A count is a number or nothing: blank means "not counted", 0 means "none there".
const countQty = z.preprocess((v) => (v === '' || v === null || v === undefined ? null : Number(v)), z.number().min(0).nullable());
const pmsCountStartSchema = z.object({
  location: z.enum(['rm_store', 'sfg_store', 'fg_store', 'floor']),
  date: day,
  types: z.array(z.enum(ITEM_TYPES)).max(4).optional(),
  // A few hand-picked items instead of the whole place.
  items: z.array(objectId).max(100).optional(),
  note: text(300),
});
const pmsCountSaveSchema = z.object({
  note: z.string().trim().max(300).optional(),
  lines: z.array(z.object({ line: objectId, qty: countQty })).max(3000).optional(),
  // Things found on the shelf that the sheet did not list.
  added: z.array(z.object({ item: objectId, lotNo: text(40), qty: countQty })).max(500).optional(),
});
const pmsCountRecountSchema = z.object({ note: text(300), lines: z.array(objectId).max(3000).optional() });

// ---------- Monthly plan ----------
const planMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Month must be YYYY-MM');
// Kilos to make: blank is none. A product that is not sent is left as it was.
const planKg = z.preprocess((v) => (v === '' || v === null ? 0 : Number(v)), z.number().min(0).max(10000000));
const dayKg = num(z.number().min(0).max(1000000));
const pmsPlanStartSchema = z.object({ month: planMonth, note: text(300) });
const pmsPlanSaveSchema = z.object({
  note: z.string().trim().max(300).optional(),
  recipes: z.array(z.object({ bom: objectId, kg: planKg })).max(500).optional(),
  products: z.any().optional(), // a page from before the plan was made in kilos: told to refresh
});
// One day of the plan: everything cooked on it.
const pmsPlanDaySchema = z.object({ rows: z.array(z.object({ bom: objectId, kg: dayKg })).max(200) });
// The days management answers on, each with what it saw planned there (`sig`).
const daySig = z.string().min(1, 'Refresh the page and look at the day again').max(20000);
const pmsPlanDaysApproveSchema = z.object({
  days: z.array(z.object({ date: z.string().refine(isDayKey, 'That is not a day'), sig: daySig })).min(1, 'Choose a day to approve').max(31),
});
const pmsPlanDayReturnSchema = z.object({ sig: daySig, note: text(300) });

// ---------- Settings ----------
// A short list of names, no blanks and no repeats.
const nameList = z
  .array(z.string().trim().min(1).max(40))
  .max(12)
  .transform((list) => list.filter((name, i) => list.findIndex((n) => n.toLowerCase() === name.toLowerCase()) === i));
const pmsSettingsSchema = z.object({
  goLiveDate: optDay,
  dispatchLink: z.boolean().optional(),
  planFeedsDayEnd: z.boolean().optional(),
  approvals: z
    .object({
      indentAbove: optNum(),
      poAbove: optNum(),
      rateTolerancePct: optNum(z.number().min(0).max(100)),
      wastageAbove: optNum(),
      sampleAbove: optNum(),
      recountPct: optNum(z.number().min(0).max(100)),
    })
    .optional(),
  makingCostPerKg: optNum(),
  maxCookKg: optNum(z.number().min(0).max(100000)),
  expiryWarnDays: optNum(z.number().int().min(0).max(730)),
  // The shifts and lines offered on the production form.
  shifts: nameList.optional(),
  lines: nameList.optional(),
  retorts: nameList.optional(),
});

// ---------- Daily production report ----------
const hhmm = z.string().trim().regex(/^(\d{1,2}:\d{2})?$/, 'Time is hh:mm').optional().default('');
const pmsDayReportSchema = z.object({
  shift: text(40),
  executive: text(120),
  note: text(600),
  lines: z.array(z.object({
    batch: optionalId,
    machine: text(120),
    product: text(120),
    batchNo: text(40),
    pouchKg: optNum(),
    kettleKg: optNum(),
    batches: text(40),
    pouchQty: optNum(),
    machineStart: hhmm,
    machineEnd: hhmm,
    runTime: hhmm,
    machineOperator: text(120),
    kettleOperator: text(120),
    pouchWastage: optNum(),
    lot: text(40),
  })).max(80),
  retort: z.array(z.object({
    retort: text(40), cycleNo: text(20), product: text(120), batchNo: text(40), pouchKg: optNum(), start: hhmm, end: hhmm, pouches: optNum(),
  })).max(80),
  boiler: z.array(z.object({ start: hhmm, stop: hhmm, briquetKg: optNum(), operator: text(120) })).max(20),
  manpower: z.array(z.object({ section: text(120), count: optNum(), shift: text(40), activities: text(300) })).max(30),
  power: z.object({ prevKwh: optNum(), prevKvarh: optNum(), prevKvah: optNum(), kwh: optNum(), kvarh: optNum(), kvah: optNum(), pfInst: optNum(), pfCommon: optNum(), perDay: optNum() }),
  breakdowns: z.array(z.object({ shift: text(40), machine: text(120), hours: hhmm, details: text(300) })).max(30),
});

// ---------- The batch report (filled once a batch is posted) ----------
const pmsBatchReportSchema = z.object({
  machine: text(120),
  kettleKg: optNum(),
  machineStart: hhmm,
  machineEnd: hhmm,
  runTime: hhmm,
  machineOperator: text(120),
  kettleOperator: text(120),
  lot: text(40),
  note: text(600),
  cycles: z.array(z.object({
    retort: text(40), cycleNo: text(20), item: optionalId, start: hhmm, end: hhmm, pouches: optNum(),
  })).max(40),
});

// ---------- Query strings ----------
// Lists that filter by a record or a day. A blank filter means "all"; other
// keys (page, search…) pass through to the handler, which clamps them.
const blankOr = (schema) => schema.optional().or(z.literal(''));
const idFilters = (...keys) => z.object(Object.fromEntries(keys.map((k) => [k, blankOr(objectId)]))).passthrough();
const pmsLedgerQuery = z.object({ item: blankOr(objectId), from: blankOr(day), to: blankOr(day) }).passthrough();
// ---------- Closing the plant for the day ----------
const pmsDayCloseSchema = z.object({ day, note: text(300) });
const pmsDayReopenSchema = z.object({
  day,
  note: z.string().trim().min(3, 'Say what was missed, so the day can be reopened').max(300),
});

const pmsVendorRatesQuery = idFilters('vendor', 'item').extend({ on: blankOr(day) });
const pmsPosQuery = idFilters('vendor');
const pmsGrnsQuery = idFilters('po');
const pmsSlipsQuery = idFilters('indent');

// Clearing the trial entries: the word typed out, and the records added by
// hand that go as well (none unless they are named).
const idList = z.array(objectId).max(2000).default([]);
const pmsTrialClearSchema = z.object({
  confirm: z.literal('CLEAR', { errorMap: () => ({ message: 'Type CLEAR to clear the trial entries' }) }),
  remove: z.object({ items: idList, vendors: idList, boms: idList, openings: idList }).default({}),
  // To clear again: when it was last cleared, as the caller read it.
  again: z.string().datetime().nullish(),
});

module.exports = {
  pmsTrialClearSchema,
  pmsLedgerQuery, pmsVendorRatesQuery, pmsPosQuery, pmsGrnsQuery, pmsSlipsQuery,
  pmsDayReportSchema, pmsBatchReportSchema,
  pmsItemSchema, pmsItemBulkSchema, pmsVendorSchema, pmsVendorRateSchema,
  pmsBomSchema, pmsQcParametersSchema, pmsNoteSchema, pmsOpeningSchema, pmsSettingsSchema,
  pmsIndentSchema, pmsLineVendorSchema, pmsPoSchema, pmsGrnSchema, pmsQcSchema, pmsBookSchema,
  pmsMaterialIndentSchema, pmsReturnSchema,
  pmsBatchStartSchema, pmsBatchSchema, pmsPackingSchema, pmsOutSchema,
  pmsCountStartSchema, pmsCountSaveSchema, pmsCountRecountSchema,
  pmsPlanStartSchema, pmsPlanSaveSchema, pmsPlanDaySchema, pmsPlanDaysApproveSchema, pmsPlanDayReturnSchema,
  pmsDayCloseSchema, pmsDayReopenSchema,
};

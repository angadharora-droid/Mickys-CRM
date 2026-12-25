const mongoose = require('mongoose');

/**
 * The Daily Production Report: the plant's one sheet for a production day,
 * laid out like the paper/Excel sheet the plant keeps (production lines,
 * retort cycles, boiler briquets, manpower, power readings, breakdowns).
 *
 * It is a record, not a stock paper: nothing here moves stock or changes a
 * batch. The production lines start from that day's batches and the shift
 * executive fills in the rest. Loss on a line = kettle output − kg filled
 * (pouches × pouch weight), as a % of the kettle output.
 */
const str = (max = 120) => ({ type: String, trim: true, default: '', maxlength: max });
const num = { type: Number, default: null };

const lineSchema = new mongoose.Schema(
  {
    batch: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsBatch', default: null },
    machine: str(),
    product: str(),
    batchNo: str(40),
    pouchKg: num, // weight of one pouch, kg
    kettleKg: num, // kettle output, kg
    batches: str(40), // as written on the sheet
    pouchQty: num,
    machineStart: str(10), // hh:mm
    machineEnd: str(10),
    runTime: str(10), // hours run h:mm, worked out from the two (typed until 2026-12-25)
    machineOperator: str(),
    kettleOperator: str(),
    pouchWastage: num,
    lot: str(40),
    // Worked out on save.
    totalKg: num,
    lossKg: num,
    lossPct: num,
  },
  { _id: false }
);

const pmsDayReportSchema = new mongoose.Schema(
  {
    date: { type: String, required: true, unique: true }, // IST 'YYYY-MM-DD'
    shift: str(40),
    executive: str(),
    lines: { type: [lineSchema], default: [] },
    retort: {
      type: [new mongoose.Schema({ retort: str(40), cycleNo: str(20), product: str(), batchNo: str(40), pouchKg: num, start: str(10), end: str(10), pouches: num }, { _id: false })],
      default: [],
    },
    boiler: {
      type: [new mongoose.Schema({ start: str(10), stop: str(10), briquetKg: num, operator: str() }, { _id: false })],
      default: [],
    },
    manpower: {
      type: [new mongoose.Schema({ section: str(), count: num, shift: str(40), activities: str(300) }, { _id: false })],
      default: [],
    },
    // Meter readings: the previous day's and today's. What was used is the
    // difference (user, 2026-12-19); perDay keeps it in KWH.
    power: {
      prevKwh: num, prevKvarh: num, prevKvah: num,
      kwh: num, kvarh: num, kvah: num, pfInst: num, pfCommon: num, perDay: num,
    },
    breakdowns: {
      type: [new mongoose.Schema({ shift: str(40), machine: str(), hours: str(10), details: str(300) }, { _id: false })],
      default: [],
    },
    note: str(600),
    totals: {
      kettleKg: { type: Number, default: 0 },
      pouchQty: { type: Number, default: 0 },
      totalKg: { type: Number, default: 0 },
      lossKg: { type: Number, default: 0 },
      lossPct: { type: Number, default: 0 },
      pouchWastage: { type: Number, default: 0 },
      breakdownMinutes: { type: Number, default: 0 },
      manpower: { type: Number, default: 0 },
    },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

module.exports = mongoose.model('PmsDayReport', pmsDayReportSchema);

const mongoose = require('mongoose');

/**
 * Closing the plant for the day (user, 2026-12-15). Management closes a day
 * once its production work is finished; from then on nothing can be dated on
 * that day or any day before it — no stock moves, batch, packing, wastage or
 * production report. Management can reopen a day if something was missed,
 * which also reopens every closed day after it.
 *
 * The plant is closed up to the latest day whose status is 'closed'
 * (services/pmsDayClose.service). One record per day that was ever closed;
 * closing it again after a reopen updates the same record and adds to its
 * history.
 */
const pmsDayCloseSchema = new mongoose.Schema(
  {
    day: { type: String, required: true, unique: true }, // IST 'YYYY-MM-DD'
    from: { type: String, default: '' }, // first day this close covered (days in between were not closed separately)
    status: { type: String, enum: ['closed', 'reopened'], default: 'closed', index: true },
    closedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    closedAt: { type: Date, default: null },
    note: { type: String, trim: true, default: '', maxlength: 300 },
    // What the plant did in those days: papers posted, by kind (stock ledger docType).
    summary: {
      type: [new mongoose.Schema({ docType: String, papers: Number, value: Number }, { _id: false })],
      default: [],
    },
    // What was still open on other desks and carried to the next day.
    carried: {
      type: [new mongoose.Schema({ key: String, label: String, count: Number }, { _id: false })],
      default: [],
    },
    reopenedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    reopenedAt: { type: Date, default: null },
    reopenNote: { type: String, trim: true, default: '', maxlength: 300 },
    history: {
      type: [
        new mongoose.Schema(
          {
            action: { type: String, enum: ['closed', 'reopened'] },
            by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
            at: Date,
            note: { type: String, default: '' },
          },
          { _id: false }
        ),
      ],
      default: [],
    },
  },
  { timestamps: true }
);

pmsDayCloseSchema.index({ status: 1, day: -1 });

module.exports = mongoose.model('PmsDayClose', pmsDayCloseSchema);

const asyncHandler = require('../utils/asyncHandler');
const { logActivity } = require('../services/activity.service');
const trial = require('../services/pmsTrialClear.service');

// GET /api/pms/trial-entries — what clearing would take away. Admin only.
const getTrialEntries = asyncHandler(async (_req, res) => {
  res.json({ success: true, data: await trial.preview() });
});

// POST /api/pms/trial-entries/clear — admin only; a second time only with `again`.
const clearTrialEntries = asyncHandler(async (req, res) => {
  const { items, vendors, boms, openings } = req.body.remove;
  const result = await trial.clear({ remove: { items, vendors, boms, openings }, again: req.body.again, user: req.user });
  const what = Object.entries(result.cleared).filter(([, n]) => n).map(([label, n]) => `${label} ${n}`).join(', ');
  await logActivity({
    userId: req.user._id, action: 'PMS_TRIAL_CLEARED', entity: 'PmsMove',
    details: `Cleared the plant's trial entries — ${what || 'there were none'}. A copy is kept (${result.stamp})`, ip: req.ip,
  });
  res.json({ success: true, message: 'The trial entries are cleared', data: result });
});

module.exports = { getTrialEntries, clearTrialEntries };

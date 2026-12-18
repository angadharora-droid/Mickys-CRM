const { z } = require('zod');
const { QUOTED_CODES, EXPORT_CURRENCIES } = require('../config/currencies');
const { PMS_MODULES } = require('../config/pms');

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id');

const BUSINESS_TYPES = [
  'Hotel',
  'Restaurant',
  'Cloud Kitchen',
  'Caterer',
  'Distributor',
  'Institution',
  'QSR',
  'Other',
];

const ACTION_POINTS = [
  'Need to revisit',
  'Send Sample',
  'Send distributor kit',
  'Send institutional kit',
  'Send export kit',
  'Send B2C kit',
];

// ---------- Auth ----------
// Everyone signs in with their email or a login ID set by an admin; admins may
// also use their phone number.
const phonePattern = /^\+?[\d\s()-]{7,20}$/;
// A login ID is an optional short sign-in name an admin sets per user (e.g.
// "rakesh.k"). Stored trimmed and lowercase. It starts with a letter and never
// contains '@', so the sign-in box can tell it from an email or a phone number.
const LOGIN_ID_PATTERN = /^[a-z][a-z0-9._-]{2,29}$/;
const LOGIN_ID_MESSAGE =
  'Login ID: 3 to 30 letters, numbers, dots, dashes or underscores, starting with a letter (for example rakesh.k).';
const LOGIN_ID_TAKEN = 'That login ID is already taken.';
const loginSchema = z.object({
  identifier: z
    .string()
    .trim()
    .min(1, 'Email, phone number or login ID is required')
    .refine(
      (value) =>
        z.string().email().safeParse(value).success ||
        phonePattern.test(value) ||
        LOGIN_ID_PATTERN.test(value.toLowerCase()),
      'Enter a valid email, phone number or login ID'
    ),
  password: z.string().min(1, 'PIN or password is required'),
});

// Everyone may use a 6-digit PIN instead of a text password for quick sign-in;
// admins may also keep a 4-digit PIN. Anything else must be 8+ characters. A
// PIN is stored and checked exactly like a password.
const PIN_PATTERN = /^\d{6}$/;
const ADMIN_SHORT_PIN_PATTERN = /^\d{4}$/;
const PASSWORD_RULE_MESSAGE =
  'Use a 6-digit PIN, or a password of at least 8 characters (admins may also use a 4-digit PIN)';
const WEAK_PIN_MESSAGE =
  'That PIN is too easy to guess — avoid the same digit repeated or a run like 123456';
// Same digit repeated (111111) or a straight run up or down (123456, 654321).
const isWeakPin = (pin) =>
  /^(\d)\1+$/.test(pin) || '0123456789'.includes(pin) || '9876543210'.includes(pin);
// Returns an error message, or '' when the new PIN/password is acceptable.
const passwordErrorFor = (role, password) => {
  if (PIN_PATTERN.test(password)) return isWeakPin(password) ? WEAK_PIN_MESSAGE : '';
  if (password.length >= 8 || (role === 'admin' && ADMIN_SHORT_PIN_PATTERN.test(password))) return '';
  return PASSWORD_RULE_MESSAGE;
};

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  // Only a basic floor here — the role-aware rule needs the logged-in user's
  // role, which the controller checks via passwordErrorFor().
  newPassword: z.string().min(4, PASSWORD_RULE_MESSAGE),
});

// ---------- Users ----------
const createUserBase = z.object({
  name: z.string().min(2),
  email: z.string().email(),
  role: z.enum(['admin', 'sales_exec', 'pr_manager', 'plant_staff']),
  // Module assignments — which app sections the user can access (the pms_*
  // ones are the plant desks).
  modules: z
    .array(z.enum(['leads', 'sales_orders', 'invoicing', 'dispatch', 'cif_rates', ...PMS_MODULES]))
    .min(1, 'Assign at least one module')
    .optional(),
  employeeCode: z.string().min(1).max(20).optional().or(z.literal('')),
  phone: z.string().max(20).optional().or(z.literal('')),
  // Optional; '' on an update clears it. "Rakesh.K" is saved as "rakesh.k".
  loginId: z
    .string()
    .trim()
    .toLowerCase()
    .refine((value) => value === '' || LOGIN_ID_PATTERN.test(value), LOGIN_ID_MESSAGE)
    .optional(),
  password: z.string().min(4, PASSWORD_RULE_MESSAGE),
});

const createUserSchema = createUserBase.superRefine((data, ctx) => {
  const message = passwordErrorFor(data.role, data.password);
  if (message) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['password'], message });
  }
});

const updateUserSchema = createUserBase.partial().extend({
  // Role-aware check happens in the controller against the user's final role,
  // since the role field may be absent (or changing) in an update.
  password: z.string().min(4, PASSWORD_RULE_MESSAGE).optional().or(z.literal('')),
  isActive: z.boolean().optional(),
});

// ---------- Rate master ----------
const rateItemSchema = z.object({
  sku: z.string().min(1),
  productName: z.string().min(2),
  packSize: z.string().optional().or(z.literal('')),
  category: z.string().optional().or(z.literal('')),
  kitType: z.enum(['distributor', 'institutional', 'b2c']),
  mrp: z.coerce.number().min(0),
  netRate: z.coerce.number().min(0),
  suggestiveMargin: z.coerce.number().min(0).max(100).optional(),
  gst: z.coerce.number().min(0).max(100),
  isActive: z.boolean().optional(),
});

// ---------- Leads ----------
const leadSchema = z.object({
  businessName: z.string().min(2, 'Business name is required'),
  contactPerson: z.string().min(2, 'Contact person is required'),
  designation: z.string().optional().or(z.literal('')),
  mobileNumber: z.string().min(6, 'Mobile number is required'),
  email: z.string().email().optional().or(z.literal('')),
  whatsappNumber: z.string().optional().or(z.literal('')),
  city: z.string().min(1, 'City is required'),
  state: z.string().optional().or(z.literal('')),
  address: z.string().optional().or(z.literal('')),
  gstin: z.string().max(20).optional().or(z.literal('')),
  businessType: z.enum(BUSINESS_TYPES),
  // Optional: execs & admins self-assign; only managers must pick an exec.
  assignedExecId: objectId.optional().or(z.literal('')),
  leadSource: z.string().optional().or(z.literal('')),
  leadDate: z.coerce.date().optional(),
  internalNotes: z.string().max(4000).optional().or(z.literal('')),
  // CRM metadata captured at creation — the lead's next action and an optional
  // first follow-up (date + note).
  actionPoint: z.enum(ACTION_POINTS).optional().or(z.literal('')),
  followUpDate: z.union([z.literal(''), z.coerce.date()]).optional(),
  followUpNote: z.string().max(4000).optional().or(z.literal('')),
});

const updateLeadSchema = leadSchema.partial();

// Bulk hand-off from the lead list. Unlike single-lead assignment (execs only),
// the target here may be any active user — admin and PR manager included.
const bulkReassignSchema = z.object({
  leadIds: z.array(objectId).min(1, 'Select at least one lead').max(200),
  assignedExecId: objectId,
});

const kitTypeSchema = z.object({
  kitType: z.enum(['distributor', 'stockist', 'institutional', 'export', 'b2c']),
});

const rateLineInputSchema = z.object({
  rateItemId: objectId,
  netRate: z.coerce.number().min(0),
  included: z.boolean().optional(),
});

const customTermsSchema = z.object({
  paymentTerms: z.string().max(1000).optional().or(z.literal('')),
  creditPeriod: z.string().max(200).optional().or(z.literal('')),
  termsAndConditions: z.string().max(8000).optional().or(z.literal('')),
  agreementTermsAndConditions: z.string().max(12000).optional().or(z.literal('')),
});

const ratesConfirmSchema = z.object({
  rates: z.array(rateLineInputSchema).min(1, 'At least one rate line is required'),
  customTerms: customTermsSchema.optional(),
});

// Regenerating from the Deliver step may carry the latest edited terms so the
// rebuilt PDFs reflect them (body is optional — a bare regenerate is still valid).
const generateKitSchema = z.object({
  customTerms: customTermsSchema.optional(),
});

// Standalone save of the editable price-card / agreement terms.
const saveTermsSchema = z.object({
  customTerms: customTermsSchema,
});

const noteSchema = z.object({
  text: z.string().trim().min(1, 'Note text is required').max(4000),
});

// ---------- Lead status funnel + score card ----------
const leadStageSchema = z
  .object({
    stage: z.enum(['new', 'live', 'client', 'turned_down']),
    reason: z.string().trim().max(1000).optional().or(z.literal('')),
  })
  .refine((d) => d.stage !== 'turned_down' || Boolean(d.reason), {
    message: 'Record why the lead turned down',
    path: ['reason'],
  });

const sampleSchema = z.object({
  givenOn: z.coerce.date(),
  products: z.string().trim().max(500).optional().or(z.literal('')),
  note: z.string().trim().max(4000).optional().or(z.literal('')),
});

const leadFeedbackSchema = z.object({
  takenOn: z.coerce.date(),
  note: z.string().trim().min(1, 'Write down what the client said').max(4000),
});

const leadScorePointsSchema = z.object({
  newLead: z.coerce.number().min(0).max(1000).optional(),
  kitGenerated: z.coerce.number().min(0).max(1000).optional(),
  kitDelivered: z.coerce.number().min(0).max(1000).optional(),
  sampleGiven: z.coerce.number().min(0).max(1000).optional(),
  visitDone: z.coerce.number().min(0).max(1000).optional(),
  feedbackTaken: z.coerce.number().min(0).max(1000).optional(),
  callsDone: z.coerce.number().min(0).max(1000).optional(),
  clientMade: z.coerce.number().min(0).max(1000).optional(),
  sampleOrder: z.coerce.number().min(0).max(1000).optional(),
  repeatOrder: z.coerce.number().min(0).max(1000).optional(),
});

const instructionSchema = z.object({
  text: z.string().trim().min(1, 'Instruction text is required').max(4000),
});

// Recording a visit may also derive the lead's next follow-up and action point
// from what happened in the meeting — all three land in one save.
const visitReportSchema = z.object({
  visitDate: z.coerce.date(),
  // In-person field visit (the default) or a phone call.
  visitType: z.enum(['field', 'call']).optional(),
  note: z.string().trim().min(1, 'Visit note is required').max(4000),
  actionPoint: z.enum(ACTION_POINTS).optional().or(z.literal('')),
  followUpDate: z.union([z.literal(''), z.coerce.date()]).optional(),
  followUpNote: z.string().max(4000).optional().or(z.literal('')),
});

// Editing an existing visit only touches the visit itself (date, type + note)
// — the derived follow-up / action point are managed in their own section.
const updateVisitReportSchema = visitReportSchema.pick({ visitDate: true, visitType: true, note: true });

const actionPointSchema = z.object({
  actionPoint: z.enum(ACTION_POINTS).optional().or(z.literal('')),
});

const followUpSchema = z.object({
  // Optional free-text reason for the follow-up.
  note: z.string().max(4000).optional().or(z.literal('')),
  // 'YYYY-MM-DD' string (or '' to clear the follow-up).
  date: z.union([z.literal(''), z.coerce.date()]).optional(),
});

const closeFollowUpSchema = z.object({
  closingNote: z.string().trim().min(1, 'A closing note is required').max(4000),
});

const manualDeliverySchema = z.object({
  // How/where the kit was handed over (e.g. WhatsApp, hand delivered).
  note: z.string().max(500).optional().or(z.literal('')),
  // Optional recipient label (name / number / channel).
  sentTo: z.string().max(200).optional().or(z.literal('')),
});

const emailKitSchema = z.object({
  to: z.string().email().optional().or(z.literal('')),
  // One or more CC addresses, comma-separated.
  cc: z
    .string()
    .max(500)
    .optional()
    .refine(
      (val) => !val || val.split(',').every((e) => z.string().email().safeParse(e.trim()).success),
      { message: 'Enter valid CC email address(es), separated by commas' }
    ),
  subject: z.string().max(300).optional().or(z.literal('')),
  message: z.string().max(8000).optional().or(z.literal('')),
});

// ---------- Per-user linked mailbox (Email settings) ----------
// Preset providers resolve host/port/secure on the server; only "custom"
// takes a free-form host/port from the client.
const emailSettingsSchema = z
  .object({
    provider: z.enum(['rediffmail', 'hostinger', 'gmail', 'custom']),
    email: z.string().trim().email('Enter a valid email address'),
    password: z.string().min(1, 'Mailbox password is required').max(200),
    host: z.string().trim().max(255).optional().or(z.literal('')),
    port: z.coerce.number().int().min(1).max(65535).optional(),
    secure: z.boolean().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.provider === 'custom') {
      if (!data.host) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['host'], message: 'SMTP host is required for a custom provider' });
      }
      if (!data.port) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['port'], message: 'SMTP port is required for a custom provider' });
      }
    }
  });

// ---------- Export kit ----------
// A city added from the city dropdown; force=true confirms a near-miss.
const citySchema = z.object({
  name: z.string().trim().min(2, 'City name is required').max(60, 'City name is too long'),
  force: z.boolean().optional(),
});

const exportCountrySchema = z.object({
  name: z.string().min(2, 'Country name is required'),
  code: z.string().max(3).optional().or(z.literal('')),
  cirPercent: z.coerce.number().min(0).max(100),
  partLoadFreightPerKg: z.coerce.number().min(0),
  isActive: z.boolean().optional(),
});

// Manual override of the stored daily rates (INR per 1 unit of currency).
const exchangeRatesSchema = z.object({
  inrPer: z
    .object(Object.fromEntries(QUOTED_CODES.map((c) => [c, z.coerce.number().positive()])))
    .partial()
    .refine((v) => Object.keys(v).length > 0, { message: 'Provide at least one rate' }),
});

// One shipment product. Weight is optional (defaults to the pack size parsed
// off the master); '' / null mean "not provided".
const exportLineSchema = z.object({
  rateItemId: objectId,
  qty: z.coerce.number().int().min(1),
  unitWeightKg: z.preprocess(
    (v) => (v === null || v === '' ? undefined : v),
    z.coerce.number().positive().optional()
  ),
  netRate: z.preprocess(
    (v) => (v === null || v === '' ? undefined : v),
    z.coerce.number().min(0).optional()
  ),
});

const requireContainerOnFullLoad = [
  (v) => v.loadingType !== 'full' || Boolean(v.containerSize),
  { message: 'Container size is required for a full-load shipment', path: ['containerSize'] },
];

// FOB prices are destination-independent (FOB Nhava Sheva), so no country is
// collected for them; the destination-priced rate types still require one.
const requireCountryOffFob = [
  (v) => v.rateType === 'fob' || Boolean(v.countryId),
  { message: 'Destination country is required', path: ['countryId'] },
];

// CIF is a price basis of the FOB rate type: the sales executive names the
// route (port of loading -> destination port). The freight + insurance amount
// is never sent by the client — it is the CIF rate user's rate for that route
// (cifRate.service), looked up on the server.
const requireCifDetails = [
  (v) => v.priceBasis !== 'cif' || (v.rateType === 'fob' && Boolean(v.cifPort)),
  { message: 'CIF needs the destination port', path: ['cifPort'] },
];

const exportShipmentBase = z.object({
  rateType: z.enum(['distributor', 'institution', 'fob']),
  loadingType: z.enum(['full', 'part']),
  containerSize: z.enum(['ft20', 'ft40']).optional(),
  countryId: objectId.optional(),
  currency: z.enum(EXPORT_CURRENCIES),
  priceBasis: z.enum(['fob', 'cif']).default('fob'),
  // Port of loading (defaults to Nhava Sheva) and destination port.
  cifFromPort: z.string().trim().max(80).optional(),
  cifPort: z.string().trim().max(80).optional(),
  lines: z.array(exportLineSchema).min(1, 'Select at least one product'),
});

// Standalone computation (the live preview shown in the export step).
const exportRateCardSchema = exportShipmentBase
  .refine(...requireContainerOnFullLoad)
  .refine(...requireCountryOffFob)
  .refine(...requireCifDetails);

// Confirming an export lead's shipment (may carry edited T&C for the card).
const exportConfirmSchema = exportShipmentBase
  .extend({ customTerms: customTermsSchema.optional() })
  .refine(...requireContainerOnFullLoad)
  .refine(...requireCountryOffFob)
  .refine(...requireCifDetails);

// The export step's work in progress, saved as the executive goes so it is
// still there after they leave the lead (e.g. to wait for a CIF rate). It is
// a draft: lines may be incomplete, and nothing is priced from it.
const draftNumber = z.preprocess(
  (v) => (v === '' || v === undefined ? null : v),
  z.coerce.number().min(0).max(1e9).nullable()
);
const exportDraftSchema = z.object({
  loadingType: z.enum(['full', 'part']),
  containerSize: z.enum(['ft20', 'ft40']).optional(),
  currency: z.enum(EXPORT_CURRENCIES),
  priceBasis: z.enum(['fob', 'cif']),
  cifFromPort: z.string().trim().max(80).optional().or(z.literal('')),
  cifPort: z.string().trim().max(80).optional().or(z.literal('')),
  terms: z.string().max(8000).optional().or(z.literal('')),
  lines: z
    .array(z.object({ rateItemId: objectId, qty: draftNumber, unitWeightKg: draftNumber, netRate: draftNumber }))
    .max(500),
});

// ---------- CIF rates ----------
const cifLoadOption = z.enum(['ft20', 'ft40', 'ton5']);

// A sales executive asking the CIF rate user for a route's rate.
const cifRateRequestSchema = z.object({
  fromPort: z.string().trim().max(80).optional().or(z.literal('')),
  toPort: z.string().trim().min(2, 'Enter the destination port').max(80),
  loadOption: cifLoadOption,
  leadId: objectId.optional(),
});

// The CIF rate user entering a rate: either for a request / earlier rate
// (rateId — its route is used) or for a route typed in full.
const cifRateEntrySchema = z
  .object({
    rateId: objectId.optional(),
    fromPort: z.string().trim().max(80).optional().or(z.literal('')),
    toPort: z.string().trim().max(80).optional().or(z.literal('')),
    loadOption: cifLoadOption.optional(),
    amount: z.coerce.number().positive('Enter the freight + insurance amount'),
    currency: z.enum(EXPORT_CURRENCIES),
    note: z.string().trim().max(300).optional().or(z.literal('')),
  })
  .refine((v) => Boolean(v.rateId) || (Boolean(v.toPort) && Boolean(v.loadOption)), {
    message: 'Enter the destination port and the load option',
    path: ['toPort'],
  });

// ---------- Settings ----------
const exportContainerSchema = z.object({
  label: z.string().max(60).optional(),
  capacityTonsMin: z.coerce.number().min(0).optional(),
  capacityTonsMax: z.coerce.number().min(0).optional(),
  portTransportInr: z.coerce.number().min(0).optional(),
});

// One Standard Mixed-Load FOB assumption set (per load option).
const fobVariantSchema = z.object({
  label: z.string().max(60).optional(),
  commonCostInr: z.coerce.number().min(0).optional(),
  bufferPercent: z.coerce.number().min(0).max(100).optional(),
  marginPercent: z.coerce.number().min(0).max(99).optional(),
});

// The accounts mailing list. The settings form sends one comma-separated
// field, older/other callers may send an array — both land as a clean,
// lowercased, deduped list, so the same address typed twice in different case
// never mails the desk twice.
const accountsEmailsSchema = z
  .preprocess(
    (v) =>
      (Array.isArray(v) ? v : String(v ?? '').split(','))
        .map((e) => String(e).trim().toLowerCase())
        .filter(Boolean),
    z
      .array(z.string().email('Enter valid accounts email address(es), separated by commas'))
      .max(20, 'At most 20 accounts email addresses')
  )
  .transform((list) => [...new Set(list)]);

const settingsSchema = z.object({
  email: z
    .object({
      host: z.string().optional(),
      port: z.coerce.number().optional(),
      secure: z.boolean().optional(),
      user: z.string().optional(),
      pass: z.string().optional(),
      from: z.string().optional(),
      enabled: z.boolean().optional(),
      kitInbox: z.string().email().optional().or(z.literal('')),
    })
    .optional(),
  company: z
    .object({
      name: z.string().optional(),
      address: z.string().optional(),
      phone: z.string().optional(),
      email: z.string().optional(),
      gstNumber: z.string().optional(),
    })
    .optional(),
  kit: z
    .object({
      defaultPaymentTerms: z.string().max(1000).optional(),
      defaultCreditPeriod: z.string().max(200).optional(),
      termsAndConditions: z.string().max(8000).optional(),
    })
    .optional(),
  salesOrder: z
    .object({
      accountsEmails: accountsEmailsSchema.optional(),
      emailAccountsOnConfirm: z.boolean().optional(),
      monthlyRevenueTarget: z.coerce.number().min(0).optional(),
      defaultGst: z.coerce.number().min(0).max(100).optional(),
      gstBasis: z.enum(['exclusive', 'inclusive']).optional(),
    })
    .optional(),
  // Confirmed orders into Tally (services/tallyOrder.service.js). Names must
  // match Tally exactly; the add-on's bookkeeping fields are never client-set.
  tallyOrders: z
    .object({
      enabled: z.boolean().optional(),
      mode: z.enum(['test', 'live']).optional(),
      testLedger: z.string().trim().max(200).optional(),
      company: z.string().trim().max(200).optional(),
      voucherType: z.string().trim().min(1).max(100).optional(),
      godown: z.string().trim().min(1).max(200).optional(),
      salesLedger: z.string().trim().min(1).max(200).optional(),
      cgstLedger: z.string().trim().min(1).max(200).optional(),
      sgstLedger: z.string().trim().min(1).max(200).optional(),
      igstLedger: z.string().trim().min(1).max(200).optional(),
      roundOffLedger: z.string().trim().max(200).optional(),
    })
    .optional(),
  // Lead score card weights (points per milestone) and the calls threshold.
  leadScore: z
    .object({
      points: leadScorePointsSchema.optional(),
      callsRequired: z.coerce.number().int().min(1).max(20).optional(),
    })
    .optional(),
  // The morning digest's schedule. Hour/minute are IST wall-clock; null
  // (or absent) keeps the environment default.
  dailyReport: z
    .object({
      enabled: z.boolean().optional(),
      to: accountsEmailsSchema.optional(),
      hourIst: z.coerce.number().int().min(0).max(23).nullable().optional(),
      minuteIst: z.coerce.number().int().min(0).max(59).nullable().optional(),
    })
    .optional(),
  // Admin Day End Report: exec targets, expiry warning window, cost tolerance
  // and the SKU families named in the closing-stock table.
  dayEnd: z
    .object({
      targets: z
        .object({
          visits: z.coerce.number().int().min(0).max(100).optional(),
          calls: z.coerce.number().int().min(0).max(200).optional(),
          leads: z.coerce.number().int().min(0).max(100).optional(),
        })
        .optional(),
      expiryWarnDays: z.coerce.number().int().min(0).max(730).optional(),
      costTolerancePct: z.coerce.number().min(0).max(100).optional(),
      families: z
        .array(
          z.object({
            label: z.string().trim().min(1).max(60),
            keywords: z.array(z.string().trim().min(2).max(60)).min(1).max(10),
          })
        )
        .max(12)
        .optional(),
    })
    .optional(),
  export: z
    .object({
      containers: z
        .object({
          ft20: exportContainerSchema.optional(),
          ft40: exportContainerSchema.optional(),
        })
        .optional(),
      fob: z
        .object({
          payloadKg: z.coerce.number().positive().optional(),
          overheadPercent: z.coerce.number().min(0).max(100).optional(),
          variants: z
            .object({
              ft20: fobVariantSchema.optional(),
              ft40: fobVariantSchema.optional(),
              ton5: fobVariantSchema.optional(),
            })
            .optional(),
        })
        .optional(),
      fobRateCardTerms: z.string().max(8000).optional(),
      rateCardTerms: z.string().max(8000).optional(),
    })
    .optional(),
});

// ---------- Meta Ads lead sheets ----------
// The pasted Google Sheet link is parsed server-side (metaSync.service's
// parseSheetUrl) to pull out the sheet id / tab gid, so this only checks it
// looks like something worth trying.
const metaSheetSchema = z.object({
  label: z.string().trim().max(120).optional().or(z.literal('')),
  url: z.string().trim().min(10, 'Paste the Google Sheet link').max(2000),
  enabled: z.boolean().optional(),
});

// ---------- Daily report ----------
// Manual "send now" trigger: an optional IST day (defaults to yesterday) and
// an optional recipient override for test sends.
const dailyReportEmailSchema = z.object({
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD')
    .optional(),
  to: z.string().email().optional().or(z.literal('')),
});

// ---------- Day End Report ----------
const dayKeySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD');

// The whole plan for one day, replacing what was there: Tally item names and
// the quantity planned in each item's own unit. A quantity of 0 drops the row.
const dayEndPlanSchema = z.object({
  date: dayKeySchema,
  items: z
    .array(
      z.object({
        item: z.string().trim().min(1).max(300),
        qty: z.coerce.number().min(0).max(10000000),
      })
    )
    .max(300),
});

// The follow-up note on one customer's dues (Tally ledger name); '' clears it.
const dayEndFollowUpSchema = z.object({
  ledger: z.string().trim().min(1).max(300),
  status: z.string().trim().max(300),
});

// ---------- Web push ----------
// Shape produced by PushSubscription.toJSON() in the browser; unknown extras
// (expirationTime, …) are stripped by zod.
const pushSubscribeSchema = z.object({
  subscription: z.object({
    endpoint: z.string().url().max(1000),
    keys: z.object({
      p256dh: z.string().min(1).max(300),
      auth: z.string().min(1).max(300),
    }),
  }),
});

const pushUnsubscribeSchema = z.object({
  endpoint: z.string().url().max(1000),
});

// ---------- Appointed customers (rate freeze) ----------
// All details are stored in CAPS by the model except email (lowercase).
// Company, email, GSTIN, mobile and address are all required.
const appointedCustomerSchema = z.object({
  companyName: z.string().trim().min(2).max(200),
  email: z.string().trim().email().max(200),
  gstin: z
    .string()
    .trim()
    .regex(/^[0-9A-Za-z]{15}$/, 'GSTIN must be the 15-character number'),
  mobile: z.string().trim().min(7).max(20),
  address: z.string().trim().min(3).max(500),
  // The last day these rates may be booked against. Always stated, on
  // appointment and on every edit — an edit re-freezes the rates, so it has to
  // say how long the new ones stand.
  // One message for missing and unparseable alike: coercion turns an absent
  // value into an invalid date, so required_error never fires on its own.
  validUntil: z.coerce.date({
    errorMap: () => ({ message: 'Enter the date these frozen rates are valid until' }),
  }),
  items: z
    .array(
      z.object({
        sku: z.string().trim().max(40).optional().or(z.literal('')),
        name: z.string().trim().min(1).max(200),
        packSize: z.string().trim().max(60).optional().or(z.literal('')),
        rate: z.number().min(0),
        // GST rate (%) from the kit's rate card; null = not recorded, so
        // orders use the default rate from Sales Order settings.
        gst: z.number().min(0).max(100).nullable().optional(),
      })
    )
    .min(1, 'Keep at least one item in the frozen rate list'),
  // Whether the frozen rates are exclusive or inclusive of GST.
  gstBasis: z.enum(['exclusive', 'inclusive']).optional(),
  // Commercial terms frozen alongside the rates (same shape as the lead's
  // editable kit terms, minus the distributor agreement rows).
  terms: customTermsSchema.omit({ agreementTermsAndConditions: true }).optional(),
});

// Creation is only allowed from a delivered lead — leadId is mandatory.
const appointedCustomerCreateSchema = appointedCustomerSchema.extend({
  leadId: objectId,
});

// ---------- Stock availability ----------
// Batch lookup for the order dialog. POSTed rather than queried because an
// appointed customer's frozen list is dozens of long item names; excludeOrder
// is the order being edited, whose own lines must not count against it.
const stockAvailabilitySchema = z.object({
  names: z.array(z.string().trim().min(1).max(200)).min(1).max(500),
  excludeOrder: objectId.optional(),
});

// Appointed customer -> Tally ledger links; tallyLedger '' removes a link.
const customerTallyLinksSchema = z.object({
  links: z
    .array(z.object({ id: objectId, tallyLedger: z.string().trim().max(300) }))
    .max(2000),
});

// Rate card SKU -> Tally stock item links; tallyItem '' removes a link.
const tallyLinksSchema = z.object({
  links: z
    .array(
      z.object({
        sku: z.string().trim().min(1).max(60),
        tallyItem: z.string().trim().max(300),
      })
    )
    .max(1000),
});

// ---------- Sales orders ----------
// Amounts are recomputed server-side; the client only sends qty and rate.
const salesOrderSchema = z.object({
  customerName: z.string().trim().min(2).max(200),
  // The appointed, Tally-linked customer (frozen list enforced). Optional only
  // so an edit can keep its booked customer by name; the controller refuses
  // an order with no appointed customer behind it.
  customerId: objectId.optional(),
  items: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(200),
        qty: z.number().positive(),
        rate: z.number().min(0),
        // GST rate (%) on the line; absent = the default in Settings (or the
        // frozen list's rate for an appointed customer, which always wins).
        gst: z.number().min(0).max(100).nullable().optional(),
      })
    )
    .min(1, 'Add at least one item'),
  // How GST applies to the order (see utils/gst.js). Absent = Settings'
  // basis, and a supply type read off the customer's GSTIN.
  gst: z
    .object({
      basis: z.enum(['exclusive', 'inclusive']).optional(),
      supplyType: z.enum(['intra', 'inter']).optional(),
    })
    .optional(),
  notes: z.string().max(2000).optional().or(z.literal('')),
});

// Open and Confirmed are the two the status control offers; closing and
// cancelling are deliberate endings the client raises separately, and only an
// admin moves an order out of them again (see controllers/salesOrder.controller.js).
const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD');
const shortText = (max) => z.string().trim().max(max).optional().or(z.literal(''));
// A number the form may leave blank. Blank, null and absent all mean "not
// given" (null), never 0 — z.coerce would turn null into 0, which reads as a
// zero-star rating or a consignment of no packages.
const blankableNumber = (schema) =>
  z.preprocess((v) => (v === '' || v === null || v === undefined ? null : Number(v)), schema.nullable());

// What the exec confirmed the order against. Credit is a mode too: an order
// released on approved credit has no receipt to quote, but it was still a
// deliberate decision someone should be able to read later.
const orderPaymentSchema = z.object({
  mode: z.enum(['upi', 'neft', 'rtgs', 'imps', 'cheque', 'cash', 'credit', 'other']),
  amount: blankableNumber(z.number().min(0)).optional(),
  reference: shortText(120), // UTR / cheque number
  receivedOn: isoDay.optional().or(z.literal('')),
  notes: shortText(500),
});
const salesOrderStatusSchema = z.object({
  status: z.enum(['open', 'confirmed', 'invoiced', 'dispatched', 'delivered', 'closed', 'cancelled']),
  note: shortText(500),
  payment: orderPaymentSchema.optional(),
});
const salesOrderDeliverySchema = z.object({
  deliveredOn: isoDay.optional().or(z.literal('')),
  receivedBy: shortText(120),
  remarks: shortText(1000),
});
const rating = z.number().int().min(1).max(5);
const salesOrderFeedbackSchema = z.object({
  rating: z.coerce.number().int().min(1, 'Give an overall rating').max(5),
  quality: blankableNumber(rating).optional(),
  delivery: blankableNumber(rating).optional(),
  packaging: blankableNumber(rating).optional(),
  wouldReorder: z.boolean().optional().nullable(),
  comments: shortText(2000),
});
const dispatchFormSchema = z.object({
  mode: z.enum(['courier', 'transport', 'own_vehicle', 'hand_delivery', 'customer_pickup', 'other']),
  carrier: shortText(120),
  docketNumber: shortText(80),
  vehicleNumber: shortText(40),
  driverName: shortText(80),
  driverPhone: shortText(20),
  packages: blankableNumber(z.number().int().min(0)).optional(),
  weightKg: blankableNumber(z.number().min(0)).optional(),
  ewayBill: shortText(40),
  dispatchedOn: isoDay.optional().or(z.literal('')),
  expectedDeliveryOn: isoDay.optional().or(z.literal('')),
  remarks: shortText(1000),
});
// Manual send of the order PDF to the customer. Everything is optional: the
// recipient falls back to the appointed customer's address and the subject and
// body to the standard covering note.
const salesOrderEmailSchema = z.object({
  to: z.string().email().optional().or(z.literal('')),
  // One or more CC addresses, comma-separated.
  cc: z
    .string()
    .max(500)
    .optional()
    .refine(
      (val) => !val || val.split(',').every((e) => z.string().email().safeParse(e.trim()).success),
      { message: 'Enter valid CC email address(es), separated by commas' }
    ),
  subject: z.string().max(300).optional().or(z.literal('')),
  message: z.string().max(8000).optional().or(z.literal('')),
});

module.exports = {
  customerTallyLinksSchema,
  tallyLinksSchema,
  objectId,
  BUSINESS_TYPES,
  passwordErrorFor,
  PASSWORD_RULE_MESSAGE,
  LOGIN_ID_TAKEN,
  loginSchema,
  changePasswordSchema,
  createUserSchema,
  updateUserSchema,
  rateItemSchema,
  leadSchema,
  updateLeadSchema,
  bulkReassignSchema,
  kitTypeSchema,
  ratesConfirmSchema,
  generateKitSchema,
  saveTermsSchema,
  noteSchema,
  leadStageSchema,
  sampleSchema,
  leadFeedbackSchema,
  instructionSchema,
  visitReportSchema,
  updateVisitReportSchema,
  actionPointSchema,
  followUpSchema,
  closeFollowUpSchema,
  manualDeliverySchema,
  emailKitSchema,
  emailSettingsSchema,
  settingsSchema,
  metaSheetSchema,
  dailyReportEmailSchema,
  dayEndPlanSchema,
  dayEndFollowUpSchema,
  citySchema,
  exportCountrySchema,
  exchangeRatesSchema,
  exportRateCardSchema,
  exportConfirmSchema,
  exportDraftSchema,
  cifRateRequestSchema,
  cifRateEntrySchema,
  pushSubscribeSchema,
  pushUnsubscribeSchema,
  stockAvailabilitySchema,
  salesOrderSchema,
  salesOrderStatusSchema,
  salesOrderEmailSchema,
  salesOrderDeliverySchema,
  salesOrderFeedbackSchema,
  dispatchFormSchema,
  appointedCustomerSchema,
  appointedCustomerCreateSchema,
};

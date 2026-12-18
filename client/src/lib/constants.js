export const ROLES = {
  ADMIN: 'admin',
  SALES_EXEC: 'sales_exec',
  PR_MANAGER: 'pr_manager',
  // Works only on the plant side (stores, QC, production, purchase…): no
  // sales role, just the plant desks ticked on the account.
  PLANT_STAFF: 'plant_staff',
};

export const ROLE_LABELS = {
  admin: 'Admin',
  sales_exec: 'Sales Executive',
  pr_manager: 'PR Manager',
  plant_staff: 'Plant Staff',
};

export const ROLE_OPTIONS = [
  { value: 'admin', label: 'Admin' },
  { value: 'sales_exec', label: 'Sales Executive' },
  { value: 'pr_manager', label: 'PR Manager' },
  { value: 'plant_staff', label: 'Plant Staff' },
];

// App sections a user can be assigned to (User.modules). Admins bypass
// assignments entirely; accounts without any keep the legacy Leads access.
export const MODULES = {
  LEADS: 'leads',
  SALES_ORDERS: 'sales_orders',
  INVOICING: 'invoicing',
  DISPATCH: 'dispatch',
  CIF_RATES: 'cif_rates',
};

// `strict` marks the one assignment an admin does not get automatically: the
// CIF rate desk. Admins can open its screen, but entering a rate needs the box
// ticked on the account itself (see canEnterCifRates).
export const MODULE_OPTIONS = [
  { value: 'leads', label: 'Leads CRM' },
  { value: 'sales_orders', label: 'Sales Order Generation' },
  { value: 'invoicing', label: 'Invoicing (Accounts)' },
  { value: 'dispatch', label: 'Dispatch' },
  { value: 'cif_rates', label: 'CIF Rate Desk (enters export freight rates)', strict: true },
];

// Plant (PMS) desks — the same kind of tick-box, shown as their own group on
// the Users form. `hint` says what the desk does, so an admin ticking boxes
// for a store keeper does not have to guess. (lib/plant.js has the helpers.)
export const PLANT_MODULE_OPTIONS = [
  { value: 'pms_stores', label: 'Stores', hint: 'GRN, issue against indent, stock count' },
  { value: 'pms_qc', label: 'QC', hint: 'Check received lots, accept or reject' },
  { value: 'pms_production', label: 'Production', hint: 'Material indent, daily production form, packing' },
  { value: 'pms_purchase', label: 'Purchase', hint: 'Vendor rates, purchase indents and orders' },
  { value: 'pms_planning', label: 'Planning', hint: 'Monthly plan, day targets' },
  { value: 'pms_accounts', label: 'Accounts', hint: 'Purchase papers queue, booking in Tally' },
  { value: 'pms_management', label: 'Management', hint: 'Approvals, variance, costing' },
];
export const PLANT_MODULES = PLANT_MODULE_OPTIONS.map((m) => m.value);

/** Does this user have access to a module? Admins always do. */
export const hasModule = (user, moduleName) => {
  if (!user) return false;
  if (user.role === ROLES.ADMIN) return true;
  const assigned = user.modules?.length ? user.modules : [MODULES.LEADS];
  return assigned.includes(moduleName);
};

export const hasAnyModule = (user, names) => names.some((m) => hasModule(user, m));

/**
 * Only the CIF rate user enters CIF rates — no admin bypass here (mirrors the
 * server's isRateUser): the module must be ticked on the account itself.
 */
export const canEnterCifRates = (user) => Boolean(user?.modules?.includes(MODULES.CIF_RATES));

// CIF freight rates are quoted per route and load option (mirrors the server's
// cifRate.service); Nhava Sheva is the port the FOB prices are costed to.
export const CIF_DEFAULT_FROM_PORT = 'Nhava Sheva';
export const CIF_LOAD_OPTIONS = [
  { value: 'ft20', label: '20 ft FCL' },
  { value: 'ft40', label: '40 ft FCL' },
  { value: 'ton5', label: '5 Ton Mixed Load' },
];
export const CIF_LOAD_LABELS = Object.fromEntries(CIF_LOAD_OPTIONS.map((o) => [o.value, o.label]));

/** The three desks that read the order pipeline. */
export const PIPELINE_MODULES = [MODULES.SALES_ORDERS, MODULES.INVOICING, MODULES.DISPATCH];

/** Sales-order pages need the module AND a role that may book orders. */
export const canUseSalesPages = (user) =>
  Boolean(user) &&
  (user.role === ROLES.ADMIN || user.role === ROLES.SALES_EXEC) &&
  hasModule(user, MODULES.SALES_ORDERS);

// ---------------------------------------------------------------------------
// Sales order pipeline (mirrors server/src/models/SalesOrder.js)
// ---------------------------------------------------------------------------

export const ORDER_STATUSES = ['open', 'confirmed', 'invoiced', 'dispatched', 'delivered', 'closed', 'cancelled'];

export const ORDER_STATUS_LABELS = {
  open: 'Open',
  confirmed: 'Confirmed',
  invoiced: 'Invoiced',
  dispatched: 'Dispatched',
  delivered: 'Delivered',
  closed: 'Completed',
  cancelled: 'Cancelled',
};

/** Badge classes per order status (outline badge with a coloured border). */
export const ORDER_STATUS_STYLES = {
  open: 'bg-amber-100 text-amber-800 border-amber-200',
  confirmed: 'bg-sky-100 text-sky-800 border-sky-200',
  invoiced: 'bg-violet-100 text-violet-800 border-violet-200',
  dispatched: 'bg-indigo-100 text-indigo-800 border-indigo-200',
  delivered: 'bg-teal-100 text-teal-800 border-teal-200',
  closed: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  cancelled: 'bg-red-100 text-red-700 border-red-200',
};

/**
 * The forward path an order travels, with who moves it on at each step. The
 * funnel and the timeline are both drawn from this list.
 */
export const PIPELINE_STAGES = [
  { key: 'open', label: 'Booked', owner: 'Sales', next: 'Sales to confirm against payment', hint: 'Order created by the sales executive' },
  { key: 'confirmed', label: 'Confirmed', owner: 'Accounts', next: 'Accounts to key the invoice in Tally', hint: 'Payment (or credit approval) in hand; order locked' },
  { key: 'invoiced', label: 'Invoiced', owner: 'Dispatch', next: 'Dispatch to send the goods', hint: 'Tax invoice found in Tally with the order number on it' },
  { key: 'dispatched', label: 'Dispatched', owner: 'Sales', next: 'Sales to confirm delivery with the customer', hint: 'Dispatch recorded how the goods went' },
  { key: 'delivered', label: 'Delivered', owner: 'Sales', next: 'Sales to collect customer feedback', hint: 'Customer has the goods' },
  { key: 'closed', label: 'Completed', owner: '', next: '', hint: 'Feedback received — order complete' },
];

/** When an order entered the stage it is in now. */
export const ORDER_STAGE_STAMP = {
  open: 'createdAt',
  confirmed: 'confirmedAt',
  invoiced: 'invoicedAt',
  dispatched: 'dispatchedAt',
  delivered: 'deliveredAt',
  closed: 'closedAt',
  cancelled: 'cancelledAt',
};
export const orderStageSince = (o) => (o ? o[ORDER_STAGE_STAMP[o.status]] || o.createdAt : null);

/** Whole days since an instant. */
export const daysSince = (d) => (d ? Math.max(0, Math.floor((Date.now() - new Date(d).getTime()) / 86400000)) : 0);

export const PAYMENT_MODE_OPTIONS = [
  { value: 'upi', label: 'UPI' },
  { value: 'neft', label: 'NEFT' },
  { value: 'rtgs', label: 'RTGS' },
  { value: 'imps', label: 'IMPS' },
  { value: 'cheque', label: 'Cheque' },
  { value: 'cash', label: 'Cash' },
  { value: 'credit', label: 'Credit (approved)' },
  { value: 'other', label: 'Other' },
];
export const PAYMENT_MODE_LABELS = Object.fromEntries(PAYMENT_MODE_OPTIONS.map((o) => [o.value, o.label]));

export const DISPATCH_MODE_OPTIONS = [
  { value: 'courier', label: 'Courier' },
  { value: 'transport', label: 'Transport (LR)' },
  { value: 'own_vehicle', label: 'Own vehicle' },
  { value: 'hand_delivery', label: 'Hand delivery' },
  { value: 'customer_pickup', label: 'Customer pickup' },
  { value: 'other', label: 'Other' },
];
export const DISPATCH_MODE_LABELS = Object.fromEntries(DISPATCH_MODE_OPTIONS.map((o) => [o.value, o.label]));

export const LEAD_STATUSES = ['new', 'kit_selected', 'rates_confirmed', 'generated', 'delivered'];

export const STATUS_LABELS = {
  new: 'New Lead',
  kit_selected: 'Kit Selected',
  rates_confirmed: 'Rates Confirmed',
  generated: 'Kit Generated',
  delivered: 'Delivered',
};

/** Tailwind classes per lead status, used by StatusBadge. */
export const STATUS_STYLES = {
  new: 'bg-stone-100 text-stone-600 ring-stone-300/60 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700',
  kit_selected: 'bg-amber-50 text-amber-800 ring-amber-300/70 dark:bg-amber-950 dark:text-amber-300 dark:ring-amber-800',
  rates_confirmed: 'bg-sky-50 text-sky-800 ring-sky-300/70 dark:bg-sky-950 dark:text-sky-300 dark:ring-sky-800',
  generated: 'bg-violet-50 text-violet-800 ring-violet-300/70 dark:bg-violet-950 dark:text-violet-300 dark:ring-violet-800',
  delivered: 'bg-emerald-50 text-emerald-800 ring-emerald-300/70 dark:bg-emerald-950 dark:text-emerald-300 dark:ring-emerald-800',
};

// ---------------------------------------------------------------------------
// Lead status funnel + score card (mirrors server/src/models/Lead.js and
// services/leadScore.service.js)
// ---------------------------------------------------------------------------

/** Where a lead stands commercially: New → Live → Client made, or Turned down. */
export const LEAD_STAGES = ['new', 'live', 'client', 'turned_down'];

export const STAGE_LABELS = {
  new: 'New',
  live: 'Live',
  client: 'Client made',
  turned_down: 'Turned down',
};

export const STAGE_HINTS = {
  new: 'Captured — nothing done with it yet',
  live: 'Being worked: kit, visits, calls, samples',
  client: 'Appointed as a customer / buying',
  turned_down: 'Said no or went cold (reason recorded)',
};

/** Badge classes per funnel stage (StageBadge). */
export const STAGE_STYLES = {
  new: 'bg-stone-100 text-stone-600 ring-stone-300/60 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700',
  live: 'bg-sky-50 text-sky-800 ring-sky-300/70 dark:bg-sky-950 dark:text-sky-300 dark:ring-sky-800',
  client: 'bg-emerald-50 text-emerald-800 ring-emerald-300/70 dark:bg-emerald-950 dark:text-emerald-300 dark:ring-emerald-800',
  turned_down: 'bg-red-50 text-red-700 ring-red-300/70 dark:bg-red-950 dark:text-red-300 dark:ring-red-800',
};


/**
 * The score card's milestones in display order, with the default points. The
 * server sends the live weights and each lead's earned points (scoreCard);
 * this list only drives labels/hints where no card is in hand (settings).
 */
export const SCORE_RULES = [
  { key: 'newLead', label: 'New lead', defaultPoints: 0, hint: 'The lead exists' },
  { key: 'kitGenerated', label: 'Kit generated', defaultPoints: 10, hint: 'A sales kit was generated (Step 4)' },
  { key: 'kitDelivered', label: 'Kit delivered', defaultPoints: 10, hint: 'The kit was emailed or handed over (Step 5)' },
  { key: 'sampleGiven', label: 'Samples given', defaultPoints: 10, hint: 'Logged under Samples & Feedback' },
  { key: 'visitDone', label: 'Visit done', defaultPoints: 20, hint: 'At least one field visit in the Visit Report' },
  { key: 'feedbackTaken', label: 'Feedback taken', defaultPoints: 5, hint: 'Client feedback logged (or order feedback)' },
  { key: 'callsDone', label: 'Calls done', defaultPoints: 10, hint: 'Enough calls logged in the Visit Report' },
  { key: 'clientMade', label: 'Client made', defaultPoints: 20, hint: 'Appointed as a customer, or marked Client made' },
  { key: 'sampleOrder', label: 'Sample order bought', defaultPoints: 10, hint: 'First sales order booked for the customer' },
  { key: 'repeatOrder', label: 'Repeat order', defaultPoints: 5, perEvent: true, hint: 'Every further sales order, per order' },
];

/** Score tone thresholds, as a share of the card's scale (max without repeats). */
export const scoreTone = (score, scale) => {
  const pct = scale ? score / scale : 0;
  if (score <= 0) return 'bg-muted text-muted-foreground ring-border';
  if (pct >= 0.6) return 'bg-emerald-50 text-emerald-800 ring-emerald-300/70 dark:bg-emerald-950 dark:text-emerald-300 dark:ring-emerald-800';
  if (pct >= 0.3) return 'bg-amber-50 text-amber-800 ring-amber-300/70 dark:bg-amber-950 dark:text-amber-300 dark:ring-amber-800';
  return 'bg-sky-50 text-sky-800 ring-sky-300/70 dark:bg-sky-950 dark:text-sky-300 dark:ring-sky-800';
};

/** The most a lead can score without repeat orders, at the default weights. */
export const DEFAULT_SCORE_SCALE = SCORE_RULES.filter((r) => !r.perEvent).reduce((s, r) => s + r.defaultPoints, 0);

export const BUSINESS_TYPES = [
  'Hotel',
  'Restaurant',
  'Cloud Kitchen',
  'Caterer',
  'Distributor',
  'Institution',
  'QSR',
  'Other',
];

/** Selectable next-action for a lead's follow-up. */
export const ACTION_POINTS = [
  'Need to revisit',
  'Send Sample',
  'Send distributor kit',
  'Send institutional kit',
  'Send export kit',
  'Send B2C kit',
];

/** Optional lead fields worth completing. Keys match both the create form and
 *  the lead document; used to notify what's still blank (LeadCreate toast,
 *  LeadDetail banner). The follow-up date lives at followUp.date on the
 *  document, so each page checks it separately. */
export const LEAD_OPTIONAL_FIELDS = [
  ['designation', 'Designation'],
  ['email', 'Email'],
  ['whatsappNumber', 'WhatsApp number'],
  ['state', 'State'],
  ['address', 'Full address'],
  ['gstin', 'GSTIN'],
  ['leadSource', 'Lead source'],
  ['actionPoint', 'Action point'],
];

export const KIT_TYPES = [
  { value: 'distributor', label: 'Distributor Kit' },
  { value: 'stockist', label: 'Stockist Kit' },
  { value: 'institutional', label: 'Institutional Kit' },
  { value: 'export', label: 'Export Kit' },
  { value: 'b2c', label: 'B2C Kit' },
];

export const KIT_TYPE_LABELS = {
  distributor: 'Distributor Kit',
  stockist: 'Stockist Kit',
  institutional: 'Institutional Kit',
  export: 'Export Kit',
  b2c: 'B2C Kit',
};

/** Document set per kit type (matches the developer brief). */
// Always CC'd on outgoing kit emails (enforced again on the server). Shown in
// the email form so the sender knows it's included and can add more addresses.
export const FIXED_KIT_CC = 'angadh.arora@cpgh.in';

export const KIT_DOCS = {
  distributor: [
    'Distributor Price Card',
    'HORECA Distributor Agreement',
    'Annexure B – Onboarding Checklist',
    "Micky's Brochure",
  ],
  stockist: [
    'Stockist Price Card',
    'HORECA Stockist Agreement',
    'Annexure B – Onboarding Checklist',
    "Micky's Brochure",
  ],
  institutional: [
    'Quotation with Terms & Conditions',
    "Micky's Brochure",
  ],
  export: [
    'Standard FOB Price List',
    "Micky's Brochure",
  ],
  b2c: [
    'B2C MRP Price Card',
    "Micky's Brochure",
  ],
};

// Terms for the export kit's FOB pricing (mirrors the server's
// Setting.export.fobRateCardTerms default — the workbook's standard
// quotation conditions). Export kits quote FOB only.
export const DEFAULT_FOB_TERMS = [
  'Prices are FOB Nhava Sheva, Incoterms® 2020 — ocean freight and insurance are quoted separately based on destination port and booking date.',
  'Rates are based on one standard mixed-load consignment with approximately 18 MT saleable payload per FCL.',
  'Minimum commercial order: one mixed-load FCL, subject to minimum SKU quantities.',
  'Rates are valid for 48 hours from the card date only.',
  'The final proforma invoice may be adjusted if actual container utilisation is materially below the standard payload.',
  'Exports are zero-rated under GST (supply under LUT); prices exclude destination-country duties, taxes and clearance charges.',
  'Subject to Nagpur jurisdiction.',
];

// Terms for an export kit quoted CIF (freight + insurance split equally across
// the products). Mirrors the server's kitContent CIF_RATE_CARD_TERMS. The export
// step swaps between these and DEFAULT_FOB_TERMS when the price basis changes,
// as long as the clauses haven't been edited.
export const DEFAULT_CIF_TERMS = [
  'Prices are CIF the destination port named on this card, Incoterms® 2020 — ocean freight and marine insurance are included, split equally across the products quoted.',
  "CIF rates hold for the quantities listed; a change in quantities or products changes each product's share of the freight and insurance.",
  'Freight and insurance are as quoted for the booking date; any change in freight, surcharges or insurance before shipment is passed on at actuals.',
  'Rates are based on one standard mixed-load consignment with approximately 18 MT saleable payload per FCL.',
  'Minimum commercial order: one mixed-load FCL, subject to minimum SKU quantities.',
  'Rates are valid for 48 hours from the card date, or until the "CIF Rates Valid Until" time printed on this card, whichever is earlier.',
  'Exports are zero-rated under GST (supply under LUT); prices exclude destination-country duties, taxes, port handling and clearance charges.',
  'Subject to Nagpur jurisdiction.',
];

/**
 * Default Terms & Conditions pre-filled in the Step 3 review (one clause per
 * line). Mirrors the server's kitContent.js; the edited text is printed on the
 * distributor price card / institutional quotation.
 */
export const DEFAULT_KIT_TERMS = {
  distributor: [
    'The above DLP prices are exclusive of GST @ 5%.',
    'Prices can be changed without any prior notice.',
    'Orders will be billed at prevailing prices at the time of dispatch.',
    'Orders must meet the MOQ.',
    'Returns are not accepted unless there are verified quality issues.',
    'Rates are inclusive of logistics cost to the desired customer address / warehouse.',
    'All disputes will be subjected to Nagpur jurisdiction.',
  ],
  stockist: [
    'The above prices are exclusive of GST @ 5%.',
    'Prices can be changed without any prior notice.',
    'Orders will be billed at prevailing prices at the time of dispatch.',
    'Orders must meet the MOQ.',
    'Returns are not accepted unless there are verified quality issues.',
    'Rates are inclusive of logistics cost to the desired customer address / warehouse.',
    'All disputes will be subjected to Nagpur jurisdiction.',
  ],
  institutional: [
    'Prices are exclusive of GST @ 5%.',
    'Prices are valid for the period mentioned above only.',
    'Orders billed at prevailing prices at time of dispatch.',
    'Orders must meet the MOQ.',
    'Returns not accepted unless there are verified quality issues.',
    'Rates are inclusive of logistics to customer address / warehouse.',
    'All disputes subject to Nagpur jurisdiction.',
    'This quotation does not constitute a binding order confirmation.',
  ],
  // Export kits are FOB-only: the standard FOB quotation conditions.
  export: DEFAULT_FOB_TERMS,
  // B2C prices are printed MRPs — inclusive of all taxes, nothing added on top.
  b2c: [
    'All prices are Maximum Retail Prices (MRP) in Rs., inclusive of all taxes.',
    'Prices can be changed without any prior notice.',
    'Orders will be billed at prevailing prices at the time of dispatch.',
    'Returns are not accepted unless there are verified quality issues.',
    'All disputes will be subjected to Nagpur jurisdiction.',
  ],
};

export const DEFAULT_DISTRIBUTOR_AGREEMENT_TERMS = [
  ["Company Name", "MICKY'S BY CP FOODS"],
  ['Distributor Name', '{distributor}'],
  ['Nature of Appointment', 'Authorized HORECA Distributor on a Principal-to-Principal basis'],
  ['Territory', 'Exclusive Territory to be mutually finalized'],
  ['Territory Restriction', 'Distributor shall not sell outside the allotted territory without written approval'],
  ['Product Category', 'RTC & RTE Products and any products introduced by the Company from time to time'],
  ['Pricing Structure', 'Products to be supplied at Distributor Transfer Price (DTP) as per prevailing price list'],
  ['MOQ (Minimum Order Quantity)', '5 Ton per dispatch'],
  ['Distributor Margin', 'Embedded in DTP pricing structure'],
  ['Additional Commission', 'No additional commission payable'],
  ['Payment Terms', 'Initial supplies on Advance Payment basis'],
  ['Credit Facility', 'Credit period may be extended post approval by management'],
  ['Payment Default Clause', 'Company reserves right to suspend dispatch in case of delayed payments'],
  ['Inventory Requirement', 'Distributor to maintain 21-30 days rolling inventory'],
  ['Mandatory SKU Requirement', 'Core SKUs to be maintained at all times'],
  ['Logistics Responsibility', 'Distributor responsible for local storage, transportation & secondary invoicing'],
  ['Risk Transfer', 'Risk & title transfer upon dispatch from Company warehouse'],
  ['Required Documents', 'GST, FSSAI, Trade License, PAN, Bank Details, Financial Statements, Horeca Client List'],
  ['Infrastructure Requirement', 'Warehouse & logistics capability verification mandatory'],
  ['Security Deposit', 'Not Applicable'],
  ['Initial Stocking Requirement', 'Mandatory opening stock equivalent to 21-30 days projected sales'],
  ['Sales Team Training', 'Mandatory product induction & sales training'],
  ['Launch Plan Submission', 'Within 30 days from appointment'],
  ['Reporting Requirement', 'Monthly Stock Report & Secondary Sales Report'],
  ['Market Feedback Submission', 'Quarterly market feedback & credit ageing report'],
  ['Sales Target', 'Quarterly targets to be mutually agreed'],
  ['Performance Review Clause', 'Failure to achieve 70% target for 2 consecutive quarters may lead to termination'],
  ['Agreement Tenure', '1 Year from execution date'],
  ['Termination Notice', '30 Days written notice by either party'],
  ['Immediate Termination Conditions', 'Payment default, insolvency, brand misconduct'],
  ['Confidentiality', 'Distributor to maintain confidentiality of pricing, recipes & commercial strategy'],
  ['Governing Law', 'Laws of India'],
  ['Jurisdiction', 'Nagpur Courts only'],
];

/** Brand chart palette: maroon, saffron gold, warm neutrals + semantic greens/reds. */
export const CHART_COLORS = ['#8c2424', '#f0a417', '#3f2a24', '#c97b4a', '#e7c668', '#0f9d6e', '#d64545', '#2d7fb8'];

/** Shared recharts tooltip styling that follows the design system. */
export const CHART_TOOLTIP_STYLE = {
  borderRadius: 12,
  border: '1px solid hsl(var(--border))',
  background: 'hsl(var(--card))',
  color: 'hsl(var(--card-foreground))',
  fontSize: 13,
  boxShadow: '0 8px 24px -8px rgb(16 24 40 / 0.16)',
};

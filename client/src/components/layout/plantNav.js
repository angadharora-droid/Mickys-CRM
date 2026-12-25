import {
  LayoutDashboard, Package, Store, CookingPot, Settings, ClipboardList, ShoppingCart, FlaskConical, FileCheck2,
  Flame, PackageCheck, PackageOpen, Send, CalendarRange, IndianRupee, Warehouse, UserPlus, PackagePlus,
  FileSpreadsheet, Scale, Boxes, Lock,
} from 'lucide-react';
import { hasModule } from '@/lib/constants';
import { hasDesk } from '@/lib/plant';

/**
 * Navigation of the Plant (PMS) section: one head per department, so a person
 * opens their own department and finds their work there — Stores, Purchase,
 * Production, Dispatch, Admin, Management. One list feeds the sidebar and the
 * small-screen bar.
 *
 * `desks` limits an entry to the plant desks that use it (admins see all);
 * an entry without it is open to every plant desk. `tab` puts the entry on
 * the small-screen bar for those desks, lowest number first.
 *
 * The day-to-day papers of a store (receiving, indent, wastage, stock count)
 * are opened from inside the store's own page, not from this menu, and the
 * other sections of the app from the switcher at the top — the menu stays short.
 * `hideFor` keeps an entry out of the menu of desks that reach the same page
 * from another head.
 */
export const PLANT_NAV = [
  {
    label: 'Plant',
    items: [
      { to: '/plant', label: 'Home', icon: LayoutDashboard, end: true },
      { to: '/plant/stock', label: 'Stock & Ledger', icon: Boxes },
      // Management closes the plant for the day; the other desks open the same
      // sheet from the home page.
      { to: '/plant/day-close', label: 'Close the Day', icon: Lock, desks: ['management'] },
    ],
  },
  {
    label: 'Stores',
    items: [
      { to: '/plant/store/rm', label: 'RM Store', icon: Warehouse, desks: ['stores', 'management'], tab: 10, tabLabel: 'RM', tabDesks: ['stores'] },
      { to: '/plant/store/sfg', label: 'SFG Store', icon: PackageOpen, desks: ['stores', 'management'], tab: 11, tabLabel: 'SFG', tabDesks: ['stores'] },
      { to: '/plant/store/fg', label: 'FG Store', icon: PackageCheck, desks: ['stores', 'management'] },
      { to: '/plant/qc', label: 'QC Check', icon: FlaskConical, desks: ['qc', 'management'], tab: 12, tabLabel: 'QC', tabDesks: ['qc'] },
    ],
  },
  {
    label: 'Purchase',
    items: [
      { to: '/plant/indents', label: 'Purchase Indents', icon: ClipboardList, desks: ['purchase', 'management'], tab: 20, tabLabel: 'Indents', tabDesks: ['purchase'] },
      { to: '/plant/purchase-orders', label: 'Purchase Orders (PO)', icon: ShoppingCart, desks: ['purchase', 'accounts', 'management'], tab: 16, tabLabel: 'PO', tabDesks: ['purchase'] },
      // Management reaches these two under Admin, so it is not shown them twice.
      { to: '/plant/vendors', label: 'Vendors & Rates', icon: Store, desks: ['purchase', 'management'], hideFor: ['management'] },
      { to: '/plant/items', label: 'Items', icon: Package, desks: ['purchase', 'management'], hideFor: ['management'] },
      { to: '/plant/papers', label: 'Purchase Papers', icon: FileCheck2, desks: ['accounts', 'purchase', 'management'], tab: 14, tabLabel: 'Papers', tabDesks: ['accounts'] },
    ],
  },
  {
    label: 'Production',
    items: [
      // All batches open from the Production page.
      { to: '/plant/production', label: 'Production', icon: Flame, desks: ['production', 'planning', 'management'], tab: 17, tabLabel: 'Production', tabDesks: ['production', 'planning'] },
      // Production's own store: the material the RM store gave for its batches.
      { to: '/plant/floor', label: 'Day Store', icon: Warehouse, desks: ['production', 'planning', 'management'] },
      { to: '/plant/plan', label: 'Monthly Plan', icon: CalendarRange, desks: ['planning', 'production', 'management'], tab: 15, tabLabel: 'Plan', tabDesks: ['planning'] },
      { to: '/plant/packing', label: 'Packing into Boxes', icon: PackagePlus, desks: ['production', 'planning', 'management'] },
      { to: '/plant/day-report', label: 'Daily Production Report', icon: FileSpreadsheet, desks: ['production', 'planning', 'management', 'accounts'] },
    ],
  },
  {
    label: 'Dispatch',
    items: [
      { to: '/plant/dispatch', label: 'Dispatch', icon: Send, desks: ['stores', 'accounts', 'management'] },
    ],
  },
  {
    label: 'Admin',
    items: [
      { to: '/plant/recipes', label: 'Recipe Master', icon: CookingPot, desks: ['planning', 'management'] },
      { to: '/plant/admin/vendors', label: 'Vendor Registration', icon: UserPlus, desks: ['management'] },
      { to: '/plant/admin/items', label: 'Item Registration', icon: Package, desks: ['management'] },
      { to: '/plant/admin/qc', label: 'QC Parameters', icon: FlaskConical, desks: ['qc', 'management'] },
      // Opening stock opens from Plant Settings.
      { to: '/plant/settings', label: 'Plant Settings', icon: Settings, desks: ['management'] },
    ],
  },
  {
    label: 'Management',
    items: [
      { to: '/plant/cop', label: 'Cost of Production', icon: IndianRupee, desks: ['accounts', 'management'], tab: 19, tabLabel: 'COP', tabDesks: ['accounts', 'management'] },
      // The other costing reports open from COGS.
      { to: '/plant/cogs', label: 'Cost of Goods Sold', icon: Scale, desks: ['accounts', 'management'] },
    ],
  },
];

// `view` narrows the menu to one desk (the switcher in the sidebar header);
// it is always a desk the user sits at, so it never shows more than before.
export const plantItemVisible = (user, item, view = '') =>
  (!item.desks || (view ? item.desks.includes(view) : hasDesk(user, ...item.desks))) &&
  (!item.hideFor || (view ? !item.hideFor.includes(view) : !hasDesk(user, ...item.hideFor))) &&
  (!item.module || hasModule(user, item.module)) &&
  (!item.modules || item.modules.some((m) => hasModule(user, m)));

/** The sidebar sections this user sees. */
export const plantSections = (user, view = '') =>
  PLANT_NAV.map((s) => ({ ...s, items: s.items.filter((i) => plantItemVisible(user, i, view)) })).filter((s) => s.items.length > 0);

/**
 * The shortcuts on the small-screen bar (between Home and Menu): the screens
 * this user's desks work in most.
 */
export const plantTabs = (user, view = '') =>
  PLANT_NAV.flatMap((s) => s.items)
    .filter((i) => i.tab && plantItemVisible(user, i, view) && (!i.tabDesks || (view ? i.tabDesks.includes(view) : hasDesk(user, ...i.tabDesks))))
    .sort((a, b) => a.tab - b.tab)
    .slice(0, 3);

/** Names of the pages that are not in the menu, for the top bar. */
const OTHER_PAGES = [
  ['/plant/receiving', 'Receive Delivery (GRN)'],
  ['/plant/grn', 'Goods Receipt (GRN)'],
  ['/plant/wastage', 'Wastage & Samples'],
  ['/plant/counts', 'Stock Count'],
  ['/plant/receiving/new', 'Receive delivery'],
  ['/plant/dispatch/new', 'New dispatch'],
  ['/plant/purchase-orders/new', 'New purchase order'],
  ['/plant/indents/new', 'New purchase indent'],
  ['/plant/packing/new', 'Pack boxes'],
  ['/plant/recipes/new', 'New recipe'],
  ['/plant/opening/new', 'New opening stock sheet'],
  ['/plant/floor', 'Day Store'],
  ['/plant/material-requests', 'Material for Production'],
  ['/plant/material-indents', 'Day Store'],
  ['/plant/returns', 'Day Store'],
  ['/plant/slips', 'Day Store'],
  ['/plant/batches', 'Batches'],
  ['/plant/outs', 'Stock out'],
  ['/plant/costing', 'Costing Reports'],
  ['/plant/opening', 'Opening Stock'],
  ['/plant/indents/plan', 'Indent from plan'],
  ['/plant/day-close', 'Close the Day'],
];

/** The small page name the top bar shows: the menu entry the page belongs to. */
export function plantPageName(pathname) {
  const entries = [...PLANT_NAV.flatMap((s) => s.items.map((i) => [i.to, i.label])), ...OTHER_PAGES]
    .filter(([to]) => to !== '/plant' && (pathname === to || pathname.startsWith(`${to}/`)))
    .sort((a, b) => b[0].length - a[0].length);
  return entries[0]?.[1] || 'Plant';
}

/**
 * Where "Back" goes from a working page that is not in this user's menu —
 * the page it is opened from (the RM store opens Receiving, Wastage, Stock
 * count…). The page that sends the user there can say it exactly with the
 * router state `back: { to, label }`; this list is the fallback. Longest
 * match wins.
 */
const PARENTS = [
  ['/plant/receiving', '/plant/store/rm', 'RM Store'],
  ['/plant/wastage', '/plant/store/rm', 'RM Store'],
  ['/plant/counts', '/plant/store/rm', 'RM Store'],
  ['/plant/material-requests', '/plant/store/rm', 'RM Store'],
  ['/plant/indents', '/plant/store/rm', 'RM Store'],
  ['/plant/indents/plan', '/plant/indents', 'Purchase Indents'],
  ['/plant/packing', '/plant/store/sfg', 'SFG Store'],
  ['/plant/dispatch', '/plant/store/fg', 'FG Store'],
  ['/plant/batches', '/plant/production', 'Production'],
  ['/plant/floor', '/plant/production', 'Production'],
  ['/plant/costing', '/plant/cogs', 'Cost of Goods Sold'],
  ['/plant/opening', '/plant/settings', 'Plant Settings'],

];

/** The back link of a working page: null when the page is in this user's menu and nobody sent them here. */
export function plantBack(pathname, user, view = '', state = null) {
  const sent = state?.back;
  if (sent?.to && sent.to.split('?')[0] !== pathname) return sent;
  const inMenu = PLANT_NAV.some((s) => s.items.some((i) => i.to === pathname && plantItemVisible(user, i, view)));
  if (inMenu || pathname === '/plant') return null;
  const hit = PARENTS.filter(([p]) => pathname === p || pathname.startsWith(`${p}/`)).sort((a, b) => b[0].length - a[0].length)[0];
  if (hit && hit[1] === '/plant/settings' && !hasDesk(user, 'management')) return { to: '/plant', label: 'Home' };
  if (hit && hit[1] === '/plant/production' && !hasDesk(user, 'production', 'planning', 'management')) return { to: '/plant', label: 'Home' };
  return hit ? { to: hit[1], label: hit[2] } : { to: '/plant', label: 'Home' };
}

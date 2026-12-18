import { useAuth } from '@/context/AuthContext';
import { isPlantPhone } from '@/lib/plantDevice';
import { ROLES, ROLE_LABELS, MODULES, PIPELINE_MODULES, PLANT_MODULES, hasModule, canUseSalesPages } from '@/lib/constants';
import {
  LayoutDashboard, Boxes, ReceiptText, UserCheck, BarChart3, ArrowLeftRight, Settings, Workflow, Banknote, Truck,
  FileSpreadsheet, ClipboardList, Factory,
} from 'lucide-react';
import Rail, { RailBrand, pageNameOf } from './Rail';

/**
 * Sidebar for the Sales Order module — deliberately separate from the main
 * CRM sidebar: this section has its own navigation universe, with a single
 * escape hatch back to the leads CRM.
 *
 * Three desks share the shell. `sales: true` items need the sales module and
 * a booking role; the fulfilment items are gated by their own module, and the
 * pipeline by any of the three.
 */
const NAV_SECTIONS = [
  {
    label: 'Sales Orders',
    items: [
      { to: '/sales', label: 'Overview', icon: LayoutDashboard, end: true, sales: true },
      { to: '/sales/stock', label: 'Stock from Tally', icon: Boxes, sales: true },
      { to: '/sales/orders', label: 'Sales Orders', icon: ReceiptText, sales: true },
      { to: '/sales/customers', label: 'Customers', icon: UserCheck, sales: true },
      { to: '/sales/reports', label: 'Reports', icon: BarChart3, sales: true },
    ],
  },
  {
    label: 'Fulfilment',
    items: [
      { to: '/sales/pipeline', label: 'Order Pipeline', icon: Workflow, modules: PIPELINE_MODULES },
      { to: '/sales/invoicing', label: 'Invoicing', icon: Banknote, module: MODULES.INVOICING },
      { to: '/sales/register', label: 'Sales Register', icon: FileSpreadsheet, modules: [MODULES.SALES_ORDERS, MODULES.INVOICING] },
      { to: '/sales/dispatch', label: 'Dispatch', icon: Truck, module: MODULES.DISPATCH },
    ],
  },
  {
    label: 'Administration',
    items: [
      { to: '/sales/day-end', label: 'Day End Report', icon: ClipboardList, roles: [ROLES.ADMIN] },
      { to: '/sales/settings', label: 'Settings', icon: Settings, roles: [ROLES.ADMIN] },
    ],
  },
  {
    label: 'Switch',
    items: [
      // The escape hatch back to the leads CRM only shows for users who can
      // actually enter it (module assignment).
      { to: '/', label: 'Back to Leads CRM', icon: ArrowLeftRight, end: true, module: MODULES.LEADS },
      { to: '/plant', label: 'Plant (PMS)', icon: Factory, modules: PLANT_MODULES },
    ],
  },
];

const visibleTo = (user, item) =>
  (item.to !== '/plant' || !isPlantPhone()) &&
  (!item.roles || item.roles.includes(user?.role)) &&
  (!item.sales || canUseSalesPages(user)) &&
  (!item.module || hasModule(user, item.module)) &&
  (!item.modules || item.modules.some((m) => hasModule(user, m)));

/** Pages that are not in the menu, for the top bar. */
const OTHER_PAGES = [
  ['/sales/customers/new', 'New Customer'],
];

/** The page name the top bar shows on a Sales Orders page. */
export const salesPageName = (pathname) => pageNameOf(NAV_SECTIONS, pathname, OTHER_PAGES, 'Sales Orders');

export default function SalesSidebar({ open, onClose }) {
  const { user } = useAuth();

  const sections = NAV_SECTIONS.map((s) => ({
    ...s,
    items: s.items.filter((i) => visibleTo(user, i)),
  })).filter((s) => s.items.length > 0);

  return (
    <Rail
      open={open}
      onClose={onClose}
      label="Sales Orders"
      top={<RailBrand subtitle="Sales Orders" />}
      sections={sections}
      footer={
        <>
          <p className="truncate text-xs font-medium text-sidebar-foreground">{user?.name}</p>
          <p className="mt-1 truncate text-xs text-sidebar-muted">{ROLE_LABELS[user?.role]}</p>
        </>
      }
    />
  );
}

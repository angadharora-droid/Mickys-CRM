import { useAuth } from '@/context/AuthContext';
import { isPlantPhone } from '@/lib/plantDevice';
import { ROLES, ROLE_LABELS, MODULES, PLANT_MODULES, hasModule } from '@/lib/constants';
import {
  Factory,
  LayoutDashboard,
  Contact,
  Tags,
  Ship,
  Anchor,
  Users,
  ScrollText,
  ClipboardList,
  CalendarClock,
  FileSpreadsheet,
  ReceiptText,
  SquareKanban,
  Settings as SettingsIcon,
} from 'lucide-react';
import Rail, { RailBrand, pageNameOf } from './Rail';

const NAV_SECTIONS = [
  {
    label: 'Overview',
    items: [
      { to: '/', label: 'Dashboard', icon: LayoutDashboard, roles: ['*'], module: MODULES.LEADS },
      { to: '/leads', label: 'Leads & Kits', icon: Contact, roles: ['*'], module: MODULES.LEADS },
      { to: '/pipeline', label: 'Lead Pipeline', icon: SquareKanban, roles: ['*'], module: MODULES.LEADS },
      { to: '/follow-ups', label: 'Follow-ups', icon: CalendarClock, roles: ['*'], module: MODULES.LEADS },
      { to: '/reports', label: 'Reports', icon: FileSpreadsheet, roles: ['*'], module: MODULES.LEADS },
      { to: '/my-records', label: 'My Records', icon: ClipboardList, roles: [ROLES.SALES_EXEC, ROLES.PR_MANAGER], module: MODULES.LEADS },
    ],
  },
  {
    label: 'Catalogue',
    items: [
      { to: '/rate-master', label: 'Rate Master', icon: Tags, roles: [ROLES.ADMIN] },
      { to: '/export', label: 'Export Settings', icon: Ship, roles: [ROLES.ADMIN] },
      // The CIF rate desk: route requests from sales and the 48-hour rates.
      { to: '/cif-rates', label: 'CIF Rates', icon: Anchor, roles: ['*'], module: MODULES.CIF_RATES },
    ],
  },
  {
    label: 'Modules',
    items: [
      // Opens the separate Sales Order dashboard (its own sidebar & pages),
      // shared by the sales, accounts (invoicing) and dispatch desks.
      { to: '/sales', label: 'Sales Orders', icon: ReceiptText, roles: ['*'], modules: [MODULES.SALES_ORDERS, MODULES.INVOICING, MODULES.DISPATCH] },
      // The plant side (purchase, stores, production, costing) — its own
      // shell too, opened by any plant desk.
      { to: '/plant', label: 'Plant (PMS)', icon: Factory, roles: ['*'], modules: PLANT_MODULES },
    ],
  },
  {
    label: 'Administration',
    items: [
      { to: '/lead-tracker', label: 'Lead Tracker', icon: ClipboardList, roles: [ROLES.ADMIN] },
      { to: '/users', label: 'Users', icon: Users, roles: [ROLES.ADMIN] },
      { to: '/activity-logs', label: 'Activity Logs', icon: ScrollText, roles: [ROLES.ADMIN] },
      { to: '/settings', label: 'Settings', icon: SettingsIcon, roles: [ROLES.ADMIN] },
    ],
  },
];

/** Pages that are not in the menu, for the top bar. */
const OTHER_PAGES = [
  ['/change-password', 'Change Password'],
  ['/email-settings', 'Email Settings'],
];

/** The page name the top bar shows on a Leads CRM page. */
export const leadsPageName = (pathname) => pageNameOf(NAV_SECTIONS, pathname, OTHER_PAGES, 'Dashboard');

/**
 * Sidebar of the Leads CRM, on the same light rail as the other sections
 * (components/layout/Rail): the brand on a white plate, short groups, the
 * current page as a white card.
 */
export default function Sidebar({ open, onClose }) {
  const { user } = useAuth();

  const sections = NAV_SECTIONS.map((s) => ({
    ...s,
    items: s.items
      .filter(
        (i) =>
          (i.to !== '/plant' || !isPlantPhone()) &&
          (i.roles.includes('*') || i.roles.includes(user?.role)) &&
          (!i.module || hasModule(user, i.module)) &&
          (!i.modules || i.modules.some((m) => hasModule(user, m)))
      )
      .map((i) => ({ ...i, end: i.to === '/' })),
  })).filter((s) => s.items.length > 0);

  return (
    <Rail
      open={open}
      onClose={onClose}
      label="Leads CRM"
      top={<RailBrand subtitle="Sales CRM" />}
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

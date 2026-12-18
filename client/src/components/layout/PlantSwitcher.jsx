import { RailBrand } from './Rail';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { MODULES, PIPELINE_MODULES, ROLES, hasModule } from '@/lib/constants';
import { DESK_LABELS } from '@/lib/plant';
import { setPlantView, usePlantView, viewableDesks } from '@/lib/plantView';
import { Check, ChevronsUpDown, Factory, ReceiptText, Users } from 'lucide-react';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

const groupLabel = 'px-2 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground';

/**
 * The brand block at the top of the Plant sidebar, as a small switcher:
 * which section of the app to work in (Leads CRM / Sales Orders / Plant) and —
 * for an admin or someone at several desks — which desk's menu to show.
 * An account with one desk and no other section just sees the name.
 */
export default function PlantSwitcher({ onNavigate }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const view = usePlantView(user);
  const desks = viewableDesks(user);

  const sections = [
    { to: '/', label: 'Leads CRM', hint: 'Leads, kits, follow-ups', icon: Users, show: hasModule(user, MODULES.LEADS) },
    {
      to: '/sales', label: 'Sales Orders', hint: 'Orders, invoicing, dispatch', icon: ReceiptText,
      show: PIPELINE_MODULES.some((m) => hasModule(user, m)),
    },
    { to: '/plant', label: 'Plant', hint: 'Purchase, stores, production', icon: Factory, show: true, current: true },
  ].filter((s) => s.show);

  const canPickDesk = desks.length > 1;
  const where = view ? `Plant · ${DESK_LABELS[view]}` : 'Plant';

  if (sections.length < 2 && !canPickDesk) return <RailBrand subtitle={where} />;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`${where}. Change section${canPickDesk ? ' or desk' : ''}`}
          className="group -mx-1 flex min-h-[44px] w-full min-w-0 items-center gap-3 rounded-lg px-1 py-1 text-left transition-colors hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-primary/5"
        >
          <RailBrand subtitle={where} />
          <ChevronsUpDown className="ml-auto h-4 w-4 shrink-0 text-sidebar-muted" aria-hidden />
        </button>
      </DropdownMenuTrigger>

      <DropdownMenuContent
        align="start"
        className="w-64 max-h-[var(--radix-dropdown-menu-content-available-height)] overflow-y-auto"
      >
        <DropdownMenuLabel className={groupLabel}>Section</DropdownMenuLabel>
        {sections.map(({ to, label, hint, icon: Icon, current }) => (
          <DropdownMenuItem
            key={to}
            className="min-h-[44px] gap-3"
            onSelect={() => {
              navigate(to);
              onNavigate?.();
            }}
          >
            <Icon className={current ? 'text-primary' : 'text-muted-foreground'} />
            <span className="min-w-0 flex-1">
              <span className="block font-medium leading-tight">{label}</span>
              <span className="block text-xs text-muted-foreground">{hint}</span>
            </span>
            {current && <Check className="text-primary" aria-label="You are here" />}
          </DropdownMenuItem>
        ))}

        {canPickDesk && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className={groupLabel}>Show the menu of</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={view || 'all'} onValueChange={(v) => setPlantView(v === 'all' ? '' : v)}>
              <DropdownMenuRadioItem value="all" className="min-h-[36px]">
                {user?.role === ROLES.ADMIN ? 'Whole plant' : 'All my desks'}
              </DropdownMenuRadioItem>
              {desks.map((d) => (
                <DropdownMenuRadioItem key={d} value={d} className="min-h-[36px]">
                  {DESK_LABELS[d]}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            <p className="px-2 pb-1 pt-1.5 text-[11px] leading-snug text-muted-foreground">
              Changes the menu only. What you can open stays the same.
            </p>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

import { NavLink } from 'react-router-dom';
import { cn } from '@/lib/utils';
import { useAuth } from '@/context/AuthContext';
import { LayoutDashboard, Menu } from 'lucide-react';
import { usePlantView } from '@/lib/plantView';
import { plantTabs } from './plantNav';

// Tablet shortcuts reflect the current desk. The full menu stays one tap away.
const tabClass = ({ isActive }) =>
  cn(
    'flex flex-col items-center justify-center gap-1 text-xs font-medium transition-colors',
    isActive ? 'bg-primary/[0.07] font-semibold text-primary shadow-[inset_0_3px_hsl(var(--primary))]' : 'text-muted-foreground hover:text-foreground'
  );

const COLS = { 2: 'grid-cols-2', 3: 'grid-cols-3', 4: 'grid-cols-4', 5: 'grid-cols-5' };

export default function PlantMobileNav({ open, onMenuClick }) {
  const { user } = useAuth();
  const view = usePlantView(user);
  const tabs = [
    { to: '/plant', end: true, tabLabel: 'Home', icon: LayoutDashboard },
    ...plantTabs(user, view),
  ];

  return (
    <nav
      inert={open ? '' : undefined}
      aria-label="Plant shortcuts"
      className="lg:hidden fixed inset-x-0 bottom-0 z-40 border-t border-border bg-card/95 backdrop-blur-md shadow-nav pb-safe print:hidden"
    >
      <div className={cn('grid h-16', COLS[tabs.length + 1])}>
        {tabs.map(({ to, end, tabLabel, icon: Icon }) => (
          <NavLink key={to} to={to} end={end} className={tabClass}>
            {({ isActive }) => (
              <>
                <span className="flex h-7 items-center">
                  <Icon className={cn('h-[22px] w-[22px]', isActive && 'stroke-[2.4]')} />
                </span>
                {tabLabel}
              </>
            )}
          </NavLink>
        ))}
        <button
          type="button"
          onClick={onMenuClick}
          className="flex flex-col items-center justify-center gap-1 text-[11px] font-medium text-muted-foreground hover:text-foreground transition-colors"
          aria-label="All plant pages"
        >
          <span className="flex h-7 items-center">
            <Menu className="h-[22px] w-[22px]" />
          </span>
          Menu
        </button>
      </div>
    </nav>
  );
}

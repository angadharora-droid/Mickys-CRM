import { useState, useEffect, useRef } from 'react';
import { ChevronDown } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { ROLES, ROLE_LABELS } from '@/lib/constants';
import { DESK_LABELS, PMS_DESKS, hasDesk } from '@/lib/plant';
import { usePlantView } from '@/lib/plantView';
import { plantBack, plantSections } from './plantNav';
import PlantSwitcher from './PlantSwitcher';
import Rail from './Rail';

export default function PlantSidebar({ open, collapsed, onClose }) {
  const { user } = useAuth();
  const view = usePlantView(user);
  const { pathname, state } = useLocation();
  const [folded, setFolded] = useState({});
  const sections = plantSections(user, view);
  const current = sections.flatMap((s) => s.items)
    .find((i) => pathname === i.to || (!i.end && pathname.startsWith(i.to + '/')))?.to
    || plantBack(pathname, user, view, state)?.to?.split('?')[0];
  const selected = sections.find((s) => s.items.some((i) => i.to === current))?.label;
  useEffect(() => {
    if (selected) setFolded((old) => old[selected] ? { ...old, [selected]: false } : old);
  }, [selected, pathname]);
  const rail = useRef(null);
  useEffect(() => {
    rail.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
  }, [current, open, collapsed, selected]);
  const desks = user.role === ROLES.ADMIN ? 'Administrator' :
    PMS_DESKS.filter((d) => hasDesk(user, d)).map((d) => DESK_LABELS[d]).join(' · ') || ROLE_LABELS[user.role];

  const groups = sections.map(({ label, items }) => ({
    label,
    heading: (
      <button type="button" aria-expanded={!folded[label]}
        className="flex min-h-8 w-full items-center justify-between rounded-lg px-3 text-[11px] font-semibold uppercase tracking-wider text-sidebar-muted hover:bg-primary/5"
        onClick={() => setFolded((old) => ({ ...old, [label]: !old[label] }))}>
        {label}
        <ChevronDown className={`h-3.5 w-3.5 motion-safe:transition-transform ${folded[label] ? '-rotate-90' : ''}`} />
      </button>
    ),
    items: folded[label] ? [] : items,
  }));
  return (
    <Rail open={open} collapsed={collapsed} onClose={onClose} label="Plant" navRef={rail}
      top={<PlantSwitcher onNavigate={onClose} />} sections={groups} owner={current}
      footer={
        <>
          <p className="truncate text-xs font-medium text-sidebar-foreground">{user.name}</p>
          <p className="mt-1 text-xs text-sidebar-muted">{desks}</p>
        </>
      }
    />
  );
}

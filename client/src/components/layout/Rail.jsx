import { NavLink } from 'react-router-dom';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';

/**
 * The side menu of every section (Leads CRM, Sales Orders, Plant), laid out
 * after the CP Leads CRM: a light rail, the brand on a white plate, short
 * groups with small labels, the current page as a white card with a marker.
 */

/** One menu entry. `here` lights it up for a page that belongs to it but is not in the menu. */
export function RailItem({ to, label, icon: Icon, end, onNavigate, here = false }) {
  return (
    <NavLink
      to={to}
      end={end}
      onClick={onNavigate}
      aria-current={here ? 'page' : undefined}
      className={({ isActive: hit }) => {
        const isActive = hit || here;
        return cn(
          'group relative flex min-h-10 items-center gap-3 rounded-lg px-3 py-2 text-[13px] font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          isActive
            ? 'bg-sidebar-active font-semibold text-primary shadow-sm'
            : 'text-sidebar-foreground/85 hover:bg-white/60 hover:text-sidebar-foreground dark:hover:bg-white/5'
        );
      }}
    >
      {({ isActive: hit }) => {
        const isActive = hit || here;
        return (
          <>
            <span
              className={cn('absolute left-0 top-1/2 h-5 w-1 -translate-y-1/2 rounded-r-full bg-primary transition-opacity duration-150', isActive ? 'opacity-100' : 'opacity-0')}
              aria-hidden="true"
            />
            <Icon className={cn('h-4 w-4 shrink-0 transition-colors', isActive ? 'text-primary' : 'text-sidebar-muted group-hover:text-sidebar-foreground')} />
            <span className="flex-1 truncate">{label}</span>
          </>
        );
      }}
    </NavLink>
  );
}

/** The brand on its plate: the gold M, the name and which section this is. */
export function RailBrand({ subtitle }) {
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-gold to-amber-500 font-display text-lg font-black text-gold-foreground shadow-sm">M</span>
      <span className="min-w-0">
        <span className="block font-display text-lg font-bold leading-none tracking-tight text-foreground">Micky&rsquo;s</span>
        <span className="mt-1 block truncate text-[10px] uppercase leading-tight tracking-[0.18em] text-muted-foreground">{subtitle}</span>
      </span>
    </div>
  );
}

/**
 * The menu itself: `top` goes on the white plate (the brand, or a section
 * switcher), `sections` are [{ label, items }], `footer` sits at the bottom.
 * `owner` is the entry to light up when the page is not in the menu.
 */
export default function Rail({ open, onClose, label, top, sections, footer, tools, owner = '', navRef, collapsed = false }) {
  return (
    <>
      {open && <div className="fixed inset-0 z-40 bg-black/50 backdrop-blur-[2px] lg:hidden" onClick={onClose} />}

      <aside
        data-open={open}
        className={cn(
          'fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground transition-transform duration-200 ease-out lg:static lg:z-auto lg:w-60 lg:max-w-none lg:translate-x-0 print:hidden',
          open ? 'translate-x-0 shadow-2xl' : '-translate-x-full invisible lg:visible',
          collapsed && 'lg:hidden'
        )}
      >
        <div className="flex shrink-0 items-center gap-2 px-3 pb-1 pt-3">
          <div className="flex min-h-12 min-w-0 flex-1 items-center rounded-lg bg-white px-3 shadow-sm dark:bg-card">{top}</div>
          <Button variant="ghost" size="icon" aria-label="Close menu" className="lg:hidden" onClick={onClose}>
            <X className="h-5 w-5" />
          </Button>
        </div>

        {tools}
        <nav ref={navRef} className="sidebar-scroll flex-1 space-y-5 overflow-y-auto px-3 py-4" aria-label={label}>
          {!sections.length && tools && <p className="px-3 text-sm text-sidebar-muted" role="status">No matching pages</p>}
          {sections.map((section) => (
            <div key={section.label} className="space-y-1">
              {section.heading ?? <p className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-sidebar-muted/80">{section.label}</p>}
              {section.items.map((item) => <RailItem key={item.to} {...item} here={item.to === owner} onNavigate={onClose} />)}
            </div>
          ))}
        </nav>

        {footer && <div className="mx-4 shrink-0 border-t border-sidebar-border py-4">{footer}</div>}
      </aside>
    </>
  );
}

/**
 * The page name for the top bar: the menu entry the page belongs to (the
 * longest match), else one of `others` ([path, name]), else `fallback`.
 */
export function pageNameOf(sections, pathname, others = [], fallback = '') {
  const entries = [...sections.flatMap((s) => s.items.map((i) => [i.to, i.label, i.end])), ...others]
    .filter(([to, , end]) => pathname === to || (!end && to !== '/' && pathname.startsWith(`${to}/`)))
    .sort((a, b) => b[0].length - a[0].length);
  return entries[0]?.[1] || fallback;
}

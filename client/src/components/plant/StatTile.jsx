import { useNavigate } from 'react-router-dom';
import { cn } from '@/lib/utils';
import { Skeleton } from '@/components/ui/skeleton';

// Tone → the colour token it is drawn in (the Plant shell defines success / warning / info).
const TONES = {
  primary: '--primary',
  success: '--success',
  warning: '--warning',
  info: '--info',
  destructive: '--destructive',
  gold: '--gold',
  muted: '--muted-foreground',
};

/**
 * One number with its label — the single figure tile of the Plant section,
 * taken from the CP Leads CRM so figures look the same everywhere: a one-line
 * label (the full text on hover when it is cut), an icon chip in the tile's
 * tone, the value and an optional one-line hint. With `to` or `onClick` the
 * whole tile opens it.
 */
export default function StatTile({ icon: Icon, label, value, hint, tone = 'primary', to, onClick, loading, className, compact = false }) {
  const navigate = useNavigate();
  const token = TONES[tone] || TONES.primary;
  const open = to ? () => navigate(to) : onClick;
  const interactive = Boolean(open);
  const a11y = {
    role: interactive ? (to ? 'link' : 'button') : undefined,
    tabIndex: interactive ? 0 : undefined,
    onClick: open,
    onKeyDown: interactive ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } } : undefined,
  };
  // Compact: one short row — icon, then the label over the figure and its
  // hint — so a row of five fits across the page without taking it over.
  if (compact) {
    return (
      <div {...a11y} className={cn('plant-stat relative flex min-w-0 items-center gap-2.5 rounded-xl border bg-card px-3 py-2.5 shadow-card', interactive && 'surface-interactive', className)}>
        {Icon && (
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg" style={{ backgroundColor: `hsl(var(${token}) / 0.12)`, color: `hsl(var(${token}))` }} aria-hidden="true">
            <Icon className="h-4 w-4" />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <p className="truncate text-[12.5px] font-medium text-muted-foreground" title={typeof label === 'string' ? label : undefined}>{label}</p>
          <div className="flex min-w-0 items-baseline gap-2">
            {loading ? <Skeleton className="h-6 w-10" /> : <span className="text-xl font-semibold leading-tight tabular-nums text-foreground">{value}</span>}
            {hint && <span className="min-w-0 truncate text-xs text-muted-foreground" title={typeof hint === 'string' ? hint : undefined}>{hint}</span>}
          </div>
        </div>
      </div>
    );
  }
  return (
    <div
      role={interactive ? (to ? 'link' : 'button') : undefined}
      tabIndex={interactive ? 0 : undefined}
      onClick={open}
      onKeyDown={interactive ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } } : undefined}
      className={cn('plant-stat relative flex min-w-0 flex-col gap-1 rounded-xl border bg-card p-4 shadow-card', interactive && 'surface-interactive', className)}
    >
      <div className="flex items-start justify-between gap-3">
        <p className="min-w-0 truncate text-[13px] font-medium text-muted-foreground" title={typeof label === 'string' ? label : undefined}>{label}</p>
        {Icon && (
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg" style={{ backgroundColor: `hsl(var(${token}) / 0.12)`, color: `hsl(var(${token}))` }} aria-hidden="true">
            <Icon className="h-4 w-4" />
          </span>
        )}
      </div>
      {loading ? <Skeleton className="h-8 w-20" /> : <p className="text-2xl font-semibold leading-tight tracking-tight tabular-nums text-foreground">{value}</p>}
      {hint && <p className="truncate text-xs text-muted-foreground" title={typeof hint === 'string' ? hint : undefined}>{hint}</p>}
    </div>
  );
}

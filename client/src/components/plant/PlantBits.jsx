import { forwardRef } from 'react';
import { Link } from 'react-router-dom';
import { cn } from '@/lib/utils';
import { ITEM_TYPE_SHORT, ITEM_TYPE_STYLES, PAPER_STATUS, expiryText, daysUntil, fmtDay, fmtQty, locationLabel } from '@/lib/plant';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ArrowLeft, ArrowRight, Check, Clock, PencilLine, TriangleAlert, X } from 'lucide-react';

// Shared controls for the desktop and tablet plant desks.

const CHIP = 'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset whitespace-nowrap';

/** RM / Packing / SFG / FG. */
export function TypeChip({ type, className }) {
  return <span className={cn(CHIP, ITEM_TYPE_STYLES[type], className)}>{ITEM_TYPE_SHORT[type] || type}</span>;
}

const TONES = {
  neutral: 'bg-stone-100 text-stone-700 ring-stone-300/70 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700',
  info: 'bg-sky-50 text-sky-800 ring-sky-300/70 dark:bg-sky-950 dark:text-sky-300 dark:ring-sky-800',
  warn: 'bg-amber-50 text-amber-800 ring-amber-300/70 dark:bg-amber-950 dark:text-amber-300 dark:ring-amber-800',
  good: 'bg-emerald-50 text-emerald-800 ring-emerald-300/70 dark:bg-emerald-950 dark:text-emerald-300 dark:ring-emerald-800',
  bad: 'bg-red-50 text-red-700 ring-red-300/70 dark:bg-red-950 dark:text-red-300 dark:ring-red-800',
  violet: 'bg-violet-50 text-violet-800 ring-violet-300/70 dark:bg-violet-950 dark:text-violet-300 dark:ring-violet-800',
};

/** A status or flag chip. Always carries words (and an icon where it warns), never colour alone. */
export function Chip({ tone = 'neutral', icon: Icon, children, className }) {
  return (
    <span className={cn(CHIP, TONES[tone], className)}>
      {Icon && <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />}
      {children}
    </span>
  );
}

const STATUS_ICONS = { warn: Clock, good: Check, bad: X, info: Clock };

/** The status of an indent, a purchase order or a GRN, in words. */
export function PaperStatus({ kind, status, label, className }) {
  const [tone, words] = PAPER_STATUS[kind]?.[status] || ['neutral', status];
  return <Chip tone={tone} icon={status === 'draft' ? PencilLine : STATUS_ICONS[tone]} className={className}>{label || words}</Chip>;
}

/** "Low" flag for an item under its minimum level. */
export function LowChip() {
  return <Chip tone="warn" icon={TriangleAlert}>Low</Chip>;
}

/** Expiry of a lot: red once past, amber inside the warning window. */
export function ExpiryChip({ date, warnDays = 30 }) {
  const days = daysUntil(date);
  if (days === null) return null;
  const tone = days < 0 ? 'bad' : days <= warnDays ? 'warn' : 'neutral';
  return <Chip tone={tone} icon={days <= warnDays ? TriangleAlert : undefined}>{expiryText(date)}</Chip>;
}

/**
 * The batches a quantity was (or will be) taken from: "B-1101 · 40 kg · exp
 * 20 Dec". Stock that carries no batch number shows nothing — there is
 * nothing to tell the store keeper to look for.
 */
export function Picks({ picks, unit, lead = 'From', className }) {
  const named = (picks || []).filter((p) => p.lotNo);
  if (!named.length) return null;
  return (
    <p className={cn('flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground', className)}>
      <span>{lead}</span>
      {named.map((p, i) => (
        <span key={`${p.lotNo}-${i}`} className="inline-flex items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 font-medium text-foreground">
          <span className="font-mono">{p.lotNo}</span>
          <span className="tabular-nums">· {fmtQty(p.qty, unit)}</span>
          {p.expiryDate && <span className="font-normal text-muted-foreground">· exp {fmtDay(p.expiryDate)}</span>}
        </span>
      ))}
    </p>
  );
}

/** A row of one-tap reasons under a "why" field. */
export function ReasonChips({ options, value, onPick, className }) {
  return (
    <div className={cn('flex flex-wrap gap-1.5', className)}>
      {options.map((r) => (
        <button
          key={r}
          type="button"
          aria-pressed={value === r}
          onClick={() => onPick(r)}
          className={cn(
            'min-h-9 rounded-full border px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            value === r ? 'border-primary bg-primary/10 text-primary' : 'border-input bg-card text-muted-foreground hover:text-foreground'
          )}
        >
          {r}
        </button>
      ))}
    </div>
  );
}

/** "RM Store → Production floor" — the two ends of a stock move. */
export function MoveRoute({ from, to, className }) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 text-sm', className)}>
      <span className="text-muted-foreground">{locationLabel(from)}</span>
      <ArrowRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-label="to" />
      <span className="font-medium">{locationLabel(to)}</span>
    </span>
  );
}

/** A labelled form field with its hint or error right under it. */
export function Field({ label, htmlFor, required, hint, error, className, children }) {
  return (
    <div className={cn('pms-field space-y-1.5', className)}>
      {label && (
        <Label htmlFor={htmlFor}>
          {label}
          {required && <span className="text-destructive" aria-hidden="true"> *</span>}
        </Label>
      )}
      {children}
      {error ? (
        <p className="text-xs text-destructive" role="alert">{error}</p>
      ) : hint ? (
        <p className="text-xs text-muted-foreground">{hint}</p>
      ) : null}
    </div>
  );
}

/**
 * A quantity or money input: numeric keypad on a phone, right-aligned figures,
 * the unit shown inside the field so nobody wonders "kg or g?". The mouse
 * wheel is ignored — scrolling a page must never change a quantity.
 */
export const NumberField = forwardRef(function NumberField({ unit, prefix, className, ...props }, ref) {
  return (
    <div className="relative">
      {prefix && (
        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">{prefix}</span>
      )}
      <Input
        ref={ref}
        type="number"
        inputMode="decimal"
        min="0"
        step="any"
        onWheel={(e) => e.currentTarget.blur()}
        className={cn('h-11 sm:h-10 text-right tabular-nums', prefix && 'pl-7', unit && (String(unit).length > 3 ? 'pr-16' : 'pr-12'), className)}
        {...props}
      />
      {unit && (
        <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs font-medium text-muted-foreground">
          {unit}
        </span>
      )}
    </div>
  );
});

// Keep the primary action in reach above the tablet navigation.
export function ActionBar({ children, note, className }) {
  return (
    <div
      className={cn(
        'pms-actions sticky bottom-safe-nav lg:bottom-0 z-20 -mx-4 lg:mx-0 mt-6 border-t lg:border lg:rounded-xl border-border bg-background/95 backdrop-blur-md px-4 py-3 print:hidden',
        className
      )}
    >
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        {note ? <p className="text-xs text-muted-foreground sm:max-w-md">{note}</p> : <span className="hidden sm:block" />}
        <div className="flex flex-wrap gap-2 [&>*]:h-11 [&>*]:flex-1 [&>*:last-child]:order-first [&>*:last-child]:basis-full sm:flex-nowrap sm:items-center sm:[&>*]:h-10 sm:[&>*]:flex-none sm:[&>*:last-child]:order-none sm:[&>*:last-child]:basis-auto">
          {children}
        </div>
      </div>
    </div>
  );
}

/** "← Recipes" above a detail page's title. */
export function BackLink({ to, children }) {
  return (
    <Link
      to={to}
      className="mb-3 inline-flex min-h-9 items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"
    >
      <ArrowLeft className="h-4 w-4" /> {children}
    </Link>
  );
}

/** A two- to four-option switch (item type, store) with thumb-sized buttons. */
export function Segmented({ value, onChange, options, disabled, className, 'aria-label': ariaLabel }) {
  const selected = Math.max(0, options.findIndex((o) => o.value === value));
  const move = (event) => {
    const last = options.length - 1;
    const next = (selected + 1) % options.length;
    const prev = (selected + last) % options.length;
    const index = { ArrowLeft: prev, ArrowUp: prev, ArrowRight: next, ArrowDown: next, Home: 0, End: last }[event.key];
    if (index === undefined || disabled) return;
    event.preventDefault();
    event.currentTarget.children[index].focus();
    onChange(options[index].value);
  };
  return (
    <div role="radiogroup" onKeyDown={move} aria-label={ariaLabel} className={cn('grid gap-1 rounded-lg bg-muted p-1', className)} style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}>
      {options.map((o, index) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            tabIndex={index === selected ? 0 : -1}
            aria-checked={active}
            disabled={disabled}
            onClick={() => onChange(o.value)}
            className={cn(
              'min-h-10 rounded-md px-2 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50',
              active ? 'bg-card text-primary shadow-soft' : 'text-muted-foreground hover:text-foreground'
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** A filter chip that toggles (place filter on the stock screen, "Low only"). */
export function FilterChip({ active, onClick, children, count, className }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'pms-filter inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        active
          ? 'border-primary bg-primary text-primary-foreground shadow-soft'
          : 'border-input bg-card text-muted-foreground hover:border-primary/30 hover:text-foreground',
        className
      )}
    >
      {children}
      {count !== undefined && count !== null && (
        <span className={cn('rounded-full px-1.5 text-[11px] tabular-nums', active ? 'bg-white/20' : 'bg-muted')}>{count}</span>
      )}
    </button>
  );
}

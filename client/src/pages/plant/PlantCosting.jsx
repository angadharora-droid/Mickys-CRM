import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ResponsiveContainer, LineChart, Line, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid } from 'recharts';
import api, { apiError } from '@/lib/api';
import { cn } from '@/lib/utils';
import { fmtMoney, fmtQty, todayIst } from '@/lib/plant';
import PageHeader from '@/components/plant/PlantHeader';
import EmptyState from '@/components/shared/EmptyState';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Chip, FilterChip, TypeChip } from '@/components/plant/PlantBits';
import StatTile from '@/components/plant/StatTile';
import LoadError from '@/components/plant/LoadError';
import { ArrowRight, CalendarRange, ChevronRight, Flame, Gauge, IndianRupee, Info, Percent, Send, Trash2, TrendingUp, TriangleAlert } from 'lucide-react';

/**
 * Costing reports for management and accounts: what production cost, what
 * was earned on what went out, and what was lost on the way. Nothing is typed
 * here — every figure comes from papers that are already posted, so each
 * table leads back to the batch or the dispatch behind it.
 */

// Chart colours, one set per theme, checked for colour-blind separation and
// contrast against the card behind them. Gold is light on a white card, so
// every chart here has its figures in a table as well.
const VIZ =
  '[--series-1:#a32a2a] [--series-2:#f0a417] [--series-3:#2d7fb8] [--series-2-ink:#0b0b0b] ' +
  'dark:[--series-1:#d15252] dark:[--series-2:#d28e05] dark:[--series-3:#338ced] dark:[--series-2-ink:#ffffff]';
const GRID = 'hsl(var(--border))';
const AXIS = 'hsl(var(--input))';
const TICK = { fontSize: 11, fill: 'hsl(var(--muted-foreground))' };

const TABS = [
  { key: 'statement', label: 'Statement' },
  { key: 'production', label: 'Cost of production' },
  { key: 'profit', label: 'Gross profit' },
  { key: 'wastage', label: 'Wastage & samples' },
  { key: 'months', label: 'Month by month' },
];

/** "−₹3,397" — a minus sign in front, never inside the figure. */
const money = (n, opts) => `${n < 0 ? '−' : ''}${fmtMoney(Math.abs(n || 0), opts)}`;
const pct = (n) => `${n < 0 ? '−' : ''}${Math.abs(Number(n || 0)).toLocaleString('en-IN', { maximumFractionDigits: 1 })}%`;
const plural = (n, one, many = `${one}s`) => `${fmtQty(n)} ${Number(n) === 1 ? one : many}`;
const fullDay = (day) => new Date(`${String(day).slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const shortDay = (day) => new Date(`${String(day).slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', timeZone: 'UTC' });

/** Axis figures: in full under ₹10,000, then thousands or lakhs — one style for the whole axis. */
const axisMoney = (max) => (v) => {
  if (!v) return '₹0';
  if (max >= 100000) return `₹${(v / 100000).toLocaleString('en-IN', { maximumFractionDigits: 1 })}L`;
  if (max >= 10000) return `₹${(v / 1000).toLocaleString('en-IN', { maximumFractionDigits: 0 })}K`;
  return `₹${Number(v).toLocaleString('en-IN')}`;
};

const niceStep = (raw) => {
  const pow = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].find((m) => m * pow >= raw) * pow;
};
/** Round axis figures from zero up to just past the largest value. */
const ticksFromZero = (max, count = 4) => {
  if (!(max > 0)) return [0, 1];
  const step = niceStep(max / count);
  const out = [];
  for (let v = 0; v < max + step - 1e-9; v += step) out.push(Math.round(v * 100) / 100);
  return out;
};
/** Round axis figures around a band of values that sits far from zero. */
const ticksAround = (min, max, count = 3) => {
  const step = niceStep(Math.max((max - min) / count, max * 0.01, 0.5));
  const lo = Math.max(0, Math.floor(min / step) * step);
  const out = [];
  for (let v = lo; v < max + step - 1e-9; v += step) out.push(Math.round(v * 100) / 100);
  return out.length > 1 ? out : [lo, lo + step];
};

// ---------------------------------------------------------------------------
// Small pieces
// ---------------------------------------------------------------------------

/** One line of the statement: what it is on the left, the money on the right. */
function Row({ label, sub, value, total, indent, chip }) {
  return (
    <div className={cn('flex items-start justify-between gap-4 py-2', total && 'mt-1 border-t border-border pt-3', indent && 'pl-4')}>
      <div className="min-w-0">
        <p className={cn('flex flex-wrap items-center gap-2 text-sm', total ? 'font-semibold' : indent ? 'text-muted-foreground' : 'font-medium')}>
          {label}
          {chip}
        </p>
        {sub && <p className="text-xs text-muted-foreground">{sub}</p>}
      </div>
      <p className={cn('shrink-0 tabular-nums', total ? 'text-lg font-semibold leading-snug' : 'text-sm', total && value < 0 && 'text-destructive')}>{money(value)}</p>
    </div>
  );
}

/**
 * Ranked bars: one row per name, all bars from the same edge, the figure at
 * the tip. The name sits above its bar on a phone and beside it on a desk.
 */
function BarList({ rows, color = 'var(--series-1)', labelWidth = '13rem' }) {
  const max = Math.max(...rows.map((r) => r.value), 0);
  return (
    <ul className="space-y-3 sm:space-y-2">
      {rows.map((r) => (
        <li key={r.key} title={r.title} className="grid items-center gap-x-4 gap-y-1 rounded-md sm:grid-cols-[minmax(0,var(--label))_1fr]" style={{ '--label': labelWidth }}>
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">{r.label}</p>
            {r.sub && <p className="truncate text-xs text-muted-foreground">{r.sub}</p>}
          </div>
          <div className="flex min-w-0 items-center gap-2">
            <div
              className="h-3 rounded-r-[4px]"
              style={{ width: `calc((100% - 6rem) * ${max > 0 ? Math.max(r.value, 0) / max : 0})`, minWidth: r.value > 0 ? 2 : 0, background: color }}
            />
            <span className="shrink-0 text-sm font-medium tabular-nums">{money(r.value)}</span>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** One whole split into its parts: each block prints its share, the list under it names them. */
function SplitBar({ parts, label }) {
  const total = parts.reduce((s, p) => s + Math.max(p.value, 0), 0);
  const shown = parts.filter((p) => p.value > 0);
  const share = (p) => (total > 0 ? Math.round((p.value / total) * 100) : 0);
  return (
    <div>
      <div role="img" aria-label={`${label}: ${shown.map((p) => `${p.label} ${money(p.value)}, ${share(p)}%`).join('; ')}`} className="flex h-7 w-full gap-0.5">
        {shown.map((p) => (
          <div
            key={p.key}
            title={`${p.label}: ${money(p.value)} · ${share(p)}%`}
            className="flex min-w-0 items-center rounded-[4px] px-1.5 text-xs font-semibold"
            style={{ flexGrow: p.value, flexBasis: 0, background: p.color, color: p.ink }}
          >
            {share(p) >= 12 ? `${share(p)}%` : ''}
          </div>
        ))}
      </div>
      <ul className="mt-3 flex flex-wrap gap-x-6 gap-y-2">
        {parts.map((p) => (
          <li key={p.key} className="flex items-center gap-2 text-sm">
            <span className="h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ background: p.color }} aria-hidden="true" />
            <span className="text-muted-foreground">{p.label}</span>
            <span className="font-medium tabular-nums">{money(p.value)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** What the pointer is on in a chart: the figure first, then what it is. */
function ChartTip({ active, payload, format = money, extra }) {
  if (!active || !payload?.length) return null;
  const row = payload[0].payload;
  return (
    <div className="rounded-lg border bg-card px-3 py-2 text-xs shadow-lg">
      <p className="mb-1 font-medium text-muted-foreground">{row.label}</p>
      {payload.map((p) => (
        <p key={p.dataKey} className="flex items-center gap-2">
          <span className="h-0.5 w-3 shrink-0 rounded-full" style={{ background: p.color }} aria-hidden="true" />
          <span className="font-semibold tabular-nums text-foreground">{format(p.value)}</span>
          <span className="text-muted-foreground">{p.name}</span>
        </p>
      ))}
      {extra?.(row)}
    </div>
  );
}

function ChartCard({ title, description, legend, children }) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">{title}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
        {legend && (
          <ul className="flex flex-wrap gap-x-4 gap-y-1 pt-1">
            {legend.map((l) => (
              <li key={l.label} className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <span className="h-2.5 w-2.5 rounded-[3px]" style={{ background: l.color }} aria-hidden="true" />
                {l.label}
              </li>
            ))}
          </ul>
        )}
      </CardHeader>
      <CardContent className="pb-4 pl-2 pr-4">{children}</CardContent>
    </Card>
  );
}

const Num = ({ className, ...props }) => <TableCell className={cn('text-right tabular-nums', className)} {...props} />;
const NumHead = ({ className, ...props }) => <TableHead className={cn('text-right', className)} {...props} />;
const Section = ({ title, description, children, aside }) => (
  <Card>
    <CardHeader className="flex-row items-start justify-between gap-3 space-y-0 pb-3">
      <div className="min-w-0">
        <CardTitle className="text-base">{title}</CardTitle>
        {description && <CardDescription className="mt-1">{description}</CardDescription>}
      </div>
      {aside}
    </CardHeader>
    {children}
  </Card>
);
const Note = ({ icon: Icon = Info, tone, children }) => (
  <p
    className={cn(
      'flex gap-2 rounded-lg border px-3 py-2.5 text-sm',
      tone === 'warn' ? 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200' : 'border-border bg-muted/40 text-muted-foreground'
    )}
  >
    <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
    <span>{children}</span>
  </p>
);

/** Gross profit and its share of sales; a dash where nothing was priced. */
function Margin({ row }) {
  if (!(row.sales > 0)) return <span className="text-muted-foreground">—</span>;
  return <span className={cn('font-medium', row.grossProfit < 0 && 'text-destructive')}>{pct(row.gpPct)}</span>;
}

// ---------------------------------------------------------------------------
// The tabs
// ---------------------------------------------------------------------------

function Statement({ s, goTab }) {
  const { sales, losses, samples, production, stock } = s;
  // Line rejects and QC's pouches are inside the cost of the good pouches, so
  // they are in cost of goods sold already; only a batch with no good pouch
  // leaves its loss outside.
  const left = sales.grossProfit - losses.rejectsOutside - losses.storeWastage - losses.countLoss + losses.countGain - samples.free - samples.qcOutside;
  const inCost = losses.rejects - losses.rejectsOutside + samples.qc - samples.qcOutside;
  const places = stock.places.map((p) => ({ key: p.key, label: p.label, value: p.value }));
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <div className="space-y-4">
        <Section title="Trading statement" description="Sales against what the goods cost, then what was lost or given away.">
          <CardContent className="pt-0">
            <Row label="Sales" sub={`${plural(sales.dispatches, 'dispatch', 'dispatches')} · at the sales-order rate, before GST`} value={sales.sales} />
            <Row label="Cost of goods sold" sub="What those goods cost to make and pack" value={-sales.cogs} />
            <Row total label="Gross profit" value={sales.grossProfit} chip={sales.sales > 0 && <Chip tone={sales.grossProfit < 0 ? 'bad' : 'neutral'}>{pct(sales.gpPct)} of sales</Chip>} />
            <p className="pb-1 pt-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Wastage</p>
            <Row indent label="Written off in the stores" value={-losses.storeWastage} />
            {losses.rejectsOutside > 0 && <Row indent label="Batches that gave no good pouch" sub="Nothing reached the store to carry their cost" value={-losses.rejectsOutside} />}
            {(losses.countLoss > 0 || losses.countGain > 0) && (
              <>
                <Row indent label="Stock count — short" value={-losses.countLoss} />
                <Row indent label="Stock count — over" value={losses.countGain} />
              </>
            )}
            <p className="pb-1 pt-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Samples</p>
            <Row indent label="Given free" sub={samples.notes ? plural(samples.notes, 'sample note') : undefined} value={-samples.free} />
            {samples.qcOutside > 0 && <Row indent label="Kept by QC from a batch with no good pouch" value={-samples.qcOutside} />}
            <Row total label="Left after wastage and samples" sub="Before overheads — salaries, power and rent are not in the plant's books" value={left} />
          </CardContent>
        </Section>

        {inCost > 0 && (
          <Note>
            Pouches rejected on the line (<strong className="font-semibold text-foreground">{money(losses.rejects - losses.rejectsOutside)}</strong>) and pouches kept by QC (<strong className="font-semibold text-foreground">{money(samples.qc - samples.qcOutside)}</strong>) are not taken off above. What went into them is carried by the good pouches of the same batch, so it is already in the cost of goods sold.{' '}
            <button type="button" className="font-semibold underline underline-offset-2" onClick={() => goTab('wastage')}>See the reasons</button>
          </Note>
        )}
        {sales.unpricedLines > 0 && (
          <Note icon={TriangleAlert} tone="warn">
            {plural(sales.unpricedLines, 'dispatched line')} worth {money(sales.unpricedCost)} at cost went out with no sales-order rate, so {sales.unpricedLines === 1 ? 'it is' : 'they are'} in neither the sales nor the cost above.{' '}
            <button type="button" className="font-semibold underline underline-offset-2" onClick={() => goTab('profit')}>See which</button>
          </Note>
        )}
        {(sales.tallyInvoices > 0 || sales.sales > 0) && (
          <Note>
            Invoiced in Tally in this period: <strong className="font-semibold text-foreground">{money(sales.tallyInvoiced)}</strong> before GST over {plural(sales.tallyInvoices, 'invoice')}. The sales figure above counts only what the stores dispatched against a sales order, so the two differ when goods are billed in one period and sent in another.
          </Note>
        )}
      </div>

      <div className="space-y-4">
        <Section title="In this period">
          <CardContent className="pt-0">
            <Row label="Material accepted by QC" sub="Purchases, at the order rate" value={s.purchases} />
            <Row label="Cost of production" sub={`${plural(production.batches, 'batch', 'batches')} · ${fmtQty(production.goodKg, 'kg')} good`} value={production.totalCost} />
            <Row label="Boxes used in packing" value={production.boxCost} />
          </CardContent>
        </Section>
        <Section title="Stock at cost, now" description="What is in the plant today — not the stock at the end of the period.">
          <CardContent className="pt-0">
            <BarList rows={places} labelWidth="8.5rem" />
            <div className="mt-3 flex items-baseline justify-between border-t border-border pt-3">
              <p className="text-sm font-semibold">All places</p>
              <p className="text-lg font-semibold tabular-nums">{money(stock.total)}</p>
            </div>
          </CardContent>
        </Section>
      </div>
    </div>
  );
}

function YieldCell({ b }) {
  return (
    <span className="inline-flex flex-wrap items-center justify-end gap-x-2 gap-y-0.5">
      {b.off && <Chip tone="warn" icon={TriangleAlert}>Under</Chip>}
      <span className="font-medium tabular-nums">{pct(b.yieldPct)}</span>
      <span className="text-xs text-muted-foreground">recipe {pct(b.expectedYieldPct)}</span>
    </span>
  );
}

function Production({ data }) {
  const p = data.statement.production;
  const { losses, samples } = data.statement;
  if (!p.batches) {
    return <Card><EmptyState icon={Flame} title="No batch was posted in this period" description="Cost of production is worked out when a batch is posted. Pick a longer period, or look at Month by month." /></Card>;
  }
  const split = [
    { key: 'material', label: 'Raw material', value: p.materialCost, color: 'var(--series-1)', ink: '#ffffff' },
    { key: 'pouch', label: 'Pouches', value: p.pouchCost, color: 'var(--series-2)', ink: 'var(--series-2-ink)' },
    { key: 'making', label: 'Making cost', value: p.makingCost, color: 'var(--series-3)', ink: '#ffffff' },
  ];
  const off = data.batches.filter((b) => b.off).length;
  const lostInside = losses.rejects + samples.qc;
  return (
    <div className="space-y-4">
      <Section title="What production cost" description={`${plural(p.batches, 'batch', 'batches')} · ${fmtQty(p.plannedKg, 'kg')} planned · ${fmtQty(p.goodKg, 'kg')} good`}>
        <CardContent className="space-y-4 pt-0">
          <SplitBar parts={split} label="Cost of production" />
          <p className="text-sm text-muted-foreground">
            The good pouches carry all of {money(p.totalCost)}.
            {lostInside > 0 && <> Of it, <span className="font-medium text-foreground">{money(losses.rejects)}</span> went into pouches rejected on the line and <span className="font-medium text-foreground">{money(samples.qc)}</span> into pouches kept by QC — that raises the cost of each good pouch.</>}
            {p.makingCost === 0 && ' No making cost per kg is set in Plant Settings, so labour and power are not in these figures.'}
          </p>
        </CardContent>
      </Section>

      <Section
        title="Batch by batch"
        description={`A batch is marked Under when its yield is more than ${data.yieldTolerance} points below its recipe.`}
        aside={off > 0 && <Chip tone="warn" icon={TriangleAlert}>{off} under</Chip>}
      >
        <CardContent className="p-0">
          <div className="hidden md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Batch</TableHead>
                  <TableHead>Recipe</TableHead>
                  <NumHead>Good</NumHead>
                  <NumHead>Yield</NumHead>
                  <NumHead>Material</NumHead>
                  <NumHead>Pouches</NumHead>
                  <NumHead>Making</NumHead>
                  <NumHead>Total</NumHead>
                  <NumHead>Per kg</NumHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.batches.map((b) => (
                  <TableRow key={b._id}>
                    <TableCell>
                      <Link to={`/plant/batches/${b._id}`} className="font-mono font-semibold text-primary underline-offset-2 hover:underline">{b.number}</Link>
                      <span className="block text-xs text-muted-foreground">{shortDay(b.date)}</span>
                    </TableCell>
                    <TableCell>{b.bomName}</TableCell>
                    <Num>{fmtQty(b.goodKg, 'kg')}<span className="block text-xs text-muted-foreground">of {fmtQty(b.plannedKg, 'kg')}</span></Num>
                    <Num><YieldCell b={b} /></Num>
                    <Num>{money(b.materialCost)}</Num>
                    <Num>{money(b.pouchCost)}</Num>
                    <Num>{money(b.makingCost)}</Num>
                    <Num className="font-semibold">{money(b.totalCost)}</Num>
                    <Num className="font-semibold">{money(b.costPerKg, { paise: true })}</Num>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <ul className="divide-y md:hidden">
            {data.batches.map((b) => (
              <li key={b._id}>
                <Link to={`/plant/batches/${b._id}`} className="flex min-h-16 items-center gap-3 px-4 py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-sm font-semibold">{b.number}</span>
                      {b.off && <Chip tone="warn" icon={TriangleAlert}>Under</Chip>}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">{b.bomName} · {shortDay(b.date)}</p>
                    <p className="text-xs text-muted-foreground">{fmtQty(b.goodKg, 'kg')} good · yield {pct(b.yieldPct)} (recipe {pct(b.expectedYieldPct)})</p>
                  </div>
                  <p className="shrink-0 text-right text-sm tabular-nums">
                    <span className="font-semibold">{money(b.costPerKg, { paise: true })}</span>
                    <span className="block text-xs text-muted-foreground">per kg</span>
                  </p>
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                </Link>
              </li>
            ))}
          </ul>
        </CardContent>
      </Section>

      <Section title="What each product cost" description="Pouches at the cost of their batch; boxes at their pouches plus the carton.">
        <CardContent className="p-0">
          <div className="hidden md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Product</TableHead>
                  <NumHead>Made</NumHead>
                  <NumHead>Cost each</NumHead>
                  <NumHead>Lowest – highest</NumHead>
                  <NumHead>Per kg</NumHead>
                  <NumHead>Total</NumHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.products.map((r) => (
                  <TableRow key={r.item._id}>
                    <TableCell><span className="flex items-center gap-2"><TypeChip type={r.item.type} />{r.item.name}</span></TableCell>
                    <Num>{fmtQty(r.qty, r.item.unit)}</Num>
                    <Num className="font-semibold">{money(r.avgCost, { paise: true })}</Num>
                    <Num className="text-muted-foreground">{r.minCost === r.maxCost ? '—' : `${money(r.minCost, { paise: true })} – ${money(r.maxCost, { paise: true })}`}</Num>
                    <Num>{r.perKg === null ? '—' : money(r.perKg, { paise: true })}</Num>
                    <Num>{money(r.cost)}</Num>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <ul className="divide-y md:hidden">
            {data.products.map((r) => (
              <li key={r.item._id} className="flex items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 text-sm font-medium"><TypeChip type={r.item.type} /><span className="truncate">{r.item.name}</span></p>
                  <p className="text-xs text-muted-foreground">{fmtQty(r.qty, r.item.unit)} made · {money(r.cost)}</p>
                </div>
                <p className="shrink-0 text-right text-sm tabular-nums">
                  <span className="font-semibold">{money(r.avgCost, { paise: true })}</span>
                  <span className="block text-xs text-muted-foreground">a {r.item.unit}</span>
                </p>
              </li>
            ))}
          </ul>
        </CardContent>
      </Section>
    </div>
  );
}

function ProfitTable({ rows, first, firstHead, qtyHead }) {
  return (
    <>
      <div className="hidden md:block">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{firstHead}</TableHead>
              <NumHead>{qtyHead}</NumHead>
              <NumHead>Sales</NumHead>
              <NumHead>Cost</NumHead>
              <NumHead>Gross profit</NumHead>
              <NumHead>Margin</NumHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.key}>
                <TableCell>
                  {first(r)}
                  {r.unpricedCost > 0 && <span className="block text-xs text-muted-foreground">{r.unpricedNote}</span>}
                </TableCell>
                <Num>{r.count}</Num>
                <Num>{r.sales > 0 ? money(r.sales) : '—'}</Num>
                <Num>{r.sales > 0 ? money(r.cogs) : '—'}</Num>
                <Num className={cn('font-semibold', r.grossProfit < 0 && 'text-destructive')}>{r.sales > 0 ? money(r.grossProfit) : '—'}</Num>
                <Num><Margin row={r} /></Num>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <ul className="divide-y md:hidden">
        {rows.map((r) => (
          <li key={r.key} className="flex items-center gap-3 px-4 py-3">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium">{first(r)}</div>
              <p className="text-xs text-muted-foreground">
                {r.count}{r.sales > 0 ? ` · sales ${money(r.sales)} · cost ${money(r.cogs)}` : ''}{r.unpricedCost > 0 ? ` · ${r.unpricedNote}` : ''}
              </p>
            </div>
            <p className="shrink-0 text-right text-sm tabular-nums">
              <span className={cn('font-semibold', r.grossProfit < 0 && 'text-destructive')}>{r.sales > 0 ? money(r.grossProfit) : '—'}</span>
              <span className="block text-xs text-muted-foreground"><Margin row={r} /></span>
            </p>
          </li>
        ))}
      </ul>
    </>
  );
}

function Profit({ data }) {
  const { products, customers, unpriced } = data.profit;
  if (!products.length) {
    return <Card><EmptyState icon={Send} title="Nothing was dispatched in this period" description="Gross profit is worked out on what the stores dispatch against a sales order." /></Card>;
  }
  return (
    <div className="space-y-4">
      <Section title="By product" description="What went out, at the sales-order rate before GST, against what it cost.">
        <CardContent className="p-0">
          <ProfitTable
            rows={products.map((r) => ({ ...r, key: r.item._id, count: r.qty > 0 ? fmtQty(r.qty, r.item.unit) : '—', unpricedNote: `${fmtQty(r.unpricedQty, r.item.unit)} more went out with no rate — ${money(r.unpricedCost)} at cost` }))}
            firstHead="Product" qtyHead="Sent"
            first={(r) => <span className="flex items-center gap-2"><TypeChip type={r.item.type} /><span className="min-w-0 truncate">{r.item.name}</span></span>}
          />
        </CardContent>
      </Section>
      <Section title="By customer">
        <CardContent className="p-0">
          <ProfitTable
            rows={customers.map((r) => ({ ...r, key: r.name, count: plural(r.dispatches, 'dispatch', 'dispatches'), unpricedNote: `${money(r.unpricedCost)} at cost went out with no rate` }))}
            firstHead="Customer" qtyHead="Dispatches"
            first={(r) => <span className="font-medium">{r.name}</span>}
          />
        </CardContent>
      </Section>
      {unpriced.length > 0 && (
        <Section title="Went out with no rate" description="No sales order stands behind these dispatches, so there is no selling price to set against their cost. They are kept out of gross profit.">
          <CardContent className="p-0">
            <ul className="divide-y">
              {unpriced.map((d) => (
                <li key={d._id}>
                  <Link to={`/plant/outs/${d._id}`} className="flex min-h-14 items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-6">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm"><span className="font-mono font-semibold">{d.number}</span> · {d.party}</p>
                      <p className="text-xs text-muted-foreground">{shortDay(d.date)}{d.orderNo ? ` · order ${d.orderNo} has no rate for these goods` : ''}</p>
                    </div>
                    <p className="shrink-0 text-right text-sm tabular-nums"><span className="font-semibold">{money(d.cost)}</span><span className="block text-xs text-muted-foreground">at cost</span></p>
                    <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                  </Link>
                </li>
              ))}
            </ul>
          </CardContent>
        </Section>
      )}
    </div>
  );
}

function Wastage({ data }) {
  const { losses, samples } = data.statement;
  const { reasons, items } = data.wastage;
  const top = reasons.slice(0, 10);
  const rest = reasons.slice(10);
  const rows = top.map((r) => ({
    key: `${r.where}|${r.reason}`, label: r.reason, sub: `${r.where === 'line' ? 'On the line' : 'In the stores'} · ${plural(r.lines, 'entry', 'entries')}`, value: r.value,
    title: `${r.reason}: ${money(r.value)}`,
  }));
  if (rest.length) rows.push({ key: 'other', label: 'Other reasons', sub: plural(rest.length, 'reason'), value: rest.reduce((s, r) => s + r.value, 0) });
  const nothing = !reasons.length && !data.samples.parties.length && !(losses.countLoss > 0) && !(losses.countGain > 0) && !(samples.qc > 0);
  if (nothing) {
    return <Card><EmptyState icon={Trash2} title="Nothing was written off or given away in this period" description="Line rejects, wastage notes, count differences and free samples show here once they are posted." /></Card>;
  }
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Section title="Why stock was lost" description={`${money(losses.rejects)} rejected on the line · ${money(losses.storeWastage)} written off in the stores`}>
        <CardContent className="pt-0">
          {rows.length ? <BarList rows={rows} /> : <p className="text-sm text-muted-foreground">No rejects and no wastage notes in this period.</p>}
        </CardContent>
      </Section>

      <Section title="What was lost most" description="By value, at cost.">
        <CardContent className="p-0">
          {items.length ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Item</TableHead>
                  <NumHead>Quantity</NumHead>
                  <NumHead>Value</NumHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((r) => (
                  <TableRow key={r.item._id}>
                    <TableCell><span className="flex items-center gap-2"><TypeChip type={r.item.type} /><span className="min-w-0">{r.item.name}</span></span></TableCell>
                    <Num>{fmtQty(r.qty, r.item.unit)}</Num>
                    <Num className="font-semibold">{money(r.value)}</Num>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <p className="px-6 pb-5 text-sm text-muted-foreground">Nothing in this period.</p>
          )}
        </CardContent>
      </Section>

      <Section title="Stock counts" description="Differences management approved after a physical count.">
        <CardContent className="pt-0">
          <Row label="Counted short" value={-losses.countLoss} />
          <Row label="Counted over" value={losses.countGain} />
          <Row total label="Net" value={losses.countGain - losses.countLoss} />
        </CardContent>
      </Section>

      <Section title="Samples" description={`${money(samples.free)} given free · ${money(samples.qc)} kept by QC from the batches`}>
        <CardContent className="p-0">
          {data.samples.parties.length ? (
            <ul className="divide-y">
              {data.samples.parties.map((p) => (
                <li key={p.name} className="flex items-center gap-3 px-4 py-3 sm:px-6">
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-medium">{p.name}{p.lead && <Chip tone="violet">Lead</Chip>}</p>
                    <p className="text-xs text-muted-foreground">{plural(p.notes, 'sample note')}</p>
                  </div>
                  <p className="shrink-0 text-sm font-semibold tabular-nums">{money(p.value)}</p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-6 pb-5 text-sm text-muted-foreground">No free samples were given in this period.</p>
          )}
        </CardContent>
      </Section>
    </div>
  );
}

/** Gross profit of each product (or customer) in each of the trend months. */
function ProfitByMonth({ title, head, description, rows, months, nameOf, keyOf, chipOf }) {
  if (!rows.length) return null;
  const short = (m) => m.label.split(' ')[0].slice(0, 3);
  const cell = (m) => (m.sales > 0
    ? <><span className={cn('block', m.grossProfit < 0 && 'text-destructive')}>{money(m.grossProfit)}</span><span className="block text-xs font-normal text-muted-foreground">{pct(m.gpPct)}</span></>
    : <span className="text-muted-foreground">—</span>);
  return (
    <Section title={title} description={description}>
      <CardContent className="p-0">
        <div className="hidden overflow-x-auto md:block">
          <Table className="[&_td]:px-3 [&_th]:px-3 [&_td:first-child]:pl-6 [&_th:first-child]:pl-6 [&_td:last-child]:pr-6 [&_th:last-child]:pr-6">
            <TableHeader>
              <TableRow>
                <TableHead>{head}</TableHead>
                {months.map((m) => <NumHead key={m.month} className="whitespace-nowrap" title={m.label}>{short(m)}</NumHead>)}
                <NumHead className="whitespace-nowrap">Six months</NumHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={keyOf(r)}>
                  <TableCell><span className="flex items-center gap-2">{chipOf?.(r)}<span className="min-w-0">{nameOf(r)}</span></span></TableCell>
                  {r.months.map((m) => <Num key={m.month} className="whitespace-nowrap align-top">{cell(m)}</Num>)}
                  <Num className="whitespace-nowrap align-top font-semibold">{cell(r)}</Num>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        <ul className="divide-y md:hidden">
          {rows.map((r) => (
            <li key={keyOf(r)} className="px-4 py-3">
              <div className="flex items-start justify-between gap-3">
                <p className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-medium">{chipOf?.(r)}{nameOf(r)}</p>
                <p className={cn('shrink-0 text-right text-sm font-semibold tabular-nums', r.grossProfit < 0 && 'text-destructive')}>
                  {money(r.grossProfit)}<span className="block text-xs font-normal text-muted-foreground">{pct(r.gpPct)} of {money(r.sales)}</span>
                </p>
              </div>
              <dl className="mt-1.5 space-y-1 text-xs">
                {r.months.filter((m) => m.sales > 0).map((m) => (
                  <div key={m.month} className="flex items-baseline justify-between gap-3">
                    <dt className="text-muted-foreground">{months.find((x) => x.month === m.month)?.label}</dt>
                    <dd className="tabular-nums">{money(m.grossProfit)} · {pct(m.gpPct)}</dd>
                  </div>
                ))}
              </dl>
            </li>
          ))}
        </ul>
      </CardContent>
    </Section>
  );
}

function Months({ trend, byMonth }) {
  const rows = useMemo(
    () => trend.map((m, i) => ({
      ...m, perKg: m.batches ? m.costPerKg : null,
      // The year only where it is needed: on the first month and each January.
      short: `${m.label.slice(0, 3)}${i === 0 || m.month.endsWith('-01') ? ` '${m.month.slice(2, 4)}` : ''}`,
    })),
    [trend]
  );
  const any = rows.some((m) => m.batches || m.sales || m.wastage || m.purchases || m.samples);
  if (!any) {
    return <Card><EmptyState icon={TrendingUp} title="Nothing to chart yet" description="The six months up to this period have no posted batches, dispatches or wastage." /></Card>;
  }
  const lastMade = rows.reduce((last, m, i) => (m.perKg !== null ? i : last), -1);
  const maxSales = Math.max(...rows.map((m) => Math.max(m.sales, m.cogs)), 0);
  const maxWaste = Math.max(...rows.map((m) => m.wastage), 0);
  const made = rows.filter((m) => m.perKg !== null).map((m) => m.perKg);
  const perKgTicks = made.length ? ticksAround(Math.min(...made), Math.max(...made)) : [0, 1];
  const x = (pad = 0) => <XAxis dataKey="short" tickLine={false} axisLine={{ stroke: AXIS }} tick={TICK} interval={0} padding={{ left: pad, right: pad }} />;
  const y = (max) => {
    const ticks = ticksFromZero(max);
    return <YAxis width={52} tickLine={false} axisLine={false} tick={TICK} ticks={ticks} domain={[0, ticks[ticks.length - 1]]} tickFormatter={axisMoney(ticks[ticks.length - 1])} />;
  };
  const grid = <CartesianGrid vertical={false} stroke={GRID} />;
  const margin = { top: 20, right: 12, bottom: 0, left: 0 };
  return (
    <div className="space-y-4">
      <div className="grid gap-4 xl:grid-cols-3">
        <ChartCard title="Cost per kg" description="Cost of production over the good kg, in months with a batch. The scale does not start at zero.">
          <ResponsiveContainer width="100%" height={220}>
            <LineChart data={rows} margin={margin} accessibilityLayer>
              {grid}{x(16)}
              <YAxis width={52} tickLine={false} axisLine={false} tick={TICK} ticks={perKgTicks} domain={[perKgTicks[0], perKgTicks[perKgTicks.length - 1]]} tickFormatter={(v) => `₹${v}`} />
              <Tooltip content={<ChartTip format={(v) => money(v, { paise: true })} />} cursor={{ stroke: AXIS }} />
              <Line
                type="linear" dataKey="perKg" name="per kg" stroke="var(--series-1)" strokeWidth={2} isAnimationActive={false} connectNulls={false}
                dot={{ r: 4, fill: 'var(--series-1)', stroke: 'hsl(var(--card))', strokeWidth: 2 }}
                activeDot={{ r: 5, fill: 'var(--series-1)', stroke: 'hsl(var(--card))', strokeWidth: 2 }}
                label={({ x: lx, y: ly, index, value }) => (index === lastMade && value !== null
                  ? <text x={lx} y={ly - 10} textAnchor={index === rows.length - 1 ? 'end' : 'middle'} fontSize={11} fontWeight={600} fill="hsl(var(--foreground))">{money(value, { paise: true })}</text>
                  : null)}
              />
            </LineChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard
          title="Sales and what they cost"
          description="Dispatches against sales orders, before GST."
          legend={[{ label: 'Sales', color: 'var(--series-1)' }, { label: 'Cost of goods sold', color: 'var(--series-2)' }]}
        >
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={rows} margin={margin} barGap={2} barCategoryGap="24%" accessibilityLayer>
              {grid}{x()}{y(maxSales)}
              <Tooltip
                cursor={{ fill: 'hsl(var(--muted))' }}
                content={<ChartTip extra={(m) => (m.sales > 0 ? <p className="mt-1 border-t border-border pt-1 text-muted-foreground">Gross profit <span className="font-semibold text-foreground">{money(m.grossProfit)}</span> · {pct(m.gpPct)}</p> : null)} />}
              />
              <Bar dataKey="sales" name="Sales" fill="var(--series-1)" radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false} />
              <Bar dataKey="cogs" name="Cost of goods sold" fill="var(--series-2)" radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard title="Wastage" description="Line rejects and stock written off in the stores.">
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={rows} margin={margin} barCategoryGap="24%" accessibilityLayer>
              {grid}{x()}{y(maxWaste)}
              <Tooltip cursor={{ fill: 'hsl(var(--muted))' }} content={<ChartTip />} />
              <Bar dataKey="wastage" name="wastage" fill="var(--series-1)" radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>
      </div>

      <Section title="The figures" description="The six months ending with the period above. Each month is the whole month.">
        <CardContent className="p-0">
          <div className="hidden md:block">
            <Table className="[&_td]:whitespace-nowrap [&_td]:px-3 [&_th]:px-3 [&_td:first-child]:pl-6 [&_th:first-child]:pl-6 [&_td:last-child]:pr-6 [&_th:last-child]:pr-6">
              <TableHeader>
                <TableRow>
                  <TableHead>Month</TableHead>
                  <NumHead>Batches</NumHead>
                  <NumHead>Good kg</NumHead>
                  <NumHead>Cost of production</NumHead>
                  <NumHead>Per kg</NumHead>
                  <NumHead>Yield</NumHead>
                  <NumHead>Purchases</NumHead>
                  <NumHead>Sales</NumHead>
                  <NumHead>Gross profit</NumHead>
                  <NumHead>Wastage</NumHead>
                  <NumHead>Free samples</NumHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((m) => (
                  <TableRow key={m.month}>
                    <TableCell className="whitespace-nowrap font-medium">{m.label}</TableCell>
                    <Num>{m.batches || '—'}</Num>
                    <Num>{m.batches ? fmtQty(m.goodKg) : '—'}</Num>
                    <Num>{m.batches ? money(m.cost) : '—'}</Num>
                    <Num className="font-semibold">{m.batches ? money(m.costPerKg, { paise: true }) : '—'}</Num>
                    <Num>{m.batches ? <>{pct(m.yieldPct)}<span className="block text-xs text-muted-foreground">recipe {pct(m.expectedYieldPct)}</span></> : '—'}</Num>
                    <Num>{m.purchases ? money(m.purchases) : '—'}</Num>
                    <Num>{m.sales ? money(m.sales) : '—'}</Num>
                    <Num className={cn('font-semibold', m.grossProfit < 0 && 'text-destructive')}>{m.sales ? <>{money(m.grossProfit)}<span className="block text-xs font-normal text-muted-foreground">{pct(m.gpPct)}</span></> : '—'}</Num>
                    <Num>{m.wastage ? money(m.wastage) : '—'}</Num>
                    <Num>{m.samples ? money(m.samples) : '—'}</Num>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <ul className="divide-y md:hidden">
            {rows.map((m) => (
              <li key={m.month} className="px-4 py-3">
                <p className="text-sm font-semibold">{m.label}</p>
                <dl className="mt-1 grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
                  {[
                    ['Cost per kg', m.batches ? money(m.costPerKg, { paise: true }) : '—'],
                    ['Made', m.batches ? `${fmtQty(m.goodKg, 'kg')} · ${plural(m.batches, 'batch', 'batches')}` : '—'],
                    ['Sales', m.sales ? money(m.sales) : '—'],
                    ['Gross profit', m.sales ? `${money(m.grossProfit)} · ${pct(m.gpPct)}` : '—'],
                    ['Wastage', m.wastage ? money(m.wastage) : '—'],
                    ['Purchases', m.purchases ? money(m.purchases) : '—'],
                  ].map(([k, v]) => (
                    <div key={k} className="flex items-baseline justify-between gap-2">
                      <dt className="text-muted-foreground">{k}</dt>
                      <dd className="font-medium tabular-nums">{v}</dd>
                    </div>
                  ))}
                </dl>
              </li>
            ))}
          </ul>
        </CardContent>
      </Section>

      {byMonth && (
        <>
          <ProfitByMonth
            title="Gross profit by product" head="Product" description="What each product earned over its cost, month by month, on dispatches priced by a sales order."
            rows={byMonth.products} months={byMonth.months} keyOf={(r) => r.item._id} nameOf={(r) => r.item.name} chipOf={(r) => <TypeChip type={r.item.type} />}
          />
          <ProfitByMonth
            title="Gross profit by customer" head="Customer" description="The same, by who the goods went to."
            rows={byMonth.customers} months={byMonth.months} keyOf={(r) => r.name} nameOf={(r) => r.name}
          />
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

export default function PlantCosting() {
  const [params, setParams] = useSearchParams();
  const from = params.get('from') || '';
  const to = params.get('to') || '';
  const tab = TABS.some((t) => t.key === params.get('tab')) ? params.get('tab') : 'statement';

  const [data, setData] = useState(null);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [custom, setCustom] = useState(false);
  const [draft, setDraft] = useState({ from: '', to: '' });

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError('');
    api.get('/pms/costing', { params: from && to ? { from, to } : {} })
      .then((res) => {
        if (!live) return;
        setData(res.data.data); setMeta(res.data.meta); setError('');
        setDraft(res.data.data.period);
        if (res.data.meta.preset === 'custom') setCustom(true);
      })
      .catch((err) => live && setError(apiError(err)))
      .finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [from, to, reload]);

  const go = (next) => {
    const q = { ...(from && to ? { from, to } : {}), tab, ...next };
    if (!q.from || !q.to) { delete q.from; delete q.to; }
    if (q.tab === 'statement') delete q.tab;
    setParams(q, { replace: true });
  };
  const pick = (p) => { setCustom(false); go(p.key === 'this_month' ? { from: '', to: '' } : { from: p.from, to: p.to }); };
  const draftOk = draft.from && draft.to && draft.from <= draft.to && draft.to <= todayIst();
  const showCustom = (e) => { e.preventDefault(); if (draftOk) go({ from: draft.from, to: draft.to }); };

  const s = data?.statement;
  const wasted = s ? s.losses.rejects + s.losses.storeWastage : 0;

  // On a phone the tabs scroll sideways: keep the open one in sight.
  const tabsRef = useRef(null);
  const shown = Boolean(data);
  useEffect(() => {
    const strip = tabsRef.current;
    const active = strip?.querySelector('[aria-selected="true"]');
    if (active) strip.scrollTo({ left: active.offsetLeft - (strip.clientWidth - active.offsetWidth) / 2 });
  }, [tab, shown]);

  return (
    <div className={VIZ}>
      <PageHeader title="Costing" description="What production cost, what was earned on what went out, and what was lost — read from the papers already posted." />

      {/* The period: one row above everything it covers. */}
      <div className="workspace-toolbar mb-4">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2" role="group" aria-label="Period">
          {(meta?.presets || []).map((p) => (
            <FilterChip key={p.key} active={!custom && meta.preset === p.key} onClick={() => pick(p)}>{p.label}</FilterChip>
          ))}
          {meta && <FilterChip active={custom} onClick={() => setCustom((v) => !v)}><CalendarRange className="h-3.5 w-3.5" /> Other dates</FilterChip>}
          {data && <span className="ml-1 text-sm text-muted-foreground">{fullDay(data.period.from)} – {fullDay(data.period.to)}</span>}
        </div>
        <Button asChild variant="outline" size="sm">
          <Link to={{ pathname: '/plant/cop', search: from && to ? '?' + new URLSearchParams({ from, to }) : '' }}>Cost of production <ArrowRight className="h-4 w-4" /></Link>
        </Button>
        <Button asChild variant="outline" size="sm">
          <Link to={{ pathname: '/plant/cogs', search: from && to ? '?' + new URLSearchParams({ from, to }) : '' }}>Cost of goods sold <ArrowRight className="h-4 w-4" /></Link>
        </Button>
        {custom && (
          <form onSubmit={showCustom} className="flex basis-full flex-wrap items-end gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="cost-from">From</Label>
              <Input id="cost-from" type="date" className="h-11 w-44 sm:h-10" value={draft.from} max={draft.to || todayIst()} onChange={(e) => setDraft((d) => ({ ...d, from: e.target.value }))} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="cost-to">To</Label>
              <Input id="cost-to" type="date" className="h-11 w-44 sm:h-10" value={draft.to} min={draft.from || undefined} max={todayIst()} onChange={(e) => setDraft((d) => ({ ...d, to: e.target.value }))} />
            </div>
            <Button type="submit" className="h-11 sm:h-10" disabled={!draftOk}>Show</Button>
            {draft.from && draft.to && draft.from > draft.to && <p className="basis-full text-xs text-destructive" role="alert">The period ends before it starts.</p>}
            {draft.to > todayIst() && <p className="basis-full text-xs text-destructive" role="alert">Choose an end date on or before today.</p>}
          </form>
        )}
      </div>

      {error ? (
        <LoadError what="the costing reports" error={error} onRetry={() => setReload((n) => n + 1)} />
      ) : !data ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-28 w-full rounded-xl" />)}</div>
          <Skeleton className="h-80 w-full rounded-xl" />
        </div>
      ) : (
        <div className={cn('transition-opacity', loading && 'opacity-60')} aria-busy={loading}>
          <div className="mb-4 grid grid-cols-2 gap-4 xl:grid-cols-4">
            <StatTile icon={IndianRupee} label="Cost of production" value={money(s.production.totalCost)} hint={s.production.batches ? `${plural(s.production.batches, 'batch', 'batches')} · ${fmtQty(s.production.goodKg, 'kg')} good` : 'No batch posted'} />
            <StatTile
              icon={Gauge} tone="info" label="Cost per kg" value={s.production.batches ? money(s.production.costPerKg, { paise: true }) : '—'}
              hint={s.production.batches ? `Yield ${pct(s.production.yieldPct)} · recipe ${pct(s.production.expectedYieldPct)}` : 'No batch posted'}
            />
            <StatTile
              icon={Percent} label="Gross profit" value={s.sales.sales > 0 ? money(s.sales.grossProfit) : '—'}
              tone={!(s.sales.sales > 0) ? 'muted' : s.sales.grossProfit < 0 ? 'destructive' : 'success'}
              hint={s.sales.sales > 0 ? `${pct(s.sales.gpPct)} of ${money(s.sales.sales)} sales` : 'Nothing dispatched against an order'}
            />
            <StatTile icon={Trash2} tone={wasted > 0 ? 'warning' : 'muted'} label="Wastage" value={money(wasted)} hint={wasted > 0 ? `Line ${money(s.losses.rejects)} · stores ${money(s.losses.storeWastage)}` : 'Nothing written off'} />
          </div>

          <div ref={tabsRef} role="tablist" aria-label="Costing reports" className="relative -mx-4 mb-4 flex gap-1 overflow-x-auto border-b border-border px-4 sm:mx-0 sm:px-0">
            {TABS.map((t) => (
              <button
                key={t.key} type="button" role="tab" id={`cost-tab-${t.key}`} aria-selected={tab === t.key} aria-controls="cost-panel"
                onClick={() => go({ tab: t.key })}
                className={cn(
                  '-mb-px min-h-11 shrink-0 whitespace-nowrap border-b-2 px-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                  tab === t.key ? 'border-primary text-primary' : 'border-transparent text-muted-foreground hover:text-foreground'
                )}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div role="tabpanel" id="cost-panel" aria-labelledby={`cost-tab-${tab}`}>
            {tab === 'statement' && <Statement s={s} goTab={(t) => go({ tab: t })} />}
            {tab === 'production' && <Production data={data} />}
            {tab === 'profit' && <Profit data={data} />}
            {tab === 'wastage' && <Wastage data={data} />}
            {tab === 'months' && <Months trend={data.trend} byMonth={data.profitMonths} />}
          </div>
        </div>
      )}
    </div>
  );
}

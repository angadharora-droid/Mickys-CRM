import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import api, { apiError } from '@/lib/api';
import { cn } from '@/lib/utils';
import { fmtMoney, fmtQty, todayIst } from '@/lib/plant';
import PageHeader from '@/components/plant/PlantHeader';
import StatTile from '@/components/plant/StatTile';
import EmptyState from '@/components/shared/EmptyState';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { FilterChip, Segmented, TypeChip } from '@/components/plant/PlantBits';
import { ArrowRight, Boxes, CalendarRange, IndianRupee, Percent, RefreshCw, Scale, Send, Warehouse } from 'lucide-react';

/**
 * Cost of goods sold (COGS) for management: the accountant's statement for
 * any period — opening stock of finished goods, what production and packing
 * added, what was lost, closing stock — ending in what the dispatched goods
 * cost to make; then product by product, dispatch by dispatch, and month by
 * month. Every figure comes from the server.
 */

const money = (n) => `${n < 0 ? '−' : ''}${fmtMoney(Math.abs(n || 0))}`;
const pct = (n) => (n === null || n === undefined ? '—' : `${n < 0 ? '−' : ''}${Math.abs(n).toLocaleString('en-IN', { maximumFractionDigits: 1 })}%`);
const fullDay = (day) => new Date(`${String(day).slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

const VIEWS = [
  { value: 'products', label: 'By product' },
  { value: 'dispatches', label: 'By dispatch' },
  { value: 'months', label: 'Month by month' },
];

/** One line of the statement: "Add" / "Less" in words, so the sign never rests on colour alone. */
function Line({ sign, label, hint, value, total, strong }) {
  return (
    <div className={cn('flex items-baseline justify-between gap-4 px-4 py-2.5 sm:px-6', total && 'border-t bg-muted/40', strong && 'bg-primary/5')}>
      <div className="min-w-0">
        <p className={cn('text-sm', (total || strong) && 'font-semibold')}>
          {sign && <span className="mr-2 inline-block w-10 text-xs font-semibold uppercase tracking-wider text-muted-foreground">{sign}</span>}
          {label}
        </p>
        {hint && <p className={cn('text-xs text-muted-foreground', sign && 'ml-12')}>{hint}</p>}
      </div>
      <p className={cn('shrink-0 tabular-nums', (total || strong) ? 'text-base font-semibold' : 'text-sm', strong && 'text-lg text-primary')}>{money(value)}</p>
    </div>
  );
}

export default function PlantCogs() {
  const [params, setParams] = useSearchParams();
  const from = params.get('from') || '';
  const to = params.get('to') || '';
  const view = VIEWS.some((v) => v.value === params.get('view')) ? params.get('view') : 'products';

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
    api.get('/pms/costing/cogs', { params: from && to ? { from, to } : {} })
      .then((res) => {
        if (!live) return;
        setData(res.data.data);
        setMeta(res.data.meta);
        setError('');
        setDraft(res.data.data.period);
        if (res.data.meta.preset === 'custom') setCustom(true);
      })
      .catch((err) => {
        if (!live) return;
        const message = apiError(err);
        setError(message);
        toast.error(message);
      })
      .finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [from, to, reload]);

  const go = (next) => {
    const q = { ...(from && to ? { from, to } : {}), ...(view !== 'products' ? { view } : {}), ...next };
    for (const k of Object.keys(q)) if (!q[k]) delete q[k];
    setParams(q, { replace: true });
  };
  const pick = (p) => { setCustom(false); go(p.key === 'this_month' ? { from: '', to: '' } : { from: p.from, to: p.to }); };
  const draftOk = draft.from && draft.to && draft.from <= draft.to && draft.to <= todayIst();

  const s = data?.statement;
  const nothing = s && !s.cogs && !s.opening && !s.closing && !s.made && !data.products.length;

  return (
    <div className="space-y-5">
      <PageHeader title="Cost of Goods Sold (COGS)" />

      {/* Period: everything below follows it. */}
      <div className="workspace-toolbar">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2" role="group" aria-label="Period">
          {(meta?.presets || []).map((p) => (
            <FilterChip key={p.key} active={!custom && meta.preset === p.key} onClick={() => pick(p)}>{p.label}</FilterChip>
          ))}
          {meta && <FilterChip active={custom} onClick={() => setCustom((v) => !v)}><CalendarRange className="h-3.5 w-3.5" /> Other dates</FilterChip>}
          {data && <span className="ml-1 text-sm text-muted-foreground">{fullDay(data.period.from)} – {fullDay(data.period.to)}</span>}
        </div>
        <Button asChild variant="outline" size="sm">
          <Link to={{ pathname: '/plant/costing', search: from && to ? '?' + new URLSearchParams({ from, to }) : '' }}>Other costing reports <ArrowRight className="h-4 w-4" /></Link>
        </Button>
        {custom && (
          <form onSubmit={(e) => { e.preventDefault(); if (draftOk) go({ from: draft.from, to: draft.to }); }} className="flex basis-full flex-wrap items-end gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="cogs-from">From</Label>
              <Input id="cogs-from" type="date" className="h-10 w-44" value={draft.from} max={draft.to || todayIst()} onChange={(e) => setDraft((d) => ({ ...d, from: e.target.value }))} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="cogs-to">To</Label>
              <Input id="cogs-to" type="date" className="h-10 w-44" value={draft.to} min={draft.from || undefined} max={todayIst()} onChange={(e) => setDraft((d) => ({ ...d, to: e.target.value }))} />
            </div>
            <Button type="submit" className="h-10" disabled={!draftOk}>Show</Button>
            {draft.from && draft.to && draft.from > draft.to && <p className="basis-full text-xs text-destructive" role="alert">The period ends before it starts.</p>}
            {draft.to > todayIst() && <p className="basis-full text-xs text-destructive" role="alert">Choose an end date on or before today.</p>}
          </form>
        )}
      </div>

      {error ? (
        <Card>
          <EmptyState icon={Scale} title="Could not load COGS" description={error}>
            <Button variant="outline" onClick={() => setReload((n) => n + 1)}><RefreshCw className="h-4 w-4" /> Try again</Button>
          </EmptyState>
        </Card>
      ) : !data ? (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-28 w-full rounded-xl" />)}</div>
          <Skeleton className="h-80 w-full rounded-xl" />
        </div>
      ) : nothing ? (
        <Card>
          <EmptyState icon={Send} title="No finished goods moved in this period" description="COGS counts once production posts a batch and the FG store dispatches. Pick other dates to see an earlier period." />
        </Card>
      ) : (
        <div className={cn('space-y-5 transition-opacity', loading && 'opacity-60')} aria-busy={loading}>
          <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
            <StatTile icon={Scale} label="Cost of goods sold" value={money(s.cogs)} hint={`${data.dispatches.length} dispatch${data.dispatches.length === 1 ? '' : 'es'} at what they cost to make`} />
            <StatTile icon={IndianRupee} tone="info" label="Sales (before GST)" value={money(s.sales)} hint={s.unpricedCost ? `${money(s.unpricedCost)} of cost has no order rate` : 'At the sales-order rates'} />
            <StatTile
              icon={Percent}
              tone={s.grossProfit < 0 ? 'destructive' : 'success'}
              label="Gross profit"
              value={money(s.grossProfit)}
              hint={s.gpPct === null ? 'No priced sales in this period' : `${pct(s.gpPct)} of sales · COGS is ${pct(s.cogsPct)}`}
            />
            <StatTile icon={Warehouse} tone="muted" label="Closing stock (SFG + FG)" value={money(s.closing)} hint={`Opening was ${money(s.opening)}`} />
          </div>

          <div className="grid gap-5 xl:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
            <Card className="self-start">
              <CardHeader className="pb-3">
                <CardTitle>COGS statement</CardTitle>
                <CardDescription>Finished goods only — loose and packed pouches, at cost.</CardDescription>
              </CardHeader>
              <CardContent className="p-0">
                <div className="divide-y border-t">
                  <Line label="Opening stock" hint={`On ${fullDay(data.period.from)}`} value={s.opening} />
                  {s.openingEntered !== 0 && <Line sign="Add" label="Opening stock entered" hint="Entered on the Opening Stock page in this period" value={s.openingEntered} />}
                  <Line sign="Add" label="Cost of production" hint="Pouches made by the batches posted" value={s.made} />
                  <Line sign="Add" label="Packing material" hint={s.boxes || s.pouchesPacked ? `Cartons, tape and leaflets used ${money(s.boxMaterial)}; boxes packed the old way ${money(s.boxes - s.pouchesPacked)}` : 'Cartons, tape and leaflets used at packing'} value={s.packing} />
                  <Line total label="Goods available" value={s.available} />
                  {s.wastage !== 0 && <Line sign="Less" label="Wastage" value={s.wastage} />}
                  {s.samples !== 0 && <Line sign="Less" label="Free samples" hint="A marketing cost, kept out of COGS" value={s.samples} />}
                  {s.count !== 0 && <Line sign={s.count > 0 ? 'Add' : 'Less'} label="Stock count difference" value={Math.abs(s.count)} />}
                  {s.other !== 0 && <Line sign={s.other > 0 ? 'Add' : 'Less'} label="Other entries" value={Math.abs(s.other)} />}
                  <Line sign="Less" label="Closing stock" hint={`On ${fullDay(data.period.to)}`} value={s.closing} />
                  <Line strong label="Cost of goods sold" value={s.cogs} />
                </div>
                <p className="px-4 py-3 text-xs text-muted-foreground sm:px-6">Read from the stock entries: the cost of the pouches dispatched plus the box material used. A box holds any pouches, mixed, so its cartons and tape are counted for the period, not product by product.</p>
              </CardContent>
            </Card>

            <Card className="min-w-0">
              <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 pb-3">
                <CardTitle>Where the cost went</CardTitle>
                <Segmented aria-label="Show" className="w-full sm:w-[24rem]" value={view} onChange={(v) => go({ view: v === 'products' ? '' : v })} options={VIEWS} />
              </CardHeader>
              <CardContent className="p-0">
                {view === 'products' && <ByProduct rows={data.products} total={s} />}
                {view === 'dispatches' && <ByDispatch rows={data.dispatches} />}
                {view === 'months' && <ByMonth rows={data.trend} />}
              </CardContent>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}

function ByProduct({ rows, total }) {
  if (!rows.length) return <EmptyState icon={Boxes} title="Nothing dispatched in this period" description="Products show here once packed pouches leave the FG store." />;
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className="pl-6">Product</TableHead>
          <TableHead className="text-right">Dispatched</TableHead>
          <TableHead className="text-right">Cost per unit</TableHead>
          <TableHead className="text-right">COGS</TableHead>
          <TableHead className="text-right">Share</TableHead>
          <TableHead className="text-right">Sales</TableHead>
          <TableHead className="pr-6 text-right">Gross profit</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((p) => (
          <TableRow key={p.item._id}>
            <TableCell className="pl-6">
              <p className="flex flex-wrap items-center gap-2 font-medium">{p.item.name} <TypeChip type={p.item.type} /></p>
              {p.item.code && <p className="font-mono text-xs text-muted-foreground">{p.item.code}</p>}
            </TableCell>
            <TableCell className="text-right tabular-nums">{fmtQty(p.qty, p.item.unit)}</TableCell>
            <TableCell className="text-right tabular-nums">{p.perUnit === null ? '—' : fmtMoney(p.perUnit, { paise: true })}</TableCell>
            <TableCell className="text-right font-semibold tabular-nums">{money(p.cogs)}</TableCell>
            <TableCell className="text-right tabular-nums text-muted-foreground">{pct(p.share)}</TableCell>
            <TableCell className="text-right tabular-nums">{p.sales === null ? <span className="text-muted-foreground">No rate</span> : money(p.sales)}</TableCell>
            <TableCell className="pr-6 text-right tabular-nums">
              {p.grossProfit === null ? '—' : <>{money(p.grossProfit)} <span className="block text-xs text-muted-foreground">{pct(p.gpPct)}</span></>}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
      <TableFooter>
        {total.boxMaterial > 0 && (
          <TableRow>
            <TableCell className="pl-6">
              <p className="font-medium">Cartons, tape and leaflets</p>
              <p className="text-xs text-muted-foreground">Box material used in the period — boxes hold mixed pouches, so it is not split by product</p>
            </TableCell>
            <TableCell />
            <TableCell />
            <TableCell className="text-right tabular-nums">{money(total.boxMaterial)}</TableCell>
            <TableCell />
            <TableCell />
            <TableCell className="pr-6" />
          </TableRow>
        )}
        <TableRow>
          <TableCell className="pl-6 font-semibold">Total</TableCell>
          <TableCell />
          <TableCell />
          <TableCell className="text-right font-semibold tabular-nums">{money(total.cogs)}</TableCell>
          <TableCell />
          <TableCell className="text-right font-semibold tabular-nums">{money(total.sales)}</TableCell>
          <TableCell className="pr-6 text-right font-semibold tabular-nums">{money(total.grossProfit)} <span className="block text-xs font-normal text-muted-foreground">{pct(total.gpPct)}</span></TableCell>
        </TableRow>
      </TableFooter>
    </Table>
  );
}

function ByDispatch({ rows }) {
  if (!rows.length) return <EmptyState icon={Send} title="No dispatch in this period" description="Every dispatch from the FG store shows here with what its pouches cost." />;
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className="pl-6">Date</TableHead>
          <TableHead>Dispatch</TableHead>
          <TableHead>Customer</TableHead>
          <TableHead>What went</TableHead>
          <TableHead className="text-right">COGS</TableHead>
          <TableHead className="text-right">Sales</TableHead>
          <TableHead className="pr-6 text-right">Gross profit</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((d) => (
          <TableRow key={d._id}>
            <TableCell className="whitespace-nowrap pl-6 tabular-nums">{fullDay(d.day)}</TableCell>
            <TableCell className="whitespace-nowrap">
              <Link to={`/plant/outs/${d._id}`} className="font-mono text-sm font-semibold text-primary hover:underline">{d.number}</Link>
              {d.cancelled && <span className="ml-2 text-xs text-muted-foreground">(cancelled)</span>}
            </TableCell>
            <TableCell>
              <p className="font-medium">{d.party}</p>
              {d.orderNo && <p className="text-xs text-muted-foreground">Order {d.orderNo}</p>}
            </TableCell>
            <TableCell className="max-w-[16rem] text-sm text-muted-foreground">{d.items.map((i) => `${i.name} ${fmtQty(i.qty, i.unit)}`).join(', ')}</TableCell>
            <TableCell className="text-right font-semibold tabular-nums">{money(d.cogs)}</TableCell>
            <TableCell className="text-right tabular-nums">{d.sales === null ? <span className="text-muted-foreground">No rate</span> : money(d.sales)}</TableCell>
            <TableCell className="pr-6 text-right tabular-nums">{d.grossProfit === null ? '—' : <>{money(d.grossProfit)} <span className="block text-xs text-muted-foreground">{pct(d.gpPct)}</span></>}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function ByMonth({ rows }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className="pl-6">Month</TableHead>
          <TableHead className="text-right">Opening stock</TableHead>
          <TableHead className="text-right">Production + packing</TableHead>
          <TableHead className="text-right">Closing stock</TableHead>
          <TableHead className="text-right">COGS</TableHead>
          <TableHead className="text-right">Sales</TableHead>
          <TableHead className="pr-6 text-right">Gross profit</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((m) => (
          <TableRow key={m.month}>
            <TableCell className="pl-6 font-medium">{m.label}</TableCell>
            <TableCell className="text-right tabular-nums">{money(m.opening)}</TableCell>
            <TableCell className="text-right tabular-nums">{money(m.made + m.packing + m.openingEntered)}</TableCell>
            <TableCell className="text-right tabular-nums">{money(m.closing)}</TableCell>
            <TableCell className="text-right font-semibold tabular-nums">{money(m.cogs)}</TableCell>
            <TableCell className="text-right tabular-nums">{money(m.sales)}</TableCell>
            <TableCell className="pr-6 text-right tabular-nums">{m.sales ? <>{money(m.grossProfit)} <span className="block text-xs text-muted-foreground">{pct(m.gpPct)}</span></> : '—'}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

import { Fragment, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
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
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Chip, FilterChip, Segmented } from '@/components/plant/PlantBits';
import StatTile from '@/components/plant/StatTile';
import LoadError from '@/components/plant/LoadError';
import { CalendarRange, ChevronDown, ChevronRight, Flame, Info, Layers, Receipt, Scale, TriangleAlert, TrendingDown, TrendingUp } from 'lucide-react';

/**
 * Cost of production (COP) for management: each batch's recipe (BOM) cost
 * against what it actually used, batch by batch and product by product, for
 * any period, valued at the rate management chooses.
 */

const BASES = [
  { value: 'average', label: 'Average cost', hint: 'What was paid on average for each item in this period.' },
  { value: 'lowest', label: 'Lowest cost', hint: 'The lowest rate paid for each item in this period.' },
  { value: 'highest', label: 'Highest cost', hint: 'The highest rate paid for each item in this period.' },
  { value: 'last', label: 'Last purchase cost', hint: 'The last rate paid for each item, up to the end of this period.' },
];

const money = (n) => `${n < 0 ? '−' : ''}${fmtMoney(Math.abs(n || 0))}`;
const perKg = (n) => (n ? `${fmtMoney(n, { paise: true })}` : '—');
const fullDay = (day) => new Date(`${String(day).slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const shortDay = (day) => new Date(`${String(day).slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', timeZone: 'UTC' });

/** "+₹1.20 (2.3%)" — over the recipe in red, under it in green. */
function Diff({ value, pct, kg }) {
  if (value === null || value === undefined) return <span className="text-muted-foreground">—</span>;
  const over = value > 0.004;
  const under = value < -0.004;
  return (
    <span className={cn('tabular-nums', over && 'text-destructive', under && 'text-emerald-700 dark:text-emerald-400')}>
      {over ? '+' : under ? '−' : ''}{kg ? fmtMoney(Math.abs(value), { paise: true }) : fmtMoney(Math.abs(value))}
      {pct !== null && pct !== undefined && <span className="ml-1 text-xs">({Math.abs(pct).toLocaleString('en-IN', { maximumFractionDigits: 1 })}%)</span>}
    </span>
  );
}

const SOURCE = {
  period: 'bought in this period',
  before: 'not bought in this period — last purchase rate',
  book: 'never bought — value it is carried at in stock',
  none: 'no rate found',
};

export default function PlantCop() {
  const [params, setParams] = useSearchParams();
  const from = params.get('from') || '';
  const to = params.get('to') || '';
  const basis = BASES.some((b) => b.value === params.get('basis')) ? params.get('basis') : 'average';

  const [data, setData] = useState(null);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [custom, setCustom] = useState(false);
  const [draft, setDraft] = useState({ from: '', to: '' });
  const [open, setOpen] = useState({});
  const [showRates, setShowRates] = useState(false);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError('');
    api.get('/pms/costing/cop', { params: { ...(from && to ? { from, to } : {}), basis } })
      .then((res) => {
        if (!live) return;
        setData(res.data.data);
        setMeta(res.data.meta);
        setError('');
        setDraft(res.data.data.period);
        if (res.data.meta.preset === 'custom') setCustom(true);
      })
      .catch((err) => live && setError(apiError(err)))
      .finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [from, to, basis, reload]);

  const go = (next) => {
    const q = { ...(from && to ? { from, to } : {}), basis, ...next };
    if (!q.from || !q.to) { delete q.from; delete q.to; }
    if (q.basis === 'average') delete q.basis;
    setParams(q, { replace: true });
  };
  const pick = (p) => { setCustom(false); go(p.key === 'this_month' ? { from: '', to: '' } : { from: p.from, to: p.to }); };
  const draftOk = draft.from && draft.to && draft.from <= draft.to && draft.to <= todayIst();
  const showCustom = (e) => { e.preventDefault(); if (draftOk) go({ from: draft.from, to: draft.to }); };

  const t = data?.total;
  const chosen = BASES.find((b) => b.value === basis);

  return (
    <div>
      <PageHeader title="Cost of Production (COP)" description="What each batch should have cost by its recipe (BOM), against what it actually used." />

      {/* Period and rate: everything below follows these two. */}
      <div className="workspace-toolbar mb-4 print:hidden">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2" role="group" aria-label="Period">
          {(meta?.presets || []).map((p) => (
            <FilterChip key={p.key} active={!custom && meta.preset === p.key} onClick={() => pick(p)}>{p.label}</FilterChip>
          ))}
          {meta && <FilterChip active={custom} onClick={() => setCustom((v) => !v)}><CalendarRange className="h-3.5 w-3.5" /> Other dates</FilterChip>}
          {data && <span className="ml-1 text-sm text-muted-foreground">{fullDay(data.period.from)} – {fullDay(data.period.to)}</span>}
        </div>
        {custom && (
          <form onSubmit={showCustom} className="flex basis-full flex-wrap items-end gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="cop-from">From</Label>
              <Input id="cop-from" type="date" className="h-10 w-44" value={draft.from} max={draft.to || todayIst()} onChange={(e) => setDraft((d) => ({ ...d, from: e.target.value }))} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="cop-to">To</Label>
              <Input id="cop-to" type="date" className="h-10 w-44" value={draft.to} min={draft.from || undefined} max={todayIst()} onChange={(e) => setDraft((d) => ({ ...d, to: e.target.value }))} />
            </div>
            <Button type="submit" className="h-10" disabled={!draftOk}>Show</Button>
            {draft.from && draft.to && draft.from > draft.to && <p className="basis-full text-xs text-destructive" role="alert">The period ends before it starts.</p>}
            {draft.to > todayIst() && <p className="basis-full text-xs text-destructive" role="alert">Choose an end date on or before today.</p>}
          </form>
        )}
        <div className="basis-full border-t pt-3">
          <p className="eyebrow mb-2">Rate to use for each item</p>
          <Segmented aria-label="Rate to use" className="max-w-3xl [&_button]:whitespace-nowrap" value={basis} onChange={(v) => go({ basis: v })} options={BASES} />
          <p className="mt-1.5 text-xs text-muted-foreground">{chosen.hint} The recipe and the actual are both valued at this rate, so the difference is only what was used over or under the recipe.</p>
        </div>
      </div>

      {error ? (
        <LoadError what="the cost of production" error={error} onRetry={() => setReload((n) => n + 1)} />
      ) : !data ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-28 w-full rounded-xl" />)}</div>
          <Skeleton className="h-72 w-full rounded-xl" />
        </div>
      ) : data.batches.length === 0 ? (
        <Card>
          <EmptyState icon={Flame} title="No batch was finished in this period" description="A batch counts here once its production form is posted. Pick other dates to see earlier batches." />
        </Card>
      ) : (
        <div className={cn('space-y-4 transition-opacity', loading && 'opacity-60')} aria-busy={loading}>
          <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
            <StatTile icon={Layers} label="Batches" value={fmtQty(t.batches)} hint={`${fmtQty(t.filledKg, 'kg')} filled · ${fmtQty(t.pouches)} good pouches`} />
            <StatTile icon={Receipt} tone="info" label="Recipe (BOM) cost" value={money(t.bomCost)} hint={`${perKg(t.bomPerKg)} per kg`} />
            <StatTile icon={Scale} tone="muted" label="Actual cost" value={money(t.actualCost)} hint={`${perKg(t.actualPerKg)} per kg`} />
            <StatTile
              icon={t.diffPerKg > 0.004 ? TrendingUp : TrendingDown}
              label="Actual over recipe, per kg"
              value={t.diffPerKg === null ? '—' : `${t.diffPerKg > 0 ? '+' : t.diffPerKg < 0 ? '−' : ''}${fmtMoney(Math.abs(t.diffPerKg), { paise: true })}`}
              tone={t.diffPerKg > 0.004 ? 'destructive' : t.diffPerKg < -0.004 ? 'success' : 'muted'}
              hint={t.diffPct === null ? 'Nothing to compare' : `${Math.abs(t.diffPct).toLocaleString('en-IN', { maximumFractionDigits: 1 })}% ${t.diffPerKg > 0 ? 'more' : 'less'} than the recipe`}
            />
          </div>

          {data.notes.length > 0 && (
            <div className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200 print:hidden">
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <p>
                {data.notes.length === 1 ? `${data.notes[0].item.name} was` : `${data.notes.length} items were`} not bought in this period, so {data.notes.length === 1 ? 'its' : 'their'} rate comes from an earlier purchase or the stock value.{' '}
                <button type="button" className="font-medium underline" onClick={() => setShowRates(true)}>See the rates used</button>
              </p>
            </div>
          )}

          <Card>
            <CardHeader className="pb-3">
              <CardTitle>Product-wise summary</CardTitle>
              <CardDescription>Every batch of one product added together.{data.products.some((p) => p.loose) ? ' What is made for other recipes is costed again inside the products that use it, so it is left out of the totals.' : ''}</CardDescription>
            </CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-6">Product no.</TableHead>
                    <TableHead>Product</TableHead>
                    <TableHead>BOM ID</TableHead>
                    <TableHead className="text-right">Batches</TableHead>
                    <TableHead className="text-right">Kg filled</TableHead>
                    <TableHead className="text-right">BOM cost</TableHead>
                    <TableHead className="text-right">Actual cost</TableHead>
                    <TableHead className="text-right">BOM per kg</TableHead>
                    <TableHead className="text-right">Actual per kg</TableHead>
                    <TableHead className="pr-6 text-right">Difference per kg</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.products.map((p) => (
                    <TableRow key={p.product.root}>
                      <TableCell className="pl-6 font-mono text-sm font-semibold">{p.product.code || '—'}</TableCell>
                      <TableCell className="font-medium">{p.product.name}{p.loose && <span className="block text-xs font-normal text-muted-foreground">For other recipes — not in the totals</span>}</TableCell>
                      <TableCell className="font-mono text-xs">{p.product.recipes.join(', ')}</TableCell>
                      <TableCell className="text-right tabular-nums">{p.batches}</TableCell>
                      <TableCell className="text-right tabular-nums">{fmtQty(p.filledKg)}</TableCell>
                      <TableCell className="text-right tabular-nums">{money(p.bomCost)}</TableCell>
                      <TableCell className="text-right tabular-nums">{money(p.actualCost)}</TableCell>
                      <TableCell className="text-right tabular-nums">{perKg(p.bomPerKg)}</TableCell>
                      <TableCell className="text-right font-semibold tabular-nums">{perKg(p.actualPerKg)}</TableCell>
                      <TableCell className="pr-6 text-right"><Diff value={p.diffPerKg} pct={p.diffPct} kg /></TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle>Batch-wise summary</CardTitle>
              <CardDescription>Click a batch to see each item: what the recipe allowed, what was used, and what the difference cost.</CardDescription>
            </CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-6">Date</TableHead>
                    <TableHead>Batch no.</TableHead>
                    <TableHead>Product</TableHead>
                    <TableHead className="text-right">Quantity</TableHead>
                    <TableHead className="text-right">BOM cost</TableHead>
                    <TableHead className="text-right">Actual cost</TableHead>
                    <TableHead className="text-right">BOM per kg</TableHead>
                    <TableHead className="text-right">Actual per kg</TableHead>
                    <TableHead className="pr-6 text-right">BOM vs actual</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.batches.map((b) => {
                    const isOpen = Boolean(open[b._id]);
                    return (
                      <Fragment key={b._id}>
                        <TableRow
                          className="cursor-pointer"
                          onClick={() => setOpen((o) => ({ ...o, [b._id]: !o[b._id] }))}
                          aria-expanded={isOpen}
                        >
                          <TableCell className="pl-6 whitespace-nowrap">
                            <button type="button" aria-expanded={isOpen} aria-label={`Batch ${b.number} cost details`} className="inline-flex min-h-9 items-center gap-1.5 hover:text-primary">
                              {isOpen ? <ChevronDown className="h-4 w-4 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 text-muted-foreground" />}
                              {shortDay(b.date)}
                            </button>
                          </TableCell>
                          <TableCell>
                            <Link to={`/plant/batches/${b._id}`} onClick={(e) => e.stopPropagation()} className="font-mono text-sm font-semibold hover:underline">{b.number}</Link>
                          </TableCell>
                          <TableCell>{b.product.name}</TableCell>
                          <TableCell className="text-right tabular-nums">
                            {fmtQty(b.filledKg, 'kg')}
                            <span className="block text-xs text-muted-foreground">{b.loose ? 'kept loose' : `${fmtQty(b.pouches)} good pouches`}</span>
                          </TableCell>
                          <TableCell className="text-right tabular-nums">{money(b.bomCost)}</TableCell>
                          <TableCell className="text-right tabular-nums">{money(b.actualCost)}</TableCell>
                          <TableCell className="text-right tabular-nums">{perKg(b.bomPerKg)}</TableCell>
                          <TableCell className="text-right font-semibold tabular-nums">{perKg(b.actualPerKg)}</TableCell>
                          <TableCell className="pr-6 text-right"><Diff value={b.diffPerKg} pct={b.diffPct} kg /></TableCell>
                        </TableRow>
                        {isOpen && (
                          <TableRow className="bg-muted/30 hover:bg-muted/30">
                            <TableCell colSpan={9} className="px-6 py-3">
                              <p className="mb-2 text-xs text-muted-foreground">
                                {fmtQty(b.plannedKg, 'kg')} cooked · the recipe expects {fmtQty(b.expectedKg, 'kg')} filled, {fmtQty(b.filledKg, 'kg')} was filled.
                              </p>
                              <table className="w-full text-sm">
                                <thead>
                                  <tr className="text-left text-xs text-muted-foreground">
                                    <th className="py-1 font-medium">Item</th>
                                    <th className="py-1 text-right font-medium">Recipe qty</th>
                                    <th className="py-1 text-right font-medium">Used</th>
                                    <th className="py-1 text-right font-medium">Rate</th>
                                    <th className="py-1 text-right font-medium">Recipe ₹</th>
                                    <th className="py-1 text-right font-medium">Actual ₹</th>
                                    <th className="py-1 text-right font-medium">Difference</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y">
                                  {b.lines.map((l) => (
                                    <tr key={l.item._id}>
                                      <td className="py-1.5">{l.item.name}</td>
                                      <td className="py-1.5 text-right tabular-nums">{fmtQty(l.bomQty, l.item.unit)}</td>
                                      <td className="py-1.5 text-right tabular-nums">{fmtQty(l.actualQty, l.item.unit)}</td>
                                      <td className="py-1.5 text-right tabular-nums">{fmtMoney(l.rate, { paise: true })}</td>
                                      <td className="py-1.5 text-right tabular-nums">{money(l.bomValue)}</td>
                                      <td className="py-1.5 text-right tabular-nums">{money(l.actualValue)}</td>
                                      <td className="py-1.5 text-right"><Diff value={l.diffValue} /></td>
                                    </tr>
                                  ))}
                                  {b.making > 0 && (
                                    <tr>
                                      <td className="py-1.5">Making cost</td>
                                      <td colSpan={3} className="py-1.5 text-right text-xs text-muted-foreground">per cooked kg, from Plant Settings</td>
                                      <td className="py-1.5 text-right tabular-nums">{money(b.making)}</td>
                                      <td className="py-1.5 text-right tabular-nums">{money(b.making)}</td>
                                      <td className="py-1.5 text-right text-muted-foreground">—</td>
                                    </tr>
                                  )}
                                </tbody>
                              </table>
                            </TableCell>
                          </TableRow>
                        )}
                      </Fragment>
                    );
                  })}
                </TableBody>
                <TableFooter>
                  <TableRow>
                    <TableCell className="pl-6 font-semibold" colSpan={3}>Total · {t.batches} batch{t.batches === 1 ? '' : 'es'}</TableCell>
                    <TableCell className="text-right font-semibold tabular-nums">{fmtQty(t.filledKg, 'kg')}</TableCell>
                    <TableCell className="text-right font-semibold tabular-nums">{money(t.bomCost)}</TableCell>
                    <TableCell className="text-right font-semibold tabular-nums">{money(t.actualCost)}</TableCell>
                    <TableCell className="text-right font-semibold tabular-nums">{perKg(t.bomPerKg)}</TableCell>
                    <TableCell className="text-right font-semibold tabular-nums">{perKg(t.actualPerKg)}</TableCell>
                    <TableCell className="pr-6 text-right font-semibold"><Diff value={t.diffPerKg} pct={t.diffPct} kg /></TableCell>
                  </TableRow>
                </TableFooter>
              </Table>
            </CardContent>
          </Card>

          <Card>
            <button
              type="button" aria-expanded={showRates} onClick={() => setShowRates((v) => !v)}
              className="flex w-full items-center justify-between px-6 py-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring print:hidden"
            >
              <span>
                <span className="block font-semibold">Rates used</span>
                <span className="block text-sm text-muted-foreground">The {chosen.label.toLowerCase()} of each item, and where it came from.</span>
              </span>
              <ChevronDown className={cn('h-5 w-5 text-muted-foreground transition-transform', showRates && 'rotate-180')} />
            </button>
            {showRates && (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-6">Item</TableHead>
                    <TableHead className="text-right">Rate</TableHead>
                    <TableHead className="pr-6">Where it came from</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.rates.map((r) => (
                    <TableRow key={r.item._id}>
                      <TableCell className="pl-6 font-medium">{r.item.name}</TableCell>
                      <TableCell className="text-right tabular-nums">{r.rate > 0 ? `${fmtMoney(r.rate, { paise: true })}/${r.item.unit}` : '—'}</TableCell>
                      <TableCell className="pr-6">
                        {r.from === 'period'
                          ? <span className="text-muted-foreground">{SOURCE.period}</span>
                          : <Chip tone={r.from === 'none' ? 'bad' : 'warn'}>{SOURCE[r.from]}{r.from === 'before' && r.lastDay ? ` (${fullDay(r.lastDay)})` : ''}</Chip>}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </Card>

          <p className="flex items-start gap-2 text-xs text-muted-foreground">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              Cost = raw material + empty pouches + making cost. BOM per kg is on the kg the recipe expects to fill (kilos cooked less its expected loss);
              actual per kg is on the kg actually filled. The recipe allows one empty pouch per pouch filled. Only posted batches count. The other costing reports are under{' '}
              <Link to="/plant/costing" className="font-medium underline">Costing Reports</Link>.
            </span>
          </p>
        </div>
      )}
    </div>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import api, { apiError } from '@/lib/api';
import { cn, formatDate } from '@/lib/utils';
import { ITEM_TYPE_LABELS, fmtMoney, fmtQty, locationLabel, todayIst } from '@/lib/plant';
import PageHeader from '@/components/plant/PlantHeader';
import EmptyState from '@/components/shared/EmptyState';
import Pagination from '@/components/shared/Pagination';
import ConfirmDialog from '@/components/shared/ConfirmDialog';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ActionBar, BackLink, Chip, ExpiryChip, Field, FilterChip, NumberField, PaperStatus, Segmented, TypeChip } from '@/components/plant/PlantBits';
import ItemPicker from '@/components/plant/ItemPicker';
import NoteDialog from '@/components/plant/NoteDialog';
import LoadError, { RecordError } from '@/components/plant/LoadError';
import { Check, ChevronRight, ClipboardList, Info, ListChecks, Loader2, Plus, RotateCcw, Scale, Search, Trash2, TriangleAlert, X } from 'lucide-react';

/** Item types a place holds — what can be found there and added to a sheet. */
const PLACE_TYPES = { rm_store: ['rm', 'pm'], sfg_store: ['sfg'], fg_store: ['sfg', 'fg'], floor: ['rm', 'pm'] }; // FG store: packed pouches
const BLIND = ['counting', 'recount'];
const counted = (l) => l.countQty !== null && l.countQty !== undefined;

/**
 * A count read three ways: by count (quantities), at purchase cost (what was
 * paid — for pouches and boxes, what they cost to make) and at selling price
 * (pouches and boxes only, at the price set on each item). Money is shown only
 * to the desks that see it.
 */
const BY_OPTIONS = [
  { value: 'count', label: 'By count' },
  { value: 'cost', label: 'Purchase cost' },
  { value: 'price', label: 'Selling price' },
];
const byFrom = (params) => (['cost', 'price'].includes(params.get('by')) ? params.get('by') : 'count');
const BY_WORDS = { cost: 'at purchase cost', price: 'at selling price' };
/** The places that hold what is sold; raw and packing material has no selling price. */
const SOLD_PLACES = ['sfg_store', 'fg_store'];
function BySwitch({ value, onChange, className }) {
  return <Segmented aria-label="Show the count" className={cn('w-full sm:w-[26rem] [&_button]:whitespace-nowrap', className)} value={value} onChange={onChange} options={BY_OPTIONS} />;
}
const lines = (n) => `${n} line${n === 1 ? '' : 's'}`;

// ---------------------------------------------------------------------------
// Starting a count
// ---------------------------------------------------------------------------

/** Pick the place; the sheet lists what the book holds there, without the quantities. */
function StartCountDialog({ open, onOpenChange, places }) {
  const navigate = useNavigate();
  const [place, setPlace] = useState('');
  const [scope, setScope] = useState('all');
  const [picked, setPicked] = useState([]);
  const [date, setDate] = useState(todayIst());
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    const free = places.filter((p) => p.mine && !p.open);
    setPlace(free.length === 1 ? free[0].key : '');
    setScope('all'); setPicked([]); setDate(todayIst()); setNote(''); setError('');
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const scopes = [
    { value: 'all', label: 'Everything' },
    ...(place === 'rm_store' ? [{ value: 'rm', label: 'Raw' }, { value: 'pm', label: 'Packing' }] : []),
    { value: 'pick', label: 'A few items' },
  ];

  const submit = async (e) => {
    e.preventDefault();
    if (!place) return setError('Choose the place you are counting');
    if (scope === 'pick' && picked.length === 0) return setError('Pick at least one item to count');
    setBusy(true);
    try {
      const res = await api.post('/pms/counts', {
        location: place, date, note: note.trim(),
        types: ['rm', 'pm'].includes(scope) ? [scope] : [],
        items: scope === 'pick' ? picked.map((i) => i._id) : [],
      });
      toast.success(res.data.message);
      onOpenChange(false);
      return navigate(`/plant/counts/${res.data.data._id}`);
    } catch (err) {
      return setError(apiError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Start a stock count</DialogTitle>
          <DialogDescription>Count when nothing is moving — after the day&rsquo;s issues and before the next. The sheet lists every item and batch, not how much the book says.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div role="radiogroup" aria-label="Place to count" className="grid gap-2">
            {places.map((p) => {
              const off = !p.mine || Boolean(p.open);
              const active = place === p.key;
              return (
                <button
                  key={p.key} type="button" role="radio" aria-checked={active} disabled={off}
                  onClick={() => { setPlace(p.key); setScope('all'); setPicked([]); setError(''); }}
                  className={cn(
                    'flex min-h-14 items-center justify-between gap-3 rounded-lg border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    active ? 'border-primary bg-primary/5' : 'border-input bg-card hover:border-primary/40',
                    off && 'cursor-not-allowed opacity-60 hover:border-input'
                  )}
                >
                  <span>
                    <span className="block text-sm font-semibold">{p.label}</span>
                    <span className="block text-xs text-muted-foreground">
                      {p.open ? `${p.open} is still open here` : !p.mine ? 'Counted by another desk' : p.lines ? `${lines(p.lines)} on the book` : 'The book shows nothing here'}
                    </span>
                  </span>
                  <span className={cn('flex h-5 w-5 shrink-0 items-center justify-center rounded-full border', active ? 'border-primary bg-primary text-primary-foreground' : 'border-input')}>
                    {active && <Check className="h-3 w-3" />}
                  </span>
                </button>
              );
            })}
          </div>
          {place && (
            <Field label="What are you counting?" hint={scope === 'all' ? 'The whole place — the month-end count.' : scope === 'pick' ? 'A quick check of a few items — the weekly count.' : undefined}>
              <Segmented aria-label="What to count" value={scope} onChange={(v) => { setScope(v); setError(''); }} options={scopes} />
            </Field>
          )}
          {place && scope === 'pick' && (
            <div className="space-y-2">
              <label htmlFor="cnt-pick" className="sr-only">Add an item to count</label>
              <ItemPicker id="cnt-pick" reveal types={PLACE_TYPES[place]} value={null} exclude={picked.map((i) => i._id)} placeholder="Search an item to add…"
                onChange={(item) => { if (item) { setPicked((ps) => (ps.some((p) => p._id === item._id) ? ps : [...ps, item])); setError(''); } }} />
              {picked.length > 0 && (
                <ul className="flex flex-wrap gap-1.5" aria-label="Items to count">
                  {picked.map((i) => (
                    <li key={i._id} className="inline-flex max-w-full items-center gap-1 rounded-full border bg-muted/60 py-0.5 pl-3 pr-1 text-sm">
                      <span className="truncate">{i.name}</span>
                      <button type="button" aria-label={`Remove ${i.name}`} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        onClick={() => setPicked((ps) => ps.filter((p) => p._id !== i._id))}>
                        <X className="h-4 w-4" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <Field label="Count day" htmlFor="cnt-date" required>
              <Input id="cnt-date" type="date" className="h-11 sm:h-10" value={date} max={todayIst()} onChange={(e) => setDate(e.target.value)} />
            </Field>
            <Field label="Note" htmlFor="cnt-start-note" hint="Optional.">
              <Input id="cnt-start-note" className="h-11 sm:h-10" value={note} maxLength={300} autoComplete="off" placeholder="e.g. Month-end count" onChange={(e) => setNote(e.target.value)} />
            </Field>
          </div>
          {error && <p className="text-xs text-destructive" role="alert">{error}</p>}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" className="h-11 sm:h-10" onClick={() => onOpenChange(false)}>Not now</Button>
            <Button type="submit" className="h-11 sm:h-10" disabled={busy}>{busy && <Loader2 className="h-4 w-4 animate-spin" />} Start counting</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

/** "2 short · 1 over" for a sheet that has been handed in. */
function ResultChips({ short, over }) {
  if (short === undefined) return null;
  if (!short && !over) return <Chip tone="good" icon={Check}>Matched the book</Chip>;
  return (
    <>
      {short > 0 && <Chip tone="bad">{short} short</Chip>}
      {over > 0 && <Chip tone="info">{over} over</Chip>}
    </>
  );
}

// ---------------------------------------------------------------------------
// Variance report
// ---------------------------------------------------------------------------

const signedMoney = (v) => (v ? `${v < 0 ? '−' : '+'}${fmtMoney(Math.abs(v))}` : fmtMoney(0));
const signedQty = (d, unit) => (d ? `${d < 0 ? '−' : '+'}${fmtQty(Math.abs(d), unit)}` : '—');
/** An item's total over the months: one found short as often as over nets to nothing, which is still a figure. */
const netQty = (d, unit) => (d ? signedQty(d, unit) : fmtQty(0, unit));
const offWords = (c) => [c.short ? `${c.short} short` : '', c.over ? `${c.over} over` : ''].filter(Boolean).join(' · ');

/** One store in one month: what the counts found there. */
function PlaceCell({ cell, by, place }) {
  if (!cell.counts) return <span className="text-muted-foreground">—</span>;
  if (!cell.off) return <span className="text-muted-foreground">Matched</span>;
  const net = by === 'price' ? cell.netSale : cell.netValue;
  const money = by !== 'count' && net !== undefined && (by !== 'price' || SOLD_PLACES.includes(place));
  return (
    <span>
      {money && <span className={cn('block font-semibold tabular-nums', net < 0 && 'text-destructive')}>{signedMoney(net)}</span>}
      <span className={cn('block tabular-nums', money ? 'text-xs text-muted-foreground' : 'font-medium')}>{offWords(cell)}</span>
    </span>
  );
}

/**
 * What the approved counts found, by store, item and month: where the book
 * and the shelf keep drifting apart, and on what.
 */
function Variance({ by: wanted, onBy }) {
  const [span, setSpan] = useState(6);
  const [data, setData] = useState(null);
  const [showCost, setShowCost] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let live = true;
    setLoading(true);
    api.get('/pms/counts/variance', { params: { months: span } })
      .then((res) => { if (!live) return; setData(res.data.data); setShowCost(Boolean(res.data.meta?.showCost)); setError(''); })
      .catch((err) => { if (!live) return; const message = apiError(err); setError(message); toast.error(message); })
      .finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [span, reload]);

  // The switch waits for the report: only then is it known whether this desk sees money.
  const picker = (
    <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
      {showCost && <BySwitch value={wanted} onChange={onBy} />}
      <Segmented aria-label="How far back" className="sm:w-80" value={span} onChange={setSpan}
        options={[{ value: 3, label: '3 months' }, { value: 6, label: '6 months' }, { value: 12, label: '12 months' }]} />
    </div>
  );
  if (error && !loading) return <div>{picker}<LoadError what="the variance report" error={error} onRetry={() => setReload((n) => n + 1)} /></div>;
  if (!data) return <div>{picker}<div className="space-y-3">{[0, 1].map((i) => <Skeleton key={i} className="h-40 w-full" />)}</div></div>;

  const { months, places, items, total } = data;
  const counted = places.filter((p) => p.counts > 0);
  const by = showCost ? wanted : 'count';
  const netOf = (x) => (by === 'price' ? x.netSale : x.netValue);
  const itemMoney = (r) => (by === 'price' ? r.sale : r.value);
  // At selling price the largest sale value comes first; the rest keep the report's order.
  const shown = by === 'price' ? [...items].sort((x, y) => Math.abs(y.sale || 0) - Math.abs(x.sale || 0)) : items;
  const short = (m) => m.label.split(' ')[0].slice(0, 3);

  return (
    <div className={cn('transition-opacity', loading && 'opacity-60')}>
      {picker}
      {total.counts === 0 ? (
        <Card>
          <EmptyState icon={Scale} title="No approved count in these months" description="Once a count is approved, what it found shows here by store, item and month." />
        </Card>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
            <div className="rounded-xl border bg-card px-4 py-3">
              <p className="text-xs text-muted-foreground">Counts approved</p>
              <p className="mt-0.5 text-2xl font-semibold tabular-nums">{total.counts}</p>
              <p className="text-xs text-muted-foreground">{lines(total.counted)} counted</p>
            </div>
            <div className="rounded-xl border bg-card px-4 py-3">
              <p className="text-xs text-muted-foreground">Lines off the book</p>
              <p className="mt-0.5 text-2xl font-semibold tabular-nums">{total.off}</p>
              <p className="text-xs text-muted-foreground">{total.off ? offWords(total) : 'Every line matched'}</p>
            </div>
            {by !== 'count' && (
              <div className="col-span-2 rounded-xl border bg-card px-4 py-3 lg:col-span-1">
                <p className="text-xs text-muted-foreground">Net difference, {BY_WORDS[by]}</p>
                <p className={cn('mt-0.5 text-2xl font-semibold tabular-nums', netOf(total) < 0 && 'text-destructive')}>{signedMoney(netOf(total))}</p>
                <p className="text-xs text-muted-foreground">
                  Short {fmtMoney(by === 'price' ? total.lossSale : total.lossValue)} · over {fmtMoney(by === 'price' ? total.gainSale : total.gainValue)}
                  {by === 'price' ? ' · pouches and boxes only' : ''}
                </p>
              </div>
            )}
          </div>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle>By store</CardTitle>
              <CardDescription>{by !== 'count' ? `Net difference ${BY_WORDS[by]} each month: a minus is stock the count did not find.` : 'How many lines each month\u2019s counts found short or over.'}</CardDescription>
            </CardHeader>
            <CardContent className="p-0">
              <div className="hidden overflow-x-auto border-t md:block">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Store</TableHead>
                      {months.map((m) => <TableHead key={m.month} className="whitespace-nowrap text-right" title={m.label}>{short(m)}</TableHead>)}
                      <TableHead className="whitespace-nowrap text-right">All</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {places.map((p) => (
                      <TableRow key={p.key}>
                        <TableCell className="whitespace-nowrap font-medium">{p.label}</TableCell>
                        {p.months.map((c) => <TableCell key={c.month} className="whitespace-nowrap text-right align-top text-sm"><PlaceCell cell={c} by={by} place={p.key} /></TableCell>)}
                        <TableCell className="whitespace-nowrap text-right align-top text-sm"><PlaceCell cell={p} by={by} place={p.key} /></TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <ul className="divide-y border-t md:hidden">
                {(counted.length ? counted : places).map((p) => (
                  <li key={p.key} className="px-4 py-3">
                    <div className="flex items-start justify-between gap-3">
                      <p className="font-medium">{p.label}</p>
                      <div className="text-right text-sm"><PlaceCell cell={p} by={by} place={p.key} /></div>
                    </div>
                    <ul className="mt-1.5 space-y-1">
                      {p.months.filter((c) => c.counts > 0).map((c) => (
                        <li key={c.month} className="flex items-baseline justify-between gap-3 text-xs text-muted-foreground">
                          <span>{months.find((m) => m.month === c.month)?.label}</span>
                          <span className="text-right tabular-nums">{c.off ? `${by !== 'count' && (by !== 'price' || SOLD_PLACES.includes(p.key)) ? `${signedMoney(netOf(c))} · ` : ''}${offWords(c)}` : 'Matched'}</span>
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle>By item</CardTitle>
              <CardDescription>{items.length ? 'The items the counts keep finding short or over, the largest first.' : 'Every counted line matched the book in these months.'}</CardDescription>
            </CardHeader>
            {items.length > 0 && (
              <CardContent className="p-0">
                <div className="hidden overflow-x-auto border-t md:block">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Item</TableHead>
                        <TableHead>Store</TableHead>
                        {months.map((m) => <TableHead key={m.month} className="whitespace-nowrap text-right" title={m.label}>{short(m)}</TableHead>)}
                        <TableHead className="whitespace-nowrap text-right">All</TableHead>
                        {by !== 'count' && <TableHead className="whitespace-nowrap text-right">{by === 'price' ? 'At selling price' : 'At purchase cost'}</TableHead>}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {shown.map((r) => (
                        <TableRow key={`${r.location}|${r.item._id}`}>
                          <TableCell><span className="flex items-center gap-2"><TypeChip type={r.item.type} /><span className="min-w-0">{r.item.name}</span></span></TableCell>
                          <TableCell className="whitespace-nowrap text-muted-foreground">{r.locationLabel}</TableCell>
                          {r.months.map((m) => (
                            <TableCell key={m.month} className={cn('whitespace-nowrap text-right tabular-nums', m.diff < 0 ? 'text-destructive' : !m.diff && 'text-muted-foreground')}>{signedQty(m.diff)}</TableCell>
                          ))}
                          <TableCell className={cn('whitespace-nowrap text-right font-semibold tabular-nums', r.diff < 0 && 'text-destructive')}>{netQty(r.diff, r.item.unit)}</TableCell>
                          {by !== 'count' && (
                            <TableCell className={cn('whitespace-nowrap text-right font-semibold tabular-nums', itemMoney(r) < 0 && 'text-destructive')}>
                              {by === 'price' && !r.sold ? <span className="font-normal text-muted-foreground">—</span> : signedMoney(itemMoney(r))}
                            </TableCell>
                          )}
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
                <ul className="divide-y border-t md:hidden">
                  {shown.map((r) => (
                    <li key={`${r.location}|${r.item._id}`} className="px-4 py-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="font-medium leading-snug">{r.item.name}</p>
                          <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground"><TypeChip type={r.item.type} />{r.locationLabel} · off {r.times} time{r.times === 1 ? '' : 's'}</p>
                        </div>
                        <p className="shrink-0 text-right">
                          <span className={cn('block font-semibold tabular-nums', r.diff < 0 && 'text-destructive')}>{netQty(r.diff, r.item.unit)}</span>
                          {by !== 'count' && (by !== 'price' || r.sold) && <span className="block text-xs tabular-nums text-muted-foreground">{signedMoney(itemMoney(r))}</span>}
                        </p>
                      </div>
                      <p className="mt-1.5 text-xs text-muted-foreground">
                        {r.months.filter((m) => m.diff).map((m) => `${short(months.find((x) => x.month === m.month))} ${signedQty(m.diff)}`).join(' · ')}
                      </p>
                    </li>
                  ))}
                </ul>
              </CardContent>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}

/** Stock counts: the ones being counted or waiting for approval first, then the record. */
export default function PlantCounts() {
  const [params, setParams] = useSearchParams();
  const tab = ['open', 'review', 'done', 'variance'].includes(params.get('tab')) ? params.get('tab') : 'all';
  const [rows, setRows] = useState([]);
  const [meta, setMeta] = useState(null);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    if (tab === 'variance') return;
    let live = true;
    setLoading(true);
    api.get('/pms/counts', { params: { status: tab, page, limit: 30 } })
      .then((res) => { if (!live) return; setRows(res.data.data); setMeta(res.data.meta); setError(''); })
      .catch((err) => { if (!live) return; const message = apiError(err); setError(message); toast.error(message); })
      .finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [tab, page, reload]);

  const by = byFrom(params);
  const query = (next) => Object.fromEntries(Object.entries(next).filter(([, v]) => v && v !== 'all' && v !== 'count'));
  const setTab = (v) => { setParams(query({ tab: v, by }), { replace: true }); setPage(1); };
  const setBy = (v) => setParams(query({ tab, by: v }), { replace: true });
  const start = meta?.canStart && <Button onClick={() => setStarting(true)}><Plus className="h-4 w-4" /> Start a count</Button>;

  return (
    <div>
      <PageHeader title="Stock Count" description="Count what is on the shelf. The screen compares it with the book, and management settles any difference.">
        {start}
      </PageHeader>

      <div className="-mx-4 mb-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:px-0 sm:pb-0">
        <FilterChip active={tab === 'all'} onClick={() => setTab('all')} className="shrink-0">All</FilterChip>
        <FilterChip active={tab === 'open'} onClick={() => setTab('open')} count={meta ? meta.open : undefined} className="shrink-0">Open</FilterChip>
        <FilterChip active={tab === 'review'} onClick={() => setTab('review')} count={meta ? meta.review : undefined} className="shrink-0">To approve</FilterChip>
        <FilterChip active={tab === 'done'} onClick={() => setTab('done')} className="shrink-0">Finished</FilterChip>
        <FilterChip active={tab === 'variance'} onClick={() => setTab('variance')} className="shrink-0">Variance report</FilterChip>
      </div>
      {tab !== 'variance' && meta?.showCost && <BySwitch className="mb-4" value={by} onChange={setBy} />}

      {tab === 'variance' ? (
        <Variance by={by} onBy={setBy} />
      ) : loading ? (
        <div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-20 w-full" />)}</div>
      ) : error ? (
        <LoadError what="the stock counts" error={error} onRetry={() => setReload((n) => n + 1)} />
      ) : rows.length === 0 ? (
        <Card>
          <EmptyState icon={ListChecks} title={tab === 'review' ? 'No count is waiting for approval' : tab === 'open' ? 'No count is open' : 'No stock count yet'}
            description="A count checks one store against the book. Do the first one a week or two after going live, then every month.">
            {start}
          </EmptyState>
        </Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <ul className="divide-y">
              {rows.map((c) => (
                <li key={c._id}>
                  <Link to={`/plant/counts/${c._id}${by !== 'count' ? `?by=${by}` : ''}`} className="group flex min-h-16 items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-5">
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-semibold">{c.number}</span>
                        <span className="text-sm font-medium">{locationLabel(c.location)}</span>
                        <PaperStatus kind="count" status={c.status} label={c.status === 'recount' ? `Count ${c.toRecount} again` : undefined} />
                        {['review', 'posted'].includes(c.status) && <ResultChips short={c.short} over={c.over} />}
                      </p>
                      <p className="mt-0.5 truncate text-xs text-muted-foreground">
                        {formatDate(c.date)} · {c.counted} of {lines(c.lineCount)} counted
                        {c.types?.length ? ` · ${c.types.map((t) => ITEM_TYPE_LABELS[t]).join(', ')} only` : ''}
                        {c.picked ? ` · ${c.picked} picked item${c.picked === 1 ? '' : 's'} only` : ''}
                        {c.startedBy?.name ? ` · ${c.startedBy.name}` : ''}{c.note ? ` · ${c.note}` : ''}
                      </p>
                    </div>
                    {(() => {
                      const net = by === 'price' ? c.netSale : by === 'cost' ? c.netValue : undefined;
                      if (net === undefined || !['review', 'posted'].includes(c.status) || net === 0) return null;
                      return (
                        <p className="shrink-0 text-right text-sm tabular-nums">
                          <span className={cn('font-semibold', net < 0 && 'text-destructive')}>{net < 0 ? '−' : '+'}{fmtMoney(Math.abs(net))}</span>
                          <span className="block text-xs text-muted-foreground">net {by === 'price' ? 'at selling price' : 'at cost'}</span>
                        </p>
                      );
                    })()}
                    <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                  </Link>
                </li>
              ))}
            </ul>
            <Pagination meta={meta} onPageChange={setPage} />
          </CardContent>
        </Card>
      )}

      <StartCountDialog open={starting} onOpenChange={setStarting} places={meta?.places || []} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// One sheet
// ---------------------------------------------------------------------------

/** Item name with its batch underneath. */
function LineName({ line, children }) {
  return (
    <div className="min-w-0">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium leading-snug">
        <span>{line.item.name}</span>
        {line.lotNo && <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-xs font-semibold">{line.lotNo}</span>}
        {line.lotNo && <ExpiryChip date={line.expiryDate} />}
      </p>
      {children}
    </div>
  );
}

const Stat = ({ label, value, sub, tone }) => (
  <div className="rounded-lg border bg-card px-3 py-2.5">
    <p className="text-xs text-muted-foreground">{label}</p>
    <p className={cn('mt-0.5 text-lg font-semibold leading-tight tabular-nums', tone === 'bad' && 'text-destructive')}>{value}</p>
    {sub && <p className="text-xs text-muted-foreground">{sub}</p>}
  </div>
);

/** "−1 kg" in red for a shortage, "+3 kg" for something over. */
function Diff({ line }) {
  if (!line.diff) return <span className="text-muted-foreground">—</span>;
  const short = line.diff < 0;
  return (
    <span className={cn('font-semibold tabular-nums', short ? 'text-destructive' : 'text-sky-700 dark:text-sky-400')}>
      {short ? '−' : '+'}{fmtQty(Math.abs(line.diff), line.item.unit)}
      <span className="ml-1 text-xs font-medium">{short ? 'short' : 'over'}</span>
    </span>
  );
}

const SOLD_TYPES = ['sfg', 'fg'];
/** The right side of a counted line, the way the sheet is being read. */
function LineFigure({ line, by }) {
  if (by === 'count' || line.value === undefined) {
    return (
      <>
        <Diff line={line} />
        {by === 'count' ? null : line.value !== undefined && line.diff !== 0 && <p className="text-xs tabular-nums text-muted-foreground">{fmtMoney(Math.abs(line.value))}</p>}
      </>
    );
  }
  const qty = line.diff ? <p className="text-xs tabular-nums text-muted-foreground">{line.diff < 0 ? '−' : '+'}{fmtQty(Math.abs(line.diff), line.item.unit)}</p> : null;
  if (by === 'price') {
    if (!SOLD_TYPES.includes(line.item.type)) return <><p className="text-muted-foreground">—</p>{qty}</>;
    if (!(line.unitPrice > 0)) return <><Chip tone="warn">No selling price</Chip>{qty}</>;
  }
  const v = by === 'price' ? line.saleValue : line.value;
  if (!line.diff) return <span className="text-muted-foreground">—</span>;
  return (
    <>
      <p className={cn('font-semibold tabular-nums', v < 0 ? 'text-destructive' : 'text-sky-700 dark:text-sky-400')}>{signedMoney(v)}</p>
      {qty}
    </>
  );
}

/**
 * A count sheet. While it is open it is a blind count: a list of items and
 * batches with one box each, and no book figure anywhere. Once handed in it
 * turns into the comparison: book, count, difference and what it is worth.
 */
export function CountSheet() {
  const { id } = useParams();
  const [doc, setDoc] = useState(null);
  const [meta, setMeta] = useState(null);
  const [vals, setVals] = useState({});
  const [found, setFound] = useState([]);
  const [errors, setErrors] = useState({});
  const [dirty, setDirty] = useState(false);
  const [search, setSearch] = useState('');
  const [onlyBlank, setOnlyBlank] = useState(false);
  const [view, setView] = useState('diff');
  const [params, setParams] = useSearchParams();
  const [picked, setPicked] = useState(() => new Set());
  const [busy, setBusy] = useState('');
  const [dialog, setDialog] = useState('');
  const keys = useRef(0);

  /** Puts a sheet from the server on screen. */
  const show = useCallback((d) => {
    setDoc(d);
    const open = d.status === 'counting' ? d.lines.filter((l) => !l.added) : d.lines.filter((l) => l.recount);
    setVals(Object.fromEntries(open.map((l) => [l._id, l.countQty === null || l.countQty === undefined ? '' : String(l.countQty)])));
    setFound(d.status === 'counting'
      ? d.lines.filter((l) => l.added && l.item).map((l) => ({ key: `f${++keys.current}`, item: l.item, lotNo: l.lotNo || '', qty: l.countQty === null || l.countQty === undefined ? '' : String(l.countQty) }))
      : []);
    setErrors({}); setDirty(false); setPicked(new Set());
  }, []);

  const [recordError, setRecordError] = useState('');
  const load = useCallback(async () => {
    setRecordError('');
    try {
      const res = await api.get(`/pms/counts/${id}`);
      setMeta(res.data.meta);
      show(res.data.data);
    } catch (err) {
      setRecordError(apiError(err));
    }
  }, [id, show]);
  useEffect(() => { load(); }, [load]);

  const rows = useMemo(() => (doc?.lines || []).filter((l) => l.item), [doc]);

  if (recordError) return <RecordError to="/plant/counts" label="Stock count" error={recordError} onRetry={load} />;
  if (!doc) return <div className="mx-auto max-w-3xl space-y-4"><Skeleton className="h-10 w-64" /><Skeleton className="h-24 w-full" /><Skeleton className="h-72 w-full" /></div>;

  const place = locationLabel(doc.location);
  const blind = BLIND.includes(doc.status);
  const recounting = doc.status === 'recount';
  const canType = blind && meta?.canCount;
  const open = recounting ? rows.filter((l) => l.recount) : rows.filter((l) => !l.added);
  const done = open.filter((l) => vals[l._id] !== '' && vals[l._id] !== undefined).length + found.filter((f) => f.item && f.qty !== '').length;
  const total = open.length + found.filter((f) => f.item).length;
  const types = doc.types?.length ? doc.types : PLACE_TYPES[doc.location];

  const setVal = (lineId, v) => { setVals((s) => ({ ...s, [lineId]: v })); setDirty(true); };
  const setFoundRow = (key, patch) => {
    setFound((fs) => fs.map((f) => (f.key === key ? { ...f, ...patch } : f)));
    setErrors((er) => ({ ...er, [key]: undefined }));
    setDirty(true);
  };
  /** Enter moves to the next box, so a count is typed without touching the screen. */
  const nextBox = (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const boxes = [...document.querySelectorAll('input[data-count-box]')];
    boxes[boxes.indexOf(e.currentTarget) + 1]?.focus();
  };

  const body = () => ({
    lines: Object.entries(vals).map(([line, qty]) => ({ line, qty })),
    ...(recounting ? {} : { added: found.filter((f) => f.item).map((f) => ({ item: f.item._id, lotNo: f.lotNo.trim(), qty: f.qty })) }),
  });

  /** A found pouch or box must carry its batch number. */
  const checkFound = () => {
    const bad = {};
    for (const f of found) {
      if (f.item && ['sfg', 'fg'].includes(f.item.type) && !f.lotNo.trim()) bad[f.key] = `Type the batch number printed on the ${f.item.type === 'fg' ? 'box' : 'pouch'}`;
    }
    setErrors(bad);
    const first = Object.keys(bad)[0];
    if (first) document.getElementById(`cnt-lot-${first}`)?.focus();
    return !first;
  };

  const save = async () => {
    if (!checkFound()) return;
    setBusy('save');
    try {
      const res = await api.put(`/pms/counts/${id}`, body());
      toast.success(res.data.message);
      show(res.data.data);
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setBusy('');
    }
  };

  const startHandIn = () => {
    if (!checkFound()) return;
    if (recounting && done < total) {
      const first = open.find((l) => vals[l._id] === '' || vals[l._id] === undefined);
      setErrors({ [first._id]: 'Count this one — type 0 if there is none' });
      document.getElementById(`cnt-${first._id}`)?.focus();
      return;
    }
    if (done === 0) { toast.error('Count at least one item before handing the sheet in.'); return; }
    setDialog('submit');
  };

  const handIn = async () => {
    setBusy('submit');
    try {
      const res = await api.post(`/pms/counts/${id}/submit`, body());
      toast.success(res.data.message);
      setDialog('');
      show(res.data.data);
      window.scrollTo({ top: 0 });
    } catch (err) {
      toast.error(apiError(err));
      setDialog('');
    } finally {
      setBusy('');
    }
  };

  const act = async (path, payload = {}) => {
    setBusy(path);
    try {
      const res = await api.post(`/pms/counts/${id}/${path}`, payload);
      toast.success(res.data.message);
      setDialog('');
      await load();
      window.scrollTo({ top: 0 });
    } catch (err) {
      toast.error(apiError(err));
      setDialog('');
    } finally {
      setBusy('');
    }
  };

  const q = search.trim().toLowerCase();
  const visible = open.filter((l) =>
    (!q || l.item.name.toLowerCase().includes(q) || (l.lotNo || '').toLowerCase().includes(q) || (l.item.code || '').toLowerCase().includes(q)) &&
    (!onlyBlank || vals[l._id] === '' || vals[l._id] === undefined)
  );

  // ----- after hand-in -----
  const T = doc.totals || {};
  const by = meta?.showCost ? byFrom(params) : 'count';
  const setBy = (v) => setParams(v === 'count' ? {} : { by: v }, { replace: true });
  const result = rows.filter(counted);
  const off = result.filter((l) => l.diff !== 0);
  const blank = rows.filter((l) => !counted(l));
  const shown = view === 'diff' ? off : view === 'all' ? result : blank;
  const review = doc.status === 'review';
  const canDecide = review && meta?.canApprove;
  const again = picked.size ? off.filter((l) => picked.has(l._id)) : off;
  const changed = doc.status === 'posted' && (T.short > 0 || T.over > 0);

  return (
    <div className="mx-auto max-w-3xl">
      <BackLink to="/plant/counts">Stock Count</BackLink>
      <PageHeader showTitle
        title={<span><span className="font-mono">{doc.number}</span> · {place}</span>}
        description={`Count of ${formatDate(doc.date)} · started by ${doc.startedBy?.name || 'someone'}${doc.types?.length ? ` · ${doc.types.map((t) => ITEM_TYPE_LABELS[t]).join(', ')} only` : ''}${doc.items?.length ? ` · ${doc.items.length} picked item${doc.items.length === 1 ? '' : 's'} only` : ''}`}
      >
        <PaperStatus kind="count" status={doc.status} />
      </PageHeader>

      {blind ? (
        <div className="space-y-4">
          {recounting ? (
            <Alert className="border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
              <TriangleAlert className="h-4 w-4" />
              <AlertTitle>{open.length === 1 ? 'One item' : `${open.length} items`} did not match — count {open.length === 1 ? 'it' : 'them'} once more</AlertTitle>
              <AlertDescription>
                Check the back of the rack, open bags and anything kept somewhere else.{rows.length - open.length > 0 ? ` The other ${lines(rows.length - open.length)} ${rows.length - open.length === 1 ? 'is' : 'are'} settled.` : ''}
                {doc.recountNote ? <span className="mt-1 block font-medium">Management: {doc.recountNote}</span> : null}
              </AlertDescription>
            </Alert>
          ) : (
            <Alert>
              <Info className="h-4 w-4" />
              <AlertDescription>
                Type what is really on the shelf. <span className="font-medium text-foreground">Blank</span> means you did not count it — it stays as the book has it. <span className="font-medium text-foreground">0</span> means you looked and there is none.
              </AlertDescription>
            </Alert>
          )}

          {!canType && (
            <Alert>
              <ClipboardList className="h-4 w-4" />
              <AlertDescription>{doc.startedBy?.name || 'The store'} is counting — {done} of {lines(total)} done. The comparison with the book shows here once the sheet is handed in.</AlertDescription>
            </Alert>
          )}

          {canType && (
            <>
              <Card>
                <CardHeader className="pb-3">
                  <div className="flex items-baseline justify-between gap-3">
                    <CardTitle>{recounting ? 'Count again' : `What is in the ${place}`}</CardTitle>
                    <p className="shrink-0 text-sm tabular-nums text-muted-foreground"><span className="font-semibold text-foreground">{done}</span> of {total} counted</p>
                  </div>
                  <div className="mt-2 h-1.5 rounded-full bg-muted" role="img" aria-label={`${done} of ${total} counted`}>
                    <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
                  </div>
                  {!recounting && open.length > 8 && (
                    <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
                      <div className="relative flex-1">
                        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                        <Input type="search" aria-label="Find an item on the sheet" className="h-11 pl-9 sm:h-10" placeholder="Find an item or batch" value={search} onChange={(e) => setSearch(e.target.value)} />
                      </div>
                      <FilterChip active={onlyBlank} onClick={() => setOnlyBlank((v) => !v)} className="shrink-0 justify-center">Not counted yet</FilterChip>
                    </div>
                  )}
                </CardHeader>
                <CardContent className="p-0">
                  {open.length === 0 ? (
                    <p className="border-t px-4 py-6 text-center text-sm text-muted-foreground sm:px-6">The book shows nothing in the {place}. If you find anything, add it below.</p>
                  ) : visible.length === 0 ? (
                    <p className="border-t px-4 py-6 text-center text-sm text-muted-foreground sm:px-6">{onlyBlank && !q ? 'Every line has a count.' : 'Nothing on the sheet matches that.'}</p>
                  ) : (
                    <ul className="divide-y border-t">
                      {visible.map((l) => (
                        <li key={l._id} className="grid grid-cols-[minmax(0,1fr)_128px] items-center gap-3 px-4 py-2.5 sm:grid-cols-[minmax(0,1fr)_160px] sm:px-6">
                          <LineName line={l}>
                            {l.added && <p className="text-xs text-muted-foreground">Found — not on the book</p>}
                            {errors[l._id] && <p className="text-xs text-destructive" role="alert">{errors[l._id]}</p>}
                          </LineName>
                          <NumberField
                            id={`cnt-${l._id}`} data-count-box unit={l.item.unit} value={vals[l._id] ?? ''} placeholder="" enterKeyHint="next"
                            aria-label={`Count of ${l.item.name}${l.lotNo ? ` batch ${l.lotNo}` : ''}`} aria-invalid={Boolean(errors[l._id])}
                            onChange={(e) => { setVal(l._id, e.target.value); setErrors((er) => ({ ...er, [l._id]: undefined })); }} onKeyDown={nextBox}
                          />
                        </li>
                      ))}
                    </ul>
                  )}
                </CardContent>
              </Card>

              {!recounting && (
                <Card>
                  <CardHeader className="pb-3">
                    <CardTitle>Found something that is not on the sheet?</CardTitle>
                    <CardDescription>Add it with what you counted. For pouches and boxes, type the batch number printed on them.</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    {found.map((f) => (
                      <div key={f.key} className="rounded-lg border p-3">
                        <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_130px_130px_44px] sm:items-start">
                          <Field label="Item" htmlFor={`cnt-item-${f.key}`}>
                            <ItemPicker id={`cnt-item-${f.key}`} types={types} value={f.item} onChange={(item) => setFoundRow(f.key, { item })} />
                          </Field>
                          <Field label="Batch no." htmlFor={`cnt-lot-${f.key}`} error={errors[f.key]}>
                            <Input id={`cnt-lot-${f.key}`} className="h-11 font-mono uppercase sm:h-10" value={f.lotNo} maxLength={40} autoComplete="off" autoCapitalize="characters"
                              placeholder={f.item && ['sfg', 'fg'].includes(f.item.type) ? 'e.g. MG-0412' : 'If it has one'} aria-invalid={Boolean(errors[f.key])}
                              onChange={(e) => setFoundRow(f.key, { lotNo: e.target.value })} />
                          </Field>
                          <Field label="Counted" htmlFor={`cnt-found-${f.key}`}>
                            <NumberField id={`cnt-found-${f.key}`} unit={f.item?.unit} value={f.qty} placeholder="0" disabled={!f.item} onChange={(e) => setFoundRow(f.key, { qty: e.target.value })} />
                          </Field>
                          <Button type="button" variant="ghost" size="icon" className="h-11 w-11 justify-self-end text-muted-foreground hover:text-destructive sm:mt-[26px] sm:h-10 sm:w-10"
                            aria-label="Remove this line" onClick={() => { setFound((fs) => fs.filter((x) => x.key !== f.key)); setDirty(true); }}>
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </div>
                    ))}
                    <Button type="button" variant="outline" className="h-11 w-full sm:h-10 sm:w-auto" onClick={() => setFound((fs) => [...fs, { key: `f${++keys.current}`, item: null, lotNo: '', qty: '' }])}>
                      <Plus className="h-4 w-4" /> Add an item
                    </Button>
                  </CardContent>
                </Card>
              )}
            </>
          )}

          {(canType || meta?.canApprove) && (
            <ActionBar note={canType ? (dirty ? 'You have counts that are not saved yet.' : 'Save as you go — a full store takes a while. Hand it in when you are done.') : 'Nothing has been handed in yet.'}>
              <Button type="button" variant="ghost" className="text-destructive hover:text-destructive" disabled={Boolean(busy)} onClick={() => setDialog('cancel')}>Cancel count</Button>
              {canType && (
                <Button type="button" variant="outline" disabled={Boolean(busy) || !dirty} onClick={save}>
                  {busy === 'save' && <Loader2 className="h-4 w-4 animate-spin" />} Save
                </Button>
              )}
              {canType && (
                <Button type="button" disabled={Boolean(busy)} onClick={startHandIn}>
                  <ListChecks className="h-4 w-4" /> {recounting ? 'Hand in the recount' : 'Hand in the count'}
                </Button>
              )}
            </ActionBar>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {review && (
            <Alert className={canDecide ? 'border-sky-300 bg-sky-50 text-sky-900 dark:border-sky-800 dark:bg-sky-950 dark:text-sky-200' : undefined}>
              <Info className="h-4 w-4" />
              <AlertTitle>{canDecide ? 'The count and the book do not agree' : 'Waiting for management'}</AlertTitle>
              <AlertDescription>
                {canDecide
                  ? 'Approve to make the book match the count, or send lines back to be counted again. No stock has changed yet.'
                  : 'Management decides whether the book is changed to match the count. No stock has changed yet.'}
              </AlertDescription>
            </Alert>
          )}
          {doc.status === 'posted' && (
            <Alert>
              <Check className="h-4 w-4" />
              <AlertDescription>
                {changed
                  ? `Approved by ${doc.decidedBy?.name || 'management'} on ${formatDate(doc.decidedAt)} — the book was changed to match the count.${doc.decisionNote ? ` “${doc.decisionNote}”` : ''}`
                  : 'Everything counted matched the book. Nothing was changed.'}
              </AlertDescription>
            </Alert>
          )}
          {['cancelled', 'reversed'].includes(doc.status) && (
            <Alert variant="destructive">
              <TriangleAlert className="h-4 w-4" />
              <AlertDescription>
                {doc.status === 'cancelled' ? 'Cancelled' : 'Reversed'} by {doc.decidedBy?.name || 'someone'} on {formatDate(doc.decidedAt)}
                {doc.status === 'reversed' ? ' — every adjustment was taken back.' : ' — no stock was changed.'}{doc.decisionNote ? ` “${doc.decisionNote}”` : ''}
              </AlertDescription>
            </Alert>
          )}

          {result.length > 0 && meta?.showCost && <BySwitch value={by} onChange={setBy} />}

          {result.length > 0 && by === 'count' && (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              <Stat label="Matched the book" value={T.matched ?? 0} sub={`of ${lines(T.counted ?? result.length)} counted`} />
              <Stat label="Short" value={T.short ?? 0} sub="less than the book" tone={T.short > 0 ? 'bad' : undefined} />
              <Stat label="Over" value={T.over ?? 0} sub="more than the book" />
            </div>
          )}
          {result.length > 0 && by !== 'count' && (() => {
            const price = by === 'price';
            const book = price ? T.bookSale : T.bookValue;
            const found = price ? T.countSale : T.countValue;
            const net = price ? T.netSale : T.netValue;
            return (
              <>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <Stat label={`Book, ${BY_WORDS[by]}`} value={fmtMoney(book || 0)} sub="what the stock entries said" />
                  <Stat label={`Counted, ${BY_WORDS[by]}`} value={fmtMoney(found || 0)} sub="what is on the shelf" />
                  <Stat label="Net difference" value={signedMoney(net || 0)} sub={`short ${fmtMoney(price ? T.lossSale : T.lossValue)} · over ${fmtMoney(price ? T.gainSale : T.gainValue)}`} tone={net < 0 ? 'bad' : undefined} />
                  <Stat label="Matched the book" value={T.matched ?? 0} sub={`of ${lines(T.counted ?? result.length)} counted`} />
                </div>
                {price && (T.unpriced > 0 || T.sellable < result.length) && (
                  <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
                    <Info className="mt-px h-3.5 w-3.5 shrink-0" />
                    <span>
                      {T.sellable < result.length ? 'Only pouches and boxes have a selling price — raw and packing material is left out. ' : ''}
                      {T.unpriced > 0 ? `${lines(T.unpriced)} of pouches or boxes ${T.unpriced === 1 ? 'has' : 'have'} no selling price yet — set it in the Item list (Admin › Items).` : ''}
                    </span>
                  </p>
                )}
                {by === 'cost' && <p className="text-xs text-muted-foreground">Raw and packing material at what was paid; pouches and boxes at what they cost to make.</p>}
              </>
            );
          })()}

          <Card>
            <CardHeader className="pb-3">
              <CardTitle>Count against the book</CardTitle>
              <CardDescription>The book figure is what the stock entries said at the moment the count was handed in.</CardDescription>
              <div className="-mx-1 mt-2 flex gap-2 overflow-x-auto px-1 pb-1">
                <FilterChip active={view === 'diff'} onClick={() => setView('diff')} count={off.length} className="shrink-0">Differences</FilterChip>
                <FilterChip active={view === 'all'} onClick={() => setView('all')} count={result.length} className="shrink-0">All counted</FilterChip>
                {blank.length > 0 && <FilterChip active={view === 'blank'} onClick={() => setView('blank')} count={blank.length} className="shrink-0">Not counted</FilterChip>}
              </div>
            </CardHeader>
            <CardContent className="p-0">
              {shown.length === 0 ? (
                <p className="border-t px-4 py-6 text-center text-sm text-muted-foreground sm:px-6">
                  {view === 'diff' ? 'No differences — everything counted matched the book.' : 'Nothing here.'}
                </p>
              ) : (
                <ul className="divide-y border-t">
                  {shown.map((l) => (
                    <li key={l._id} className="flex items-start gap-3 px-4 py-3 sm:px-6">
                      {canDecide && view === 'diff' && (
                        <Checkbox className="mt-1 h-5 w-5" checked={picked.has(l._id)} aria-label={`Count ${l.item.name} again`}
                          onCheckedChange={(v) => setPicked((s) => { const n = new Set(s); if (v === true) n.add(l._id); else n.delete(l._id); return n; })} />
                      )}
                      <div className="min-w-0 flex-1">
                        <LineName line={l}>
                          <p className="mt-0.5 text-xs tabular-nums text-muted-foreground">
                            {counted(l)
                              ? <>Book <span className="font-medium text-foreground">{fmtQty(l.bookQty, l.item.unit)}</span> · counted <span className="font-medium text-foreground">{fmtQty(l.countQty, l.item.unit)}</span></>
                              : 'Not counted — left as the book has it'}
                            {by === 'cost' && l.unitCost > 0 && <> · at {fmtMoney(l.unitCost, { paise: true })}/{l.item.unit}</>}
                            {by === 'price' && l.unitPrice > 0 && <> · at {fmtMoney(l.unitPrice, { paise: true })}/{l.item.unit}</>}
                          </p>
                          {(l.added || l.recounted || l.moved) && (
                            <p className="mt-1.5 flex flex-wrap gap-1.5">
                              {l.added && <Chip tone="info">Found — not on the sheet</Chip>}
                              {l.recounted && <Chip tone="neutral" icon={RotateCcw}>Counted again · first {fmtQty(l.firstQty, l.item.unit)}</Chip>}
                              {l.moved && l.diff !== 0 && <Chip tone="warn" icon={TriangleAlert}>Stock moved during the count</Chip>}
                            </p>
                          )}
                        </LineName>
                      </div>
                      {counted(l) && (
                        <div className="shrink-0 text-right text-sm">
                          <LineFigure line={l} by={by} />
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          {doc.note && <Card><CardContent className="py-3 text-sm"><span className="text-muted-foreground">Note:</span> {doc.note}</CardContent></Card>}

          {canDecide && (
            <ActionBar note={picked.size ? `${lines(picked.size)} ticked to count again.` : 'Tick lines to send only those back, or send every difference back.'}>
              <Button type="button" variant="ghost" className="text-destructive hover:text-destructive" disabled={Boolean(busy)} onClick={() => setDialog('cancel')}>Cancel count</Button>
              <Button type="button" variant="outline" disabled={Boolean(busy) || off.length === 0} onClick={() => setDialog('recount')}><RotateCcw className="h-4 w-4" /> Count again</Button>
              <Button type="button" disabled={Boolean(busy)} onClick={() => setDialog('approve')}><Check className="h-4 w-4" /> Approve</Button>
            </ActionBar>
          )}
          {changed && meta?.canApprove && (
            <ActionBar note="Approved by mistake? Reversing takes every adjustment of this count back.">
              <Button type="button" variant="ghost" className="text-destructive hover:text-destructive" disabled={Boolean(busy)} onClick={() => setDialog('reverse')}>Reverse this count</Button>
            </ActionBar>
          )}
        </div>
      )}

      <ConfirmDialog
        open={dialog === 'submit'}
        onOpenChange={(v) => !v && setDialog('')}
        title={recounting ? 'Hand in the recount?' : 'Hand in the count?'}
        description={
          recounting
            ? `${lines(total)} counted again. The sheet goes to management and cannot be changed after this.`
            : `${done} of ${lines(total)} counted.${total - done > 0 ? ` ${lines(total - done)} left blank will stay as the book has ${total - done === 1 ? 'it' : 'them'}.` : ''} The counts cannot be changed after this.`
        }
        confirmLabel="Hand in"
        variant="default"
        loading={busy === 'submit'}
        onConfirm={handIn}
      />
      <ConfirmDialog
        open={dialog === 'approve'}
        onOpenChange={(v) => !v && setDialog('')}
        title={`Approve ${doc.number}?`}
        description={`${T.short || 0} short${T.lossValue !== undefined ? ` (${fmtMoney(T.lossValue)})` : ''} will be taken off the book and ${T.over || 0} over${T.gainValue !== undefined ? ` (${fmtMoney(T.gainValue)})` : ''} added to it, so the ${place} matches what was counted.`}
        confirmLabel="Approve"
        variant="default"
        loading={busy === 'approve'}
        onConfirm={() => act('approve')}
      />
      <NoteDialog open={dialog === 'recount'} onOpenChange={(v) => !v && setDialog('')} title="Count again?"
        description={`${picked.size ? `The ${lines(again.length)} you ticked` : again.length === 1 ? 'The 1 line with a difference' : `All ${lines(again.length)} with a difference`} ${again.length === 1 ? 'goes' : 'go'} back to be counted once more. Nothing changes in the book.`}
        label="What should they check?" placeholder="e.g. Look behind the cold room rack" confirmLabel="Send back" loading={busy === 'recount'}
        onConfirm={(note) => act('recount', { note, lines: again.map((l) => l._id) })} />
      <NoteDialog open={dialog === 'cancel'} onOpenChange={(v) => !v && setDialog('')} title={`Cancel ${doc.number}?`}
        description="The sheet is closed and nothing changes in the book. A new count can be started for this place." label="Why" confirmLabel="Cancel count" variant="destructive"
        loading={busy === 'cancel'} onConfirm={(note) => act('cancel', { note })} />
      <NoteDialog open={dialog === 'reverse'} onOpenChange={(v) => !v && setDialog('')} title={`Reverse ${doc.number}?`}
        description="Every adjustment this count made is taken back, as if it was never approved." label="Why" required confirmLabel="Reverse" variant="destructive"
        loading={busy === 'reverse'} onConfirm={(note) => act('reverse', { note })} />
    </div>
  );
}

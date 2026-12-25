import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import api, { apiError } from '@/lib/api';
import { cn, formatDate } from '@/lib/utils';
import { fmtMoney, fmtQty, todayIst } from '@/lib/plant';
import PageHeader from '@/components/plant/PlantHeader';
import EmptyState from '@/components/shared/EmptyState';
import ConfirmDialog from '@/components/shared/ConfirmDialog';
import FilePreviewDialog from '@/components/shared/FilePreviewDialog';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ActionBar, BackLink, Chip, Field, NumberField, TypeChip } from '@/components/plant/PlantBits';
import ItemPicker from '@/components/plant/ItemPicker';
import LoadError from '@/components/plant/LoadError';
import { CalendarRange, Check, ClipboardList, Loader2, Plus, ShoppingCart, Trash2, Truck, TriangleAlert } from 'lucide-react';

const addDays = (day, n) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const monthEnd = (day) => {
  const [y, m] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};
const r3 = (n) => Math.round(Number(n) * 1000) / 1000;
const SELECT = 'h-10 w-full rounded-lg border border-input bg-card px-2 text-sm shadow-soft focus:border-ring focus:outline-none focus:ring-2 focus:ring-ring/20 disabled:opacity-50';

// ---------------------------------------------------------------------------
// Purchase: every indent line still to order, split vendor-wise
// ---------------------------------------------------------------------------

/**
 * The purchase desk's page. Each item sits under the vendor it is bought
 * from — its primary vendor, or the one purchase picked — at that vendor's
 * agreed rate. Purchase can move an item to another vendor (when the rate is
 * lower), change a quantity or rate, and make the purchase order for one
 * vendor with one tap. Up to the limit (₹50,000) the order goes out straight
 * away; above it, management approves it first.
 */
export function IndentBoard() {
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [edits, setEdits] = useState({});
  const [dates, setDates] = useState({});
  const [busy, setBusy] = useState('');
  const [confirm, setConfirm] = useState(null);
  // The PO just made, as a PDF to download (only once it is approved).
  const [preview, setPreview] = useState(null);
  const closePreview = () => { if (preview?.url) URL.revokeObjectURL(preview.url); setPreview(null); };

  const load = useCallback(async () => {
    try {
      const res = await api.get('/pms/indents/board');
      setData(res.data.data);
      setMeta(res.data.meta);
      setError('');
    } catch (err) {
      const message = apiError(err);
      setError(message);
      toast.error(message);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const gKey = (g) => g.vendor?._id || 'none';
  const rKey = (g, r) => `${gKey(g)}|${r.item._id}`;
  const qtyOf = (g, r) => edits[rKey(g, r)]?.qty ?? String(r.qty);
  const rateOf = (g, r) => edits[rKey(g, r)]?.rate ?? (r.rate > 0 ? String(r.rate) : '');
  const setEdit = (g, r, patch) => setEdits((e) => ({ ...e, [rKey(g, r)]: { ...e[rKey(g, r)], ...patch } }));
  const totalOf = (g) => g.lines.reduce((s, r) => s + (Number(qtyOf(g, r)) || 0) * (Number(rateOf(g, r)) || 0), 0);
  const limit = data?.limit || 0;
  const waits = (total) => (limit > 0 ? total > limit : true);
  const firstDate = (g) => {
    const earliest = addDays(meta.today, Math.max(1, g.leadDays));
    return g.neededBy && g.neededBy >= earliest ? g.neededBy : earliest;
  };
  const dateOf = (g) => dates[gKey(g)] ?? firstDate(g);

  const changeVendor = async (g, r, vendorId) => {
    setBusy(`v${r.item._id}`);
    try {
      await api.put('/pms/indents/line-vendor', { vendor: vendorId, lines: r.parts.map((p) => ({ indent: p.indent._id, line: p.indentLine })) });
      const name = data.vendors.find((v) => v._id === vendorId)?.name;
      toast.success(`${r.item.name} will be bought from ${name}`);
      setEdits((e) => {
        const next = { ...e };
        delete next[rKey(g, r)];
        return next;
      });
      await load();
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setBusy('');
    }
  };

  /** Problems that stop the order for this vendor (empty = it can be made). */
  const problemsOf = (g) => {
    const out = [];
    const taken = g.lines.filter((r) => Number(qtyOf(g, r)) > 0);
    if (!taken.length) out.push('Every quantity is 0 — nothing to order');
    for (const r of taken) if (!(Number(rateOf(g, r)) > 0)) out.push(`Enter the rate for ${r.item.name}`);
    if (!dateOf(g)) out.push('Say when the delivery is expected');
    else if (dateOf(g) < meta.today) out.push('The delivery date has already passed');
    return out;
  };

  const ask = (g) => {
    const problems = problemsOf(g);
    if (problems.length) {
      toast.error(problems[0]);
      return;
    }
    setConfirm(g);
  };

  const makePo = async () => {
    const g = confirm;
    const lines = [];
    for (const r of g.lines) {
      const qty = Number(qtyOf(g, r));
      const rate = Number(rateOf(g, r));
      if (!(qty > 0)) continue;
      // The quantity goes against the indents it answers, earliest needed first;
      // anything over what they asked rides on the last one.
      let left = qty;
      r.parts.forEach((p, i) => {
        const q = i === r.parts.length - 1 ? r3(left) : r3(Math.min(p.qty, left));
        left = r3(left - q);
        if (q > 0) lines.push({ item: r.item._id, qty: q, rate, indent: p.indent._id, indentLine: p.indentLine });
      });
    }
    setBusy(`po${gKey(g)}`);
    try {
      const res = await api.post('/pms/pos/quick', { vendor: g.vendor._id, date: meta.today, expectedDate: dateOf(g), lines });
      toast.success(res.data.message, {
        action: { label: 'Open', onClick: () => navigate(`/plant/purchase-orders/${res.data.data._id}`) },
      });
      setConfirm(null);
      setEdits((e) => Object.fromEntries(Object.entries(e).filter(([k]) => !k.startsWith(`${gKey(g)}|`))));
      setDates((d) => ({ ...d, [gKey(g)]: undefined }));
      // Approved at once: show its PDF straight away, ready to download and send.
      if (res.data.data.status === 'approved') {
        try {
          const pdf = await api.get(`/pms/pos/${res.data.data._id}/pdf`, { responseType: 'blob' });
          setPreview({ url: URL.createObjectURL(pdf.data), name: `${res.data.data.number}.pdf`, type: 'application/pdf' });
        } catch (err) {
          toast.error(apiError(err));
        }
      }
      await load();
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setBusy('');
    }
  };

  if (loading) return <div className="space-y-3">{[0, 1].map((i) => <Skeleton key={i} className="h-56 w-full" />)}</div>;
  if (!data) return error ? <LoadError what="the items to order" error={error} onRetry={() => { setLoading(true); load(); }} /> : null;

  if (data.groups.length === 0) {
    return (
      <Card>
        <EmptyState
          icon={Check}
          title="Nothing is waiting to be ordered"
          description="When management approves a store indent (or the monthly plan asks for material), it shows here under its vendor, ready to order."
        />
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Each item is under its <span className="font-medium text-foreground">primary vendor</span> at the agreed rate. To buy it from someone else, change the vendor on its line.
        An order up to <span className="font-medium text-foreground">{fmtMoney(limit)}</span> (before GST) goes to the vendor straight away; above that, management approves it first.
      </p>

      {data.groups.map((g) => {
        const total = totalOf(g);
        const none = !g.vendor;
        const k = gKey(g);
        return (
          <Card key={k} className={cn(none && 'border-amber-300')}>
            <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4 space-y-0 pb-3">
              <div className="min-w-0">
                <CardTitle className="text-base font-semibold">{none ? 'No vendor chosen yet' : g.vendor.name}</CardTitle>
                <CardDescription>
                  {g.lines.length} item{g.lines.length === 1 ? '' : 's'}
                  {g.neededBy ? <> · first needed by <span className="font-medium text-foreground">{formatDate(g.neededBy)}</span></> : null}
                  {none ? ' · choose a vendor on each line to order these' : ''}
                </CardDescription>
              </div>
              {!none && (
                <div className="text-right">
                  <p className="text-lg font-semibold tabular-nums">{fmtMoney(total)}</p>
                  <p className="text-xs text-muted-foreground">before GST</p>
                  <div className="mt-1">
                    {waits(total)
                      ? <Chip tone="warn" icon={TriangleAlert}>Needs management approval</Chip>
                      : <Chip tone="good" icon={Check}>No approval needed</Chip>}
                  </div>
                </div>
              )}
            </CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-6">Item needed</TableHead>
                    <TableHead>For indent</TableHead>
                    <TableHead className="w-44 text-right">Quantity</TableHead>
                    <TableHead className="w-72">Vendor</TableHead>
                    <TableHead className="w-40 text-right">Rate</TableHead>
                    <TableHead className="w-32 pr-6 text-right">Amount</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {g.lines.map((r) => {
                    const qty = qtyOf(g, r);
                    const rate = rateOf(g, r);
                    const best = r.options[0];
                    const withRate = new Set(r.options.map((o) => o.vendor._id));
                    return (
                      <TableRow key={r.item._id} className="align-top">
                        <TableCell className="pl-6">
                          <p className="font-medium">{r.item.name}</p>
                          <p className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
                            <span className="font-mono">{r.item.code}</span>
                            <TypeChip type={r.item.type} />
                          </p>
                        </TableCell>
                        <TableCell className="text-sm">
                          {r.parts.map((p) => (
                            <p key={p.indentLine} className="leading-6">
                              <Link to={`/plant/indents/${p.indent._id}`} className="font-mono text-xs font-semibold hover:underline">{p.indent.number}</Link>
                              <span className="text-muted-foreground"> · {fmtQty(p.qty, r.item.unit)}{p.neededBy ? ` by ${formatDate(p.neededBy)}` : ''}</span>
                            </p>
                          ))}
                        </TableCell>
                        <TableCell>
                          <NumberField
                            aria-label={`Quantity of ${r.item.name}`} unit={r.item.unit} value={qty}
                            onChange={(e) => setEdit(g, r, { qty: e.target.value })} disabled={none}
                          />
                          {Number(qty) !== r.qty && (
                            <p className="mt-1 text-right text-xs text-muted-foreground">asked for {fmtQty(r.qty, r.item.unit)}</p>
                          )}
                        </TableCell>
                        <TableCell>
                          <select
                            aria-label={`Vendor for ${r.item.name}`} className={SELECT} value={g.vendor?._id || ''}
                            disabled={busy === `v${r.item._id}`}
                            onChange={(e) => e.target.value && changeVendor(g, r, e.target.value)}
                          >
                            {none && <option value="">Choose a vendor…</option>}
                            {r.options.length > 0 && (
                              <optgroup label="Agreed rate">
                                {r.options.map((o) => (
                                  <option key={o.vendor._id} value={o.vendor._id}>{o.vendor.name} · ₹{o.rate}</option>
                                ))}
                              </optgroup>
                            )}
                            <optgroup label={r.options.length ? 'Other vendors' : 'Vendors'}>
                              {data.vendors.filter((v) => !withRate.has(v._id)).map((v) => (
                                <option key={v._id} value={v._id}>{v.name}</option>
                              ))}
                            </optgroup>
                          </select>
                          <div className="mt-1 space-y-0.5 text-xs">
                            {r.cheaper && best && (
                              <p className="text-amber-700 dark:text-amber-400">Cheaper: {best.vendor.name} at ₹{best.rate}</p>
                            )}
                            {!none && !r.primary && r.primaryName && <p className="text-muted-foreground">Primary vendor: {r.primaryName}</p>}
                            {!r.primaryName && <p className="text-muted-foreground">No primary vendor set for this item</p>}
                          </div>
                        </TableCell>
                        <TableCell>
                          <NumberField
                            aria-label={`Rate of ${r.item.name}`} prefix="₹" value={rate} placeholder="0"
                            onChange={(e) => setEdit(g, r, { rate: e.target.value })} disabled={none}
                          />
                          <p className={cn('mt-1 text-right text-xs', r.rateFrom ? 'text-muted-foreground' : 'text-amber-700 dark:text-amber-400')}>
                            {Number(rate) !== r.rate && r.rate > 0
                              ? `${r.rateFrom === 'agreed' ? 'agreed' : 'last paid'} ₹${r.rate}`
                              : r.rateFrom === 'agreed' ? 'agreed rate' : r.rateFrom === 'last' ? 'last price paid' : 'no rate yet — enter it'}
                          </p>
                        </TableCell>
                        <TableCell className="pr-6 text-right font-medium tabular-nums">
                          {none ? '—' : fmtMoney((Number(qty) || 0) * (Number(rate) || 0))}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              {!none && (
                <div className="flex flex-wrap items-end justify-between gap-4 border-t px-6 py-4">
                  <Field label="Delivery expected by" htmlFor={`due-${k}`} hint={g.leadDays ? `${g.vendor.name} usually takes ${g.leadDays} day${g.leadDays === 1 ? '' : 's'}.` : undefined}>
                    <Input
                      id={`due-${k}`} type="date" className="h-10 w-48" min={meta.today} value={dateOf(g)}
                      onChange={(e) => setDates((d) => ({ ...d, [k]: e.target.value }))}
                    />
                  </Field>
                  <Button disabled={Boolean(busy)} onClick={() => ask(g)}>
                    {busy === `po${k}` ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShoppingCart className="h-4 w-4" />}
                    Make PO for {g.vendor.name}
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>
        );
      })}

      <ConfirmDialog
        open={Boolean(confirm)}
        onOpenChange={(v) => !v && setConfirm(null)}
        title={confirm ? `Make the purchase order for ${confirm.vendor.name}?` : ''}
        description={
          confirm
            ? `${confirm.lines.filter((r) => Number(qtyOf(confirm, r)) > 0).length} item(s), ${fmtMoney(totalOf(confirm))} before GST, delivery by ${formatDate(dateOf(confirm))}. ${
              waits(totalOf(confirm))
                ? `It is above ${fmtMoney(limit)}, so it goes to management for approval first.`
                : 'It is approved straight away — its PDF opens for you to download and send to the vendor.'
            }`
            : ''
        }
        confirmLabel="Make PO"
        variant="default"
        loading={Boolean(confirm) && busy === `po${gKey(confirm)}`}
        onConfirm={makePo}
      />
      <FilePreviewDialog file={preview} onOpenChange={(v) => !v && closePreview()} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Delivery: what is on order and when it is due
// ---------------------------------------------------------------------------

const DELIVERY_STATE = {
  approval: ['warn', 'Waiting for approval'],
  ordered: ['info', 'Ordered'],
  part: ['info', 'Part received'],
  late: ['bad', 'Late'],
};

export function DeliveryList() {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    setRows(null);
    api.get('/pms/indents/delivery')
      .then((res) => { setRows(res.data.data); setError(''); })
      .catch((err) => { setError(apiError(err)); setRows([]); });
  }, [reload]);

  if (!rows) return <Skeleton className="h-56 w-full" />;
  if (rows.length === 0 && error) return <LoadError what="the deliveries on order" error={error} onRetry={() => setReload((n) => n + 1)} />;
  if (rows.length === 0) {
    return (
      <Card>
        <EmptyState icon={Truck} title="Nothing is on order" description="Every purchase order has been delivered in full." />
      </Card>
    );
  }
  return (
    <Card>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="pl-6">Purchase order</TableHead>
            <TableHead>Vendor</TableHead>
            <TableHead>Item</TableHead>
            <TableHead className="text-right">Ordered</TableHead>
            <TableHead className="text-right">Received</TableHead>
            <TableHead className="text-right">Still to come</TableHead>
            <TableHead>Expected</TableHead>
            <TableHead className="pr-6">Status</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((x, i) => {
            const [tone, words] = DELIVERY_STATE[x.state] || ['neutral', x.state];
            return (
              <TableRow key={`${x.po._id}-${x.item._id}-${i}`}>
                <TableCell className="pl-6">
                  <Link to={`/plant/purchase-orders/${x.po._id}`} className="font-mono text-sm font-semibold hover:underline">{x.po.number}</Link>
                  {x.indents.length > 0 && <p className="text-xs text-muted-foreground">for {x.indents.map((n) => n.number).join(", ")}</p>}
                </TableCell>
                <TableCell>{x.vendorName}</TableCell>
                <TableCell className="font-medium">{x.item.name}</TableCell>
                <TableCell className="text-right tabular-nums">{fmtQty(x.qty, x.item.unit)}</TableCell>
                <TableCell className="text-right tabular-nums">{x.receivedQty > 0 ? fmtQty(x.receivedQty, x.item.unit) : '—'}</TableCell>
                <TableCell className="text-right font-semibold tabular-nums">{fmtQty(x.pendingQty, x.item.unit)}</TableCell>
                <TableCell>{x.expectedDate ? formatDate(x.expectedDate) : <span className="text-muted-foreground">not given</span>}</TableCell>
                <TableCell className="pr-6"><Chip tone={tone}>{words}</Chip></TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Stores: purchase indent from a range of the monthly plan
// ---------------------------------------------------------------------------

/**
 * The store picks days of the approved monthly plan and sees the raw and
 * packing material those batches take. To indent = needed for the plan +
 * minimum stock − in the store − on the floor − already coming. Every figure
 * can be changed and items added before it goes to purchase.
 */
export function IndentFromPlan() {
  const navigate = useNavigate();
  const today = todayIst();
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(monthEnd(today));
  const [rows, setRows] = useState([]);
  const [meta, setMeta] = useState(null);
  const [qty, setQty] = useState({});
  const [extra, setExtra] = useState([]);
  const [neededBy, setNeededBy] = useState(today);
  const [note, setNote] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const keys = useRef(0);

  const bad = !from || !to || to < from;
  useEffect(() => {
    if (bad) { setLoading(false); return; }
    let live = true;
    setLoading(true);
    api.get('/pms/indents/plan-need', { params: { from, to } })
      .then((res) => { if (!live) return;
        setRows(res.data.data);
        setMeta(res.data.meta);
        setQty(Object.fromEntries(res.data.data.map((r) => [r.item._id, r.suggest > 0 ? String(r.suggest) : ''])));
        setError('');
      })
      .catch((err) => { if (!live) return; const message = apiError(err); setError(message); toast.error(message); })
      .finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [from, to, bad, reload]);

  const nextFirst = addDays(monthEnd(today), 1);
  const PRESETS = [
    { label: 'Rest of this month', from: today, to: monthEnd(today) },
    { label: 'Next 7 days', from: today, to: addDays(today, 6) },
    { label: 'Next month', from: nextFirst, to: monthEnd(nextFirst) },
  ];

  const lines = useMemo(() => [
    ...rows.filter((r) => Number(qty[r.item._id]) > 0).map((r) => ({ item: r.item._id, qty: Number(qty[r.item._id]) })),
    ...extra.filter((e) => e.item && Number(e.qty) > 0).map((e) => ({ item: e.item._id, qty: Number(e.qty) })),
  ], [rows, qty, extra]);

  const send = async () => {
    if (!lines.length) {
      toast.error('Every quantity is 0 — there is nothing to indent');
      return;
    }
    setBusy(true);
    try {
      const plans = meta?.plans?.map((p) => p.number).join(', ');
      const res = await api.post('/pms/indents', {
        neededBy,
        source: 'plan',
        note: note.trim() || `For the plan, ${formatDate(from)} to ${formatDate(to)}${plans ? ` (${plans})` : ''}`,
        lines,
      });
      toast.success(res.data.message);
      navigate('/plant/indents', { replace: true });
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setBusy(false);
    }
  };

  const used = [...rows.map((r) => r.item._id), ...extra.map((e) => e.item?._id).filter(Boolean)];

  return (
    <div>
      <BackLink to="/plant/indents">Purchase Indents</BackLink>
      <PageHeader showTitle
        title="Purchase indent from the plan"
        description="Pick the days of the monthly plan. You see the raw and packing material the kilos on those days need, less what you already have or is coming. What is made here, such as a paste, is not bought."
      />

      <Card className="mb-4">
        <CardContent className="flex flex-wrap items-end gap-4 p-4 sm:p-6">
          <Field label="From" htmlFor="plan-from">
            <Input id="plan-from" type="date" className="h-10 w-44" value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field label="To" htmlFor="plan-to" error={bad && from && to ? 'Before the first day' : undefined}>
            <Input id="plan-to" type="date" className="h-10 w-44" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
          </Field>
          <div className="flex flex-wrap gap-2 pb-0.5">
            {PRESETS.map((p) => (
              <Button
                key={p.label} type="button" size="sm" className="h-10"
                variant={from === p.from && to === p.to ? 'default' : 'outline'}
                onClick={() => { setFrom(p.from); setTo(p.to); }}
              >
                <CalendarRange className="h-4 w-4" /> {p.label}
              </Button>
            ))}
          </div>
        </CardContent>
      </Card>

      {meta && !loading && !bad && !error && (meta.plans.length === 0 ? (
        <Alert className="mb-4">
          <TriangleAlert className="h-4 w-4" />
          <AlertDescription>
            No approved monthly plan covers these days, so only the minimum stock is counted. Production makes the plan; management approves it.
          </AlertDescription>
        </Alert>
      ) : (
        <p className="mb-3 text-sm text-muted-foreground">
          From plan {meta.plans.map((p) => p.number).join(', ')} · {formatDate(meta.from)} to {formatDate(meta.to)}. Batches already started are not counted again.
        </p>
      ))}

      <Card>
        {loading ? (
          <div className="space-y-2 p-6">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
        ) : bad ? (
          <p role="status" className="p-5 text-sm">Choose a valid date range to calculate quantities.</p>
        ) : error ? (
          <LoadError bare what="what the plan needs" error={error} onRetry={() => setReload((n) => n + 1)} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-6">Item</TableHead>
                <TableHead className="text-right">Needed for the plan</TableHead>
                <TableHead className="text-right">Minimum stock</TableHead>
                <TableHead className="text-right">In store now</TableHead>
                <TableHead className="text-right">Free in Day Store</TableHead>
                <TableHead className="text-right">Already coming</TableHead>
                <TableHead className="w-48 pr-6 text-right">To indent</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 && extra.length === 0 && (
                <TableRow>
                  <TableCell colSpan={7} className="py-10 text-center text-muted-foreground">
                    The plan needs no raw or packing material on these days, and nothing is below its minimum stock.
                  </TableCell>
                </TableRow>
              )}
              {rows.map((r) => (
                <TableRow key={r.item._id} className="align-top">
                  <TableCell className="pl-6">
                    <p className="font-medium">{r.item.name}</p>
                    <p className="text-xs text-muted-foreground">
                      <span className="font-mono">{r.item.code}</span>
                      {r.item.primaryVendor ? ` · buys from ${r.item.primaryVendor}` : ''}
                    </p>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{r.need > 0 ? fmtQty(r.need, r.item.unit) : '—'}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.par > 0 ? fmtQty(r.par, r.item.unit) : '—'}</TableCell>
                  <TableCell className="text-right tabular-nums">{fmtQty(r.inStore, r.item.unit)}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.onFloor > 0 ? fmtQty(r.onFloor, r.item.unit) : '—'}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {r.coming > 0 ? fmtQty(r.coming, r.item.unit) : '—'}
                    {r.coming > 0 && (
                      <p className="text-xs text-muted-foreground">
                        {[
                          r.onOrder > 0 && `on PO ${fmtQty(r.onOrder)}`,
                          r.onIndent > 0 && `asked ${fmtQty(r.onIndent)}`,
                          r.inQc > 0 && `in QC ${fmtQty(r.inQc)}`,
                        ].filter(Boolean).join(' · ')}
                      </p>
                    )}
                  </TableCell>
                  <TableCell className="pr-6">
                    <NumberField
                      aria-label={`To indent — ${r.item.name}`} unit={r.item.unit} value={qty[r.item._id] ?? ''} placeholder="0"
                      onChange={(e) => setQty((q) => ({ ...q, [r.item._id]: e.target.value }))}
                    />
                    {r.suggest > 0 && Number(qty[r.item._id]) !== r.suggest && (
                      <p className="mt-1 text-right text-xs text-muted-foreground">worked out {fmtQty(r.suggest, r.item.unit)}</p>
                    )}
                  </TableCell>
                </TableRow>
              ))}
              {extra.map((e) => (
                <TableRow key={e.key} className="align-top">
                  <TableCell className="pl-6" colSpan={6}>
                    <ItemPicker
                      id={`extra-${e.key}`} types={['rm', 'pm']} stockAt="rm_store" value={e.item} exclude={used}
                      onChange={(item) => setExtra((xs) => xs.map((x) => (x.key === e.key ? { ...x, item } : x)))}
                      placeholder="Search raw or packing material…"
                    />
                  </TableCell>
                  <TableCell className="pr-6">
                    <div className="flex items-start gap-1">
                      <NumberField
                        aria-label="Quantity to indent" unit={e.item?.unit} value={e.qty} placeholder="0" disabled={!e.item}
                        onChange={(ev) => setExtra((xs) => xs.map((x) => (x.key === e.key ? { ...x, qty: ev.target.value } : x)))}
                      />
                      <Button
                        type="button" variant="ghost" className="h-10 w-10 shrink-0 px-0 text-muted-foreground hover:text-destructive"
                        aria-label="Remove this line" onClick={() => setExtra((xs) => xs.filter((x) => x.key !== e.key))}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        <div className="border-t px-6 py-3">
          <Button
            type="button" variant="outline" className="h-10"
            onClick={() => setExtra((xs) => [...xs, { key: `x${++keys.current}`, item: null, qty: '' }])}
          >
            <Plus className="h-4 w-4" /> Add another item
          </Button>
        </div>
      </Card>

      <p className="mt-3 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">To indent</span> = needed for the plan + minimum stock − in store now − free in the Day Store − already coming.
        Already coming = on a purchase order, already asked for on an indent, or delivered and waiting for QC. Change any figure before sending.
      </p>

      <Card className="mt-4">
        <CardContent className="grid gap-4 p-4 sm:grid-cols-2 sm:p-6">
          <Field label="Needed by" htmlFor="plan-neededBy" hint="The day it must be in the store.">
            <Input id="plan-neededBy" type="date" className="h-10" value={neededBy} min={today} onChange={(e) => setNeededBy(e.target.value)} />
          </Field>
          <Field label="Note for purchase" htmlFor="plan-note" hint="Optional. Left blank, it says which plan days it is for.">
            <Input id="plan-note" className="h-10" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} autoComplete="off" />
          </Field>
        </CardContent>
      </Card>

      <ActionBar note={`${lines.length} item${lines.length === 1 ? '' : 's'} to indent. It goes straight to purchase — no approval needed.`}>
        <Button type="button" variant="outline" onClick={() => navigate('/plant/indents')}>Cancel</Button>
        <Button type="button" disabled={busy || loading || bad || Boolean(error) || !lines.length} onClick={send}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ClipboardList className="h-4 w-4" />}
          Send indent to purchase
        </Button>
      </ActionBar>
    </div>
  );
}

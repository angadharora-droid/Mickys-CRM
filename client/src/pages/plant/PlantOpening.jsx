import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import api, { apiError } from '@/lib/api';
import { useAuth } from '@/context/AuthContext';
import { cn, formatDate } from '@/lib/utils';
import { STORES, STORE_HINTS, STORE_TYPES, dayInput, fmtMoney, fmtQty, hasDesk, locationLabel } from '@/lib/plant';
import PageHeader from '@/components/plant/PlantHeader';
import EmptyState from '@/components/shared/EmptyState';
import ConfirmDialog from '@/components/shared/ConfirmDialog';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ActionBar, BackLink, Chip, ExpiryChip, Field, FilterChip, NumberField, Segmented, TypeChip } from '@/components/plant/PlantBits';
import ItemPicker from '@/components/plant/ItemPicker';
import LoadError, { RecordError } from '@/components/plant/LoadError';
import {
  Check, ChevronRight, ClipboardCheck, Info, ListPlus, Loader2, PencilLine, Plus, Search, Trash2, TriangleAlert, Undo2,
} from 'lucide-react';

const STATUS = {
  draft: { tone: 'neutral', label: 'Draft', icon: PencilLine },
  posted: { tone: 'good', label: 'Posted', icon: Check },
};

function StatusChip({ status }) {
  const s = STATUS[status] || STATUS.draft;
  return <Chip tone={s.tone} icon={s.icon}>{s.label}</Chip>;
}

/** Today as the value <input type="date"> wants, in the plant's own time. */
const today = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);

/** SFG and FG always sit in a batch; raw material only where expiry matters. */
const inBatches = (item) => Boolean(item) && (item.type === 'sfg' || item.type === 'fg' || item.trackExpiry);

// ---------------------------------------------------------------------------
// The count sheets
// ---------------------------------------------------------------------------

/**
 * Opening stock: one count sheet per store, counted on the go-live day. The
 * three tiles on top say where each store stands, so "what is left to count"
 * never needs a search.
 */
export default function PlantOpening() {
  const [rows, setRows] = useState([]);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    setLoading(true);
    api.get('/pms/opening')
      .then((res) => { setRows(res.data.data); setMeta(res.data.meta); setError(''); })
      .catch((err) => setError(apiError(err)))
      .finally(() => setLoading(false));
  }, [reload]);

  const byStore = useMemo(() => {
    const map = {};
    for (const key of STORES) {
      const mine = rows.filter((r) => r.store === key);
      map[key] = { posted: mine.filter((r) => r.status === 'posted'), draft: mine.find((r) => r.status === 'draft') };
    }
    return map;
  }, [rows]);

  return (
    <div>
      <PageHeader
        title="Opening Stock"
        description="The physical count of each store on the day the plant goes live. Posting a sheet puts that stock into the store — after that, stock only moves."
      >
        {meta?.canEdit && (
          <Button asChild>
            <Link to="/plant/opening/new"><Plus className="h-4 w-4" /> New count sheet</Link>
          </Button>
        )}
      </PageHeader>

      {loading ? (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-28 w-full" />)}</div>
          <Skeleton className="h-40 w-full" />
        </div>
      ) : error ? (
        <LoadError what="the count sheets" error={error} onRetry={() => setReload((n) => n + 1)} />
      ) : (
        <>
          <div className="mb-6 grid gap-3 sm:grid-cols-3">
            {STORES.map((key) => {
              const { posted, draft } = byStore[key];
              const state = posted.length ? 'posted' : draft ? 'draft' : 'none';
              const target = draft ? `/plant/opening/${draft._id}` : posted.length ? `/plant/opening/${posted[0]._id}` : `/plant/opening/new?store=${key}`;
              const canOpen = state !== 'none' || meta?.canEdit;
              return (
                <div key={key} className="flex flex-col rounded-xl border border-border/80 bg-card p-4 shadow-card">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h2 className="font-semibold leading-tight">{locationLabel(key)}</h2>
                      <p className="text-xs text-muted-foreground">{STORE_HINTS[key]}</p>
                    </div>
                    {state === 'posted' ? (
                      <Chip tone="good" icon={Check}>Counted</Chip>
                    ) : state === 'draft' ? (
                      <Chip tone="warn" icon={PencilLine}>Count in progress</Chip>
                    ) : (
                      <Chip tone="neutral">Not counted yet</Chip>
                    )}
                  </div>
                  <p className="mt-2 text-sm text-muted-foreground">
                    {state === 'posted'
                      ? `${posted.reduce((s, r) => s + r.lineCount, 0)} lines posted on ${formatDate(posted[0].postedAt || posted[0].date)}${draft ? ' · another sheet is in draft' : ''}`
                      : state === 'draft'
                        ? `${draft.number} has ${draft.lineCount} line${draft.lineCount === 1 ? '' : 's'} so far — not in stock until it is posted.`
                        : 'Count this store and enter the sheet here.'}
                  </p>
                  {canOpen && (
                    <Button asChild variant={state === 'posted' ? 'outline' : 'default'} size="sm" className="mt-3 h-10 self-start">
                      <Link to={target}>{state === 'posted' ? 'View sheet' : state === 'draft' ? 'Continue the count' : 'Start the count'}</Link>
                    </Button>
                  )}
                </div>
              );
            })}
          </div>

          {rows.length === 0 ? (
            <Card>
              <EmptyState
                icon={ClipboardCheck}
                title="No count sheet yet"
                description={meta?.canEdit
                  ? 'Start with one store: load its item list, walk the racks and type what is there. A sheet stays a draft until management posts it.'
                  : 'The store keeper enters the count sheets. They show here once started.'}
              />
            </Card>
          ) : (
            <Card>
              <CardHeader className="pb-3">
                <CardTitle>All count sheets</CardTitle>
                <CardDescription>A posted sheet is never edited — management can reverse it while its stock is still in the store.</CardDescription>
              </CardHeader>
              <CardContent className="p-0">
                <ul className="divide-y border-t">
                  {rows.map((r) => (
                    <li key={r._id}>
                      <Link
                        to={`/plant/opening/${r._id}`}
                        className="group flex items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-6"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-sm font-semibold">{r.number}</span>
                            <span className="font-medium">{locationLabel(r.store)}</span>
                            <StatusChip status={r.status} />
                          </p>
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            Counted on {formatDate(r.date)} · {r.lineCount} line{r.lineCount === 1 ? '' : 's'}
                            {r.createdBy?.name ? ` · entered by ${r.createdBy.name}` : ''}
                            {r.postedBy?.name ? ` · posted by ${r.postedBy.name}` : ''}
                          </p>
                        </div>
                        {meta?.showCost && r.value > 0 && (
                          <p className="shrink-0 text-right text-sm font-semibold tabular-nums">{fmtMoney(r.value)}</p>
                        )}
                        <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                      </Link>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// One count sheet
// ---------------------------------------------------------------------------

/**
 * The sheet a store keeper fills while walking the racks: load the store's
 * whole item list, type what is there, leave the rest blank. Blank lines are
 * simply not on the sheet. Rates are for the desks that work with money — a
 * store keeper neither sees nor changes them.
 */
export function OpeningForm() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const isNew = !id;

  const [doc, setDoc] = useState(null);
  const [existing, setExisting] = useState({});
  const [loading, setLoading] = useState(!isNew);
  const [store, setStore] = useState(STORES.includes(params.get('store')) ? params.get('store') : 'rm_store');
  const [date, setDate] = useState(today());
  const [note, setNote] = useState('');
  const [lines, setLines] = useState([]);
  const [errors, setErrors] = useState({});
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState('');
  const [confirm, setConfirm] = useState(null); // 'post' | 'reverse' | 'delete'
  const [find, setFind] = useState('');
  const [leftOnly, setLeftOnly] = useState(false);
  const keys = useRef(0);
  const newKey = () => `l${++keys.current}`;

  const canEdit = hasDesk(user, 'stores', 'management');
  const canPost = hasDesk(user, 'management');
  const showCost = hasDesk(user, 'purchase', 'accounts', 'planning', 'management');
  const status = isNew ? 'draft' : doc?.status;
  const editable = canEdit && status === 'draft';

  const [recordError, setRecordError] = useState('');
  const load = useCallback(async () => {
    setRecordError('');
    if (isNew) return;
    setLoading(true);
    try {
      const res = await api.get(`/pms/opening/${id}`);
      const d = res.data.data;
      setDoc(d);
      setExisting(d.existing || {});
      setStore(d.store);
      setDate(dayInput(d.date));
      setNote(d.note || '');
      setLines(
        d.lines.filter((l) => l.item).map((l) => ({
          key: newKey(), item: l.item, qty: l.qty, rate: l.rate > 0 ? l.rate : '', lotNo: l.lotNo || '', expiryDate: dayInput(l.expiryDate),
        }))
      );
      setErrors({});
      setDirty(false);
    } catch (err) {
      setRecordError(apiError(err));
    } finally {
      setLoading(false);
    }
  }, [id, isNew, navigate]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);

  // A half-typed count is worth a warning before the tab closes.
  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const setLine = (key, patch) => {
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
    setErrors((er) => (er[key] || er.lines ? { ...er, [key]: undefined, lines: undefined } : er));
    setDirty(true);
  };
  const removeLine = (key) => { setLines((ls) => ls.filter((l) => l.key !== key)); setDirty(true); };
  const addLine = (after, item = null) => {
    const line = { key: newKey(), item, qty: '', rate: item && showCost && item.avgCost > 0 ? item.avgCost : '', lotNo: '', expiryDate: '' };
    setLines((ls) => {
      if (!after) return [...ls, line];
      const at = ls.findIndex((l) => l.key === after);
      return [...ls.slice(0, at + 1), line, ...ls.slice(at + 1)];
    });
    setDirty(true);
  };

  /** Puts every item this store keeps on the sheet, ready to be counted. */
  const loadAll = async () => {
    setBusy('load');
    try {
      const res = await api.get('/pms/items/options', { params: { type: STORE_TYPES[store].join(','), stockAt: store, limit: 200 } });
      const have = new Set(lines.map((l) => l.item?._id).filter(Boolean));
      const fresh = res.data.data.filter((i) => !have.has(i._id));
      if (res.data.data.length === 0) {
        toast.info(`No items are kept in ${locationLabel(store)} yet. Add them under Items first.`);
      } else if (fresh.length === 0) {
        toast.info('Every item of this store is already on the sheet.');
      } else {
        setLines((ls) => [
          ...ls.filter((l) => l.item),
          ...fresh.map((item) => ({ key: newKey(), item, qty: '', rate: showCost && item.avgCost > 0 ? item.avgCost : '', lotNo: '', expiryDate: '' })),
        ]);
        setDirty(true);
        toast.success(`${fresh.length} item${fresh.length === 1 ? '' : 's'} added — type what you counted, leave the rest blank.`);
      }
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setBusy('');
    }
  };

  const counted = lines.filter((l) => l.item && Number(l.qty) > 0);
  const totalValue = counted.reduce((s, l) => s + Number(l.qty) * (Number(l.rate) || 0), 0);
  const unpriced = showCost ? counted.filter((l) => !(Number(l.rate) > 0)).length : 0;
  const anyBatches = lines.some((l) => inBatches(l.item));
  /** What the store already holds of a line's item (a posted sheet, or stock that has moved since). */
  const heldOf = (l) => (l.item ? existing[l.item._id] ?? l.item.stock ?? 0 : 0);
  const repeats = new Set(counted.filter((l) => heldOf(l) > 0).map((l) => l.item._id)).size;

  const shown = useMemo(() => {
    const q = find.trim().toLowerCase();
    return lines.filter((l) => {
      if (leftOnly && l.item && Number(l.qty) > 0) return false;
      if (!q || !l.item) return true;
      return `${l.item.name} ${l.item.code}`.toLowerCase().includes(q);
    });
  }, [lines, find, leftOnly]);

  const validate = () => {
    const found = {};
    if (!date) found.date = 'Enter the day the store was counted';
    else if (date > today()) found.date = 'The count date cannot be in the future';
    if (counted.length === 0) found.lines = 'Enter the counted quantity of at least one item';
    const seen = new Set();
    for (const l of lines) {
      if (!l.item) continue;
      if (l.qty !== '' && !(Number(l.qty) > 0)) found[l.key] = 'Enter a quantity above zero, or leave it blank';
      if (!(Number(l.qty) > 0)) continue;
      const batch = `${l.item._id}|${String(l.lotNo || '').trim().toUpperCase()}`;
      if (seen.has(batch)) found[l.key] = inBatches(l.item) ? 'This batch is on the sheet twice — give it a different batch no. or add the quantities' : 'This item is on the sheet twice';
      seen.add(batch);
    }
    setErrors(found);
    const first = Object.keys(found)[0];
    if (first) {
      setFind('');
      setLeftOnly(false);
      requestAnimationFrame(() => {
        const el = document.getElementById(`opening-${first}`);
        el?.focus();
        el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      });
      toast.error(found.lines || 'Some lines need a look — check the fields marked in red.');
      return false;
    }
    return true;
  };

  /** Saves the draft and gives back its id (a new sheet gets one here). */
  const saveDraft = async () => {
    const body = {
      store,
      date,
      note: note.trim(),
      lines: counted.map((l) => ({
        item: l.item._id,
        qty: l.qty,
        ...(showCost ? { rate: l.rate === '' ? 0 : l.rate } : {}),
        lotNo: inBatches(l.item) ? String(l.lotNo || '').trim() : '',
        expiryDate: inBatches(l.item) ? l.expiryDate || '' : '',
      })),
    };
    const res = isNew ? await api.post('/pms/opening', body) : await api.put(`/pms/opening/${id}`, body);
    setDirty(false);
    return { savedId: res.data.data._id, message: res.data.message };
  };

  const run = async (name, fn) => {
    setBusy(name);
    try {
      await fn();
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setBusy('');
    }
  };

  const onSave = () => validate() && run('save', async () => {
    const { savedId, message } = await saveDraft();
    toast.success(message);
    if (isNew) navigate(`/plant/opening/${savedId}`, { replace: true });
    else load();
  });

  const onPost = () => run('post', async () => {
    const { savedId } = await saveDraft();
    try {
      const res = await api.post(`/pms/opening/${savedId}/post`);
      toast.success(res.data.message);
    } finally {
      setConfirm(null);
      // Saved either way: show the sheet as the server now has it.
      if (isNew) navigate(`/plant/opening/${savedId}`, { replace: true });
      else load();
    }
  });

  const onReverse = () => run('reverse', async () => {
    try {
      const res = await api.post(`/pms/opening/${id}/reverse`);
      toast.success(res.data.message);
      load();
    } finally {
      setConfirm(null);
    }
  });

  const onDelete = () => run('delete', async () => {
    try {
      const res = await api.delete(`/pms/opening/${id}`);
      toast.success(res.data.message);
      setDirty(false);
      navigate('/plant/opening', { replace: true });
    } finally {
      setConfirm(null);
    }
  });

  if (recordError) return <RecordError to="/plant/opening" label="Opening stock" error={recordError} onRetry={load} />;
  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-72 w-full" />
      </div>
    );
  }

  const storeLabel = locationLabel(store);
  // An item is picked once; more batches of it come from "Another batch".
  const used = lines.filter((l) => l.item).map((l) => l.item._id);
  // Desktop columns: item, quantity, (rate), (batch, expiry), remove.
  const cols = ['minmax(0,1fr)', '150px', showCost && '150px', anyBatches && '140px', anyBatches && '160px', '44px'].filter(Boolean).join(' ');
  const storeLocked = !isNew || lines.some((l) => l.item);

  return (
    <div className="mx-auto max-w-5xl">
      <BackLink to="/plant/opening">Opening Stock</BackLink>
      <PageHeader showTitle
        title={isNew ? 'New count sheet' : `${doc.number} · ${storeLabel}`}
        description={
          isNew
            ? 'Count one store and type what is there. It stays a draft — nothing is in stock until the sheet is posted.'
            : `Counted on ${formatDate(doc.date)}${doc.createdBy?.name ? ` · entered by ${doc.createdBy.name}` : ''}${doc.postedBy?.name ? ` · posted by ${doc.postedBy.name} on ${formatDate(doc.postedAt)}` : ''}`
        }
      >
        {!isNew && <StatusChip status={doc.status} />}
      </PageHeader>

      {status === 'draft' && !canEdit && (
        <Alert className="mb-4">
          <Info className="h-4 w-4" />
          <AlertDescription>This sheet is still a draft. The store keeper fills it and management posts it.</AlertDescription>
        </Alert>
      )}
      {editable && repeats > 0 && (
        <Alert className="mb-4 border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
          <TriangleAlert className="h-4 w-4" />
          <AlertDescription>
            {repeats} item{repeats === 1 ? '' : 's'} on this sheet already {repeats === 1 ? 'has' : 'have'} stock in {storeLabel}. Posting adds to what is there — check this is not the same count entered twice.
          </AlertDescription>
        </Alert>
      )}

      <div className="space-y-4">
        {editable ? (
          <Card>
            <CardHeader className="pb-3"><CardTitle>The count</CardTitle></CardHeader>
            <CardContent>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field
                  className="sm:col-span-2" label="Store counted"
                  hint={storeLocked ? (isNew ? 'Remove the items below to change the store.' : `One sheet covers one store. ${STORE_HINTS[store]}.`) : `${STORE_HINTS[store]}.`}
                >
                  <Segmented
                    aria-label="Store counted" value={store} disabled={storeLocked}
                    onChange={(v) => { setStore(v); setLines([]); setDirty(true); }}
                    options={STORES.map((s) => ({ value: s, label: locationLabel(s) }))}
                  />
                </Field>
                <Field label="Counted on" htmlFor="opening-date" required error={errors.date} hint="The day the racks were counted — stock starts from this day.">
                  <Input
                    id="opening-date" type="date" className="h-11 sm:h-10" value={date} max={today()}
                    onChange={(e) => { setDate(e.target.value); setErrors((er) => ({ ...er, date: undefined })); setDirty(true); }}
                    aria-invalid={Boolean(errors.date)}
                  />
                </Field>
                <Field label="Note" htmlFor="opening-note" hint="Who counted, anything unusual. Optional.">
                  <Input id="opening-note" className="h-11 sm:h-10" value={note} maxLength={300} onChange={(e) => { setNote(e.target.value); setDirty(true); }} autoComplete="off" />
                </Field>
              </div>
            </CardContent>
          </Card>
        ) : (
          doc.note && (
            <Card>
              <CardContent className="p-4 text-sm"><span className="text-muted-foreground">Note: </span>{doc.note}</CardContent>
            </Card>
          )
        )}

        <Card>
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <CardTitle>{editable ? 'What is in the store' : 'Counted items'}</CardTitle>
                <CardDescription>
                  {editable
                    ? 'Type the quantity you counted. Leave an item blank if there is none — blank lines are not saved.'
                    : `${lines.length} line${lines.length === 1 ? '' : 's'}${showCost && totalValue > 0 ? ` · ${fmtMoney(totalValue)}` : ''}`}
                </CardDescription>
              </div>
              {editable && (
                <Button type="button" variant="outline" className="h-11 sm:h-10" disabled={Boolean(busy)} onClick={loadAll}>
                  {busy === 'load' ? <Loader2 className="h-4 w-4 animate-spin" /> : <ListPlus className="h-4 w-4" />}
                  Load all {storeLabel} items
                </Button>
              )}
            </div>
            {editable && lines.length > 8 && (
              <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
                <div className="relative sm:w-72">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input type="search" aria-label="Find an item on this sheet" placeholder="Find item on this sheet" className="h-11 pl-9 sm:h-10" value={find} onChange={(e) => setFind(e.target.value)} />
                </div>
                <FilterChip active={leftOnly} onClick={() => setLeftOnly((v) => !v)} count={lines.filter((l) => !(l.item && Number(l.qty) > 0)).length}>
                  Not counted yet
                </FilterChip>
              </div>
            )}
          </CardHeader>

          <CardContent className={cn(!editable && 'p-0')}>
            {editable ? (
              <>
                {lines.length === 0 ? (
                  <div className="rounded-lg border border-dashed px-4 py-8 text-center">
                    <p className="font-medium">Start with the store&rsquo;s item list</p>
                    <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
                      &ldquo;Load all {storeLabel} items&rdquo; puts every item of this store on the sheet, in name order, ready to be counted. Or add items one at a time.
                    </p>
                  </div>
                ) : (
                  <>
                    <div className="hidden gap-2 px-1 pb-2 text-xs font-medium text-muted-foreground sm:grid sm:[grid-template-columns:var(--cols)]" style={{ '--cols': cols }} aria-hidden="true">
                      <span>Item</span>
                      <span className="text-right">Counted</span>
                      {showCost && <span className="text-right">Rate</span>}
                      {anyBatches && <span>Batch no.</span>}
                      {anyBatches && <span>Expiry</span>}
                      <span />
                    </div>
                    <ul className="space-y-2 sm:space-y-1.5">
                      {shown.map((l) => {
                        const batches = inBatches(l.item);
                        const held = heldOf(l);
                        const lineName = l.item?.name || 'item';
                        return (
                          <li key={l.key} className="rounded-lg border p-3 sm:border-0 sm:p-0">
                            <div className="grid grid-cols-2 gap-2 sm:items-start sm:[grid-template-columns:var(--cols)]" style={{ '--cols': cols }}>
                              <div className="col-span-2 min-w-0 sm:col-span-1">
                                {l.item ? (
                                  <div className="flex min-h-10 items-center gap-2">
                                    <div className="min-w-0">
                                      <p className="truncate font-medium leading-snug">{l.item.name}</p>
                                      <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                                        <span className="font-mono">{l.item.code}</span>
                                        {held > 0 && <span className="text-amber-700 dark:text-amber-400">already {fmtQty(held, l.item.unit)} in store</span>}
                                      </p>
                                    </div>
                                    <TypeChip type={l.item.type} className="ml-auto shrink-0 sm:hidden" />
                                  </div>
                                ) : (
                                  <ItemPicker
                                    id={`opening-item-${l.key}`}
                                    types={STORE_TYPES[store]} stockAt={store} value={l.item} exclude={used}
                                    onChange={(item) => setLine(l.key, { item, rate: item && showCost && item.avgCost > 0 ? item.avgCost : '', lotNo: '', expiryDate: '' })}
                                    placeholder={`Search ${storeLabel} item…`}
                                  />
                                )}
                              </div>

                              <div className={cn(!showCost && 'col-span-2 sm:col-span-1')}>
                                <label htmlFor={`opening-${l.key}`} className="mb-1 block text-xs text-muted-foreground sm:sr-only">Counted</label>
                                <NumberField
                                  id={`opening-${l.key}`} aria-label={`Counted quantity of ${lineName}`}
                                  unit={l.item?.unit} value={l.qty} disabled={!l.item}
                                  onChange={(e) => setLine(l.key, { qty: e.target.value })}
                                  placeholder="0" aria-invalid={Boolean(errors[l.key])}
                                />
                              </div>

                              {showCost && (
                                <div>
                                  <label htmlFor={`opening-rate-${l.key}`} className="mb-1 block text-xs text-muted-foreground sm:sr-only">Rate per {l.item?.unit || 'unit'}</label>
                                  <NumberField
                                    id={`opening-rate-${l.key}`} aria-label={`Rate of ${lineName}`}
                                    prefix="₹" value={l.rate} disabled={!l.item}
                                    onChange={(e) => setLine(l.key, { rate: e.target.value })} placeholder="0.00"
                                  />
                                </div>
                              )}

                              {anyBatches && (batches ? (
                                <>
                                  <div>
                                    <label htmlFor={`opening-lot-${l.key}`} className="mb-1 block text-xs text-muted-foreground sm:sr-only">Batch no.</label>
                                    <Input
                                      id={`opening-lot-${l.key}`} aria-label={`Batch number of ${lineName}`}
                                      className="h-11 font-mono uppercase sm:h-10" value={l.lotNo} maxLength={40} autoComplete="off"
                                      onChange={(e) => setLine(l.key, { lotNo: e.target.value })} placeholder="OPENING"
                                    />
                                  </div>
                                  <div>
                                    <label htmlFor={`opening-exp-${l.key}`} className="mb-1 block text-xs text-muted-foreground sm:sr-only">Expiry</label>
                                    <Input
                                      id={`opening-exp-${l.key}`} type="date" aria-label={`Expiry date of ${lineName}`}
                                      className="h-11 sm:h-10" value={l.expiryDate} onChange={(e) => setLine(l.key, { expiryDate: e.target.value })}
                                    />
                                  </div>
                                </>
                              ) : (
                                <>
                                  <span className="hidden min-h-10 items-center text-muted-foreground sm:flex" aria-hidden="true">—</span>
                                  <span className="hidden min-h-10 items-center text-muted-foreground sm:flex" aria-hidden="true">—</span>
                                </>
                              ))}

                              <div className="col-span-2 flex items-center justify-between sm:col-span-1 sm:justify-end">
                                {batches ? (
                                  <button
                                    type="button" onClick={() => addLine(l.key, l.item)}
                                    className="inline-flex min-h-9 items-center gap-1 text-xs font-medium text-primary hover:underline sm:hidden"
                                  >
                                    <Plus className="h-3.5 w-3.5" /> Another batch of this item
                                  </button>
                                ) : <span className="sm:hidden" />}
                                <Button
                                  type="button" variant="ghost" className="h-10 w-10 shrink-0 px-0 text-muted-foreground hover:text-destructive"
                                  aria-label={`Remove ${lineName} from the sheet`} onClick={() => removeLine(l.key)}
                                >
                                  <Trash2 className="h-4 w-4" />
                                </Button>
                              </div>
                            </div>
                            {batches && (
                              <button
                                type="button" onClick={() => addLine(l.key, l.item)}
                                className="mt-0.5 hidden min-h-8 items-center gap-1 text-xs font-medium text-primary hover:underline sm:inline-flex"
                              >
                                <Plus className="h-3.5 w-3.5" /> Another batch of this item
                              </button>
                            )}
                            {errors[l.key] && <p className="mt-1 text-xs text-destructive" role="alert">{errors[l.key]}</p>}
                          </li>
                        );
                      })}
                    </ul>
                    {shown.length === 0 && (
                      <p className="py-6 text-center text-sm text-muted-foreground">
                        {leftOnly && !find.trim() ? 'Every item on the sheet has a quantity.' : 'No item on this sheet matches.'}
                      </p>
                    )}
                  </>
                )}

                {errors.lines && <p id="opening-lines" tabIndex={-1} className="mt-3 text-xs text-destructive" role="alert">{errors.lines}</p>}
                <Button type="button" variant="outline" className="mt-3 h-11 w-full sm:h-10 sm:w-auto" onClick={() => { setFind(''); setLeftOnly(false); addLine(null); }}>
                  <Plus className="h-4 w-4" /> Add one item
                </Button>

                {lines.length > 0 && (
                  <div className="mt-4 grid gap-3 rounded-lg bg-muted/40 p-3 text-sm sm:grid-cols-3">
                    <div>
                      <p className="text-xs text-muted-foreground">Counted so far</p>
                      <p className="font-semibold tabular-nums">{counted.length} of {lines.filter((l) => l.item).length} line{lines.filter((l) => l.item).length === 1 ? '' : 's'}</p>
                    </div>
                    {showCost && (
                      <div>
                        <p className="text-xs text-muted-foreground">Value of the count</p>
                        <p className="font-semibold tabular-nums">{fmtMoney(totalValue)}</p>
                      </div>
                    )}
                    {showCost && unpriced > 0 && (
                      <p className="text-xs text-muted-foreground sm:self-center">
                        {unpriced} counted line{unpriced === 1 ? ' has' : 's have'} no rate — {unpriced === 1 ? 'it goes' : 'they go'} in at zero value until the first purchase.
                      </p>
                    )}
                    {!showCost && (
                      <p className="text-xs text-muted-foreground sm:col-span-2 sm:self-center">Rates are filled in by management before the sheet is posted.</p>
                    )}
                  </div>
                )}
              </>
            ) : (
              <ul className="divide-y border-t">
                {lines.map((l) => (
                  <li key={l.key} className="flex items-start justify-between gap-3 px-4 py-3 sm:px-6">
                    <div className="min-w-0">
                      <p className="font-medium leading-snug">{l.item.name}</p>
                      <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                        <span className="font-mono">{l.item.code}</span>
                        {l.lotNo && <span>Batch <span className="font-mono">{l.lotNo}</span></span>}
                        {inBatches(l.item) && !l.lotNo && status === 'posted' && <span>Batch <span className="font-mono">OPENING</span></span>}
                        {l.expiryDate && <ExpiryChip date={l.expiryDate} />}
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="font-semibold tabular-nums">{fmtQty(l.qty, l.item.unit)}</p>
                      {showCost && Number(l.rate) > 0 && (
                        <p className="text-xs tabular-nums text-muted-foreground">
                          {fmtMoney(l.rate, { paise: true })}/{l.item.unit} · {fmtMoney(Number(l.qty) * Number(l.rate))}
                        </p>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      {editable && (
        <ActionBar note={canPost ? 'Posting puts these quantities into the store as stock.' : 'Save as you go. Management checks the sheet and posts it.'}>
          {!isNew && (
            <Button type="button" variant="ghost" className="text-destructive hover:bg-destructive/10 hover:text-destructive" disabled={Boolean(busy)} onClick={() => setConfirm('delete')}>
              <Trash2 className="h-4 w-4" /> Delete draft
            </Button>
          )}
          <Button type="button" variant={canPost ? 'outline' : 'default'} disabled={Boolean(busy)} onClick={onSave}>
            {busy === 'save' && <Loader2 className="h-4 w-4 animate-spin" />} Save draft
          </Button>
          {canPost && (
            <Button type="button" disabled={Boolean(busy)} onClick={() => validate() && setConfirm('post')}>
              <Check className="h-4 w-4" /> Post to stock
            </Button>
          )}
        </ActionBar>
      )}

      {!editable && status === 'posted' && canPost && (
        <ActionBar note="Reversing takes this stock back out and reopens the sheet as a draft. It works only while all of it is still in the store.">
          <Button type="button" variant="outline" disabled={Boolean(busy)} onClick={() => setConfirm('reverse')}>
            <Undo2 className="h-4 w-4" /> Reverse this sheet
          </Button>
        </ActionBar>
      )}

      <ConfirmDialog
        open={confirm === 'post'}
        onOpenChange={(v) => !v && busy !== 'post' && setConfirm(null)}
        title={`Post this count into ${storeLabel}?`}
        description={`${counted.length} line${counted.length === 1 ? '' : 's'}${showCost ? ` worth ${fmtMoney(totalValue)}` : ''} become stock in ${storeLabel} as of ${date ? formatDate(date) : 'the count date'}. A posted sheet cannot be edited — it can only be reversed while the stock is still in the store.`}
        confirmLabel="Post to stock"
        variant="default"
        loading={busy === 'post'}
        onConfirm={onPost}
      />
      <ConfirmDialog
        open={confirm === 'reverse'}
        onOpenChange={(v) => !v && busy !== 'reverse' && setConfirm(null)}
        title={`Reverse ${doc?.number || 'this sheet'}?`}
        description={`The ${lines.length} line${lines.length === 1 ? '' : 's'} of this sheet are taken back out of ${storeLabel} and the sheet becomes a draft again, to be corrected and posted afresh. Both entries stay in the ledger.`}
        confirmLabel="Reverse sheet"
        loading={busy === 'reverse'}
        onConfirm={onReverse}
      />
      <ConfirmDialog
        open={confirm === 'delete'}
        onOpenChange={(v) => !v && busy !== 'delete' && setConfirm(null)}
        title="Delete this draft?"
        description="The draft count sheet is removed for good. Nothing in stock changes — a draft was never in stock."
        confirmLabel="Delete draft"
        loading={busy === 'delete'}
        onConfirm={onDelete}
      />
    </div>
  );
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import api, { apiError } from '@/lib/api';
import { useAuth } from '@/context/AuthContext';
import { formatBytes, formatDate } from '@/lib/utils';
import { HOME_STORE, OUT_KINDS, WASTAGE_REASONS, fmtDay, fmtMoney, fmtPaperDate, fmtQty, hasDesk, locationLabel, todayIst } from '@/lib/plant';
import PageHeader from '@/components/plant/PlantHeader';
import EmptyState from '@/components/shared/EmptyState';
import Pagination from '@/components/shared/Pagination';
import ConfirmDialog from '@/components/shared/ConfirmDialog';
import FilePreviewDialog from '@/components/shared/FilePreviewDialog';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ActionBar, BackLink, Chip, Field, FilterChip, NumberField, PaperStatus, Picks, ReasonChips, Segmented } from '@/components/plant/PlantBits';
import ItemPicker from '@/components/plant/ItemPicker';
import NoteDialog from '@/components/plant/NoteDialog';
import LoadError, { RecordError } from '@/components/plant/LoadError';
import { Camera, Check, ChevronRight, Gift, Image as ImageIcon, Loader2, Plus, Search, Send, Trash2, TriangleAlert, Truck, X } from 'lucide-react';

const MAX_PHOTOS = 6;
const MAX_PHOTO_MB = 10;
const PHOTO_EDGE = 1600;

/**
 * A phone photo is several MB; a write-off photo only has to be clear. Shrinks
 * it to 1600 px on its long side so it goes up quickly on the plant's network.
 * Anything the browser cannot read is sent as it is.
 */
async function shrinkPhoto(file) {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, PHOTO_EDGE / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.size < 600 * 1024) {
      bitmap.close?.();
      return file;
    }
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    const blob = await new Promise((resolve) => { canvas.toBlob(resolve, 'image/jpeg', 0.82); });
    if (!blob || blob.size >= file.size) return file;
    const dot = file.name.lastIndexOf('.');
    return new File([blob], `${dot > 0 ? file.name.slice(0, dot) : file.name}.jpg`, { type: 'image/jpeg', lastModified: file.lastModified });
  } catch {
    return file;
  }
}

/** The photos among the files just chosen, made ready to upload, with a word about any that cannot be used. */
async function readyPhotos(chosen) {
  const ready = [];
  for (const f of chosen) {
    if (!/^image\//.test(f.type)) {
      toast.error(`${f.name} is not a photo`);
      continue;
    }
    const small = await shrinkPhoto(f);
    if (small.size > MAX_PHOTO_MB * 1024 * 1024) toast.error(`${f.name} is larger than ${MAX_PHOTO_MB} MB`);
    else ready.push(small);
  }
  return ready;
}

/**
 * A small picture of a photo: one just chosen (`file`), or one already on a
 * note (`src` — it sits behind the login, so it is fetched, not linked).
 */
function PhotoThumb({ file, src }) {
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    let made = '';
    const show = (blob) => {
      if (!live) return;
      made = URL.createObjectURL(blob);
      setUrl(made);
    };
    setUrl('');
    setFailed(false);
    if (file) show(file);
    else api.get(src, { responseType: 'blob' }).then((res) => show(res.data)).catch(() => live && setFailed(true));
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [file, src]);
  return (
    <span className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-muted">
      {failed ? <ImageIcon className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
        : url ? <img src={url} alt="" className="h-full w-full object-cover" onError={() => setFailed(true)} />
          : <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-hidden="true" />}
    </span>
  );
}

const outLabel = (o) => (o.kind === 'dispatch' && o.status === 'posted' ? 'Sent' : undefined);
const listOf = (kind) => (kind === 'dispatch' ? '/plant/dispatch' : '/plant/wastage');

function OutRow({ o }) {
  return (
    <li>
      <Link to={`/plant/outs/${o._id}`} className="group flex min-h-16 items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-5">
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm font-semibold">{o.number}</span>
            {o.kind !== 'dispatch' && <Chip tone={OUT_KINDS[o.kind].tone}>{OUT_KINDS[o.kind].short}</Chip>}
            <PaperStatus kind="out" status={o.status} label={outLabel(o)} />
            {o.photos > 0 && <span className="inline-flex items-center gap-0.5 text-xs text-muted-foreground"><Camera className="h-3 w-3" aria-hidden="true" />{o.photos}<span className="sr-only"> photo{o.photos === 1 ? '' : 's'}</span></span>}
            {o.kind === 'wastage' && o.status === 'pending' && !o.photos && <Chip tone="neutral">No photo</Chip>}
          </p>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            {formatDate(o.date)}
            {o.party ? ` · ${o.party}` : ''}
            {o.takenBy ? ` · taken by ${o.takenBy}` : ''}
            {o.invoiceNo ? ` · ${o.invoiceNo}` : ''}
            {' · '}
            {o.lines.map((l) => `${l.name} ${fmtQty(l.qty, l.unit)}${l.reason ? ` (${l.reason})` : ''}`).join(', ')}
          </p>
        </div>
        {o.value !== undefined && <p className="hidden shrink-0 text-sm font-semibold tabular-nums sm:block">{fmtMoney(o.value)}</p>}
        <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
      </Link>
    </li>
  );
}

// ---------------------------------------------------------------------------
// Wastage and free samples
// ---------------------------------------------------------------------------

/** Stock written off: wastage notes and free-sample notes, with the ones waiting for approval first. */
export default function PlantWastage() {
  const [params, setParams] = useSearchParams();
  const tab = ['pending', 'closed'].includes(params.get('tab')) ? params.get('tab') : 'posted';
  const [kind, setKind] = useState('');
  const [rows, setRows] = useState([]);
  const [meta, setMeta] = useState(null);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let live = true;
    setLoading(true);
    api.get('/pms/outs', { params: { kind: kind || 'wastage,sample', status: tab, page, limit: 30 } })
      .then((res) => { if (!live) return; setRows(res.data.data); setMeta(res.data.meta); setError(''); })
      .catch((err) => { if (!live) return; const message = apiError(err); setError(message); toast.error(message); })
      .finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [tab, kind, page, reload]);

  const setTab = (v) => { setParams(v === 'posted' ? {} : { tab: v }, { replace: true }); setPage(1); };

  return (
    <div>
      <PageHeader title="Wastage & Free Samples" description="Anything that leaves stock without being sold goes on a note here, so the book matches the shelf.">
        {meta?.canRaise && (
          <>
            <Button asChild variant="outline"><Link to="/plant/wastage/new?kind=sample"><Gift className="h-4 w-4" /> Free sample note</Link></Button>
            <Button asChild><Link to="/plant/wastage/new?kind=wastage"><Plus className="h-4 w-4" /> Wastage note</Link></Button>
          </>
        )}
      </PageHeader>

      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Segmented aria-label="Which notes" className="sm:w-96" value={tab} onChange={setTab}
          options={[{ value: 'pending', label: `Waiting${meta ? ` (${meta.pending})` : ''}` }, { value: 'posted', label: 'Posted' }, { value: 'closed', label: 'Not posted' }]} />
        <div className="flex gap-2">
          <FilterChip active={kind === ''} onClick={() => { setKind(''); setPage(1); }}>Both</FilterChip>
          <FilterChip active={kind === 'wastage'} onClick={() => { setKind('wastage'); setPage(1); }}>Wastage</FilterChip>
          <FilterChip active={kind === 'sample'} onClick={() => { setKind('sample'); setPage(1); }}>Samples</FilterChip>
        </div>
      </div>

      {loading ? (
        <div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-16 w-full" />)}</div>
      ) : error ? (
        <LoadError what="the wastage and sample notes" error={error} onRetry={() => setReload((n) => n + 1)} />
      ) : rows.length === 0 ? (
        <Card>
          <EmptyState icon={Trash2}
            title={tab === 'pending' ? 'Nothing is waiting for approval' : tab === 'closed' ? 'No rejected or cancelled notes' : 'No notes yet'}
            description={tab === 'pending' ? 'A note worth more than the limit in Plant Settings waits here until management decides.' : 'Raise a wastage note when stock is spoiled or damaged, and a free sample note when product is given away.'} />
        </Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <ul className="divide-y">{rows.map((o) => <OutRow key={o._id} o={o} />)}</ul>
            <Pagination meta={meta} onPageChange={setPage} />
          </CardContent>
        </Card>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------

/** The FG store's way out: sales orders waiting to go (when the CRM link is on) and what has been sent. */
export function PlantDispatch() {
  const { user } = useAuth();
  const [orders, setOrders] = useState([]);
  const [linked, setLinked] = useState(null);
  const [rows, setRows] = useState([]);
  const [meta, setMeta] = useState(null);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const canDispatch = hasDesk(user, 'stores', 'management');

  useEffect(() => {
    let live = true;
    setLoading(true);
    Promise.all([
      api.get('/pms/outs', { params: { kind: 'dispatch', page, limit: 30 } }),
      canDispatch ? api.get('/pms/outs/orders') : Promise.resolve(null),
    ])
      .then(([list, ord]) => {
        if (!live) return;
        setRows(list.data.data);
        setMeta(list.data.meta);
        setOrders(ord?.data.data || []);
        setLinked(ord ? ord.data.meta.linked : null);
        setError('');
      })
      .catch((err) => { if (live) setError(apiError(err)); })
      .finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [page, canDispatch, reload]);

  return (
    <div>
      <PageHeader title="Dispatch" description="Boxes leaving the FG store for a customer. The screen picks the oldest batch first and keeps the batch on the paper.">
        {canDispatch && <Button asChild><Link to="/plant/dispatch/new"><Plus className="h-4 w-4" /> New dispatch</Link></Button>}
      </PageHeader>

      {loading ? (
        <div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-20 w-full" />)}</div>
      ) : error ? (
        <LoadError what="the dispatch list" error={error} onRetry={() => setReload((n) => n + 1)} />
      ) : (
        <div className="space-y-6">
          {linked && (
            <section aria-labelledby="dsp-orders">
              <h2 id="dsp-orders" className="mb-2 text-sm font-semibold">Sales orders to send</h2>
              {orders.length === 0 ? (
                <Card><EmptyState icon={Truck} title="No invoiced order is waiting" description="A sales order shows here once accounts have invoiced it in Tally." /></Card>
              ) : (
                <ul className="space-y-3">
                  {orders.map((o) => {
                    const unmatched = o.lines.filter((l) => !l.item).length;
                    return (
                      <li key={o._id} className="rounded-xl border border-border/80 bg-card shadow-card">
                        <div className="px-4 pt-4 pb-3 sm:px-5">
                          <p className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-sm font-semibold">{o.number}</span>
                            {o.invoiceNo && <Chip tone="info">Invoice {o.invoiceNo}</Chip>}
                            {o.dispatches?.length > 0 && <Chip tone="warn">Part sent · {o.dispatches.join(', ')}</Chip>}
                            {unmatched > 0 && <Chip tone="warn" icon={TriangleAlert}>{unmatched} line{unmatched === 1 ? '' : 's'} not matched</Chip>}
                          </p>
                          <p className="mt-1 text-sm font-medium">{o.customerName}</p>
                        </div>
                        <ul className="divide-y border-t text-sm">
                          {o.lines.map((l, i) => (
                            <li key={i} className="flex items-center justify-between gap-3 px-4 py-2 sm:px-5">
                              <span className={`min-w-0 truncate ${l.item ? '' : 'text-muted-foreground'}`}>{l.item?.name || l.name}</span>
                              {l.sent > 0 ? (
                                <span className="shrink-0 text-right tabular-nums">
                                  <span className="text-xs text-muted-foreground">ordered {fmtQty(l.qty)} · sent {fmtQty(l.sent)} · </span>
                                  <span className="font-semibold">{l.left > 0 ? `${fmtQty(l.left, l.item?.unit)} left` : 'all sent'}</span>
                                </span>
                              ) : (
                                <span className="shrink-0 font-semibold tabular-nums">{fmtQty(l.qty, l.item?.unit)}</span>
                              )}
                            </li>
                          ))}
                        </ul>
                        <div className="flex justify-end border-t px-4 py-3 sm:px-5">
                          <Button asChild className="h-11 w-full sm:h-10 sm:w-auto"><Link to={`/plant/dispatch/new?order=${o._id}`}><Send className="h-4 w-4" /> {o.dispatches?.length ? 'Send the rest' : 'Dispatch this'}</Link></Button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          )}

          <section aria-labelledby="dsp-done">
            <h2 id="dsp-done" className="mb-2 text-sm font-semibold">Dispatches</h2>
            <Card>
              {rows.length === 0 ? (
                <EmptyState icon={Truck} title="Nothing has been dispatched yet" description="Each dispatch is kept here with the customer, the invoice and the batches that went." />
              ) : (
                <CardContent className="p-0">
                  <ul className="divide-y">{rows.map((o) => <OutRow key={o._id} o={o} />)}</ul>
                  <Pagination meta={meta} onPageChange={setPage} />
                </CardContent>
              )}
            </Card>
          </section>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// A new note or dispatch
// ---------------------------------------------------------------------------

const FORM = {
  wastage: {
    title: 'Wastage note', types: undefined, post: 'Post wastage note', icon: Trash2,
    description: 'Write off stock that is spoiled, expired, spilt or damaged. Say what, from where, and why.',
    note: 'A small note posts at once. One above the limit waits for management, and the stock moves when they approve.',
  },
  sample: {
    title: 'Free sample note', types: ['sfg', 'fg'], post: 'Post sample note', icon: Gift,
    description: 'Product given away free — to a customer for tasting, a trade fair, a visitor.',
    note: 'A small note posts at once. One above the limit waits for management, and the stock moves when they approve.',
  },
  dispatch: {
    title: 'New dispatch', types: ['fg', 'sfg'], post: 'Post dispatch', icon: Send,
    description: 'Packed pouches leaving the FG store, and for whom. The oldest batch is picked first.',
    note: 'The stock leaves the store as soon as the dispatch is posted.',
  },
};

/** The places that hold an item, and the batches in each — asked once the item is chosen. */
async function placesOf(item) {
  const res = await api.get('/pms/stock', { params: { search: item.name } });
  return res.data.data.filter((r) => r.item._id === item._id && r.qty > 0);
}

/**
 * One form for the three papers that take stock out for good. Each line says
 * what, from which place and (if it matters) which batch; the screen shows
 * what is there so nobody writes off more than exists.
 */
export function OutNew({ kind: fixedKind }) {
  const [params] = useSearchParams();
  const kind = fixedKind || (params.get('kind') === 'sample' ? 'sample' : 'wastage');
  const orderId = kind === 'dispatch' ? params.get('order') : null;
  // Opened from "Put in wastage" (near-expiry list, the floor): the batch is
  // filled in, the person checks it and posts it. Nothing posts by itself.
  const preset = kind !== 'dispatch' && params.get('item')
    ? { item: params.get('item'), from: params.get('from') || '', lot: params.get('lot') || 'any', qty: params.get('qty') || '', reason: params.get('reason') || '' }
    : null;
  const F = FORM[kind];
  const navigate = useNavigate();

  const [lines, setLines] = useState([]);
  const [date, setDate] = useState(todayIst());
  const [note, setNote] = useState('');
  const [party, setParty] = useState('');
  const [takenBy, setTakenBy] = useState('');
  const [photos, setPhotos] = useState([]);
  const photoInput = useRef(null);
  const [lead, setLead] = useState(null);
  const [leadSearch, setLeadSearch] = useState('');
  const [leadRows, setLeadRows] = useState([]);
  const [order, setOrder] = useState(null);
  const [orderNo, setOrderNo] = useState('');
  const [invoiceNo, setInvoiceNo] = useState('');
  const [vehicleNo, setVehicleNo] = useState('');
  const [errors, setErrors] = useState({});
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(Boolean(orderId || preset));
  const keys = useRef(0);
  const newKey = () => `l${++keys.current}`;
  const blank = () => ({ key: newKey(), item: null, places: [], location: '', lot: 'any', qty: '', reason: '' });

  const withPlaces = async (item, patch = {}) => {
    const places = await placesOf(item).catch(() => []);
    // A dispatch always leaves from the FG store: pouches are packed into boxes first.
    if (kind === 'dispatch') return { key: newKey(), item, places, location: 'fg_store', lot: 'any', qty: '', reason: '', ...patch };
    const home = places.find((p) => p.location === HOME_STORE[item.type]) || places[0];
    return { key: newKey(), item, places, location: home?.location || HOME_STORE[item.type], lot: 'any', qty: '', reason: '', ...patch };
  };

  useEffect(() => {
    if (preset) {
      api.get('/pms/stock', { params: { location: preset.from || undefined } })
        .then(async (res) => {
          const row = res.data.data.find((r) => r.item._id === preset.item && (!preset.from || r.location === preset.from));
          if (!row) { toast.info('That stock is no longer there.'); setLines([blank()]); return; }
          const line = await withPlaces(row.item, {
            location: row.location, lot: preset.lot, qty: preset.qty, reason: kind === 'wastage' ? preset.reason : '',
          });
          setLines([line]);
        })
        .catch(() => setLines([blank()]))
        .finally(() => setLoading(false));
      return;
    }
    if (!orderId) { setLines([blank()]); return; }
    api.get('/pms/outs/orders')
      .then(async (res) => {
        const o = res.data.data.find((x) => x._id === orderId);
        if (!o) { toast.info('That order is no longer waiting to be dispatched.'); navigate('/plant/dispatch', { replace: true }); return; }
        setOrder(o);
        setInvoiceNo(o.invoiceNo || '');
        // Only what is still to send; an order can go in parts.
        const matched = await Promise.all(o.lines.filter((l) => l.item && (l.left ?? l.qty) > 0)
          .map((l) => withPlaces(l.item, { qty: String(l.left ?? l.qty), ordered: l.qty, sent: l.sent || 0 })));
        setLines(matched.length ? matched : [blank()]);
      })
      .catch((err) => { toast.error(apiError(err)); navigate('/plant/dispatch', { replace: true }); })
      .finally(() => setLoading(false));
  }, [orderId]); // eslint-disable-line react-hooks/exhaustive-deps

  // CRM leads by name, a moment after typing stops.
  useEffect(() => {
    if (kind !== 'sample' || lead || leadSearch.trim().length < 2) { setLeadRows([]); return undefined; }
    const t = setTimeout(() => {
      api.get('/pms/outs/leads', { params: { search: leadSearch.trim() } }).then((res) => setLeadRows(res.data.data)).catch(() => setLeadRows([]));
    }, 250);
    return () => clearTimeout(t);
  }, [kind, lead, leadSearch]);

  const setLine = (key, patch) => {
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
    setErrors((er) => ({ ...er, [key]: undefined, lines: undefined }));
  };
  const chooseItem = async (key, item) => {
    if (!item) return setLine(key, { item: null, places: [], location: '', lot: 'any' });
    const next = await withPlaces(item);
    return setLine(key, { item: next.item, places: next.places, location: next.location, lot: 'any' });
  };

  const placeOf = (l) => l.places.find((p) => p.location === l.location);
  // Only a wastage note may take an expired batch; a sample or a dispatch never sends one out.
  const takesExpired = kind === 'wastage';
  const expiredAt = (l) => (placeOf(l)?.lots || []).filter((x) => x.expired && x.qty > 0).reduce((n, x) => n + x.qty, 0);
  const lotsOf = (l) => (placeOf(l)?.lots || []).filter((x) => x.qty > 0 && x.lotNo && (takesExpired || !x.expired));
  const available = (l) => {
    const place = placeOf(l);
    if (!place) return 0;
    if (l.lot === 'any') return Math.max(0, place.qty - (takesExpired ? 0 : expiredAt(l)));
    return place.lots.find((x) => String(x._id) === l.lot && (takesExpired || !x.expired))?.qty || 0;
  };
  const filled = lines.filter((l) => l.item);

  const validate = () => {
    const found = {};
    if (kind === 'sample' && !lead && !party.trim()) found.party = 'Say who the samples are for';
    if (kind === 'sample' && !takenBy.trim()) found.takenBy = 'Say who took the samples';
    if (kind === 'dispatch' && !order && !party.trim()) found.party = 'Say which customer the goods are going to';
    if (filled.length === 0) found.lines = 'Add at least one item';
    for (const l of filled) {
      if (!(Number(l.qty) > 0)) found[l.key] = 'Enter the quantity';
      else if (Number(l.qty) > available(l) + 0.0005) found[l.key] = `Only ${fmtQty(available(l), l.item.unit)} is there`;
      else if (kind === 'wastage' && !l.reason.trim()) found[l.key] = 'Say why it is being written off';
    }
    setErrors(found);
    const first = Object.keys(found)[0];
    if (first) {
      requestAnimationFrame(() => { const el = document.getElementById(`out-${first}`); el?.focus(); el?.scrollIntoView({ block: 'center', behavior: 'smooth' }); });
      return false;
    }
    return true;
  };

  const onPost = async () => {
    setBusy(true);
    try {
      const res = await api.post('/pms/outs', {
        kind, date, note: note.trim(), party: party.trim(), takenBy: kind === 'sample' ? takenBy.trim() : '', lead: lead?._id || null,
        salesOrder: order?._id || null, orderNo: orderNo.trim(), invoiceNo: invoiceNo.trim(), vehicleNo: vehicleNo.trim(),
        lines: filled.map((l) => ({ item: l.item._id, location: l.location, lot: l.lot === 'any' ? null : l.lot, qty: l.qty, reason: l.reason.trim() })),
      });
      toast.success(res.data.message);
      // The note stands even if a photo does not go up; it can be added on the next screen.
      if (photos.length) {
        const form = new FormData();
        photos.forEach((f) => form.append('files', f));
        try {
          await api.post(`/pms/outs/${res.data.data._id}/files`, form);
        } catch (err) {
          toast.error(`The note is saved, but the photo did not upload: ${apiError(err)}. Add it again on the next screen.`);
        }
      }
      navigate(`/plant/outs/${res.data.data._id}`, { replace: true });
    } catch (err) {
      toast.error(apiError(err));
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <div className="mx-auto max-w-3xl space-y-4"><Skeleton className="h-10 w-64" /><Skeleton className="h-64 w-full" /></div>;

  const unmatched = order ? order.lines.filter((l) => !l.item) : [];
  const pickPhotos = async (e) => {
    const chosen = [...(e.target.files || [])];
    e.target.value = '';
    const ok = await readyPhotos(chosen);
    setPhotos((ps) => [...ps, ...ok].slice(0, MAX_PHOTOS));
  };

  return (
    <div className="mx-auto max-w-3xl">
      <BackLink to={listOf(kind)}>{kind === 'dispatch' ? 'Dispatch' : 'Wastage & Free Samples'}</BackLink>
      <PageHeader showTitle title={order ? `Dispatch ${order.number}` : F.title} description={order ? `${order.customerName}${order.invoiceNo ? ` · invoice ${order.invoiceNo}` : ''}. Check the quantities against what is loaded.` : F.description} />

      <div className="space-y-4">
        {unmatched.length > 0 && (
          <Alert>
            <TriangleAlert className="h-4 w-4" />
            <AlertTitle>{unmatched.length} line{unmatched.length === 1 ? '' : 's'} of the order could not be matched to a plant item</AlertTitle>
            <AlertDescription>
              {unmatched.map((l) => `${l.name} × ${fmtQty(l.qty)}`).join(', ')}. Add {unmatched.length === 1 ? 'it' : 'them'} by hand below, and ask for the item&rsquo;s Tally name to be set in the item list so it matches next time.
            </AlertDescription>
          </Alert>
        )}

        {/* ---- who it is for ---- */}
        {kind !== 'wastage' && !order && (
          <Card>
            <CardContent className="space-y-4 p-4 sm:p-6">
              {kind === 'sample' && (
                <div>
                  <p className="mb-1.5 text-sm font-medium">A lead in the CRM <span className="font-normal text-muted-foreground">(optional)</span></p>
                  {lead ? (
                    <div className="flex items-center justify-between gap-3 rounded-lg border bg-muted/50 px-3 py-2">
                      <p className="min-w-0 text-sm"><span className="font-medium">{lead.businessName}</span><span className="text-muted-foreground"> · {lead.refNumber}{lead.city ? ` · ${lead.city}` : ''}</span></p>
                      <Button type="button" variant="ghost" className="h-9 w-9 shrink-0 px-0" aria-label="Remove the lead" onClick={() => { setLead(null); setLeadSearch(''); }}><X className="h-4 w-4" /></Button>
                    </div>
                  ) : (
                    <>
                      <div className="relative">
                        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                        <Input aria-label="Search CRM leads" className="h-11 pl-9 sm:h-10" placeholder="Search by business name" value={leadSearch} autoComplete="off" onChange={(e) => setLeadSearch(e.target.value)} />
                      </div>
                      {leadRows.length > 0 && (
                        <ul className="mt-1.5 divide-y rounded-lg border">
                          {leadRows.map((r) => (
                            <li key={r._id}>
                              <button type="button" className="flex min-h-11 w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                                onClick={() => { setLead(r); setLeadRows([]); setErrors((er) => ({ ...er, party: undefined })); }}>
                                <span className="min-w-0 truncate font-medium">{r.businessName}</span>
                                <span className="shrink-0 text-xs text-muted-foreground">{r.refNumber}{r.city ? ` · ${r.city}` : ''}</span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                      <p className="mt-1.5 text-xs text-muted-foreground">Linking the lead shows these samples on its card in the Leads CRM.</p>
                    </>
                  )}
                </div>
              )}
              {!lead && (
                <Field label={kind === 'sample' ? 'Or, who they are for' : 'Customer'} htmlFor="out-party" required={kind === 'dispatch'} error={errors.party}>
                  <Input id="out-party" className="h-11 sm:h-10" value={party} maxLength={160} autoComplete="off" placeholder={kind === 'sample' ? 'e.g. Trade fair stall, a visiting chef' : 'Name of the customer'}
                    onChange={(e) => { setParty(e.target.value); setErrors((er) => ({ ...er, party: undefined })); }} aria-invalid={Boolean(errors.party)} />
                </Field>
              )}
              {kind === 'sample' && (
                <Field label="Who took them" htmlFor="out-takenBy" required error={errors.takenBy} hint="The person carrying them out of the plant — a sales executive, a driver, the visitor.">
                  <Input id="out-takenBy" className="h-11 sm:h-10" value={takenBy} maxLength={80} autoComplete="off" placeholder="Name"
                    onChange={(e) => { setTakenBy(e.target.value); setErrors((er) => ({ ...er, takenBy: undefined })); }} aria-invalid={Boolean(errors.takenBy)} />
                </Field>
              )}
            </CardContent>
          </Card>
        )}

        {/* ---- the lines ---- */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle>{kind === 'wastage' ? 'What is being written off' : kind === 'sample' ? 'What is being given' : 'What is going'}</CardTitle>
            <CardDescription>{kind === 'dispatch' ? 'Boxes from the FG store (loose pouches from the SFG store, if they are sold loose).' : 'Choose the item, then where it is. The screen shows how much is there.'}</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="space-y-2">
              {lines.map((l) => {
                const lots = l.item ? lotsOf(l) : [];
                const place = placeOf(l);
                return (
                  <li key={l.key} className="rounded-lg border p-3">
                    <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_44px] sm:items-start">
                      <div className="min-w-0">
                        <label htmlFor={`out-item-${l.key}`} className="mb-1 block text-xs text-muted-foreground">Item</label>
                        <ItemPicker id={`out-item-${l.key}`} types={F.types} value={l.item} onChange={(item) => chooseItem(l.key, item)} placeholder="Search item…" />
                      </div>
                      <div className="flex justify-end sm:pt-5">
                        <Button type="button" variant="ghost" className="h-10 w-10 shrink-0 px-0 text-muted-foreground hover:text-destructive" aria-label={`Remove ${l.item?.name || 'this line'}`}
                          onClick={() => setLines((ls) => (ls.length > 1 ? ls.filter((x) => x.key !== l.key) : [blank()]))}>
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    </div>
                    {l.item && (
                      l.places.length === 0 ? (
                        <p className="mt-2 flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-400"><TriangleAlert className="h-3.5 w-3.5" /> There is none of this in stock anywhere in the plant.</p>
                      ) : (
                        <div className="mt-2 grid gap-2 sm:grid-cols-3">
                          <div>
                            <label htmlFor={`out-loc-${l.key}`} className="mb-1 block text-xs text-muted-foreground">From</label>
                            <Select value={l.location} onValueChange={(v) => setLine(l.key, { location: v, lot: 'any' })} disabled={kind === 'dispatch' || l.places.length === 1}>
                              <SelectTrigger id={`out-loc-${l.key}`} className="h-11 sm:h-10"><SelectValue /></SelectTrigger>
                              <SelectContent>{l.places.map((p) => <SelectItem key={p.location} value={p.location}>{locationLabel(p.location)} · {fmtQty(p.qty, l.item.unit)}</SelectItem>)}</SelectContent>
                            </Select>
                          </div>
                          <div>
                            <label htmlFor={`out-lot-${l.key}`} className="mb-1 block text-xs text-muted-foreground">Batch</label>
                            <Select value={l.lot} onValueChange={(v) => setLine(l.key, { lot: v })} disabled={lots.length === 0}>
                              <SelectTrigger id={`out-lot-${l.key}`} className="h-11 sm:h-10"><SelectValue /></SelectTrigger>
                              <SelectContent>
                                <SelectItem value="any">{lots.length ? 'Oldest first' : 'No batch number'}</SelectItem>
                                {lots.map((x) => <SelectItem key={x._id} value={String(x._id)}>{x.lotNo} · {fmtQty(x.qty, l.item.unit)}{x.expiryDate ? ` · ${x.expired ? 'EXPIRED' : 'exp'} ${fmtDay(x.expiryDate)}` : ''}</SelectItem>)}
                              </SelectContent>
                            </Select>
                          </div>
                          <div>
                            <label htmlFor={`out-${l.key}`} className="mb-1 block text-xs text-muted-foreground">Quantity</label>
                            <NumberField id={`out-${l.key}`} unit={l.item.unit} value={l.qty} placeholder="0" onChange={(e) => setLine(l.key, { qty: e.target.value })} aria-invalid={Boolean(errors[l.key])} />
                          </div>
                        </div>
                      )
                    )}
                    {l.item && place && (
                      <p className="mt-1.5 text-xs text-muted-foreground">
                        <span className="tabular-nums">{fmtQty(available(l), l.item.unit)}</span> there{l.ordered ? ` · the order asks for ${fmtQty(l.ordered, l.item.unit)}${l.sent > 0 ? `, ${fmtQty(l.sent)} sent already` : ''}` : ''}
                        {!takesExpired && expiredAt(l) > 0 && (
                          <span className="font-medium text-red-700 dark:text-red-400"> · {fmtQty(expiredAt(l), l.item.unit)} more is expired — it can only go on a wastage note</span>
                        )}
                      </p>
                    )}
                    {l.item && l.places.length > 0 && kind === 'wastage' && (
                      <Field label="Why" htmlFor={`out-why-${l.key}`} required className="mt-2">
                        <Input id={`out-why-${l.key}`} className="h-11 sm:h-10" value={l.reason} maxLength={200} autoComplete="off" onChange={(e) => setLine(l.key, { reason: e.target.value })} />
                        <ReasonChips options={WASTAGE_REASONS} value={l.reason} onPick={(r) => setLine(l.key, { reason: r })} />
                      </Field>
                    )}
                    {errors[l.key] && <p className="mt-1.5 text-xs text-destructive" role="alert">{errors[l.key]}</p>}
                  </li>
                );
              })}
            </ul>
            {errors.lines && <p id="out-lines" tabIndex={-1} className="mt-3 text-xs text-destructive" role="alert">{errors.lines}</p>}
            <Button type="button" variant="outline" className="mt-3 h-11 w-full sm:h-10 sm:w-auto" onClick={() => setLines((ls) => [...ls, blank()])}>
              <Plus className="h-4 w-4" /> Add another item
            </Button>
          </CardContent>
        </Card>

        {/* ---- the paperwork ---- */}
        <Card>
          <CardContent className="grid gap-4 p-4 sm:grid-cols-2 sm:p-6">
            <Field label={kind === 'dispatch' ? 'Dispatched on' : 'Date'} htmlFor="out-date">
              <Input id="out-date" type="date" className="h-11 sm:h-10" value={date} max={todayIst()} onChange={(e) => setDate(e.target.value)} />
            </Field>
            {kind === 'dispatch' && (
              <>
                {!order && (
                  <Field label="Sales order no." htmlFor="out-orderNo" hint="Optional.">
                    <Input id="out-orderNo" className="h-11 sm:h-10" value={orderNo} maxLength={40} autoComplete="off" onChange={(e) => setOrderNo(e.target.value)} />
                  </Field>
                )}
                <Field label="Invoice no." htmlFor="out-invoiceNo" hint="The Tally invoice the goods go with.">
                  <Input id="out-invoiceNo" className="h-11 sm:h-10" value={invoiceNo} maxLength={60} autoComplete="off" onChange={(e) => setInvoiceNo(e.target.value)} />
                </Field>
                <Field label="Vehicle no." htmlFor="out-vehicleNo" hint="Optional.">
                  <Input id="out-vehicleNo" className="h-11 uppercase sm:h-10" value={vehicleNo} maxLength={20} autoComplete="off" autoCapitalize="characters" onChange={(e) => setVehicleNo(e.target.value)} />
                </Field>
              </>
            )}
            <Field label="Note" htmlFor="out-note" hint="Optional." className={kind === 'dispatch' ? undefined : 'sm:col-span-1'}>
              <Input id="out-note" className="h-11 sm:h-10" value={note} maxLength={300} autoComplete="off" onChange={(e) => setNote(e.target.value)} />
            </Field>
          </CardContent>
        </Card>

        {/* ---- the photo ---- */}
        {kind === 'wastage' && (
          <Card>
            <CardHeader className="pb-3">
              <CardTitle>Photo</CardTitle>
              <CardDescription>Take a photo of what is being written off, so whoever approves the note can see it.</CardDescription>
            </CardHeader>
            <CardContent>
              <input ref={photoInput} type="file" accept="image/*" multiple className="sr-only" onChange={pickPhotos} aria-label="Photo of what is being written off" />
              <Button type="button" variant="outline" className="h-11 w-full sm:h-10 sm:w-auto" disabled={photos.length >= MAX_PHOTOS} onClick={() => photoInput.current?.click()}>
                <Camera className="h-4 w-4" /> {photos.length ? 'Add another photo' : 'Take or choose a photo'}
              </Button>
              {photos.length > 0 && (
                <ul className="mt-2 space-y-1.5">
                  {photos.map((f, i) => (
                    <li key={`${f.name}-${i}`} className="flex items-center gap-3 rounded-lg border p-1.5 pr-1 text-sm">
                      <PhotoThumb file={f} />
                      <span className="min-w-0 flex-1 truncate">{f.name}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">{formatBytes(f.size)}</span>
                      <Button type="button" variant="ghost" className="h-9 w-9 shrink-0 px-0" aria-label={`Remove ${f.name}`} onClick={() => setPhotos((ps) => ps.filter((_, j) => j !== i))}>
                        <X className="h-4 w-4" />
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        )}
      </div>

      <ActionBar note={F.note}>
        <Button type="button" variant="ghost" onClick={() => navigate(-1)}>Back</Button>
        <Button type="button" disabled={busy} onClick={() => validate() && setConfirming(true)}><F.icon className="h-4 w-4" /> {F.post}</Button>
      </ActionBar>

      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`${F.post}?`}
        description={`${filled.map((l) => `${l.item.name} ${fmtQty(l.qty, l.item.unit)} from the ${locationLabel(l.location)}`).join('; ')}. ${kind === 'dispatch' ? `Going to ${order?.customerName || party.trim()}.` : 'This stock leaves the book.'}${kind === 'wastage' && photos.length === 0 ? ' No photo is attached — it can be added afterwards.' : ''}`}
        confirmLabel={F.post}
        variant="default"
        loading={busy}
        onConfirm={onPost}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// One note or dispatch
// ---------------------------------------------------------------------------

export function OutView() {
  const { id } = useParams();
  const { user } = useAuth();
  const [doc, setDoc] = useState(null);
  const [meta, setMeta] = useState(null);
  const [dialog, setDialog] = useState('');
  const [busy, setBusy] = useState(false);
  const [photoBusy, setPhotoBusy] = useState('');
  const [preview, setPreview] = useState(null);
  const [removing, setRemoving] = useState(null);
  const photoInput = useRef(null);

  const [recordError, setRecordError] = useState('');
  const load = useCallback(() => {
    setRecordError('');
    api.get(`/pms/outs/${id}`)
      .then((res) => { setDoc(res.data.data); setMeta(res.data.meta); })
      .catch((err) => setRecordError(apiError(err)));
  }, [id]);
  useEffect(() => { load(); }, [load]);

  if (recordError) return <RecordError to="/plant" label="Plant home" error={recordError} onRetry={load} />;
  if (!doc) return <div className="mx-auto max-w-3xl space-y-4"><Skeleton className="h-10 w-64" /><Skeleton className="h-56 w-full" /></div>;

  const K = OUT_KINDS[doc.kind];
  const mine = String(doc.raisedBy?._id) === String(user._id);
  const pending = doc.status === 'pending';
  const canApprove = pending && meta?.canApprove;
  const canCancel = pending && (mine || meta?.canApprove);
  const sameDay = doc.postedAt && Date.now() - new Date(doc.postedAt).getTime() < 86400000;
  const canReverse = doc.status === 'posted' && (meta?.canApprove || (doc.kind === 'dispatch' && mine && sameDay));
  const photos = doc.files || [];
  const canAttach = doc.kind === 'wastage' && ['pending', 'posted'].includes(doc.status) && Boolean(meta?.canRaise) && photos.length < MAX_PHOTOS;

  const photoStep = async (key, fn) => {
    setPhotoBusy(key);
    try {
      await fn();
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setPhotoBusy('');
    }
  };
  const addPhotos = (e) => {
    const chosen = [...(e.target.files || [])];
    e.target.value = '';
    if (!chosen.length) return;
    photoStep('upload', async () => {
      const ok = (await readyPhotos(chosen)).slice(0, MAX_PHOTOS - photos.length);
      if (!ok.length) return;
      const form = new FormData();
      ok.forEach((f) => form.append('files', f));
      const res = await api.post(`/pms/outs/${id}/files`, form);
      toast.success(res.data.message);
      setDoc((d) => ({ ...d, files: res.data.data }));
    });
  };
  const openPhoto = (f) => photoStep(`file-${f._id}`, async () => {
    const res = await api.get(`/pms/outs/${id}/files/${f._id}`, { responseType: 'blob' });
    setPreview({ url: URL.createObjectURL(res.data), name: f.fileName, type: f.contentType });
  });
  const closePreview = () => {
    if (preview?.url) URL.revokeObjectURL(preview.url);
    setPreview(null);
  };
  const removePhoto = () => photoStep('remove', async () => {
    try {
      const res = await api.delete(`/pms/outs/${id}/files/${removing._id}`);
      toast.success(res.data.message);
      setDoc((d) => ({ ...d, files: res.data.data }));
    } finally {
      setRemoving(null);
    }
  });

  const act = async (path, note) => {
    setBusy(true);
    try {
      const res = await api.post(`/pms/outs/${id}/${path}`, { note });
      toast.success(res.data.message);
      setDialog('');
      load();
    } catch (err) {
      toast.error(apiError(err));
      if (path === 'approve') setDialog('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl">
      <BackLink to={listOf(doc.kind)}>{doc.kind === 'dispatch' ? 'Dispatch' : 'Wastage & Free Samples'}</BackLink>
      <PageHeader showTitle title={doc.number} description={`${K.label} · ${formatDate(doc.date)} · raised by ${doc.raisedBy?.name || 'someone'}`}>
        <PaperStatus kind="out" status={doc.status} label={outLabel(doc)} />
      </PageHeader>

      <div className="space-y-4">
        {pending && (
          <Alert>
            <TriangleAlert className="h-4 w-4" />
            <AlertTitle>Waiting for management</AlertTitle>
            <AlertDescription>
              {doc.approvalReason}. No stock has moved yet — it moves when the note is approved.
              {doc.kind === 'wastage' && photos.length === 0 && ' No photo is attached to this note.'}
            </AlertDescription>
          </Alert>
        )}
        {['rejected', 'cancelled', 'reversed'].includes(doc.status) && (
          <Alert variant="destructive">
            <AlertDescription>
              {doc.status === 'rejected' ? `Rejected by ${doc.decidedBy?.name || 'management'}` : doc.status === 'cancelled' ? 'Taken back before it was decided' : `Reversed by ${doc.decidedBy?.name || 'management'}`}
              {doc.decidedAt ? ` on ${fmtPaperDate(doc.decidedAt)}` : ''}{doc.decisionNote ? ` — ${doc.decisionNote}` : ''}. {doc.status === 'reversed' ? 'The stock came back to where it was taken from.' : 'No stock moved.'}
            </AlertDescription>
          </Alert>
        )}

        {(doc.party || doc.takenBy || doc.orderNo || doc.invoiceNo || doc.vehicleNo || doc.note) && (
          <Card>
            <CardContent className="space-y-1 p-4 text-sm sm:px-6">
              {doc.party && (
                <p>
                  <span className="text-muted-foreground">{doc.kind === 'dispatch' ? 'Customer: ' : 'For: '}</span><span className="font-medium">{doc.party}</span>
                  {doc.leadRef && <span className="text-muted-foreground"> · lead {doc.leadRef}</span>}
                </p>
              )}
              {doc.takenBy && <p><span className="text-muted-foreground">Taken by: </span><span className="font-medium">{doc.takenBy}</span></p>}
              {doc.orderNo && <p><span className="text-muted-foreground">Sales order: </span>{doc.orderNo}</p>}
              {doc.invoiceNo && <p><span className="text-muted-foreground">Invoice: </span>{doc.invoiceNo}</p>}
              {doc.vehicleNo && <p><span className="text-muted-foreground">Vehicle: </span>{doc.vehicleNo}</p>}
              {doc.note && <p><span className="text-muted-foreground">Note: </span>{doc.note}</p>}
              {doc.leadRef && doc.status === 'posted' && <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><Check className="h-3.5 w-3.5 text-emerald-600" /> Shown on the lead in the CRM as samples given.</p>}
            </CardContent>
          </Card>
        )}

        <Card>
          <CardHeader className="pb-3">
            <CardTitle>{doc.kind === 'wastage' ? 'Written off' : doc.kind === 'sample' ? 'Given away' : 'Sent'}</CardTitle>
            {doc.value !== undefined && <CardDescription>{pending ? 'About ' : ''}{fmtMoney(doc.value, { paise: true })} at cost</CardDescription>}
          </CardHeader>
          <CardContent className="p-0">
            <ul className="divide-y border-t">
              {doc.lines.filter((l) => l.item).map((l) => (
                <li key={l._id} className="px-4 py-3 sm:px-6">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-medium leading-snug">{l.item.name}</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        From the {locationLabel(l.location)}{l.reason ? ` · ${l.reason}` : ''}
                        {pending && l.lot?.lotNo ? ` · batch ${l.lot.lotNo}` : ''}
                      </p>
                    </div>
                    <p className="shrink-0 text-right font-semibold tabular-nums">
                      {fmtQty(l.qty, l.item.unit)}
                      {l.value !== undefined && <span className="block text-xs font-normal text-muted-foreground">{fmtMoney(l.value)}</span>}
                    </p>
                  </div>
                  <Picks picks={l.picks} unit={l.item.unit} lead="Batch" className="mt-1.5" />
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>

        {doc.kind === 'wastage' && (
          <Card>
            <CardHeader className="pb-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <CardTitle>Photos</CardTitle>
                  <CardDescription>What was written off, as it looked.</CardDescription>
                </div>
                {canAttach && (
                  <>
                    <input ref={photoInput} type="file" accept="image/*" multiple className="sr-only" onChange={addPhotos} aria-label="Add a photo of what was written off" />
                    <Button type="button" variant="outline" className="h-11 sm:h-10" disabled={photoBusy === 'upload'} onClick={() => photoInput.current?.click()}>
                      {photoBusy === 'upload' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Camera className="h-4 w-4" />} Add a photo
                    </Button>
                  </>
                )}
              </div>
            </CardHeader>
            <CardContent className="p-0">
              {photos.length === 0 ? (
                <p className="border-t px-6 py-6 text-center text-sm text-muted-foreground">No photo was attached.{canAttach ? ' Add one so the write-off can be checked later.' : ''}</p>
              ) : (
                <ul className="divide-y border-t">
                  {photos.map((f) => {
                    const own = String(f.uploadedBy?._id || f.uploadedBy) === String(user._id);
                    const canRemove = meta?.canApprove || (pending && own);
                    return (
                      <li key={f._id} className="flex items-center gap-2 px-4 py-2 sm:px-6">
                        <button type="button" onClick={() => openPhoto(f)} disabled={photoBusy === `file-${f._id}`}
                          className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-lg text-left hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                          <PhotoThumb src={`/pms/outs/${id}/files/${f._id}`} />
                          <span className="min-w-0">
                            <span className="block truncate text-sm font-medium">{f.fileName}</span>
                            <span className="block text-xs text-muted-foreground">{formatBytes(f.size)}{f.uploadedBy?.name ? ` · ${f.uploadedBy.name}` : ''} · {formatDate(f.uploadedAt)}</span>
                          </span>
                        </button>
                        {canRemove && (
                          <Button type="button" variant="ghost" className="h-10 w-10 shrink-0 px-0 text-muted-foreground hover:text-destructive" aria-label={`Remove ${f.fileName}`} onClick={() => setRemoving(f)}>
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </CardContent>
          </Card>
        )}
      </div>

      {(canApprove || canCancel || canReverse) && (
        <ActionBar note={canApprove ? 'Approving moves the stock out now.' : undefined}>
          {canReverse && (
            <Button type="button" variant="ghost" className="text-destructive hover:bg-destructive/10 hover:text-destructive" disabled={busy} onClick={() => setDialog('reverse')}>
              {doc.kind === 'dispatch' ? 'It did not go — reverse' : 'Reverse this note'}
            </Button>
          )}
          {canCancel && !canApprove && (
            <Button type="button" variant="ghost" className="text-destructive hover:bg-destructive/10 hover:text-destructive" disabled={busy} onClick={() => setDialog('cancel')}>Take this note back</Button>
          )}
          {canApprove && <Button type="button" variant="outline" disabled={busy} onClick={() => setDialog('reject')}>Reject</Button>}
          {canApprove && (
            <Button type="button" disabled={busy} onClick={() => setDialog('approve')}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Approve</Button>
          )}
        </ActionBar>
      )}

      <ConfirmDialog
        open={dialog === 'approve'}
        onOpenChange={(v) => !v && setDialog('')}
        title={`Approve ${doc.number}?`}
        description={`${doc.lines.filter((l) => l.item).map((l) => `${l.item.name} ${fmtQty(l.qty, l.item.unit)}`).join(', ')} will ${doc.kind === 'sample' ? 'leave stock as free samples' : 'be written off'}${doc.value !== undefined ? ` — about ${fmtMoney(doc.value)} at cost` : ''}.`}
        confirmLabel="Approve"
        variant="default"
        loading={busy}
        onConfirm={() => act('approve')}
      />
      <NoteDialog open={dialog === 'reject'} onOpenChange={(v) => !v && setDialog('')} title={`Reject ${doc.number}?`}
        description="No stock moves. Say what should be done instead, so the person who raised it knows." label="Why" required confirmLabel="Reject" variant="destructive" loading={busy} onConfirm={(n) => act('reject', n)} />
      <NoteDialog open={dialog === 'cancel'} onOpenChange={(v) => !v && setDialog('')} title={`Take ${doc.number} back?`}
        description="The note is cancelled and management will not see it any more. No stock has moved." label="Why" confirmLabel="Take it back" variant="destructive" loading={busy} onConfirm={(n) => act('cancel', n)} />
      <NoteDialog open={dialog === 'reverse'} onOpenChange={(v) => !v && setDialog('')} title={`Reverse ${doc.number}?`}
        description="The stock comes back to the place it was taken from, as if this paper was never posted." label="Why" required confirmLabel="Reverse" variant="destructive" loading={busy} onConfirm={(n) => act('reverse', n)} />
      <ConfirmDialog
        open={Boolean(removing)}
        onOpenChange={(v) => !v && photoBusy !== 'remove' && setRemoving(null)}
        title="Remove this photo?"
        description={removing ? `${removing.fileName} is removed from ${doc.number} for good.` : ''}
        confirmLabel="Remove photo"
        loading={photoBusy === 'remove'}
        onConfirm={removePhoto}
      />
      <FilePreviewDialog file={preview} onOpenChange={(v) => !v && closePreview()} />
    </div>
  );
}

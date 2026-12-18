import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import api, { apiError } from '@/lib/api';
import { useAuth } from '@/context/AuthContext';
import { formatDate } from '@/lib/utils';
import { fmtDay, fmtMoney, fmtPaperDate, fmtQty, hasDesk, todayIst } from '@/lib/plant';
import PageHeader from '@/components/plant/PlantHeader';
import EmptyState from '@/components/shared/EmptyState';
import Pagination from '@/components/shared/Pagination';
import ConfirmDialog from '@/components/shared/ConfirmDialog';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ActionBar, BackLink, ExpiryChip, Field, MoveRoute, NumberField, PaperStatus } from '@/components/plant/PlantBits';
import NoteDialog from '@/components/plant/NoteDialog';
import LoadError from '@/components/plant/LoadError';
import { Boxes, ChevronRight, Package, PackageCheck, Plus, TriangleAlert } from 'lucide-react';

/*
 * Packing into boxes. A box can hold any pouches, mixed (user, 2026-12-10):
 * an entry is the pouches packed — each product and batch moves from the SFG
 * store to the FG store under its own batch number — and the boxes used, by
 * box recipe (carton, tape, leaflet…), which leave stock (floor first, then
 * the RM store). The FG store counts packed pouches of each product.
 */

const num = (v) => Number(v) || 0;
const pouchWord = (n) => (n === 1 ? 'pouch' : 'pouches');
const boxWord = (n) => (n === 1 ? 'box' : 'boxes');

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

/** Packing: loose pouches waiting in the SFG store, and the record of what was packed. */
export default function PlantPacking() {
  const [waiting, setWaiting] = useState([]);
  const [rows, setRows] = useState([]);
  const [meta, setMeta] = useState(null);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let live = true;
    setLoading(true);
    Promise.all([api.get('/pms/packing/options'), api.get('/pms/packing', { params: { page, limit: 20 } })])
      .then(([opt, list]) => { if (!live) return;
        setWaiting(opt.data.data.products);
        setRows(list.data.data);
        setMeta(list.data.meta);
        setError('');
      })
      .catch((err) => live && setError(apiError(err)))
      .finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [page, reload]);

  const canPack = Boolean(meta?.canMake);

  return (
    <div>
      <PageHeader title="Packing into Boxes">
        {canPack && waiting.length > 0 && <Button asChild><Link to="/plant/packing/new"><Plus className="h-4 w-4" /> Pack boxes</Link></Button>}
      </PageHeader>

      {loading ? (
        <div className="space-y-3">{[0, 1].map((i) => <Skeleton key={i} className="h-28 w-full" />)}</div>
      ) : error ? (
        <LoadError what="the packing list" error={error} onRetry={() => setReload((n) => n + 1)} />
      ) : (
        <div className="space-y-6">
          <section aria-labelledby="pack-waiting">
            <h2 id="pack-waiting" className="eyebrow mb-2">Loose pouches waiting to be packed</h2>
            <Card>
              {waiting.length === 0 ? (
                <EmptyState icon={Package} title="No loose pouches are waiting" description="When a production batch is posted, its pouches show here until they are packed." />
              ) : (
                <CardContent className="p-0">
                  <ul className="divide-y">
                    {waiting.map((p) => (
                      <li key={p._id} className="px-4 py-3 sm:px-5">
                        <p className="font-medium leading-snug">{p.name}</p>
                        <ul className="mt-2 space-y-1.5">
                          {p.batches.map((b) => (
                            <li key={b.lot} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-md bg-muted/60 px-2.5 py-1.5 text-sm">
                              <span className="flex flex-wrap items-center gap-2">
                                <span className="font-mono font-medium">{b.lotNo}</span>
                                <ExpiryChip date={b.expiryDate} />
                              </span>
                              <span className="tabular-nums"><span className="font-medium">{fmtQty(b.pouches)}</span> {pouchWord(b.pouches)}</span>
                            </li>
                          ))}
                        </ul>
                      </li>
                    ))}
                  </ul>
                </CardContent>
              )}
            </Card>
          </section>

          <section aria-labelledby="pack-done">
            <h2 id="pack-done" className="eyebrow mb-2">Packing entries</h2>
            <Card>
              {rows.length === 0 ? (
                <EmptyState icon={PackageCheck} title="Nothing has been packed yet" description="Each packing entry is kept here with the pouches that went into the boxes." />
              ) : (
                <CardContent className="p-0">
                  <ul className="divide-y">
                    {rows.map((p) => (
                      <li key={p._id}>
                        <Link to={`/plant/packing/${p._id}`} className="group flex min-h-14 items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-5">
                          <div className="min-w-0 flex-1">
                            <p className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-sm font-medium">{p.number}</span>
                              <span className="text-sm text-muted-foreground">{fmtQty(p.boxCount)} {boxWord(p.boxCount)}</span>
                              {p.status === 'reversed' && <PaperStatus kind="packing" status="reversed" />}
                            </p>
                            <p className="mt-0.5 truncate text-xs text-muted-foreground">
                              {formatDate(p.date)} · {p.lines.map((l) => `${fmtQty(l.qty)} × ${l.name} (${l.lotNo})`).join(', ')}
                            </p>
                          </div>
                          <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                        </Link>
                      </li>
                    ))}
                  </ul>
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
// A new packing entry
// ---------------------------------------------------------------------------

/**
 * Pack boxes: (1) type the pouches packed beside the product and batch they
 * came from — any products can share a box; (2) type how many boxes of each
 * box recipe were used. The screen shows what the boxes take and what is in
 * stock (floor first, then the RM store).
 */
export function PackingNew() {
  const navigate = useNavigate();
  const [opts, setOpts] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [reload, setReload] = useState(0);
  const [pouches, setPouches] = useState({}); // `${item}|${lot}` -> pouches packed
  const [boxes, setBoxes] = useState({}); // box recipe id -> boxes used
  const [spoiled, setSpoiled] = useState({}); // box recipe id -> cartons spoiled
  const [date, setDate] = useState(todayIst());
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setLoadError('');
    api.get('/pms/packing/options')
      .then((res) => setOpts(res.data.data))
      .catch((err) => setLoadError(apiError(err)));
  }, [reload]);

  if (loadError) {
    return (
      <div className="mx-auto max-w-3xl">
        <BackLink to="/plant/packing">Packing into Boxes</BackLink>
        <LoadError what="the pouches waiting to be packed" error={loadError} onRetry={() => setReload((n) => n + 1)} />
      </div>
    );
  }
  if (!opts) return <div className="mx-auto max-w-3xl space-y-4"><Skeleton className="h-10 w-64" /><Skeleton className="h-64 w-full" /></div>;

  const { products, boxes: boxTypes } = opts;
  const key = (p, b) => `${p._id}|${b.lot}`;
  const pouchLines = products.flatMap((p) => p.batches.filter((b) => num(pouches[key(p, b)]) > 0).map((b) => ({ p, b, qty: num(pouches[key(p, b)]) })));
  const boxLines = boxTypes.filter((t) => num(boxes[t._id]) > 0).map((t) => ({ t, boxes: num(boxes[t._id]), spoiled: num(spoiled[t._id]) }));
  const pouchTotal = pouchLines.reduce((s, l) => s + l.qty, 0);
  const boxTotal = boxLines.reduce((s, l) => s + l.boxes, 0);

  // What the boxes take, added up over every box recipe that uses an item.
  const materialNeed = new Map();
  for (const l of boxLines) {
    for (const m of l.t.materials) {
      const cur = materialNeed.get(String(m._id)) || { m, qty: 0 };
      cur.qty += l.boxes * m.perBox + (m.carton ? l.spoiled : 0);
      materialNeed.set(String(m._id), cur);
    }
  }
  const shortOf = (m) => {
    const need = materialNeed.get(String(m._id))?.qty || 0;
    return need > m.inStock + 1e-9 ? need : 0;
  };

  const problem = () => {
    if (pouchLines.length === 0) return 'Enter the pouches packed beside at least one batch';
    for (const l of pouchLines) {
      if (!Number.isInteger(l.qty)) return `${l.p.name}: pouches are whole numbers`;
      if (l.qty > l.b.pouches) return `${l.p.name}, batch ${l.b.lotNo}: only ${fmtQty(l.b.pouches)} ${pouchWord(l.b.pouches)} are waiting`;
    }
    if (boxTypes.length === 0) return 'There is no FG recipe yet — add one in the Recipe Master first';
    if (boxLines.length === 0) return 'Enter how many boxes were used';
    for (const l of boxLines) {
      if (!Number.isInteger(l.boxes)) return `${l.t.name}: boxes are whole numbers`;
      if (!Number.isInteger(l.spoiled) || l.spoiled < 0) return `${l.t.name}: spoiled cartons are whole numbers`;
    }
    for (const { m, qty } of materialNeed.values()) {
      if (qty > m.inStock + 1e-9) return `${m.name}: ${fmtQty(qty, m.unit)} is needed for these boxes and only ${fmtQty(m.inStock, m.unit)} is in stock — ask purchase for more`;
    }
    return '';
  };

  const onPost = async () => {
    setBusy(true);
    try {
      const res = await api.post('/pms/packing', {
        date,
        note: note.trim(),
        pouches: pouchLines.map((l) => ({ item: l.p._id, lot: l.b.lot, qty: l.qty })),
        boxes: boxLines.map((l) => ({ bom: l.t._id, boxes: l.boxes, spoiled: l.spoiled || undefined })),
      });
      toast.success(res.data.message);
      navigate(`/plant/packing/${res.data.data._id}`, { replace: true });
    } catch (err) {
      toast.error(apiError(err));
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  };

  const touch = () => setError('');

  return (
    <div className="mx-auto max-w-3xl">
      <BackLink to="/plant/packing">Packing into Boxes</BackLink>
      <PageHeader showTitle title="Pack boxes" description="Any pouches can share a box. Enter the pouches packed, then the boxes used." />

      {products.length === 0 ? (
        <Card><EmptyState icon={Package} title="No loose pouches are waiting" description="There is nothing in the SFG store to pack. Post a production batch first." /></Card>
      ) : (
        <div className="space-y-6">
          <section aria-labelledby="pack-pouches" className="space-y-3">
            <h2 id="pack-pouches" className="eyebrow">1 · Pouches packed</h2>
            {products.map((p) => {
              const total = p.batches.reduce((s, b) => s + num(pouches[key(p, b)]), 0);
              return (
                <Card key={p._id}>
                  <CardHeader className="pb-3">
                    <CardTitle className="text-base font-semibold">{p.name}</CardTitle>
                    <CardDescription>{total > 0 ? `${fmtQty(total)} ${pouchWord(total)} packed` : 'Pack the oldest batch first'}</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-2">
                    {p.batches.map((b) => {
                      const n = num(pouches[key(p, b)]);
                      const over = n > b.pouches;
                      return (
                        <div key={b.lot} className="grid gap-2 rounded-lg border p-3 sm:grid-cols-[minmax(0,1fr)_170px] sm:items-center">
                          <div className="min-w-0">
                            <p className="flex flex-wrap items-center gap-2">
                              <span className="font-mono font-medium">{b.lotNo}</span>
                              {b.mfgDate && <span className="text-xs text-muted-foreground">made {fmtDay(b.mfgDate)}</span>}
                              <ExpiryChip date={b.expiryDate} />
                            </p>
                            <p className={`mt-0.5 text-xs ${over ? 'font-medium text-destructive' : 'text-muted-foreground'}`}>
                              <span className="tabular-nums">{fmtQty(b.pouches)}</span> {pouchWord(b.pouches)} waiting{over ? ' — fewer than you entered' : ''}
                            </p>
                          </div>
                          <div>
                            <label htmlFor={`pack-${key(p, b)}`} className="mb-1 block text-xs text-muted-foreground sm:sr-only">Pouches packed from {b.lotNo}</label>
                            <NumberField id={`pack-${key(p, b)}`} step="1" unit="pouch" value={pouches[key(p, b)] ?? ''} placeholder="0" aria-invalid={over}
                              onChange={(e) => { setPouches((x) => ({ ...x, [key(p, b)]: e.target.value })); touch(); }} />
                          </div>
                        </div>
                      );
                    })}
                  </CardContent>
                </Card>
              );
            })}
          </section>

          <section aria-labelledby="pack-boxes" className="space-y-3">
            <h2 id="pack-boxes" className="eyebrow">2 · Boxes used</h2>
            {boxTypes.length === 0 ? (
              <Card>
                <EmptyState icon={Boxes} title="No FG recipe yet" description="An FG recipe lists the carton and anything else one box takes. Add one in the Recipe Master, under FG recipes.">
                  <Button asChild variant="outline"><Link to="/plant/recipes?tab=fg">Open FG recipes</Link></Button>
                </EmptyState>
              </Card>
            ) : (
              <Card>
                <CardContent className="divide-y p-0">
                  {boxTypes.map((t) => {
                    const used = num(boxes[t._id]);
                    const carton = t.materials.find((m) => m.carton);
                    return (
                      <div key={t._id} className="space-y-2 px-4 py-4 sm:px-6">
                        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_170px_170px] sm:items-start">
                          <div className="min-w-0 sm:pt-7">
                            <p className="font-medium leading-snug">{t.name}</p>
                            <p className="text-xs text-muted-foreground">One box takes {t.materials.map((m) => `${fmtQty(m.perBox, m.unit)} ${m.name}`).join(' · ')}</p>
                          </div>
                          <Field label="Boxes used" htmlFor={`box-${t._id}`}>
                            <NumberField id={`box-${t._id}`} step="1" unit="box" value={boxes[t._id] ?? ''} placeholder="0"
                              onChange={(e) => { setBoxes((x) => ({ ...x, [t._id]: e.target.value })); touch(); }} />
                          </Field>
                          {carton ? (
                            <Field label="Cartons spoiled" htmlFor={`spoil-${t._id}`} hint="Torn or wet. Usually 0.">
                              <NumberField id={`spoil-${t._id}`} step="1" unit={carton.unit} value={spoiled[t._id] ?? ''} placeholder="0"
                                onChange={(e) => { setSpoiled((x) => ({ ...x, [t._id]: e.target.value })); touch(); }} />
                            </Field>
                          ) : <span />}
                        </div>
                        {used > 0 && (
                          <ul className="space-y-0.5 text-xs">
                            {t.materials.map((m) => {
                              const short = shortOf(m);
                              return (
                                <li key={m._id} className={short ? 'flex items-center gap-1.5 font-medium text-amber-700 dark:text-amber-400' : 'text-muted-foreground'}>
                                  {short ? <TriangleAlert className="h-3.5 w-3.5 shrink-0" /> : null}
                                  <span>
                                    {m.name}: <span className="tabular-nums">{fmtQty(m.inStock, m.unit)}</span> in stock · these boxes use{' '}
                                    <span className="tabular-nums">{fmtQty(used * m.perBox + (m.carton ? num(spoiled[t._id]) : 0), m.unit)}</span>
                                    {short ? ' — not enough, ask purchase' : ''}
                                  </span>
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </div>
                    );
                  })}
                </CardContent>
              </Card>
            )}
          </section>

          <Card>
            <CardContent className="grid gap-4 p-4 sm:grid-cols-2 sm:p-6">
              <Field label="Packed on" htmlFor="pack-date">
                <Input id="pack-date" type="date" className="h-10" value={date} max={todayIst()} onChange={(e) => setDate(e.target.value)} />
              </Field>
              <Field label="Note" htmlFor="pack-note" hint="Optional.">
                <Input id="pack-note" className="h-10" value={note} maxLength={300} autoComplete="off" onChange={(e) => setNote(e.target.value)} />
              </Field>
            </CardContent>
          </Card>
          {error && <p id="pack-error" className="text-sm text-destructive" role="alert">{error}</p>}
        </div>
      )}

      {products.length > 0 && (
        <ActionBar note={pouchTotal > 0 || boxTotal > 0 ? `${fmtQty(pouchTotal)} ${pouchWord(pouchTotal)} in ${fmtQty(boxTotal)} ${boxWord(boxTotal)}. The pouches keep their batch number in the FG store.` : 'The pouches keep their batch number in the FG store.'}>
          <Button type="button" variant="ghost" onClick={() => navigate('/plant/packing')}>Cancel</Button>
          <Button type="button" disabled={busy} onClick={() => { const p = problem(); setError(p); if (!p) setConfirming(true); else requestAnimationFrame(() => document.getElementById('pack-error')?.scrollIntoView({ block: 'center', behavior: 'smooth' })); }}>
            <PackageCheck className="h-4 w-4" /> Post packing
          </Button>
        </ActionBar>
      )}

      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Post this packing entry?"
        description={`${pouchLines.map((l) => `${fmtQty(l.qty)} ${l.p.name} (${l.b.lotNo})`).join(', ')} into ${boxLines.map((l) => `${fmtQty(l.boxes)} × ${l.t.name}`).join(' and ')}. The pouches move from the SFG store to the FG store; the cartons and other box material leave stock.`}
        confirmLabel="Post packing"
        variant="default"
        loading={busy}
        onConfirm={onPost}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// One packing entry
// ---------------------------------------------------------------------------

export function PackingView() {
  const { id } = useParams();
  const { user } = useAuth();
  const [doc, setDoc] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [reversing, setReversing] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    setLoadError('');
    api.get(`/pms/packing/${id}`)
      .then((res) => setDoc(res.data.data))
      .catch((err) => setLoadError(apiError(err)));
  }, [id]);
  useEffect(() => { load(); }, [load]);

  if (loadError) {
    return (
      <div className="mx-auto max-w-3xl">
        <BackLink to="/plant/packing">Packing into Boxes</BackLink>
        <LoadError what="this packing entry" error={loadError} onRetry={load} />
      </div>
    );
  }
  if (!doc) return <div className="mx-auto max-w-3xl space-y-4"><Skeleton className="h-10 w-64" /><Skeleton className="h-56 w-full" /></div>;

  const canReverse = doc.status === 'posted' && (hasDesk(user, 'management') || String(doc.postedBy?._id) === String(user._id));

  const onReverse = async (why) => {
    setBusy(true);
    try {
      const res = await api.post(`/pms/packing/${id}/reverse`, { note: why });
      toast.success(res.data.message);
      setReversing(false);
      load();
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl">
      <BackLink to="/plant/packing">Packing into Boxes</BackLink>
      <PageHeader showTitle title={doc.number} description={`Packed on ${formatDate(doc.date)} · entered by ${doc.postedBy?.name || 'someone'}`}>
        <PaperStatus kind="packing" status={doc.status} />
      </PageHeader>

      <div className="space-y-4">
        {doc.status === 'reversed' && (
          <Alert variant="destructive">
            <AlertDescription>Reversed by {doc.reversedBy?.name || 'someone'} on {fmtPaperDate(doc.reversedAt)}{doc.reverseNote ? ` — ${doc.reverseNote}` : ''}. The pouches are loose in the SFG store again.</AlertDescription>
          </Alert>
        )}

        {doc.legacy ? <LegacyLines doc={doc} /> : (
          <>
            <Card>
              <CardHeader className="pb-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle className="text-base font-semibold">{fmtQty(doc.pouchCount)} {pouchWord(doc.pouchCount)} packed</CardTitle>
                  <MoveRoute from="sfg_store" to="fg_store" />
                </div>
              </CardHeader>
              <CardContent className="p-0">
                <ul className="divide-y border-t">
                  {doc.pouches.filter((l) => l.item).map((l) => (
                    <li key={l._id} className="flex items-start justify-between gap-3 px-4 py-3 sm:px-6">
                      <div className="min-w-0">
                        <p className="font-medium leading-snug">{l.item.name}</p>
                        <p className="mt-0.5 text-xs text-muted-foreground">Batch <span className="font-mono font-medium text-foreground">{l.lotNo}</span></p>
                      </div>
                      <p className="shrink-0 text-right font-medium tabular-nums">
                        {fmtQty(l.qty)} {pouchWord(l.qty)}
                        {l.unitCost !== undefined && <span className="block text-xs font-normal text-muted-foreground">{fmtMoney(l.unitCost, { paise: true })} a pouch</span>}
                      </p>
                    </li>
                  ))}
                </ul>
                {doc.value !== undefined && (
                  <p className="flex justify-between border-t px-4 py-3 text-sm sm:px-6"><span className="text-muted-foreground">Pouches at cost</span><span className="font-medium tabular-nums">{fmtMoney(doc.value)}</span></p>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base font-semibold">{fmtQty(doc.boxCount)} {boxWord(doc.boxCount)} used</CardTitle>
              </CardHeader>
              <CardContent className="p-0">
                <ul className="divide-y border-t">
                  {doc.boxes.map((b) => (
                    <li key={b._id} className="px-4 py-3 sm:px-6">
                      <p className="flex flex-wrap items-baseline justify-between gap-2">
                        <span className="font-medium">{b.name}</span>
                        <span className="tabular-nums">{fmtQty(b.boxes)} {boxWord(b.boxes)}{b.spoiled > 0 ? ` · ${fmtQty(b.spoiled)} carton${b.spoiled === 1 ? '' : 's'} spoiled` : ''}</span>
                      </p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        Took {b.materials.filter((m) => m.item).map((m) => `${fmtQty(m.qty, m.item.unit)} ${m.item.name}`).join(' · ')}
                        {b.value !== undefined ? ` · ${fmtMoney(b.value)}` : ''}
                      </p>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          </>
        )}
        {doc.note && <Card><CardContent className="p-4 text-sm sm:px-6"><span className="text-muted-foreground">Note: </span>{doc.note}</CardContent></Card>}
      </div>

      {canReverse && (
        <ActionBar note="Entered wrongly? Reversing puts the pouches back in the SFG store and the box material back in stock, as long as the pouches have not been dispatched.">
          <Button type="button" variant="ghost" className="text-destructive hover:bg-destructive/10 hover:text-destructive" disabled={busy} onClick={() => setReversing(true)}>Reverse this entry</Button>
        </ActionBar>
      )}

      <NoteDialog
        open={reversing}
        onOpenChange={setReversing}
        title={`Reverse ${doc.number}?`}
        description="The pouches leave the FG store and are loose in the SFG store again; the cartons and other box material go back to stock."
        label="Why"
        required
        confirmLabel="Reverse entry"
        variant="destructive"
        loading={busy}
        onConfirm={onReverse}
      />
    </div>
  );
}

/** An entry made before mixed boxes: one boxed product per line. */
function LegacyLines({ doc }) {
  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-base font-semibold">{fmtQty(doc.boxCount)} {boxWord(doc.boxCount)} packed</CardTitle>
          <MoveRoute from="sfg_store" to="fg_store" />
        </div>
        <CardDescription>Packed before boxes could hold mixed pouches.</CardDescription>
      </CardHeader>
      <CardContent className="p-0">
        <ul className="divide-y border-t">
          {doc.lines.filter((l) => l.fg).map((l) => (
            <li key={l._id} className="flex items-start justify-between gap-3 px-4 py-3 sm:px-6">
              <div className="min-w-0">
                <p className="font-medium leading-snug">{l.fg.name}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Batch <span className="font-mono font-medium text-foreground">{l.lotNo}</span> · {fmtQty(l.pouches)} pouches
                  {l.boxItem ? ` · ${fmtQty(l.boxQty)} ${l.boxItem.name}${l.boxQty > l.boxes ? ` (${fmtQty(l.boxQty - l.boxes)} spoiled)` : ''}` : ''}
                </p>
              </div>
              <p className="shrink-0 text-right font-medium tabular-nums">
                {fmtQty(l.boxes, l.fg.unit)}
                {l.unitCost !== undefined && <span className="block text-xs font-normal text-muted-foreground">{fmtMoney(l.unitCost, { paise: true })} a box</span>}
              </p>
            </li>
          ))}
        </ul>
        {doc.value !== undefined && (
          <p className="flex justify-between border-t px-4 py-3 text-sm sm:px-6"><span className="text-muted-foreground">Value at cost</span><span className="font-medium tabular-nums">{fmtMoney(doc.value)}</span></p>
        )}
      </CardContent>
    </Card>
  );
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import api, { apiError } from '@/lib/api';
import { useAuth } from '@/context/AuthContext';
import { formatDate } from '@/lib/utils';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { fmtMoney, fmtPaperDate, fmtQty, hasDesk, todayIst, tomorrowIst } from '@/lib/plant';
import PageHeader from '@/components/plant/PlantHeader';
import EmptyState from '@/components/shared/EmptyState';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ActionBar, BackLink, Chip, ExpiryChip, Field, MoveRoute, NumberField, Picks, TypeChip } from '@/components/plant/PlantBits';
import ConfirmDialog from '@/components/shared/ConfirmDialog';
import ItemPicker from '@/components/plant/ItemPicker';
import NoteDialog from '@/components/plant/NoteDialog';
import LoadError, { RecordError } from '@/components/plant/LoadError';
import { ArrowDownToLine, ArrowUpFromLine, ChevronRight, ClipboardList, CookingPot, Factory, Gift, Loader2, Plus, Trash2, TriangleAlert, Warehouse } from 'lucide-react';

/*
 * The Day Store: production's own store (the stock place `floor`). Production
 * asks the RM store for a batch's material on the day or one day before; what
 * the store gives is kept here until the batch uses it. What is left over goes
 * back to the RM store on a return slip.
 */

/** The one word a material indent needs. */
const miStatus = (d) => (d.status === 'cancelled' ? ['neutral', 'Cancelled'] : d.status === 'rejected' ? ['bad', 'Not given'] : ['open', 'pending'].includes(d.status) ? ['warn', 'Waiting'] : ['good', 'Given']);
const slipStatus = (s) => (s.status === 'cancelled' ? ['bad', 'Cancelled'] : ['good', 'Done']);
const itemsText = (lines) => lines.filter((l) => l.item || l.name).map((l) => `${l.item?.name || l.name} ${fmtQty(l.qty, l.item?.unit || l.unit)}`).join(', ');

// ---------------------------------------------------------------------------
// The Day Store's page
// ---------------------------------------------------------------------------

/** Who may raise a wastage or sample note (the server checks the same desks). */
const NOTE_DESKS = ['stores', 'production', 'qc', 'management'];
/** The day a batch is for, the way the floor says it. */
const dayWord = (date) => {
  const day = String(date).slice(0, 10);
  return day === todayIst() ? 'today' : day === tomorrowIst() ? 'tomorrow' : formatDate(date);
};
const isPouch = (r) => r.item.type === 'sfg' || r.item.type === 'fg';

export default function PlantFloor() {
  const { user } = useAuth();
  const [material, setMaterial] = useState([]);
  const [pouches, setPouches] = useState([]);
  const [indents, setIndents] = useState([]);
  const [returns, setReturns] = useState([]);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    setLoading(true);
    Promise.all([
      api.get('/pms/day-store'),
      api.get('/pms/stock', { params: { location: 'floor' } }),
      api.get('/pms/material-indents', { params: { status: 'all' } }),
      api.get('/pms/slips', { params: { kind: 'return', limit: 10 } }),
    ])
      .then(([store, floor, asked, back]) => {
        setMaterial(store.data.data);
        setPouches(floor.data.data.filter((r) => r.qty > 0 && isPouch(r)));
        setIndents(asked.data.data.slice(0, 30));
        setMeta(asked.data.meta);
        setReturns(back.data.data);
        setError('');
      })
      .catch((err) => setError(apiError(err)))
      .finally(() => setLoading(false));
  }, [reload]);

  const canNote = hasDesk(user, ...NOTE_DESKS);

  return (
    <div>
      <PageHeader title="Day Store" description="Material the RM store gave for the batches of today and tomorrow. It stays here until the batch uses it.">
        {meta?.canReturn && material.some((r) => r.qty > 0) && (
          <Button asChild variant="outline"><Link to="/plant/returns/new"><ArrowDownToLine className="h-4 w-4" /> Return to RM store</Link></Button>
        )}
      </PageHeader>

      {loading ? (
        <div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-28 w-full" />)}</div>
      ) : error ? (
        <LoadError what="the Day Store" error={error} onRetry={() => setReload((n) => n + 1)} />
      ) : (
        <div className="space-y-6">
          {pouches.length > 0 && (
            <section aria-labelledby="floor-pouches">
              <h2 id="floor-pouches" className="mb-1 text-sm font-semibold">Pouches to clear</h2>
              <p className="mb-2 text-xs text-muted-foreground">
                Rejected pouches and the ones QC kept stay here after the batch is posted. Nothing goes to wastage or samples by itself — put each one where it belongs.
              </p>
              <Card className="border-amber-300 dark:border-amber-900">
                <CardContent className="p-0">
                  <ul className="divide-y">
                    {pouches.flatMap((r) => r.lots.filter((l) => l.qty > 0).map((l) => {
                      const q = `item=${r.item._id}&from=floor&lot=${l._id || 'any'}&qty=${l.qty}`;
                      const back = { to: '/plant/floor', label: 'Day Store' };
                      return (
                        <li key={`${r.item._id}-${l._id}`} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                          <div className="min-w-0">
                            <p className="font-medium leading-snug">{r.item.name} <TypeChip type={r.item.type} className="ml-1 align-middle" /></p>
                            <p className="text-xs text-muted-foreground">
                              {l.lotNo ? <>Batch <span className="font-mono font-medium text-foreground">{l.lotNo}</span> · </> : null}
                              <span className="font-semibold tabular-nums text-foreground">{fmtQty(l.qty, r.item.unit)}</span>
                            </p>
                          </div>
                          {canNote && (
                            <div className="flex shrink-0 flex-wrap gap-2">
                              <Button asChild variant="outline" size="sm" className="h-9">
                                <Link to={`/plant/wastage/new?kind=wastage&${q}`} state={{ back }}><Trash2 className="h-3.5 w-3.5" /> Put in wastage</Link>
                              </Button>
                              <Button asChild variant="outline" size="sm" className="h-9">
                                <Link to={`/plant/wastage/new?kind=sample&${q}`} state={{ back }}><Gift className="h-3.5 w-3.5" /> Put in samples</Link>
                              </Button>
                            </div>
                          )}
                        </li>
                      );
                    }))}
                  </ul>
                </CardContent>
              </Card>
            </section>
          )}

          <section aria-labelledby="floor-stock">
            <h2 id="floor-stock" className="mb-2 text-sm font-semibold">Material in the Day Store</h2>
            <Card className="overflow-hidden">
              {material.length === 0 ? (
                <EmptyState icon={Warehouse} title="The Day Store is empty" description="When production asks for material and the RM store gives it, it is kept here until the batch is made." />
              ) : (
                <CardContent className="p-0">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Material</TableHead>
                        <TableHead className="text-right">Came in today</TableHead>
                        <TableHead className="text-right">Used today</TableHead>
                        <TableHead className="text-right">Here now</TableHead>
                        <TableHead>Kept for</TableHead>
                        <TableHead className="text-right">Left over</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {material.map((r) => {
                        const { unit } = r.item;
                        const dash = <span className="text-muted-foreground/60">—</span>;
                        return (
                          <TableRow key={r.item._id}>
                            <TableCell>
                              <p className="font-medium leading-snug">{r.item.name}</p>
                              {r.item.code && <p className="font-mono text-xs text-muted-foreground">{r.item.code}</p>}
                            </TableCell>
                            <TableCell className="text-right tabular-nums">{r.cameIn > 0 ? fmtQty(r.cameIn, unit) : dash}</TableCell>
                            <TableCell className="text-right tabular-nums">{r.used > 0 ? fmtQty(r.used, unit) : dash}</TableCell>
                            <TableCell className="text-right text-base font-semibold tabular-nums">{fmtQty(r.qty, unit)}</TableCell>
                            <TableCell>
                              {r.batches.length === 0 ? <span className="text-sm text-muted-foreground">No batch</span> : (
                                <ul className="space-y-1">
                                  {r.batches.map((b) => (
                                    <li key={b._id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
                                      <Link to={`/plant/batches/${b._id}`} className="font-mono font-medium text-primary hover:underline">{b.number}</Link>
                                      <span className="tabular-nums">{fmtQty(b.qty, unit)}</span>
                                      <span className="text-xs text-muted-foreground">{dayWord(b.date)}</span>
                                    </li>
                                  ))}
                                </ul>
                              )}
                              {r.short > 0 && <p className="mt-1 text-xs font-medium text-amber-700 dark:text-amber-400">{fmtQty(r.short, unit)} less than these batches need. The rest comes from the RM store.</p>}
                            </TableCell>
                            <TableCell className="text-right font-semibold tabular-nums">{r.free > 0 ? fmtQty(r.free, unit) : dash}</TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </CardContent>
              )}
            </Card>
          </section>

          <section aria-labelledby="floor-asked">
            <h2 id="floor-asked" className="mb-2 text-sm font-semibold">Material asked for</h2>
            <Card>
              {indents.length === 0 ? (
                <EmptyState icon={ClipboardList} title="Nothing asked for yet" description="Each time production asks the RM store for material, the paper is kept here." />
              ) : (
                <CardContent className="p-0">
                  <ul className="divide-y">
                    {indents.map((d) => {
                      const [tone, label] = miStatus(d);
                      return (
                        <li key={d._id}>
                          <Link to={`/plant/material-indents/${d._id}`} className="group flex min-h-14 items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-5">
                            <div className="min-w-0 flex-1">
                              <p className="flex flex-wrap items-center gap-2">
                                <span className="font-mono text-sm font-semibold">{d.number}</span>
                                <Chip tone={tone}>{label}</Chip>
                                {d.bomName && <Chip tone="info">{d.note || d.bomName}</Chip>}
                              </p>
                              <p className="mt-0.5 truncate text-xs text-muted-foreground">
                                {formatDate(d.createdAt)} · {d.raisedBy?.name || 'someone'} · {itemsText(d.lines)}
                              </p>
                            </div>
                            <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                </CardContent>
              )}
            </Card>
          </section>

          {returns.length > 0 && (
            <section aria-labelledby="floor-returns">
              <h2 id="floor-returns" className="mb-2 text-sm font-semibold">Returned to the RM store</h2>
              <Card>
                <CardContent className="p-0">
                  <ul className="divide-y">{returns.map((s) => <SlipRow key={s._id} s={s} />)}</ul>
                </CardContent>
              </Card>
            </section>
          )}
        </div>
      )}
    </div>
  );
}

/** One row of a slip list. */
function SlipRow({ s }) {
  const Icon = s.kind === 'issue' ? ArrowUpFromLine : ArrowDownToLine;
  const [tone, label] = slipStatus(s);
  return (
    <li>
      <Link
        to={`/plant/slips/${s._id}`}
        className="group flex min-h-14 items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-5"
      >
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"><Icon className="h-4 w-4" /></span>
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm font-semibold">{s.number}</span>
            <Chip tone={tone}>{label}</Chip>
          </p>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">{fmtPaperDate(s.date)} · {itemsText(s.lines)}</p>
        </div>
        <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
      </Link>
    </li>
  );
}

// ---------------------------------------------------------------------------
// A material indent
// ---------------------------------------------------------------------------

/** A new material indent, or one already raised. */
export function MaterialIndentForm() {
  const { id } = useParams();
  return id ? <MaterialIndentView id={id} /> : <MaterialIndentNew />;
}

/**
 * A new material indent: pick the recipe and the number of batches and the
 * quantities fill themselves; anything else is added by hand. Saving moves
 * the material to the Day Store at once.
 */
function MaterialIndentNew() {
  const navigate = useNavigate();
  const { state } = useLocation();
  const [recipes, setRecipes] = useState([]);
  const [inStore, setInStore] = useState(null);
  const [bom, setBom] = useState('');
  const [batches, setBatches] = useState('1');
  const [note, setNote] = useState('');
  const [lines, setLines] = useState([]);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const keys = useRef(0);
  const newKey = () => `l${++keys.current}`;

  const fromRecipe = (recipe, n) => recipe.ingredients.map((i) => ({
    key: newKey(), item: { _id: i.item, name: i.name, unit: i.unit, type: i.type }, qty: Math.round(i.qty * n * 1000) / 1000,
  }));

  useEffect(() => {
    setLines([{ key: newKey(), item: null, qty: '' }]);
    api.get('/pms/stock', { params: { location: 'rm_store' } })
      .then((res) => setInStore(new Map(res.data.data.map((r) => [String(r.item._id), r.qty]))))
      .catch(() => setInStore(new Map()));
    api.get('/pms/batches/recipes').then((res) => {
      setRecipes(res.data.data);
      // Opened from the monthly plan's day target: the recipe and its batches come filled in.
      const recipe = state?.bom ? res.data.data.find((r) => r._id === state.bom) : null;
      if (!recipe) return;
      const n = Number(state.batches) > 0 ? Number(state.batches) : 1;
      setBom(recipe._id);
      setBatches(String(n));
      setLines(fromRecipe(recipe, n));
    }).catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const held = (item) => (inStore && item ? inStore.get(String(item._id)) || 0 : undefined);

  const setLine = (key, patch) => {
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
    setErrors((er) => ({ ...er, [key]: undefined, lines: undefined }));
  };

  /** The recipe's ingredients × the number of batches, replacing what the sheet held for those items. */
  const fill = () => {
    const recipe = recipes.find((r) => r._id === bom);
    const n = Number(batches);
    if (!recipe) return setErrors((er) => ({ ...er, bom: 'Choose the recipe first' }));
    if (!(n > 0)) return setErrors((er) => ({ ...er, batches: 'How many batches?' }));
    const ids = new Set(recipe.ingredients.map((i) => i.item));
    setLines((ls) => [...fromRecipe(recipe, n), ...ls.filter((l) => l.item && !ids.has(l.item._id))]);
    setErrors({});
    return toast.success(`Filled for ${fmtQty(n)} × ${recipe.name}.`);
  };

  const filled = lines.filter((l) => l.item);
  const short = filled.filter((l) => held(l.item) !== undefined && Number(l.qty) > held(l.item));

  const onSave = async () => {
    const found = {};
    if (filled.length === 0) found.lines = 'Add at least one item';
    for (const l of filled) {
      if (!(Number(l.qty) > 0)) found[l.key] = 'Enter how much is needed';
      else if (held(l.item) !== undefined && Number(l.qty) > held(l.item)) found[l.key] = `Only ${fmtQty(held(l.item), l.item.unit)} in the RM store — enter less, or ask purchase for it`;
    }
    setErrors(found);
    const first = Object.keys(found)[0];
    if (first) {
      requestAnimationFrame(() => document.getElementById(`mi-${first}`)?.focus());
      return;
    }
    setBusy(true);
    try {
      const res = await api.post('/pms/material-indents', {
        note: note.trim(), bom: bom || null, batches: bom ? batches : undefined,
        lines: filled.map((l) => ({ item: l.item._id, qty: l.qty })),
      });
      toast.success(res.data.message);
      navigate('/plant/floor', { replace: true });
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setBusy(false);
    }
  };

  const used = filled.map((l) => l.item._id);

  return (
    <div className="mx-auto max-w-3xl">
      <BackLink to="/plant/floor">Day Store</BackLink>
      <PageHeader showTitle title="Material indent" description="Say what production needs. When you save, it moves from the RM store to the Day Store at once." />

      <div className="space-y-4">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2"><CookingPot className="h-4 w-4 text-muted-foreground" /> For a recipe</CardTitle>
            <CardDescription>Pick the recipe and the number of batches — the quantities are worked out for you. You can skip this and add items yourself.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_130px_auto] sm:items-end">
            <Field label="Recipe" htmlFor="mi-bom" error={errors.bom}>
              <Select value={bom} onValueChange={(v) => { setBom(v); setErrors((er) => ({ ...er, bom: undefined })); }}>
                <SelectTrigger id="mi-bom" className="h-11 sm:h-10"><SelectValue placeholder={recipes.length ? 'Choose a recipe' : 'No approved recipe yet'} /></SelectTrigger>
                <SelectContent>{recipes.map((r) => <SelectItem key={r._id} value={r._id}>{r.name} · {fmtQty(r.batchSizeKg, 'kg')}</SelectItem>)}</SelectContent>
              </Select>
            </Field>
            <Field label="Batches" htmlFor="mi-batches" error={errors.batches}>
              <NumberField id="mi-batches" value={batches} onChange={(e) => { setBatches(e.target.value); setErrors((er) => ({ ...er, batches: undefined })); }} />
            </Field>
            <Button type="button" variant="outline" className="h-11 sm:h-10" onClick={fill} disabled={!recipes.length}>Fill from recipe</Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle>Material needed</CardTitle>
            <CardDescription>Raw and packing material. The RM store's stock is shown under each item.</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="space-y-2">
              {lines.map((l) => {
                const have = held(l.item);
                const over = have !== undefined && Number(l.qty) > have;
                return (
                  <li key={l.key} className="rounded-lg border p-3">
                    <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_170px_44px] sm:items-start">
                      <div className="min-w-0">
                        <label htmlFor={`mi-item-${l.key}`} className="mb-1 block text-xs text-muted-foreground">Item</label>
                        <ItemPicker id={`mi-item-${l.key}`} types={['rm', 'pm']} stockAt="rm_store" value={l.item} exclude={used}
                          onChange={(item) => setLine(l.key, { item })} placeholder="Search raw or packing material…" />
                      </div>
                      <div>
                        <label htmlFor={`mi-${l.key}`} className="mb-1 block text-xs text-muted-foreground">Quantity</label>
                        <NumberField id={`mi-${l.key}`} unit={l.item?.unit} value={l.qty} disabled={!l.item} placeholder="0"
                          onChange={(e) => setLine(l.key, { qty: e.target.value })} aria-invalid={Boolean(errors[l.key]) || over} />
                      </div>
                      <div className="flex justify-end sm:pt-5">
                        <Button type="button" variant="ghost" className="h-10 w-10 shrink-0 px-0 text-muted-foreground hover:text-destructive"
                          aria-label={`Remove ${l.item?.name || 'this line'}`} onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}>
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    </div>
                    {have !== undefined && (
                      <p className={`mt-1.5 text-xs ${over ? 'font-medium text-red-700 dark:text-red-400' : 'text-muted-foreground'}`}>
                        In the RM store: <span className="tabular-nums">{fmtQty(have, l.item.unit)}</span>{over ? ' — not enough' : ''}
                      </p>
                    )}
                    {errors[l.key] && <p className="mt-1 text-xs text-destructive" role="alert">{errors[l.key]}</p>}
                  </li>
                );
              })}
            </ul>
            {errors.lines && <p className="mt-3 text-xs text-destructive" role="alert">{errors.lines}</p>}
            <Button type="button" variant="outline" className="mt-3 h-11 w-full sm:h-10 sm:w-auto" onClick={() => setLines((ls) => [...ls, { key: newKey(), item: null, qty: '' }])}>
              <Plus className="h-4 w-4" /> Add another item
            </Button>
            <Field label="Note" htmlFor="mi-note" className="mt-4" hint="Optional.">
              <Input id="mi-note" className="h-11 sm:h-10" value={note} maxLength={300} autoComplete="off" onChange={(e) => setNote(e.target.value)} />
            </Field>
          </CardContent>
        </Card>

        {short.length > 0 && (
          <Alert variant="destructive">
            <TriangleAlert className="h-4 w-4" />
            <AlertDescription>
              The RM store does not have enough {short.map((l) => l.item.name).join(', ')}. Enter less, or raise a purchase indent for it.
            </AlertDescription>
          </Alert>
        )}
      </div>

      <ActionBar note="The material leaves the RM store as soon as you save.">
        <Button type="button" variant="ghost" onClick={() => navigate(-1)}>Back</Button>
        <Button type="button" disabled={busy} onClick={onSave}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Factory className="h-4 w-4" />} Move to the Day Store
        </Button>
      </ActionBar>
    </div>
  );
}

/** A material indent already raised: what moved, and a way to undo a mistake. */
function MaterialIndentView({ id }) {
  const { user } = useAuth();
  const [doc, setDoc] = useState(null);
  const [cancelling, setCancelling] = useState(false);
  const [busy, setBusy] = useState(false);

  const [recordError, setRecordError] = useState('');
  const load = useCallback(() => {
    setRecordError('');
    api.get(`/pms/material-indents/${id}`)
      .then((res) => setDoc(res.data.data))
      .catch((err) => setRecordError(apiError(err)));
  }, [id]);
  useEffect(() => { load(); }, [load]);

  if (recordError) return <RecordError to="/plant/floor" label="Day Store" error={recordError} onRetry={load} />;
  if (!doc) return <div className="mx-auto max-w-3xl space-y-4"><Skeleton className="h-10 w-64" /><Skeleton className="h-56 w-full" /></div>;

  const [tone, label] = miStatus(doc);
  const slip = doc.slips.find((s) => s.status !== 'cancelled');
  const mine = String(doc.raisedBy?._id) === String(user._id);
  const canCancel = Boolean(slip) && (mine || hasDesk(user, 'management'));

  const onCancel = async (why) => {
    setBusy(true);
    try {
      await api.post(`/pms/slips/${slip._id}/cancel`, { note: why });
      toast.success(`${doc.number} cancelled — the material is back in the RM store`);
      setCancelling(false);
      load();
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl">
      <BackLink to="/plant/floor">Day Store</BackLink>
      <PageHeader showTitle title={doc.number} description={`Raised by ${doc.raisedBy?.name || 'someone'} on ${formatDate(doc.createdAt)}`}>
        <Chip tone={tone}>{label}</Chip>
      </PageHeader>

      <div className="space-y-4">
        {doc.status === 'cancelled' && (
          <Alert>
            <AlertDescription>
              Cancelled{doc.closedBy?.name ? ` by ${doc.closedBy.name}` : ''}{doc.closedAt ? ` on ${formatDate(doc.closedAt)}` : ''}{doc.closeNote ? ` — ${doc.closeNote}` : ''}. The material went back into the RM store.
            </AlertDescription>
          </Alert>
        )}

        <Card>
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle>Material</CardTitle>
              <MoveRoute from="rm_store" to="floor" />
            </div>
            {(doc.bomName || doc.note) && (
              <CardDescription>
                {doc.bomName ? `For ${fmtQty(doc.batches)} × ${doc.bomName}` : ''}{doc.bomName && doc.note ? ' · ' : ''}{doc.note}
              </CardDescription>
            )}
          </CardHeader>
          <CardContent className="p-0">
            <ul className="divide-y border-t">
              {doc.lines.filter((l) => l.item).map((l) => (
                <li key={l._id} className="flex items-start justify-between gap-3 px-4 py-3 sm:px-6">
                  <p className="min-w-0 font-medium leading-snug">{l.item.name} <TypeChip type={l.item.type} className="ml-1 align-middle" /></p>
                  <p className="shrink-0 font-semibold tabular-nums">{fmtQty(l.qty, l.item.unit)}</p>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      </div>

      {canCancel && (
        <ActionBar note="Raised by mistake? Cancelling puts the material back in the RM store, as long as no batch has used it.">
          <Button type="button" variant="ghost" className="text-destructive hover:bg-destructive/10 hover:text-destructive" disabled={busy} onClick={() => setCancelling(true)}>
            Cancel this indent
          </Button>
        </ActionBar>
      )}

      <NoteDialog
        open={cancelling}
        onOpenChange={setCancelling}
        title={`Cancel ${doc.number}?`}
        description="The material goes back into the RM store."
        label="Why"
        required
        confirmLabel="Cancel indent"
        variant="destructive"
        loading={busy}
        onConfirm={onCancel}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// A return slip
// ---------------------------------------------------------------------------

/** Handing unused material back: everything in the Day Store is listed, type what goes back. */
export function ReturnNew() {
  const navigate = useNavigate();
  const [rows, setRows] = useState(null);
  const [qty, setQty] = useState({});
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  const [recordError, setRecordError] = useState('');
  const load = useCallback(() => {
    setRecordError('');
    api.get('/pms/stock', { params: { location: 'floor' } })
      .then((res) => {
        // One row per item and batch: the batch going back is the one in hand.
        setRows(
          res.data.data
            .filter((r) => ['rm', 'pm'].includes(r.item.type))
            .flatMap((r) => r.lots.filter((l) => l.qty > 0).map((l) => ({ key: `${r.item._id}|${l._id || ''}`, item: r.item, lot: l })))
        );
      })
      .catch((err) => setRecordError(apiError(err)));
  }, []);
  useEffect(load, [load]);
  if (recordError) return <RecordError to="/plant/floor" label="Day Store" error={recordError} onRetry={load} />;

  if (!rows) return <div className="mx-auto max-w-3xl space-y-4"><Skeleton className="h-10 w-64" /><Skeleton className="h-64 w-full" /></div>;

  const chosen = rows.filter((r) => Number(qty[r.key]) > 0);
  const over = chosen.find((r) => Number(qty[r.key]) > r.lot.qty);

  const onPost = async () => {
    setBusy(true);
    try {
      const res = await api.post('/pms/returns', {
        note: note.trim(),
        lines: chosen.map((r) => ({ item: r.item._id, lot: r.lot._id || null, qty: qty[r.key] })),
      });
      toast.success(res.data.message);
      navigate('/plant/floor', { replace: true });
    } catch (err) {
      toast.error(apiError(err));
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  };

  const start = () => {
    if (chosen.length === 0) return setError('Enter how much of at least one item is going back');
    if (over) return setError(`Only ${fmtQty(over.lot.qty, over.item.unit)} of ${over.item.name} is in the Day Store`);
    setError('');
    return setConfirming(true);
  };

  return (
    <div className="mx-auto max-w-3xl">
      <BackLink to="/plant/floor">Day Store</BackLink>
      <PageHeader showTitle title="Return to the store" description="Material production did not use goes back into the RM store." />

      <Card>
        {rows.length === 0 ? (
          <EmptyState icon={Factory} title="Nothing to return" description="Only material that is in the Day Store and not used yet can go back." />
        ) : (
          <>
            <CardHeader className="pb-3">
              <CardTitle>In the Day Store now</CardTitle>
              <CardDescription>Type a quantity beside what is going back. Leave the rest blank.</CardDescription>
            </CardHeader>
            <CardContent>
              <ul className="space-y-2">
                {rows.map((r) => (
                  <li key={r.key} className="grid gap-2 rounded-lg border p-3 sm:grid-cols-[minmax(0,1fr)_170px] sm:items-center">
                    <div className="min-w-0">
                      <p className="font-medium leading-snug">{r.item.name}</p>
                      <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        <span className="tabular-nums">{fmtQty(r.lot.qty, r.item.unit)} here</span>
                        {r.lot.lotNo && <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono font-medium text-foreground">{r.lot.lotNo}</span>}
                        <ExpiryChip date={r.lot.expiryDate} />
                      </p>
                    </div>
                    <div>
                      <label htmlFor={`ret-${r.key}`} className="mb-1 block text-xs text-muted-foreground sm:sr-only">Going back</label>
                      <NumberField id={`ret-${r.key}`} unit={r.item.unit} value={qty[r.key] ?? ''} placeholder="0" max={r.lot.qty}
                        onChange={(e) => { setQty((q) => ({ ...q, [r.key]: e.target.value })); setError(''); }}
                        aria-invalid={Number(qty[r.key]) > r.lot.qty} />
                    </div>
                  </li>
                ))}
              </ul>
              <Field label="Note" htmlFor="ret-note" className="mt-4" hint="Optional — why it is going back.">
                <Input id="ret-note" className="h-11 sm:h-10" value={note} maxLength={300} autoComplete="off" onChange={(e) => setNote(e.target.value)} />
              </Field>
              {error && <p className="mt-3 text-xs text-destructive" role="alert">{error}</p>}
            </CardContent>
          </>
        )}
      </Card>

      {rows.length > 0 && (
        <ActionBar note="The material is back in the RM store as soon as you save.">
          <Button type="button" variant="ghost" onClick={() => navigate(-1)}>Back</Button>
          <Button type="button" disabled={busy} onClick={start}><ArrowDownToLine className="h-4 w-4" /> Return to the store</Button>
        </ActionBar>
      )}

      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Return this to the store?"
        description={`${chosen.map((r) => `${r.item.name} ${fmtQty(qty[r.key], r.item.unit)}`).join(', ')} — out of the Day Store, back into the RM Store.`}
        confirmLabel="Return"
        variant="default"
        loading={busy}
        onConfirm={onPost}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// One slip
// ---------------------------------------------------------------------------

/** An issue or return slip: what moved and from which batches. */
export function SlipView() {
  const { id } = useParams();
  const { user } = useAuth();
  const [doc, setDoc] = useState(null);
  const [cancelling, setCancelling] = useState(false);
  const [busy, setBusy] = useState(false);

  const [recordError, setRecordError] = useState('');
  const load = useCallback(() => {
    setRecordError('');
    api.get(`/pms/slips/${id}`)
      .then((res) => setDoc(res.data.data))
      .catch((err) => setRecordError(apiError(err)));
  }, [id]);
  useEffect(() => { load(); }, [load]);

  if (recordError) return <RecordError to="/plant/floor" label="Day Store" error={recordError} onRetry={load} />;
  if (!doc) return <div className="mx-auto max-w-3xl space-y-4"><Skeleton className="h-10 w-64" /><Skeleton className="h-56 w-full" /></div>;

  const issue = doc.kind === 'issue';
  const mine = String(doc.postedBy?._id) === String(user._id);
  const canCancel = doc.status !== 'cancelled' && (mine || hasDesk(user, 'management'));
  const home = hasDesk(user, 'production', 'planning') ? { to: '/plant/floor', label: 'Day Store' } : { to: '/plant/store/rm', label: 'RM Store' };
  const [tone, label] = slipStatus(doc);

  const onCancel = async (why) => {
    setBusy(true);
    try {
      const res = await api.post(`/pms/slips/${id}/cancel`, { note: why });
      toast.success(res.data.message);
      setCancelling(false);
      load();
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl">
      <BackLink to={home.to}>{home.label}</BackLink>
      <PageHeader showTitle title={doc.number} description={`${issue ? 'To the Day Store' : 'Returned'} by ${doc.postedBy?.name || 'someone'} on ${fmtPaperDate(doc.date)}`}>
        <Chip tone={tone}>{label}</Chip>
      </PageHeader>

      <div className="space-y-4">
        {doc.status === 'cancelled' && (
          <Alert variant="destructive">
            <AlertDescription>Cancelled by {doc.cancelledBy?.name || 'someone'} on {fmtPaperDate(doc.cancelledAt)}{doc.cancelNote ? ` — ${doc.cancelNote}` : ''}. The stock went back where it was.</AlertDescription>
          </Alert>
        )}

        <Card>
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle>{issue ? 'Moved to the Day Store' : 'Returned to the store'}</CardTitle>
              <MoveRoute from={issue ? 'rm_store' : 'floor'} to={issue ? 'floor' : 'rm_store'} />
            </div>
            {doc.indent && (
              <CardDescription>
                Material indent <Link className="font-medium text-primary hover:underline" to={`/plant/material-indents/${doc.indent._id}`}>{doc.indent.number}</Link>
                {doc.indent.bomName ? ` (${fmtQty(doc.indent.batches)} × ${doc.indent.bomName})` : ''}
              </CardDescription>
            )}
          </CardHeader>
          <CardContent className="p-0">
            <ul className="divide-y border-t">
              {doc.lines.filter((l) => l.item).map((l) => (
                <li key={l._id} className="px-4 py-3 sm:px-6">
                  <div className="flex items-start justify-between gap-3">
                    <p className="min-w-0 font-medium leading-snug">{l.item.name}</p>
                    <p className="shrink-0 text-right font-semibold tabular-nums">
                      {fmtQty(l.qty, l.item.unit)}
                      {l.value !== undefined && <span className="block text-xs font-normal text-muted-foreground">{fmtMoney(l.value)}</span>}
                    </p>
                  </div>
                  <Picks picks={l.picks} unit={l.item.unit} lead="Batch" className="mt-1.5" />
                  {l.note && <p className="mt-1 text-xs text-muted-foreground">{l.note}</p>}
                </li>
              ))}
            </ul>
            {doc.value !== undefined && (
              <p className="flex justify-between border-t px-4 py-3 text-sm sm:px-6"><span className="text-muted-foreground">Value at cost</span><span className="font-semibold tabular-nums">{fmtMoney(doc.value)}</span></p>
            )}
          </CardContent>
        </Card>
        {doc.note && <Card><CardContent className="p-4 text-sm sm:px-6"><span className="text-muted-foreground">Note: </span>{doc.note}</CardContent></Card>}
      </div>

      {canCancel && (
        <ActionBar>
          <Button type="button" variant="ghost" className="text-destructive hover:bg-destructive/10 hover:text-destructive" disabled={busy} onClick={() => setCancelling(true)}>
            Cancel this slip
          </Button>
        </ActionBar>
      )}

      <NoteDialog
        open={cancelling}
        onOpenChange={setCancelling}
        title={`Cancel ${doc.number}?`}
        description={issue ? 'The material goes back into the RM store. It cannot be cancelled once a batch has used it.' : 'The material goes back into the Day Store.'}
        label="Why"
        required
        confirmLabel="Cancel slip"
        variant="destructive"
        loading={busy}
        onConfirm={onCancel}
      />
    </div>
  );
}

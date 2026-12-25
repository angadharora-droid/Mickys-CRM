import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import api, { apiError } from '@/lib/api';
import { useAuth } from '@/context/AuthContext';
import { cn, formatDate } from '@/lib/utils';
import { fmtMoney, fmtQty, hasDesk } from '@/lib/plant';
import PageHeader from '@/components/plant/PlantHeader';
import EmptyState from '@/components/shared/EmptyState';
import ConfirmDialog from '@/components/shared/ConfirmDialog';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Skeleton } from '@/components/ui/skeleton';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ActionBar, BackLink, Chip, Field, NumberField, Segmented } from '@/components/plant/PlantBits';
import ItemPicker from '@/components/plant/ItemPicker';
import LoadError, { RecordError } from '@/components/plant/LoadError';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ItemDialog } from './PlantItems';
import { Check, ChevronRight, Clock, CookingPot, Info, Loader2, Plus, Search, Trash2, Undo2, X } from 'lucide-react';

const STATUS = {
  active: { tone: 'good', label: 'In use', icon: Check },
  pending: { tone: 'warn', label: 'Waiting for approval', icon: Clock },
  draft: { tone: 'neutral', label: 'Draft' },
  archived: { tone: 'neutral', label: 'Old version' },
};

function StatusChip({ status }) {
  const s = STATUS[status] || STATUS.draft;
  return <Chip tone={s.tone} icon={s.icon}>{s.label}</Chip>;
}

// ---------------------------------------------------------------------------
// The recipe master: SFG recipes (a cooked batch) and box recipes (one box)
// ---------------------------------------------------------------------------

// Kind 'fg' is a box recipe: what one box takes. It names no product — any
// pouches can go into a box, mixed, and are chosen on the packing screen.
const KIND = {
  sfg: {
    tag: 'SFG', tone: 'info', label: 'SFG recipes', new: 'New SFG recipe',
    about: 'Cooked from raw material, then filled into pouches (SKUs) or kept loose for other recipes.',
  },
  fg: {
    tag: 'FG', tone: 'good', label: 'FG recipes', new: 'New FG recipe',
    about: 'What one box takes — the carton, tape, leaflet. Any pouches can be packed into it, mixed; they are chosen when packing.',
  },
};

export function KindChip({ kind }) {
  const k = KIND[kind] || KIND.sfg;
  return <Chip tone={k.tone}>{k.tag}</Chip>;
}

/** BOM ID: the SFG recipe's batch letters, or BOX for a box recipe, with the version. */
const bomId = (r) => `${r.kind === 'fg' ? 'BOX' : r.batchPrefix}-v${r.version}`;

/** The carton of a box recipe, as packing finds it: the first packing item taken one to a box. */
const cartonOf = (lines) => lines.find((l) => l.item?.type === 'pm' && Number(l.qty) === 1) || null;

/**
 * A box recipe whose every version is retired — such as the old one-product
 * box recipes from before boxes took any pouches. Kept out of the list unless asked for.
 */
const retiredBox = (r) => r.kind === 'fg' && r.status === 'archived' && !r.waiting;

/** "Carton 12 x 1 kg × 1 · Product Leaflet × 1" — what one box takes. */
const boxTakes = (lines) => lines
  .filter((l) => l.item)
  .map((l) => `${l.item.name} × ${fmtQty(l.qty, ['pcs', 'nos'].includes(l.item.unit) ? undefined : l.item.unit)}`)
  .join(' · ');

/**
 * The recipe master. An SFG recipe turns raw material into a cooked batch and
 * fills it into pouches; a box recipe says what one box takes (carton, tape,
 * leaflet). The two are separate recipes, each approved on its own.
 */
export default function PlantRecipes() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'fg' ? 'fg' : 'sfg';
  const [rows, setRows] = useState([]);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [search, setSearch] = useState('');
  const [showOld, setShowOld] = useState(false);
  const navigate = useNavigate();

  useEffect(() => {
    setLoading(true);
    api.get('/pms/boms')
      .then((res) => { setRows(res.data.data); setMeta(res.data.meta); setError(''); })
      .catch((err) => setError(apiError(err)))
      .finally(() => setLoading(false));
  }, [reload]);

  const ofKind = useMemo(() => rows.filter((r) => (r.kind || 'sfg') === tab && (showOld || !retiredBox(r))), [rows, tab, showOld]);
  const oldBoxes = tab === 'fg' ? rows.filter(retiredBox).length : 0;
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return ofKind;
    return ofKind.filter((r) => [r.name, r.batchPrefix, ...r.ingredients.map((l) => l.item?.name), ...(r.outputs || []).map((o) => o.item?.name)]
      .join(' ').toLowerCase().includes(q));
  }, [ofKind, search]);
  const count = (k) => rows.filter((r) => (r.kind || 'sfg') === k && !retiredBox(r)).length;
  // Only pouch sizes can lack a recipe: a box recipe names no product.
  const missing = tab === 'sfg' ? meta?.noRecipe?.sfg || [] : [];
  const showCost = Boolean(meta?.showCost);
  const open = (r) => navigate(`/plant/recipes/${r._id}`);

  return (
    <div>
      <PageHeader title="Recipe Master" description="SFG recipes cook a batch and fill it into pouches; FG recipes say what one box takes. Each is approved by management.">
        {meta?.canEdit && (
          <>
            <Button asChild variant={tab === 'sfg' ? 'default' : 'outline'}>
              <Link to="/plant/recipes/new?kind=sfg"><Plus className="h-4 w-4" /> {KIND.sfg.new}</Link>
            </Button>
            <Button asChild variant={tab === 'fg' ? 'default' : 'outline'}>
              <Link to="/plant/recipes/new?kind=fg"><Plus className="h-4 w-4" /> {KIND.fg.new}</Link>
            </Button>
          </>
        )}
      </PageHeader>

      {meta?.canApprove && meta.pending > 0 && (
        <Alert className="mb-4 border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
          <Clock className="h-4 w-4" />
          <AlertDescription>
            {meta.pending} recipe{meta.pending === 1 ? ' is' : 's are'} waiting for your approval. Open {meta.pending === 1 ? 'it' : 'each one'} to approve or send it back.
          </AlertDescription>
        </Alert>
      )}

      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Segmented
          aria-label="Kind of recipe"
          className="w-[26rem]"
          value={tab}
          onChange={(k) => { setParams(k === 'fg' ? { tab: 'fg' } : {}, { replace: true }); setSearch(''); }}
          options={[
            { value: 'sfg', label: `${KIND.sfg.label} (${count('sfg')})` },
            { value: 'fg', label: `${KIND.fg.label} (${count('fg')})` },
          ]}
        />
        <div className="relative ml-auto w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input type="search" aria-label="Search recipes" placeholder={tab === 'fg' ? 'Search box or material' : 'Search product or ingredient'} className="h-10 pl-9" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
      </div>
      <p className="mb-3 text-sm text-muted-foreground"><KindChip kind={tab} /> <span className="ml-1">{KIND[tab].about}</span></p>

      {missing.length > 0 && (
        <Alert className="mb-4">
          <Info className="h-4 w-4" />
          <AlertDescription>
            {missing.length} pouch{missing.length === 1 ? ' is' : 'es are'} not filled by any SFG recipe yet: {missing.map((p) => p.name).join(', ')}. Add {missing.length === 1 ? 'it' : 'them'} under &ldquo;Filled into&rdquo; on the right SFG recipe.
          </AlertDescription>
        </Alert>
      )}

      <Card className="overflow-hidden">
        {loading ? (
          <div className="space-y-3 p-4">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
        ) : error ? (
          <LoadError bare what="the recipes" error={error} onRetry={() => setReload((n) => n + 1)} />
        ) : ofKind.length === 0 ? (
          <EmptyState
            icon={CookingPot}
            title={tab === 'fg' ? 'No FG recipes yet' : `No ${KIND[tab].label} yet`}
            description={tab === 'fg'
              ? 'An FG recipe lists the carton and anything else one box takes — tape, leaflet. Any pouches can be packed into the box, mixed; they are chosen on the packing screen.'
              : 'An SFG recipe says what goes into one cooked batch and which pouch sizes it is filled into.'}
          >
            {meta?.canEdit && <Button asChild><Link to={`/plant/recipes/new?kind=${tab}`}><Plus className="h-4 w-4" /> {KIND[tab].new}</Link></Button>}
          </EmptyState>
        ) : shown.length === 0 ? (
          <EmptyState icon={Search} title="No matching recipes" description="Try a different product or ingredient.">
            <Button variant="outline" onClick={() => setSearch('')}>Clear search</Button>
          </EmptyState>
        ) : tab === 'sfg' ? (
          <Table className="table-fixed min-w-[1080px] print:min-w-0">
            <TableHeader>
              <TableRow>
                <TableHead className="w-[22%]">Product</TableHead>
                <TableHead className="w-28">BOM ID</TableHead>
                <TableHead className="w-28 text-right">Written for</TableHead>
                <TableHead>Made from</TableHead>
                <TableHead className="w-[20%]">Filled into (SKU)</TableHead>
                {showCost && <TableHead className="w-28 text-right">Material / kg</TableHead>}
                <TableHead className="w-40">Status</TableHead>
                <TableHead className="w-10"><span className="sr-only">Open</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((r) => (
                <TableRow key={r._id} className="cursor-pointer align-top" onClick={() => open(r)}>
                  <TableCell className="py-3">
                    <Link to={`/plant/recipes/${r._id}`} className="font-medium hover:underline" onClick={(e) => e.stopPropagation()}>{r.name}</Link>
                  </TableCell>
                  <TableCell className="py-3 font-mono text-xs">{bomId(r)}</TableCell>
                  <TableCell className="py-3 text-right tabular-nums">{fmtQty(r.batchSizeKg, 'kg')}</TableCell>
                  <TableCell className="py-3 text-sm text-muted-foreground">
                    {r.ingredients.filter((l) => l.item).map((l) => l.item.name).join(', ')}
                  </TableCell>
                  <TableCell className="py-3">
                    <div className="flex flex-wrap gap-1">
                      {(r.outputs || []).filter((o) => o.item).map((o) => <Chip key={o.item._id} tone={isLoose(o.item) ? 'violet' : 'info'}>{o.item.name}{isLoose(o.item) ? ' (loose)' : ''}</Chip>)}
                    </div>
                  </TableCell>
                  {showCost && <TableCell className="py-3 text-right tabular-nums">{r.figures.costPerKg > 0 ? fmtMoney(r.figures.costPerKg, { paise: true }) : '—'}</TableCell>}
                  <TableCell className="py-3">
                    <StatusChip status={r.status} />
                    {r.waiting && <p className="mt-1 text-xs text-muted-foreground">v{r.waiting.version} {r.waiting.status === 'pending' ? 'waiting for approval' : 'in draft'}</p>}
                  </TableCell>
                  <TableCell className="py-3"><ChevronRight className="h-4 w-4 text-muted-foreground" /></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <Table className="table-fixed min-w-[800px] print:min-w-0">
            <TableHeader>
              <TableRow>
                <TableHead className="w-[28%]">FG recipe</TableHead>
                <TableHead className="w-28">BOM ID</TableHead>
                <TableHead>One box takes</TableHead>
                {showCost && <TableHead className="w-28 text-right">Cost / box</TableHead>}
                <TableHead className="w-40">Status</TableHead>
                <TableHead className="w-10"><span className="sr-only">Open</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((r) => (
                <TableRow key={r._id} className="cursor-pointer align-top" onClick={() => open(r)}>
                  <TableCell className="py-3">
                    <Link to={`/plant/recipes/${r._id}`} className="font-medium hover:underline" onClick={(e) => e.stopPropagation()}>{r.name}</Link>
                  </TableCell>
                  <TableCell className="py-3 font-mono text-xs">{bomId(r)}</TableCell>
                  <TableCell className="py-3 text-sm text-muted-foreground">{boxTakes(r.ingredients) || '—'}</TableCell>
                  {showCost && <TableCell className="py-3 text-right tabular-nums">{r.figures?.boxCost > 0 ? fmtMoney(r.figures.boxCost, { paise: true }) : '—'}</TableCell>}
                  <TableCell className="py-3">
                    <StatusChip status={r.status} />
                    {r.waiting && <p className="mt-1 text-xs text-muted-foreground">v{r.waiting.version} {r.waiting.status === 'pending' ? 'waiting for approval' : 'in draft'}</p>}
                    {retiredBox(r) && <p className="mt-1 text-xs text-muted-foreground">No longer used</p>}
                  </TableCell>
                  <TableCell className="py-3"><ChevronRight className="h-4 w-4 text-muted-foreground" /></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>

      {oldBoxes > 0 && !loading && (
        <Button type="button" variant="ghost" size="sm" className="mt-2 text-muted-foreground" aria-pressed={showOld} onClick={() => setShowOld((v) => !v)}>
          {showOld ? 'Hide old FG recipes' : `Show ${oldBoxes} old FG recipe${oldBoxes === 1 ? '' : 's'} no longer in use`}
        </Button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// One recipe: entered as a draft, approved into use, revised as a new version
// ---------------------------------------------------------------------------

/** Made and kept loose in the RM store, in kilos, for other recipes — not filled into pouches. */
const isLoose = (item) => Boolean(item?.type) && item.type !== 'sfg';

/** kg a line weighs, where its unit says so (kg, g, or a pouch with a weight); otherwise not counted. */
const lineKg = (line) => {
  const qty = Number(line.qty) || 0;
  if (line.item?.type === 'sfg') return line.item.packGrams > 0 ? (qty * line.item.packGrams) / 1000 : null;
  if (line.item?.unit === 'kg') return qty;
  if (line.item?.unit === 'g') return qty / 1000;
  return null;
};

/** Batches are numbered by the day they are made: MG19L26 is 19 December 2026. */
const sampleBatchNo = (prefix) => {
  const d = new Date();
  return `${prefix.trim().toUpperCase() || 'MG'}${String(d.getDate()).padStart(2, '0')}${'ABCDEFGHIJKL'[d.getMonth()]}${String(d.getFullYear()).slice(2)}`;
};

const BLANK = { name: '', batchPrefix: '', batchSizeKg: '', expectedWastagePct: '', notes: '' };

export function RecipeForm() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const [params] = useSearchParams();
  const isNew = !id;
  const kindParam = params.get('kind') === 'fg' ? 'fg' : 'sfg';

  const [bom, setBom] = useState(null);
  const [loading, setLoading] = useState(!isNew);
  const [form, setForm] = useState(BLANK);
  // SFG: ingredients of one batch. Box recipe: what one box takes (carton, tape, leaflet).
  const [ingredients, setIngredients] = useState([]);
  const [outputs, setOutputs] = useState([]);
  const [newItem, setNewItem] = useState(null); // { preset, title, onSaved } for the item dialog
  const [errors, setErrors] = useState({});
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState('');
  const [confirm, setConfirm] = useState(null); // 'approve' | 'delete' (a draft) | 'deleteAll'
  const [returning, setReturning] = useState(false);
  const [returnNote, setReturnNote] = useState('');
  const keys = useRef(0);
  const newKey = () => `l${++keys.current}`;

  const canEdit = hasDesk(user, 'production', 'planning', 'management');
  const canApprove = hasDesk(user, 'management');
  const showCost = hasDesk(user, 'purchase', 'accounts', 'planning', 'management');
  const canItems = hasDesk(user, 'purchase', 'planning', 'management');
  const status = isNew ? 'draft' : bom?.status;
  const editable = canEdit && status === 'draft';
  // An approved recipe, with every version of it: admin only.
  const canDelete = user?.role === 'admin' && !isNew && status !== 'draft';
  const kind = isNew ? kindParam : bom?.kind || 'sfg';
  const isFg = kind === 'fg';

  const fill = useCallback((doc) => {
    setBom(doc);
    setForm({
      name: doc.name, batchPrefix: doc.batchPrefix || '', batchSizeKg: doc.batchSizeKg || '', expectedWastagePct: doc.expectedWastagePct || '', notes: doc.notes || '',
    });
    setIngredients(doc.ingredients.filter((l) => l.item).map((l) => ({ key: newKey(), item: l.item, qty: l.qty })));
    setOutputs((doc.outputs || []).filter((o) => o.item).map((o) => ({ key: newKey(), item: o.item, pouch: o.pouchItem || o.item.pouchItem || null, loose: isLoose(o.item) })));
    setErrors({});
    setDirty(false);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const [recordError, setRecordError] = useState('');
  const load = useCallback(async () => {
    setRecordError('');
    if (isNew) {
      setBom(null);
      setForm(BLANK);
      setIngredients([{ key: newKey(), item: null, qty: '' }]);
      setOutputs([{ key: newKey(), item: null }]);
      setErrors({});
      setDirty(false);
      return;
    }
    setLoading(true);
    try {
      const res = await api.get(`/pms/boms/${id}`);
      fill(res.data.data);
    } catch (err) {
      setRecordError(apiError(err));
    } finally {
      setLoading(false);
    }
  }, [id, isNew, kindParam, fill, navigate]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);

  // An unsaved recipe is worth a warning before the tab closes.
  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const set = (key) => (e) => {
    setForm((f) => ({ ...f, [key]: e.target.value }));
    setErrors((er) => (er[key] ? { ...er, [key]: undefined } : er));
    setDirty(true);
  };
  const setLine = (key, patch) => {
    setIngredients((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
    setErrors((er) => ({ ...er, [key]: undefined, ingredients: undefined }));
    setDirty(true);
  };
  const setOutput = (key, item) => {
    // The size's usual empty pouch comes with it; another can be picked.
    setOutputs((os) => os.map((o) => (o.key === key ? { ...o, item, pouch: item?.pouchItem || null } : o)));
    setErrors((er) => ({ ...er, outputs: undefined, [key]: undefined }));
    setDirty(true);
  };
  const setPouch = (key, pouch) => {
    setOutputs((os) => os.map((o) => (o.key === key ? { ...o, pouch } : o)));
    setErrors((er) => ({ ...er, [key]: undefined }));
    setDirty(true);
  };

  // Figures, worked out as the recipe is typed.
  const batchKg = Number(form.batchSizeKg) || 0;
  const goodKg = batchKg * (1 - (Number(form.expectedWastagePct) || 0) / 100);
  const weighed = ingredients.map(lineKg).filter((k) => k !== null);
  const ingredientKg = weighed.reduce((s, k) => s + k, 0);
  const materialCost = ingredients.reduce((s, l) => s + (Number(l.qty) || 0) * (l.item?.avgCost || 0), 0);
  const uncosted = ingredients.filter((l) => l.item && !(l.item.avgCost > 0)).length;
  const per = isFg ? 'box' : batchKg > 0 ? fmtQty(batchKg, 'kg') : 'batch';
  const chosen = ingredients.filter((l) => l.item);
  const carton = isFg ? cartonOf(chosen) : null;

  const validate = () => {
    const found = {};
    if (isFg) {
      if (form.name.trim().length < 2) found.name = 'Give the box a name, for example Carton 12 × 1 kg box';
    } else {
      if (form.name.trim().length < 2) found.name = 'Give the recipe a name';
      if (!/^[A-Za-z]{2,5}$/.test(form.batchPrefix.trim())) found.batchPrefix = '2 to 5 letters, for example MG';
      if (!(batchKg > 0)) found.batchSizeKg = 'Enter how many kilos the recipe is written for';
    }
    if (!isFg && chosen.length === 0) found.ingredients = 'Add at least one ingredient';
    if (isFg && chosen.some((l) => !['rm', 'pm'].includes(l.item.type))) found.ingredients = 'A box takes packing or raw material only — remove the pouch line; pouches are chosen when packing';
    else if (isFg && !chosen.some((l) => l.item.type === 'pm')) found.ingredients = 'Add the carton one box takes (a packing item)';
    for (const l of chosen) if (!(Number(l.qty) > 0)) found[l.key] = `Enter the quantity for ${isFg ? 'one box' : per}`;
    if (!isFg && outputs.filter((o) => o.item).length === 0) found.outputs = 'Choose at least one pouch size, or keep it loose for other recipes';
    if (!isFg) for (const o of outputs) if (o.item && !o.loose && !o.pouch) found[o.key] = 'Choose the empty pouch this size is filled into';
    setErrors(found);
    const first = Object.keys(found)[0];
    if (first) {
      const el = document.getElementById(`recipe-${first}`);
      el?.focus();
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      toast.error('Some details are missing — check the fields marked in red.');
      return false;
    }
    return true;
  };

  /** Saves the draft and gives back its id (a new recipe gets one here). */
  const saveDraft = async () => {
    const body = isFg ? {
      kind: 'fg',
      name: form.name.trim(),
      ingredients: chosen.map((l) => ({ item: l.item._id, qty: Number(l.qty) })),
      notes: form.notes.trim(),
    } : {
      kind: 'sfg',
      name: form.name.trim(),
      batchPrefix: form.batchPrefix.trim().toUpperCase(),
      batchSizeKg: form.batchSizeKg,
      expectedWastagePct: Number(form.expectedWastagePct) || 0,
      ingredients: ingredients.filter((l) => l.item).map((l) => ({ item: l.item._id, qty: l.qty })),
      outputs: outputs.filter((o) => o.item).map((o) => ({ item: o.item._id, pouchItem: o.loose ? null : o.pouch?._id || null })),
      notes: form.notes.trim(),
    };
    const res = isNew ? await api.post('/pms/boms', body) : await api.put(`/pms/boms/${id}`, body);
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
    if (isNew) navigate(`/plant/recipes/${savedId}`, { replace: true });
    else load();
  });

  const onSubmit = () => validate() && run('submit', async () => {
    const { savedId } = await saveDraft();
    const res = await api.post(`/pms/boms/${savedId}/submit`);
    toast.success(res.data.message);
    if (isNew) navigate(`/plant/recipes/${savedId}`, { replace: true });
    else load();
  });

  const onApprove = () => run('approve', async () => {
    let target = id;
    if (editable) target = (await saveDraft()).savedId;
    const res = await api.post(`/pms/boms/${target}/approve`);
    toast.success(res.data.message);
    setConfirm(null);
    if (isNew) navigate(`/plant/recipes/${target}`, { replace: true });
    else load();
  });

  const onReturn = () => run('return', async () => {
    const res = await api.post(`/pms/boms/${id}/return`, { note: returnNote.trim() });
    toast.success(res.data.message);
    setReturning(false);
    setReturnNote('');
    load();
  });

  const onRevise = () => run('revise', async () => {
    const res = await api.post(`/pms/boms/${id}/revise`);
    toast.success(res.data.message);
    navigate(`/plant/recipes/${res.data.data._id}`);
  });

  const onDelete = () => run('delete', async () => {
    const res = await api.delete(`/pms/boms/${id}`);
    toast.success(res.data.message);
    setDirty(false);
    navigate('/plant/recipes', { replace: true });
  });

  const onDeleteAll = async () => {
    setBusy('deleteAll');
    try {
      const res = await api.delete(`/pms/boms/${id}/all`);
      toast.success(res.data.message);
      navigate(isFg ? '/plant/recipes?tab=fg' : '/plant/recipes', { replace: true });
    } catch (err) {
      toast.error(apiError(err), { duration: 10000 }); // says what uses it: time to read
      setConfirm(null);
    } finally {
      setBusy('');
    }
  };
  const deleteButton = canDelete && (
    <Button type="button" variant="ghost" className="text-destructive hover:bg-destructive/10 hover:text-destructive" disabled={Boolean(busy)} onClick={() => setConfirm('deleteAll')}>
      <Trash2 className="h-4 w-4" /> Delete recipe
    </Button>
  );

  if (recordError) return <RecordError to="/plant/recipes" label="Recipe master" error={recordError} onRetry={load} />;
  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  const usedIngredients = ingredients.map((l) => l.item?._id).filter(Boolean);
  const usedOutputs = outputs.map((o) => o.item?._id).filter(Boolean);

  return (
    <div className="mx-auto max-w-4xl">
      <BackLink to={isFg ? '/plant/recipes?tab=fg' : '/plant/recipes'}>Recipe Master</BackLink>
      <PageHeader showTitle
        title={isNew ? KIND[kind].new : bom.name}
        description={isNew
          ? `${KIND[kind].about} Saved as a draft first; it is used only after management approves it.`
          : `${bomId(bom)} · version ${bom.version}${bom.approvedBy?.name ? ` · approved by ${bom.approvedBy.name} on ${formatDate(bom.approvedAt)}` : bom.createdBy?.name ? ` · entered by ${bom.createdBy.name}` : ''}`}
      >
        <KindChip kind={kind} />
        {!isNew && <StatusChip status={bom.status} />}
      </PageHeader>

      {!isNew && bom.versions?.length > 1 && (
        <nav aria-label="Versions" className="mb-4 flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">Versions:</span>
          {bom.versions.map((v) => (
            <Link
              key={v._id}
              to={`/plant/recipes/${v._id}`}
              aria-current={v._id === bom._id ? 'page' : undefined}
              className={cn(
                'inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                v._id === bom._id ? 'border-primary bg-primary text-primary-foreground' : 'border-input bg-card text-muted-foreground hover:text-foreground'
              )}
            >
              v{v.version} <span className="text-xs font-normal opacity-80">{STATUS[v.status]?.label}</span>
            </Link>
          ))}
        </nav>
      )}

      {status === 'draft' && bom?.returnNote && (
        <Alert className="mb-4 border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
          <Undo2 className="h-4 w-4" />
          <AlertDescription><strong>Sent back for changes:</strong> {bom.returnNote}</AlertDescription>
        </Alert>
      )}
      {!editable && status === 'active' && canEdit && (
        <Alert className="mb-4">
          <Info className="h-4 w-4" />
          <AlertDescription>A recipe in use is never edited. Revising it starts a new version, which takes over once it is approved. Batches already made keep the version they were made with.</AlertDescription>
        </Alert>
      )}

      <div className="space-y-4">
        {isFg && editable && (
          <Card>
            <CardHeader className="pb-3">
              <CardTitle>The box</CardTitle>
              <CardDescription>Packing picks the box by this name. Quantities below are for one box.</CardDescription>
            </CardHeader>
            <CardContent>
              <Field label="Box name" htmlFor="recipe-name" required error={errors.name}>
                <Input id="recipe-name" className="h-11 sm:h-10" value={form.name} onChange={set('name')} maxLength={120} autoComplete="off" placeholder="e.g. Carton 12 × 1 kg box" aria-invalid={Boolean(errors.name)} />
              </Field>
            </CardContent>
          </Card>
        )}

        {!isFg && (
        <Card>
          <CardHeader className="pb-3"><CardTitle>The recipe</CardTitle></CardHeader>
          <CardContent>
            {editable ? (
              <div className="grid gap-4 sm:grid-cols-2">
                <Field className="sm:col-span-2" label="Recipe name" htmlFor="recipe-name" required error={errors.name}>
                  <Input id="recipe-name" className="h-11 sm:h-10" value={form.name} onChange={set('name')} maxLength={120} autoComplete="off" placeholder="e.g. Mango Pickle" aria-invalid={Boolean(errors.name)} />
                </Field>
                <Field label="Quantities are written for" htmlFor="recipe-batchSizeKg" required error={errors.batchSizeKg} hint="Any quantity can be cooked: the ingredients are worked out for the kilos being made.">
                  <NumberField id="recipe-batchSizeKg" unit="kg" value={form.batchSizeKg} onChange={set('batchSizeKg')} aria-invalid={Boolean(errors.batchSizeKg)} />
                </Field>
                <Field label="Expected wastage" htmlFor="recipe-expectedWastagePct" hint="Normal loss in cooking and filling. Actual loss is compared with this.">
                  <NumberField id="recipe-expectedWastagePct" unit="%" value={form.expectedWastagePct} onChange={set('expectedWastagePct')} placeholder="0" />
                </Field>
                <Field
                  label="Batch number starts with" htmlFor="recipe-batchPrefix" required error={errors.batchPrefix}
                  hint={`Then the day it is made: a batch made today would be ${sampleBatchNo(form.batchPrefix)}.`}
                >
                  <Input id="recipe-batchPrefix" className="h-11 font-mono uppercase sm:h-10" value={form.batchPrefix} onChange={set('batchPrefix')} maxLength={5} autoComplete="off" placeholder="MG" aria-invalid={Boolean(errors.batchPrefix)} />
                </Field>
              </div>
            ) : (
              <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                <div><dt className="text-xs text-muted-foreground">Written for</dt><dd className="text-lg font-bold tabular-nums">{fmtQty(bom.batchSizeKg, 'kg')}</dd></div>
                <div><dt className="text-xs text-muted-foreground">Expected wastage</dt><dd className="text-lg font-bold tabular-nums">{fmtQty(bom.expectedWastagePct || 0)}%</dd></div>
                <div><dt className="text-xs text-muted-foreground">Good output</dt><dd className="text-lg font-bold tabular-nums">{fmtQty(goodKg, 'kg')}</dd></div>
                <div><dt className="text-xs text-muted-foreground">A batch made today</dt><dd className="font-mono text-lg font-bold">{sampleBatchNo(bom.batchPrefix)}</dd></div>
              </dl>
            )}
          </CardContent>
        </Card>
        )}

        <Card>
          <CardHeader className="pb-3">
            <CardTitle>{isFg ? 'Material for one box' : batchKg > 0 ? `Ingredients for ${fmtQty(batchKg, 'kg')}` : 'Ingredients'}</CardTitle>
            <CardDescription>
              {isFg
                ? 'What one box takes. The first packing item with quantity 1 is the carton — spoiled cartons at packing count against it. Any pouches can go into the box; they are chosen when packing.'
                : 'Raw material, any packing material the cooking uses, and anything made here, such as a garlic paste: the plan then cooks that too instead of buying it.'}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {editable ? (
              <>
                {ingredients.map((l, i) => (
                  <div key={l.key} className="rounded-lg border p-3 sm:border-0 sm:p-0">
                    <div className="grid gap-2 sm:grid-cols-[1fr_170px_44px] sm:items-start">
                      <ItemPicker
                        id={i === 0 ? 'recipe-ingredients' : undefined}
                        types={isFg ? ['pm', 'rm'] : ['rm', 'pm', 'sfg']} value={l.item} exclude={usedIngredients}
                        onChange={(item) => setLine(l.key, { item })}
                        placeholder={isFg ? 'Search carton, tape, leaflet…' : 'Search material, or a paste made here…'}
                      />
                      <div className="flex gap-2 sm:contents">
                        <div className="flex-1">
                          <NumberField
                            id={`recipe-${l.key}`} aria-label={`Quantity of ${l.item?.name || 'ingredient'}`}
                            unit={l.item?.unit} value={l.qty} onChange={(e) => setLine(l.key, { qty: e.target.value })}
                            placeholder="Qty" aria-invalid={Boolean(errors[l.key])}
                          />
                        </div>
                        <Button
                          type="button" variant="ghost" className="h-11 w-11 shrink-0 px-0 text-muted-foreground hover:text-destructive sm:h-10 sm:w-10"
                          aria-label={`Remove ${l.item?.name || 'this line'}`}
                          onClick={() => { setIngredients((ls) => ls.filter((x) => x.key !== l.key)); setDirty(true); }}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    </div>
                    {errors[l.key] && <p className="mt-1 text-xs text-destructive" role="alert">{errors[l.key]}</p>}
                    {carton && l.key === carton.key && <p className="mt-1 text-xs text-muted-foreground">This is the carton — spoiled cartons count against it.</p>}
                    {l.item?.type === 'sfg' && (
                      <p className="mt-1 text-xs tabular-nums text-muted-foreground">
                        Pouches made here, from the SFG store{l.item.packGrams > 0 ? ` · ${fmtQty(l.item.packGrams, 'g')} each${Number(l.qty) > 0 ? `, ${fmtQty(lineKg(l), 'kg')} in all` : ''}` : ''}
                      </p>
                    )}
                    {showCost && l.item?.avgCost > 0 && Number(l.qty) > 0 && (
                      <p className="mt-1 text-xs tabular-nums text-muted-foreground">
                        {fmtMoney(l.item.avgCost, { paise: true })}/{l.item.unit} · {fmtMoney(Number(l.qty) * l.item.avgCost)} {isFg ? 'a' : 'for'} {per}
                      </p>
                    )}
                  </div>
                ))}
                {errors.ingredients && <p className="text-xs text-destructive" role="alert">{errors.ingredients}</p>}
                <Button type="button" variant="outline" className="h-11 w-full sm:h-10 sm:w-auto" onClick={() => { setIngredients((ls) => [...ls, { key: newKey(), item: null, qty: '' }]); setDirty(true); }}>
                  <Plus className="h-4 w-4" /> {isFg ? 'Add material' : 'Add ingredient'}
                </Button>
              </>
            ) : (
              <ul className="divide-y rounded-lg border">
                {ingredients.map((l) => (
                  <li key={l.key} className="flex items-center justify-between gap-3 px-3 py-2.5">
                    <span className="min-w-0">
                      <span className="block font-medium leading-snug">{l.item.name}</span>
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs text-muted-foreground">{l.item.code}</span>
                        {carton && l.key === carton.key && <Chip>Carton</Chip>}
                        {(l.item.type === 'sfg' || bom?.madeHere?.includes(l.item._id)) && <Chip tone="violet">Made here</Chip>}
                      </span>
                    </span>
                    <span className="shrink-0 text-right">
                      <span className="block font-semibold tabular-nums">{fmtQty(l.qty, l.item.unit)}</span>
                      {l.item.type === 'sfg' && l.item.packGrams > 0 && <span className="block text-xs tabular-nums text-muted-foreground">{fmtQty(lineKg(l), 'kg')}</span>}
                      {showCost && l.item.avgCost > 0 && <span className="block text-xs tabular-nums text-muted-foreground">{fmtMoney(l.qty * l.item.avgCost)}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            )}

            {isFg && editable && chosen.length > 0 && !carton && (
              <p className="text-xs text-muted-foreground">
                No packing item is taken one to a box yet — list the carton with quantity 1, so spoiled cartons can be counted at packing.
              </p>
            )}
            {isFg && showCost && materialCost > 0 && (
              <div className="rounded-lg bg-muted/40 p-3 text-sm">
                <p className="text-xs text-muted-foreground">Material for one box (pouches not included)</p>
                <p className="font-semibold tabular-nums">{fmtMoney(materialCost, { paise: true })}</p>
                {uncosted > 0 && <p className="mt-0.5 text-xs text-muted-foreground">{uncosted} line{uncosted === 1 ? ' has' : 's have'} no cost yet, so the real cost is higher.</p>}
              </div>
            )}
            {!isFg && (weighed.length > 0 || (showCost && materialCost > 0)) && (
              <div className="grid gap-3 rounded-lg bg-muted/40 p-3 text-sm sm:grid-cols-3">
                {weighed.length > 0 && (
                  <div>
                    <p className="text-xs text-muted-foreground">Ingredients by weight</p>
                    <p className="font-semibold tabular-nums">{fmtQty(ingredientKg, 'kg')}</p>
                    {batchKg > 0 && Math.abs(ingredientKg - batchKg) / batchKg > 0.25 && (
                      <p className="mt-0.5 text-xs text-amber-700 dark:text-amber-400">Far from the {fmtQty(batchKg, 'kg')} it is written for — check the quantities.</p>
                    )}
                  </div>
                )}
                {showCost && materialCost > 0 && (
                  <>
                    <div>
                      <p className="text-xs text-muted-foreground">Material for {per}</p>
                      <p className="font-semibold tabular-nums">{fmtMoney(materialCost)}</p>
                    </div>
                    <div>
                      <p className="text-xs text-muted-foreground">Material per kg of good output</p>
                      <p className="font-semibold tabular-nums">{goodKg > 0 ? fmtMoney(materialCost / goodKg, { paise: true }) : '—'}</p>
                    </div>
                  </>
                )}
                {showCost && uncosted > 0 && (
                  <p className="text-xs text-muted-foreground sm:col-span-3">
                    {uncosted} ingredient{uncosted === 1 ? ' has' : 's have'} no cost yet (nothing received so far), so the cost shown is lower than the real one.
                  </p>
                )}
              </div>
            )}
          </CardContent>
        </Card>

        {!isFg && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle>Filled into (SKU)</CardTitle>
            <CardDescription>The pouch sizes (SFG) it can be filled into, with the empty pouch (packing material) each one takes. Production says on the day how many of each were filled, and that many empty pouches go out of stock. A paste that only goes into other recipes is not filled — keep it loose, in kilos.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {editable ? (
              <>
                {outputs.map((o, i) => (
                  <div key={o.key} className="rounded-lg border p-3">
                    <div className={cn('grid grid-cols-[1fr_44px] gap-2', !o.loose && 'sm:grid-cols-[1fr_1fr_44px]')}>
                      <Field label={o.loose ? 'Kept as' : 'Pouch size'} htmlFor={i === 0 ? 'recipe-outputs' : `recipe-size-${o.key}`}>
                      <ItemPicker
                        id={i === 0 ? 'recipe-outputs' : `recipe-size-${o.key}`}
                        types={o.loose ? ['rm'] : ['sfg']} value={o.item} exclude={[...usedOutputs, ...(o.loose ? usedIngredients : [])]}
                        onChange={(item) => setOutput(o.key, item)} placeholder={o.loose ? 'Search the raw material this makes…' : 'Search SFG pouch…'}
                      />
                      </Field>
                      {!o.loose && (
                        <Field className="col-start-1 sm:col-start-auto" label="Empty pouch" htmlFor={`recipe-${o.key}`} required error={errors[o.key]}>
                          <ItemPicker id={`recipe-${o.key}`} types={['pm']} value={o.pouch || null} onChange={(p) => setPouch(o.key, p)} placeholder="Search packing material…" />
                        </Field>
                      )}
                      <Button
                        type="button" variant="ghost" className="col-start-2 row-start-1 mt-6 h-11 w-11 shrink-0 sm:col-start-auto sm:row-start-auto px-0 text-muted-foreground hover:text-destructive sm:h-10 sm:w-10"
                        aria-label={`Remove ${o.item?.name || 'this size'}`}
                        onClick={() => { setOutputs((os) => os.filter((x) => x.key !== o.key)); setDirty(true); }}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                    {o.loose ? (
                      <p className={cn('mt-1 text-xs', !o.item || o.item.unit === 'kg' ? 'text-muted-foreground' : 'text-destructive')}>
                        {o.item && o.item.unit !== 'kg'
                          ? `This is kept in ${o.item.unit}. Only a raw material kept in kg can be made here.`
                          : `Kept loose in the RM store${goodKg > 0 ? `, about ${fmtQty(goodKg, 'kg')}` : ''}. The recipes that use it take it from there, and the plan cooks it instead of buying it.`}
                      </p>
                    ) : o.item && (
                      <p className={cn('mt-1 text-xs', o.item.packGrams > 0 ? 'text-muted-foreground' : 'text-destructive')}>
                        {o.item.packGrams > 0
                          ? `${fmtQty(o.item.packGrams)} g a pouch${goodKg > 0 ? ` · about ${fmtQty(Math.floor((goodKg * 1000) / o.item.packGrams))} pouches if all ${fmtQty(batchKg, 'kg')} goes into this size` : ''}`
                          : 'This pouch has no weight yet — set it under Items before saving.'}
                      </p>
                    )}
                  </div>
                ))}
                {errors.outputs && <p className="text-xs text-destructive" role="alert">{errors.outputs}</p>}
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="outline" className="h-11 w-full sm:h-10 sm:w-auto" onClick={() => { setOutputs((os) => [...os, { key: newKey(), item: null }]); setDirty(true); }}>
                    <Plus className="h-4 w-4" /> Add pouch size
                  </Button>
                  {!outputs.some((o) => o.loose) && (
                    <Button type="button" variant="ghost" className="h-11 sm:h-10" onClick={() => { setOutputs((os) => [...os.filter((o) => o.item), { key: newKey(), item: null, loose: true }]); setDirty(true); }}>
                      <Plus className="h-4 w-4" /> Keep it loose, for other recipes
                    </Button>
                  )}
                  {canItems && (
                    <Button
                      type="button" variant="ghost" className="h-11 sm:h-10"
                      onClick={() => setNewItem({
                        title: 'Add a pouch size (SFG item)',
                        preset: { type: 'sfg', name: form.name.trim() ? `${form.name.trim()} ` : '' },
                        onSaved: (item) => { setOutputs((os) => [...os.filter((o) => o.item), { key: newKey(), item, pouch: item.pouchItem?._id ? item.pouchItem : null }]); setDirty(true); },
                      })}
                    >
                      <Plus className="h-4 w-4" /> New pouch size
                    </Button>
                  )}
                </div>
              </>
            ) : (
              <ul className="divide-y rounded-lg border">
                {outputs.map((o) => (
                  <li key={o.key} className="flex items-center justify-between gap-3 px-3 py-2.5">
                    <span className="min-w-0">
                      <span className="block font-medium leading-snug">{o.item.name}</span>
                      <span className="font-mono text-xs text-muted-foreground">{o.item.code}</span>
                      {!o.loose && <span className="block text-xs text-muted-foreground">Empty pouch: {o.pouch?.name || 'not chosen'}</span>}
                    </span>
                    <span className="shrink-0 text-right text-sm">
                      {isLoose(o.item) ? <Chip tone="violet">Kept loose, for other recipes</Chip> : <span className="block font-semibold tabular-nums">{fmtQty(o.item.packGrams)} g</span>}
                      {!isLoose(o.item) && goodKg > 0 && o.item.packGrams > 0 && (
                        <span className="block text-xs tabular-nums text-muted-foreground">up to {fmtQty(Math.floor((goodKg * 1000) / o.item.packGrams))} pouches</span>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        )}

        {(editable || bom?.notes) && (
          <Card>
            <CardHeader className="pb-3"><CardTitle>Notes</CardTitle></CardHeader>
            <CardContent>
              {editable ? (
                <Field htmlFor="recipe-notes" hint={isFg ? 'Anything the packing line should know. Optional.' : 'Method notes, cooking time, anything the line should know. Optional.'}>
                  <Textarea id="recipe-notes" aria-label="Notes" rows={3} value={form.notes} onChange={set('notes')} maxLength={600} />
                </Field>
              ) : (
                <p className="whitespace-pre-wrap text-sm">{bom.notes}</p>
              )}
            </CardContent>
          </Card>
        )}
      </div>

      {editable && (
        <ActionBar note={canApprove ? 'Approving puts this version into use for production.' : 'Management approves a recipe before production can use it.'}>
          {!isNew && (
            <Button type="button" variant="ghost" className="text-destructive hover:bg-destructive/10 hover:text-destructive" disabled={Boolean(busy)} onClick={() => setConfirm('delete')}>
              <Trash2 className="h-4 w-4" /> Delete draft
            </Button>
          )}
          <Button type="button" variant="outline" disabled={Boolean(busy)} onClick={onSave}>
            {busy === 'save' && <Loader2 className="h-4 w-4 animate-spin" />} Save draft
          </Button>
          {canApprove ? (
            <Button type="button" disabled={Boolean(busy)} onClick={() => validate() && setConfirm('approve')}>
              <Check className="h-4 w-4" /> Approve and use
            </Button>
          ) : (
            <Button type="button" disabled={Boolean(busy)} onClick={onSubmit}>
              {busy === 'submit' && <Loader2 className="h-4 w-4 animate-spin" />} Send for approval
            </Button>
          )}
        </ActionBar>
      )}

      {!editable && status === 'pending' && (
        <ActionBar note={canApprove ? 'Check the quantities against the plant’s own sheet before approving.' : 'Waiting for management to approve this version.'}>
          {deleteButton}
          {canApprove && (
            <>
              <Button type="button" variant="outline" disabled={Boolean(busy)} onClick={() => setReturning(true)}>
                <Undo2 className="h-4 w-4" /> Send back
              </Button>
              <Button type="button" disabled={Boolean(busy)} onClick={() => setConfirm('approve')}>
                <Check className="h-4 w-4" /> Approve and use
              </Button>
            </>
          )}
        </ActionBar>
      )}

      {!editable && status === 'active' && canEdit && (
        <ActionBar>
          {deleteButton}
          <Button type="button" variant="outline" disabled={Boolean(busy)} onClick={onRevise}>
            {busy === 'revise' && <Loader2 className="h-4 w-4 animate-spin" />} Revise this recipe
          </Button>
        </ActionBar>
      )}

      <ConfirmDialog
        open={confirm === 'approve'}
        onOpenChange={(v) => !v && setConfirm(null)}
        title={`Put ${form.name.trim() || 'this recipe'} into use?`}
        description={isFg
          ? `Each box packed as ${form.name.trim() || 'this box'} will take ${boxTakes(chosen) || 'the material listed'}, with any pouches chosen at packing${bom?.version > 1 ? `; version ${bom.version - 1} is kept as an old version` : ''}. To change it later, revise it.`
          : `Production will cook from this version, with the ingredients worked out for the kilos being made${bom?.version > 1 ? `, and version ${bom.version - 1} is kept as an old version` : ''}. To change it later, revise it — it cannot be edited once in use.`}
        confirmLabel="Approve and use"
        variant="default"
        loading={busy === 'approve'}
        onConfirm={onApprove}
      />
      {status === 'archived' && canDelete && <ActionBar>{deleteButton}</ActionBar>}

      <ConfirmDialog
        open={confirm === 'deleteAll'}
        onOpenChange={(v) => !v && busy !== 'deleteAll' && setConfirm(null)}
        title={`Delete ${bom?.name || 'this recipe'}?`}
        description={`The recipe is removed for good${bom?.versions?.length > 1 ? `, with all ${bom.versions.length} versions` : ''}. It works only if nothing was made with it and no plan has kilos of it; otherwise nothing is deleted and you are told what uses it.`}
        confirmLabel="Delete recipe"
        loading={busy === 'deleteAll'}
        onConfirm={onDeleteAll}
      />
      <ConfirmDialog
        open={confirm === 'delete'}
        onOpenChange={(v) => !v && setConfirm(null)}
        title="Delete this draft?"
        description="The draft is removed for good. Versions already approved are not touched."
        confirmLabel="Delete draft"
        loading={busy === 'delete'}
        onConfirm={onDelete}
      />

      <ItemDialog
        open={Boolean(newItem)}
        preset={newItem?.preset}
        title={newItem?.title}
        onClose={() => setNewItem(null)}
        onSaved={(item) => { if (item?._id) newItem?.onSaved(item); }}
      />

      <Dialog open={returning} onOpenChange={(v) => !v && busy !== 'return' && setReturning(false)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Send back for changes</DialogTitle>
            <DialogDescription>The recipe becomes a draft again. Say what needs to change so it can be fixed and sent back.</DialogDescription>
          </DialogHeader>
          <Field label="What needs to change" htmlFor="return-note">
            <Textarea id="return-note" rows={3} value={returnNote} onChange={(e) => setReturnNote(e.target.value)} maxLength={300} />
          </Field>
          <DialogFooter className="[&>button]:h-11 sm:[&>button]:h-10">
            <Button variant="outline" onClick={() => setReturning(false)} disabled={busy === 'return'}><X className="h-4 w-4" /> Cancel</Button>
            <Button onClick={onReturn} disabled={busy === 'return' || returnNote.trim().length < 3}>
              {busy === 'return' && <Loader2 className="h-4 w-4 animate-spin" />} Send back
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

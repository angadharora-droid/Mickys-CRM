import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import api, { apiError } from '@/lib/api';
import { useAuth } from '@/context/AuthContext';
import { formatDateTime } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import EmptyState from '@/components/shared/EmptyState';
import LoadError from '@/components/shared/LoadError';
import TableSkeleton from '@/components/shared/TableSkeleton';
import PortCombobox, { usePorts } from '@/components/shared/PortCombobox';
import { RateDialog } from '@/pages/export/CifRates';
import { CUR_SYMBOL, EXPORT_CURRENCIES, currencyDecimals } from '@/lib/currencies';
import { CIF_DEFAULT_FROM_PORT, CIF_LOAD_LABELS, DEFAULT_CIF_TERMS, DEFAULT_FOB_TERMS, canEnterCifRates } from '@/lib/constants';
import { Anchor, BellRing, Calculator, CircleCheck, Clock, Loader2, Package, PencilLine, RefreshCw, Search, Ship, TriangleAlert, UserCog } from 'lucide-react';

// Which FOB assumption set a shipment maps to (mirrors the server).
const fobVariantKey = (loadingType, containerSize) =>
  loadingType === 'part' ? 'ton5' : containerSize;

const CONTAINER_OPTIONS = [
  { size: 'ft20', label: '20 ft FCL' },
  { size: 'ft40', label: '40 ft FCL' },
];

const FOB_TERMS_TEXT = DEFAULT_FOB_TERMS.join('\n');
const CIF_TERMS_TEXT = DEFAULT_CIF_TERMS.join('\n');

// How often the step re-checks the route's CIF rate while it is open — the
// rate user may enter it (or it may lapse) while the executive is on the page.
const CIF_POLL_MS = 45 * 1000;

/** "31 h left" / "45 min left" until a CIF rate lapses. */
function timeLeft(until) {
  const mins = Math.floor((new Date(until).getTime() - Date.now()) / 60000);
  if (!(mins > 0)) return 'expired';
  return mins < 60 ? `${mins} min left` : `${Math.floor(mins / 60)} h left`;
}

/** "500 g" / "1kg" -> pack weight in kg, or null (mirrors the server parser). */
function parsePackWeightKg(packSize) {
  const m = String(packSize || '').match(/([\d.]+)\s*(kg|kgs|g|gm|gms|gram|grams)\b/i);
  if (!m) return null;
  const qty = Number(m[1]);
  if (!(qty > 0)) return null;
  return /^k/i.test(m[2]) ? qty : qty / 1000;
}

const fmtMoney = (n, cur) =>
  `${CUR_SYMBOL[cur] || ''}${Number(n || 0).toLocaleString(cur === 'INR' ? 'en-IN' : 'en-US', {
    minimumFractionDigits: currencyDecimals(cur),
    maximumFractionDigits: currencyDecimals(cur),
  })}`;

// ---------- The shipment in progress (draft) ----------
// A CIF quote waits on the rate desk between choosing the route and
// confirming, so the step saves what has been chosen so far on the lead
// (PUT /leads/:id/export-draft) a moment after every change, and opens with it
// again when the executive comes back.
const DRAFT_SAVE_MS = 700;

// The draft as last edited in this browser, per lead. It covers the moment
// between a change and its save reaching the server: a reload of the lead that
// races the save still opens with the latest choices.
const recentDrafts = new Map();
const RECENT_MS = 15 * 1000;

/**
 * The work in progress an unlocked export lead opens with, or null when there
 * is none (a locked lead shows its confirmed shipment instead).
 */
export function exportDraftOf(lead) {
  if (!lead || lead.kitType !== 'export' || lead.locked) return null;
  const recent = recentDrafts.get(String(lead._id));
  if (recent && Date.now() - recent.at < RECENT_MS) return recent.draft;
  return lead.exportDraft || null;
}

/** '' / null / junk -> null, else the number (a draft may hold half-typed fields). */
const numOrNull = (v) => (v === '' || v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));

/** What the step's fields start from: the draft if there is one, else the confirmed shipment. */
function seedOf(lead) {
  const draft = exportDraftOf(lead);
  const c = draft || lead.exportConfig;
  return {
    loadingType: c?.loadingType || 'full',
    containerSize: c?.containerSize || 'ft20',
    currency: c?.currency || 'USD',
    priceBasis: c?.priceBasis || 'fob',
    cifFromPort: c?.cifFromPort || CIF_DEFAULT_FROM_PORT,
    cifPort: c?.cifPort || '',
    selection: draft
      ? Object.fromEntries(
          (draft.lines || []).map((l) => [
            String(l.rateItemId),
            // A blank rate is "the standard FOB price" — filled in once the products load.
            { qty: l.qty ?? '', unitWeightKg: l.unitWeightKg ?? '', netRate: l.netRate ?? '' },
          ])
        )
      : Object.fromEntries(
          (lead.rates || [])
            .filter((r) => r.included !== false && r.rateItemId)
            .map((r) => [
              String(r.rateItemId),
              { qty: r.qty || 1, unitWeightKg: r.unitWeightKg || parsePackWeightKg(r.packSize) || '', netRate: r.netRate },
            ])
        ),
  };
}

/**
 * Step 3 for export leads: configure the shipment (load option, currency,
 * price basis, products with quantity & weight), preview the rates, edit the
 * card's T&C, and confirm — which snapshots everything on the lead and
 * generates the kit. All export kits price off the FOB cost master. FOB
 * Nhava Sheva quotes freight & insurance separately; CIF adds one freight +
 * insurance amount, split equally across the products.
 *
 * The executive never types that amount. They name the route (port of
 * loading → destination port) and the step looks up the CIF rate user's rate
 * for it: usable for 48 hours once entered, requested from here when there is
 * none. A CIF kit cannot be confirmed without a rate in force. The CIF rate
 * user, opening the same step, enters the rate for the route right here.
 *
 * Until it is confirmed the shipment is kept as a draft on the lead, so the
 * choices are still there after leaving the page to wait for the rate.
 */
export default function ExportKitStep({ lead, locked, busy, terms, onTermsChange, onConfirm }) {
  const { user } = useAuth();
  const cfg = lead.exportConfig;
  const leadId = String(lead._id);
  const [seed] = useState(() => seedOf(lead));
  const [loadingType, setLoadingType] = useState(seed.loadingType);
  const [containerSize, setContainerSize] = useState(seed.containerSize);
  const [currency, setCurrency] = useState(seed.currency);
  const [priceBasis, setPriceBasis] = useState(seed.priceBasis);
  const [cifFromPort, setCifFromPort] = useState(seed.cifFromPort);
  const [cifPort, setCifPort] = useState(seed.cifPort);
  // The route's rate as the server last reported it: { key, live, pending,
  // last, charge, deskUsers } — `key` says which route it was fetched for.
  const [cifInfo, setCifInfo] = useState(null);
  const [cifChecking, setCifChecking] = useState(false);
  const [requesting, setRequesting] = useState(false);

  const [products, setProducts] = useState([]);
  const [loadingProducts, setLoadingProducts] = useState(true);
  const [productsError, setProductsError] = useState(null);
  const [fobInfo, setFobInfo] = useState(null); // assumptions behind the FOB prices

  // { [rateItemId]: { qty, unitWeightKg, netRate } }
  const [selection, setSelection] = useState(seed.selection);
  const [search, setSearch] = useState('');
  const [preview, setPreview] = useState(null);
  const [computing, setComputing] = useState(false);

  // Who enters CIF rates ({ deskUsers, canEnter }), and the rate entry form
  // the CIF rate user opens from this step ({ source } | { route }).
  const [desk, setDesk] = useState(null);
  const [rateDialog, setRateDialog] = useState(null);
  const canEnterRate = canEnterCifRates(user);

  // Draft bookkeeping: every edit bumps dirtyTick; savedTick is the last one
  // that reached (or is on its way to) the server.
  const [dirtyTick, setDirtyTick] = useState(0);
  const tickRef = useRef(0);
  const savedTickRef = useRef(0);
  const draftRef = useRef(null);
  tickRef.current = dirtyTick;

  // Re-seed the editable state whenever the server copy changes (confirm,
  // unlock, kit switch) so re-editing picks up from the confirmed shipment —
  // or from the draft, while one is being put together.
  useEffect(() => {
    const s = seedOf(lead);
    setLoadingType(s.loadingType);
    setContainerSize(s.containerSize);
    setCurrency(s.currency);
    setPriceBasis(s.priceBasis);
    setCifFromPort(s.cifFromPort);
    setCifPort(s.cifPort);
    setSelection(s.selection);
    setPreview(null);
  }, [lead._id, lead.updatedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  // Which FOB assumption set the current load option maps to.
  const fobVariant = fobVariantKey(loadingType, containerSize);

  // The FOB cost master with prices computed for the selected load option, so
  // it refetches whenever the load option (and with it the price basis) changes.
  const fetchProducts = useCallback(async () => {
    setLoadingProducts(true);
    setProductsError(null);
    try {
      const { data } = await api.get('/export/fob-items', { params: { variant: fobVariant } });
      setFobInfo(data.data.assumptions);
      setProducts(
        data.data.items.map((it) => ({
          ...it,
          netRate: it.pricing.priceInr,
          cartonPriceInr: it.pricing.cartonPriceInr,
        }))
      );
    } catch (err) {
      setProductsError(apiError(err));
    } finally {
      setLoadingProducts(false);
    }
  }, [fobVariant]);

  useEffect(() => { fetchProducts(); }, [fetchProducts]);

  const productById = useMemo(() => new Map(products.map((p) => [String(p._id), p])), [products]);

  // A line restored from a draft with no rate of its own takes the standard
  // FOB price of the load option, once the products are in.
  useEffect(() => {
    if (loadingProducts || !products.length) return;
    setSelection((sel) => {
      let next = sel;
      Object.entries(sel).forEach(([id, l]) => {
        if (l.netRate !== '' && l.netRate !== null && l.netRate !== undefined) return;
        const p = productById.get(id);
        if (!p) return;
        if (next === sel) next = { ...sel };
        next[id] = { ...l, netRate: p.netRate };
      });
      return next;
    });
  }, [products, loadingProducts]); // eslint-disable-line react-hooks/exhaustive-deps

  // Every edit to the step comes through here: the preview no longer matches,
  // and the draft has something new to save.
  const invalidate = () => {
    setPreview(null);
    setDirtyTick((t) => t + 1);
  };

  // The load option IS the price basis, so switching it invalidates the
  // selected lines' prices as well as the preview.
  const switchLoadOption = (apply) => {
    apply();
    setSelection({});
    invalidate();
  };

  const toggleProduct = (p) => {
    if (locked) return;
    invalidate();
    setSelection((sel) => {
      if (sel[p._id]) {
        const next = { ...sel };
        delete next[p._id];
        return next;
      }
      const w = p.netWeightKg ?? parsePackWeightKg(p.packSize);
      return { ...sel, [p._id]: { qty: 1, unitWeightKg: w ?? '', netRate: p.netRate } };
    });
  };

  const setLine = (id, field, value) => {
    invalidate();
    setSelection((sel) => ({ ...sel, [id]: { ...sel[id], [field]: value } }));
  };

  const visibleProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return products;
    return products.filter(
      (p) =>
        p.productName.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        (p.category || '').toLowerCase().includes(q)
    );
  }, [products, search]);

  const grouped = useMemo(() => {
    const groups = {};
    visibleProducts.forEach((p) => {
      const cat = p.category || 'Other';
      (groups[cat] = groups[cat] || []).push(p);
    });
    return Object.entries(groups).sort(([a], [b]) => a.localeCompare(b));
  }, [visibleProducts]);

  const isCif = priceBasis === 'cif';
  const selectedCount = Object.keys(selection).length;

  // ---------- CIF rate for the route ----------
  const fromName = cifFromPort.trim() || CIF_DEFAULT_FROM_PORT;
  const toName = cifPort.trim();
  const routeFilled = toName.length >= 2;
  const routeKey = `${fromName.toLowerCase()}|${toName.toLowerCase()}|${fobVariant}|${currency}`;
  const watchingRate = isCif && !locked && routeFilled;

  const checkCifRate = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setCifChecking(true);
    try {
      const { data } = await api.get('/cif-rates/lookup', {
        params: { fromPort: fromName, toPort: toName, loadOption: fobVariant, currency },
      });
      setCifInfo({ key: routeKey, ...data.data });
    } catch (err) {
      if (!silent) {
        setCifInfo(null);
        toast.error(apiError(err));
      }
    } finally {
      if (!silent) setCifChecking(false);
    }
  }, [fromName, toName, fobVariant, currency, routeKey]);

  // Look the rate up once the route is typed (debounced), then keep checking:
  // it can arrive, be replaced or lapse while the step is open.
  useEffect(() => {
    if (!watchingRate) return undefined;
    const first = setTimeout(() => checkCifRate(), 400);
    const poll = setInterval(() => {
      if (!document.hidden) checkCifRate({ silent: true });
    }, CIF_POLL_MS);
    return () => {
      clearTimeout(first);
      clearInterval(poll);
    };
  }, [watchingRate, checkCifRate]);

  // The two dropdowns: Indian ports to load at, ports outside India to quote to.
  const ports = usePorts(isCif);

  const rateInfo = watchingRate && cifInfo?.key === routeKey ? cifInfo : null;
  const liveRate =
    rateInfo?.live && new Date(rateInfo.live.validUntil).getTime() > Date.now() ? rateInfo.live : null;
  const pendingRate = !liveRate ? rateInfo?.pending : null;
  const iAsked = Boolean(
    pendingRate?.requests?.some((r) => String(r.by?._id || r.by) === String(user?._id) && String(r.lead || '') === String(lead._id))
  );

  // Who enters CIF rates — said on the step before a route is even chosen.
  useEffect(() => {
    if (!isCif || locked) return undefined;
    let on = true;
    api.get('/cif-rates/desk').then((r) => on && setDesk(r.data.data)).catch(() => {});
    return () => { on = false; };
  }, [isCif, locked]);
  // null = not known yet · [] = nobody is assigned.
  const deskUsers = rateInfo?.deskUsers || desk?.deskUsers || null;
  const nobodyAssigned = Array.isArray(deskUsers) && deskUsers.length === 0;
  const isAdmin = user?.role === 'admin';

  // ---------- Draft: keep the shipment in progress on the lead ----------
  // Reassigned every render, so a save always sends the fields as they are now.
  draftRef.current = () => ({
    loadingType,
    ...(loadingType === 'full' ? { containerSize } : {}),
    currency,
    priceBasis,
    cifFromPort,
    cifPort,
    terms: terms || '',
    lines: Object.entries(selection).map(([rateItemId, l]) => {
      const standard = productById.get(rateItemId)?.netRate;
      const rate = numOrNull(l.netRate);
      return {
        rateItemId,
        qty: numOrNull(l.qty),
        unitWeightKg: numOrNull(l.unitWeightKg),
        // Only a rate typed over the standard price is kept; the standard one
        // is looked up again when the draft is opened.
        netRate: rate !== null && standard !== undefined && rate === Number(standard) ? null : rate,
      };
    }),
  });

  const flushDraft = useCallback(async () => {
    const tick = tickRef.current;
    if (tick === savedTickRef.current || !draftRef.current) return;
    savedTickRef.current = tick;
    try {
      await api.put(`/leads/${leadId}/export-draft`, draftRef.current());
    } catch {
      // Not shown: the next change (or leaving the page) tries again.
      if (savedTickRef.current === tick) savedTickRef.current = tick - 1;
    }
  }, [leadId]);

  useEffect(() => {
    if (locked || dirtyTick === savedTickRef.current) return undefined;
    recentDrafts.set(leadId, { at: Date.now(), draft: draftRef.current() });
    const t = setTimeout(flushDraft, DRAFT_SAVE_MS);
    return () => clearTimeout(t);
  }, [dirtyTick, locked, leadId, flushDraft]);

  // Leaving the lead (or the tab) saves whatever is still waiting.
  useEffect(() => {
    const onHide = () => { if (document.hidden) flushDraft(); };
    document.addEventListener('visibilitychange', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      flushDraft();
    };
  }, [flushDraft]);

  const requestCifRate = async () => {
    setRequesting(true);
    try {
      // The route must be on the lead before the executive walks away to wait.
      await flushDraft();
      const { data } = await api.post('/cif-rates/requests', {
        fromPort: fromName, toPort: toName, loadOption: fobVariant, leadId: lead._id,
      });
      toast.success(data.message);
      await checkCifRate({ silent: true });
      ports.refresh(); // a port typed for the first time is a choice from now on
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setRequesting(false);
    }
  };

  // A confirmed (locked) CIF shipment shows the rate it was priced with.
  const lockedCif = locked && cfg?.priceBasis === 'cif' ? cfg : null;
  const lockedCifExpired =
    Boolean(lockedCif) && !(lockedCif.cifRateValidUntil && new Date(lockedCif.cifRateValidUntil).getTime() > Date.now());

  const cifReady = !isCif || Boolean(liveRate);
  const ready = selectedCount > 0 && cifReady;

  // Switching FOB <-> CIF swaps the standard clauses, unless they were edited.
  const switchPriceBasis = (v) => {
    setPriceBasis(v);
    invalidate();
    const from = v === 'cif' ? FOB_TERMS_TEXT : CIF_TERMS_TEXT;
    if (!terms || terms.trim() === from) onTermsChange(v === 'cif' ? CIF_TERMS_TEXT : FOB_TERMS_TEXT);
  };

  const payload = () => ({
    rateType: 'fob',
    loadingType,
    ...(loadingType === 'full' ? { containerSize } : {}),
    currency,
    priceBasis,
    ...(isCif ? { cifFromPort: fromName, cifPort: toName } : {}),
    lines: Object.entries(selection).map(([rateItemId, l]) => ({
      rateItemId,
      qty: l.qty,
      unitWeightKg: l.unitWeightKg === '' ? null : l.unitWeightKg,
      netRate: l.netRate === '' ? null : l.netRate,
    })),
  });

  const previewCif = preview?.config?.priceBasis === 'cif';

  // Confirming replaces the draft with the confirmed shipment (the server
  // drops it); save it first so a failed confirm still has the latest choices.
  const confirm = async () => {
    await flushDraft();
    recentDrafts.delete(leadId);
    onConfirm(payload());
  };

  // The CIF rate user entering the rate for this lead's route, from here.
  const currentRoute = { fromPort: fromName, toPort: toName, loadOption: fobVariant };
  const enterRateButton = (source, label = 'Enter CIF rate', variant = 'outline') => (
    <Button type="button" size="sm" variant={variant} onClick={() => setRateDialog(source ? { source } : { route: currentRoute })}>
      <PencilLine className="h-4 w-4" /> {label}
    </Button>
  );

  const compute = async () => {
    setComputing(true);
    try {
      const { data } = await api.post('/export/rate-card/preview', payload());
      setPreview(data.data);
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setComputing(false);
    }
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle className="text-base">Step 3 · Export Shipment ({isCif ? 'CIF' : 'FOB'})</CardTitle>
          {cfg && (cfg.countryId || cfg.rateType === 'fob') && (
            <Badge variant="secondary">
              Confirmed: {cfg.countryName ? `${cfg.countryName} · ` : ''}
              {cfg.rateType === 'fob'
                ? `${cfg.priceBasis === 'cif' ? `CIF ${cfg.cifPort}` : 'FOB'} · ${cfg.loadingType === 'full' ? (cfg.containerSize === 'ft40' ? '40 ft FCL' : '20 ft FCL') : '5 ton mixed load'}`
                : cfg.loadingType === 'full' ? 'Full load' : 'Part load'}{' '}
              · {cfg.currency}
            </Badge>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-5">
        {/* ---------- Shipment configuration ---------- */}
        <div>
          <p className="text-sm font-medium flex items-center gap-2 mb-3"><Ship className="h-4 w-4" /> Shipment</p>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <div className="space-y-2">
              <Label>Loading type</Label>
              <Select value={loadingType} onValueChange={(v) => switchLoadOption(() => setLoadingType(v))} disabled={locked}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="full">Full Load (FCL)</SelectItem>
                  <SelectItem value="part">5 Ton Mixed Load</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {loadingType === 'full' && (
              <div className="space-y-2">
                <Label>Container</Label>
                <Select value={containerSize} onValueChange={(v) => switchLoadOption(() => setContainerSize(v))} disabled={locked}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {CONTAINER_OPTIONS.map((c) => <SelectItem key={c.size} value={c.size}>{c.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div className="space-y-2">
              <Label>Currency</Label>
              <Select value={currency} onValueChange={(v) => { setCurrency(v); invalidate(); }} disabled={locked}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {EXPORT_CURRENCIES.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Price basis</Label>
              <Select value={priceBasis} onValueChange={switchPriceBasis} disabled={locked}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="fob">FOB Nhava Sheva</SelectItem>
                  <SelectItem value="cif">CIF (freight + insurance included)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {isCif && (
              <>
                <div className="space-y-2">
                  <Label htmlFor="cif-from">From port (India)</Label>
                  <PortCombobox
                    id="cif-from"
                    kind="Indian port"
                    options={ports.indian}
                    placeholder="Select the Indian port…"
                    value={cifFromPort}
                    disabled={locked}
                    onChange={(v) => { setCifFromPort(v); invalidate(); }}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="cif-port">To port (outside India)</Label>
                  <PortCombobox
                    id="cif-port"
                    kind="destination port"
                    options={ports.overseas}
                    placeholder="Search port or country…"
                    value={cifPort}
                    disabled={locked}
                    onChange={(v) => { setCifPort(v); invalidate(); }}
                  />
                </div>
              </>
            )}
          </div>

          {/* ---------- CIF rate for the route (entered by the CIF rate user) ---------- */}
          {isCif && !locked && (
            <div className="mt-4">
              {!routeFilled ? (
                <div className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground flex items-start gap-2">
                  <Anchor className="h-4 w-4 mt-0.5 shrink-0" />
                  {canEnterRate ? (
                    <p>
                      Choose the destination port. You enter the CIF rates — once the port is chosen, the{' '}
                      <span className="font-medium text-foreground">Enter CIF rate</span> button appears here.
                    </p>
                  ) : (
                    <p>
                      Choose the destination port to check the CIF rate for the route. The freight + insurance amount is
                      not typed by the sales executive —{' '}
                      {deskUsers === null ? (
                        'it comes from the CIF rate desk.'
                      ) : deskUsers.length ? (
                        <>
                          it is entered by <span className="font-medium text-foreground">{deskUsers.join(', ')}</span>{' '}
                          (CIF rate desk), on this step or on the CIF Rates screen.
                        </>
                      ) : isAdmin ? (
                        <>
                          and nobody is set up to enter CIF rates yet.{' '}
                          <Link to="/users" className="font-medium text-primary underline underline-offset-2">Open Users</Link>,
                          edit the person who will enter them and tick &ldquo;CIF Rate Desk&rdquo;.
                        </>
                      ) : (
                        'and no CIF rate user is assigned yet. Ask an admin to tick “CIF Rate Desk” on a user.'
                      )}
                    </p>
                  )}
                </div>
              ) : !rateInfo ? (
                <div className="rounded-lg border p-3 text-sm text-muted-foreground flex items-center gap-2">
                  <Loader2 className="h-4 w-4 animate-spin" /> Checking the CIF rate for {fromName} → {toName}…
                </div>
              ) : liveRate ? (
                <div className="rounded-lg border border-emerald-300/70 bg-emerald-50 p-3 dark:border-emerald-500/30 dark:bg-emerald-500/10">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex items-start gap-2">
                      <CircleCheck className="h-4 w-4 mt-0.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                      <div>
                        <p className="text-sm font-semibold">
                          Freight + insurance: {fmtMoney(liveRate.amount, liveRate.currency)}
                          {liveRate.currency !== currency && rateInfo.charge !== null && (
                            <span className="font-normal text-muted-foreground"> = {fmtMoney(rateInfo.charge, currency)} at today&rsquo;s rate</span>
                          )}
                        </p>
                        <p className="text-xs text-muted-foreground mt-0.5">
                          {liveRate.fromPort} → {liveRate.toPort} · {CIF_LOAD_LABELS[liveRate.loadOption]}
                          {liveRate.quotedBy?.name ? ` · entered by ${liveRate.quotedBy.name}` : ''}
                        </p>
                        {liveRate.note && <p className="text-xs text-muted-foreground mt-0.5">Note: {liveRate.note}</p>}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="secondary" className="whitespace-nowrap">
                        Valid until {formatDateTime(liveRate.validUntil)} · {timeLeft(liveRate.validUntil)}
                      </Badge>
                      {canEnterRate && enterRateButton(liveRate, 'Change rate', 'outline')}
                    </div>
                  </div>
                </div>
              ) : pendingRate ? (
                <div className="rounded-lg border border-amber-300/70 bg-amber-50 p-3 dark:border-amber-400/30 dark:bg-amber-400/10">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex items-start gap-2">
                      <Clock className="h-4 w-4 mt-0.5 shrink-0 text-amber-600 dark:text-amber-400" />
                      <div>
                        <p className="text-sm font-semibold">Waiting for the CIF rate</p>
                        <p className="text-xs text-muted-foreground mt-0.5">
                          {pendingRate.fromPort} → {pendingRate.toPort} · {CIF_LOAD_LABELS[pendingRate.loadOption]} · asked{' '}
                          {formatDateTime(pendingRate.requests?.[0]?.at || pendingRate.createdAt)}
                          {pendingRate.requests?.length ? ` by ${[...new Set(pendingRate.requests.map((r) => r.by?.name).filter(Boolean))].join(', ')}` : ''}.
                        </p>
                        <p className="text-xs text-muted-foreground mt-0.5">
                          {canEnterRate
                            ? 'You enter CIF rates — use Enter CIF rate to answer this request.'
                            : rateInfo.deskUsers?.length
                              ? `${rateInfo.deskUsers.join(', ')} will enter it${iAsked ? ' — you will get a notification, and this page updates by itself.' : '.'}`
                              : 'No CIF rate user is assigned yet — an admin has to tick “CIF Rate Desk” on a user.'}
                        </p>
                        {!canEnterRate && (
                          <p className="text-xs text-muted-foreground mt-0.5">
                            You can leave this page — the route and the products stay saved on this lead.
                          </p>
                        )}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {canEnterRate && enterRateButton(pendingRate)}
                      {!canEnterRate && nobodyAssigned && isAdmin && (
                        <Button asChild type="button" size="sm" variant="outline">
                          <Link to="/users"><UserCog className="h-4 w-4" /> Assign CIF rate user</Link>
                        </Button>
                      )}
                      {!canEnterRate && !iAsked && (
                        <Button type="button" size="sm" variant="outline" onClick={requestCifRate} disabled={requesting}>
                          {requesting ? <Loader2 className="h-4 w-4 animate-spin" /> : <BellRing className="h-4 w-4" />}
                          Notify me too
                        </Button>
                      )}
                      <Button type="button" size="sm" variant="outline" onClick={() => checkCifRate()} disabled={cifChecking}>
                        <RefreshCw className={cifChecking ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} /> Check again
                      </Button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="rounded-lg border p-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex items-start gap-2">
                      <TriangleAlert className="h-4 w-4 mt-0.5 shrink-0 text-amber-600 dark:text-amber-400" />
                      <div>
                        <p className="text-sm font-semibold">
                          No valid CIF rate for {fromName} → {toName} · {CIF_LOAD_LABELS[fobVariant]}
                        </p>
                        <p className="text-xs text-muted-foreground mt-0.5">
                          {rateInfo.last
                            ? `The last rate, ${fmtMoney(rateInfo.last.amount, rateInfo.last.currency)}, ${rateInfo.last.supersededAt ? 'was replaced' : 'expired'} on ${formatDateTime(rateInfo.last.supersededAt || rateInfo.last.validUntil)}.`
                            : 'No rate has been entered for this route yet.'}{' '}
                          Rates are valid for {rateInfo.validHours || 48} hours once entered.
                          {canEnterRate
                            ? ' You enter CIF rates — use Enter CIF rate.'
                            : nobodyAssigned
                              ? ' No CIF rate user is assigned yet — an admin has to tick “CIF Rate Desk” on a user.'
                              : deskUsers?.length
                                ? ` ${deskUsers.join(', ')} ${deskUsers.length === 1 ? 'enters' : 'enter'} them.`
                                : ''}
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {canEnterRate ? (
                        enterRateButton(null)
                      ) : (
                        <>
                          {nobodyAssigned && isAdmin && (
                            <Button asChild type="button" size="sm" variant="outline">
                              <Link to="/users"><UserCog className="h-4 w-4" /> Assign CIF rate user</Link>
                            </Button>
                          )}
                          <Button type="button" size="sm" variant="outline" onClick={requestCifRate} disabled={requesting}>
                            {requesting ? <Loader2 className="h-4 w-4 animate-spin" /> : <BellRing className="h-4 w-4" />}
                            Request CIF rate
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* A confirmed CIF shipment: the rate it was priced with. */}
          {lockedCif && (
            <div className="mt-4 rounded-lg border p-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="text-sm font-semibold">
                    Freight + insurance: {fmtMoney(lockedCif.cifCharge, lockedCif.currency)}
                    {lockedCif.cifRateCurrency && lockedCif.cifRateCurrency !== lockedCif.currency && (
                      <span className="font-normal text-muted-foreground"> (from {fmtMoney(lockedCif.cifRateAmount, lockedCif.cifRateCurrency)})</span>
                    )}
                  </p>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {lockedCif.cifFromPort || CIF_DEFAULT_FROM_PORT} → {lockedCif.cifPort}
                    {lockedCif.cifRateBy ? ` · entered by ${lockedCif.cifRateBy}` : ''}
                    {!lockedCif.cifRateValidUntil && ' · priced before CIF rates moved to the rate desk'}
                  </p>
                  {lockedCifExpired && (
                    <p className="text-xs text-muted-foreground mt-0.5">
                      The kit already generated stays as it is. To issue it again, click Edit, get a fresh rate for the
                      route and confirm the shipment.
                    </p>
                  )}
                </div>
                {lockedCif.cifRateValidUntil && (
                  <Badge variant={lockedCifExpired ? 'outline' : 'secondary'} className="whitespace-nowrap">
                    {lockedCifExpired
                      ? `Rate expired ${formatDateTime(lockedCif.cifRateValidUntil)}`
                      : `Valid until ${formatDateTime(lockedCif.cifRateValidUntil)} · ${timeLeft(lockedCif.cifRateValidUntil)}`}
                  </Badge>
                )}
              </div>
            </div>
          )}
          <p className="mt-3 text-xs text-muted-foreground">
            FOB Nhava Sheva · standard mixed-load pricing
            {fobInfo
              ? ` (${fobInfo.label}: logistics ₹${fobInfo.logisticsPerKgInr}/kg on an ${(fobInfo.payloadKg / 1000).toLocaleString('en-IN')} MT payload, margin ${fobInfo.marginPercent}%)`
              : ''}
            .{' '}
            {isCif
              ? "CIF adds the freight + insurance for the route — entered by the CIF rate desk and valid for 48 hours — split equally across the selected products and spread over each product's quantity, so enter the real shipment quantities."
              : 'Ocean freight & insurance are quoted separately.'}
          </p>
        </div>

        {/* ---------- Product selection ---------- */}
        <div>
          <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
            <p className="text-sm font-medium flex items-center gap-2">
              <Package className="h-4 w-4" /> Products in the shipment
              {selectedCount > 0 && <Badge variant="secondary">{selectedCount} selected</Badge>}
            </p>
            {!locked && (
              <div className="flex items-center gap-2">
                <Button
                  type="button" variant="outline" size="sm"
                  onClick={() => {
                    invalidate();
                    setSelection((sel) => {
                      const next = { ...sel };
                      visibleProducts.forEach((p) => {
                        if (!next[p._id]) {
                          const w = p.netWeightKg ?? parsePackWeightKg(p.packSize);
                          next[p._id] = { qty: 1, unitWeightKg: w ?? '', netRate: p.netRate };
                        }
                      });
                      return next;
                    });
                  }}
                >
                  Select all
                </Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => { invalidate(); setSelection({}); }} disabled={!selectedCount}>
                  Clear
                </Button>
              </div>
            )}
          </div>
          <div className="relative max-w-md mb-3">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input placeholder="Search name, SKU or category…" className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>

          {loadingProducts ? (
            <TableSkeleton />
          ) : productsError ? (
            <LoadError bare what="the export products" error={productsError} onRetry={fetchProducts} />
          ) : visibleProducts.length === 0 ? (
            <EmptyState icon={Package} title="No products" description="No active products in the FOB cost master." />
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-10" />
                    <TableHead>Product</TableHead>
                    <TableHead className="text-right">FOB rate (₹)</TableHead>
                    <TableHead className="text-right w-24">Qty (packs)</TableHead>
                    <TableHead className="text-right w-28">Unit wt (kg)</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {grouped.map(([cat, rows]) => (
                    <Fragment key={cat}>
                      <TableRow className="bg-muted/40 hover:bg-muted/40">
                        <TableCell colSpan={5} className="py-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                          {cat}
                        </TableCell>
                      </TableRow>
                      {rows.map((p) => {
                        const line = selection[p._id];
                        return (
                          <TableRow key={p._id}>
                            <TableCell>
                              <input
                                type="checkbox"
                                className="h-4 w-4 accent-primary cursor-pointer"
                                checked={Boolean(line)}
                                disabled={locked}
                                onChange={() => toggleProduct(p)}
                              />
                            </TableCell>
                            <TableCell onClick={() => toggleProduct(p)} className={locked ? '' : 'cursor-pointer'}>
                              <p className="font-medium">{p.productName}</p>
                              <p className="text-xs text-muted-foreground">{p.sku} {p.packSize ? `· ${p.packSize}` : ''}</p>
                            </TableCell>
                            <TableCell className="text-right">
                              {line ? (
                                <Input
                                  type="number" step="any" min="0"
                                  className="h-8 w-24 ml-auto text-right"
                                  value={line.netRate}
                                  disabled={locked}
                                  onChange={(e) => setLine(p._id, 'netRate', e.target.value)}
                                />
                              ) : (
                                <span className="tabular-nums text-muted-foreground">₹{Number(p.netRate).toLocaleString('en-IN')}</span>
                              )}
                            </TableCell>
                            <TableCell className="text-right">
                              {line && (
                                <Input
                                  type="number" min="1" step="1"
                                  className="h-8 w-20 ml-auto text-right"
                                  value={line.qty}
                                  disabled={locked}
                                  onChange={(e) => setLine(p._id, 'qty', e.target.value)}
                                />
                              )}
                            </TableCell>
                            <TableCell className="text-right">
                              {line && (
                                <Input
                                  type="number" min="0" step="any" placeholder="kg"
                                  className="h-8 w-24 ml-auto text-right"
                                  value={line.unitWeightKg}
                                  disabled={locked}
                                  onChange={(e) => setLine(p._id, 'unitWeightKg', e.target.value)}
                                />
                              )}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </Fragment>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </div>

        {/* ---------- Terms printed on the rate card ---------- */}
        <div className="space-y-2">
          <Label>Terms &amp; Conditions (one clause per line, printed on the price list)</Label>
          <Textarea
            rows={5}
            value={terms}
            disabled={locked}
            onChange={(e) => { onTermsChange(e.target.value); setDirtyTick((t) => t + 1); }}
          />
        </div>

        {/* ---------- Preview + confirm ---------- */}
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={compute} disabled={!ready || computing}>
            {computing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Calculator className="h-4 w-4" />}
            {computing ? 'Calculating…' : 'Preview rates'}
          </Button>
          {!locked && (
            <Button onClick={confirm} disabled={!ready || busy}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Ship className="h-4 w-4" />}
              {busy ? 'Generating…' : 'Confirm shipment & generate kit'}
            </Button>
          )}
          {!ready && (
            <span className="text-sm text-muted-foreground">
              {lockedCif
                ? 'The confirmed figures are on the generated CIF price list.'
                : selectedCount === 0
                  ? 'Pick at least one product to continue.'
                  : !routeFilled
                    ? 'Choose the CIF destination port.'
                    : canEnterRate
                      ? 'Enter the CIF rate for this route to continue.'
                      : 'A CIF kit needs a valid rate from the CIF rate desk for this route.'}
            </span>
          )}
        </div>
        {!locked && (
          <p className="text-xs text-muted-foreground">
            This step is saved as you go — you can leave the lead and come back to the same shipment.
          </p>
        )}

        {canEnterRate && (
          <RateDialog
            open={Boolean(rateDialog)}
            source={rateDialog?.source || null}
            route={rateDialog?.route || null}
            validHours={rateInfo?.validHours || desk?.validHours || 48}
            onClose={() => setRateDialog(null)}
            onSaved={() => {
              checkCifRate();
              ports.refresh(); // a port typed for the first time is a choice from now on
            }}
          />
        )}

        {preview && (
          <div className="space-y-3">
            {preview.summary.warnings.map((w) => (
              <Alert key={w} variant="destructive">
                <TriangleAlert className="h-4 w-4" />
                <AlertDescription>{w}</AlertDescription>
              </Alert>
            ))}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-medium">
                Computed {preview.config.priceBasis === 'cif' ? `CIF ${preview.config.cif.port}` : 'FOB'} rates · {preview.config.fob?.label} · {preview.config.currency}
              </p>
              <p className="text-xs text-muted-foreground">
                {preview.config.currency === 'INR'
                  ? 'Base currency (no conversion)'
                  : `1 ${preview.config.currency} = ₹${preview.fx.inrPerUnit} · rate of ${preview.fx.fetchedAt ? new Date(preview.fx.fetchedAt).toLocaleDateString('en-IN') : 'seed values'}`}
              </p>
            </div>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Product</TableHead>
                    <TableHead className="text-right">Qty (packs)</TableHead>
                    <TableHead className="text-right">Wt (kg)</TableHead>
                    <TableHead className="text-right">FOB rate</TableHead>
                    {previewCif && <TableHead className="text-right">Freight &amp; ins./pack</TableHead>}
                    {previewCif && <TableHead className="text-right">CIF rate</TableHead>}
                    <TableHead className="text-right">Units/carton</TableHead>
                    <TableHead className="text-right">{previewCif ? 'CIF' : 'FOB'}/carton</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {preview.lines.map((l) => (
                    <TableRow key={l.rateItemId}>
                      <TableCell>
                        <p className="font-medium">{l.productName}</p>
                        <p className="text-xs text-muted-foreground">{l.sku} {l.packSize ? `· ${l.packSize}` : ''}</p>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{l.qty}</TableCell>
                      <TableCell className="text-right tabular-nums">{l.unitWeightKg === null ? '—' : (l.unitWeightKg * l.qty).toLocaleString('en-IN')}</TableCell>
                      {previewCif ? (
                        <>
                          <TableCell className="text-right tabular-nums">{fmtMoney(l.baseRate, preview.config.currency)}</TableCell>
                          <TableCell className="text-right tabular-nums">{fmtMoney(l.perUnitAddon, preview.config.currency)}</TableCell>
                        </>
                      ) : null}
                      <TableCell className="text-right tabular-nums font-semibold text-primary">{fmtMoney(l.exportRate, preview.config.currency)}</TableCell>
                      <TableCell className="text-right tabular-nums">{l.unitsPerCarton || '—'}</TableCell>
                      <TableCell className="text-right tabular-nums">{l.cartonPrice === null ? '—' : fmtMoney(l.cartonPrice, preview.config.currency)}</TableCell>
                      <TableCell className="text-right tabular-nums">{fmtMoney(l.lineTotal, preview.config.currency)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>

            <div className="grid gap-2 sm:max-w-md sm:ml-auto text-sm">
              {previewCif && (
                <>
                  <div className="flex justify-between gap-4">
                    <span className="text-muted-foreground">FOB value of goods</span>
                    <span className="tabular-nums">{fmtMoney(preview.summary.goodsValue, preview.config.currency)}</span>
                  </div>
                  <div className="flex justify-between gap-4">
                    <span className="text-muted-foreground">
                      Freight + insurance · {fmtMoney(preview.config.cif.sharePerLine, preview.config.currency)} per product
                    </span>
                    <span className="tabular-nums">{fmtMoney(preview.summary.freight, preview.config.currency)}</span>
                  </div>
                  {preview.summary.roundOff !== 0 && (
                    <div className="flex justify-between gap-4">
                      <span className="text-muted-foreground">Round off (per-pack rates)</span>
                      <span className="tabular-nums">{fmtMoney(preview.summary.roundOff, preview.config.currency)}</span>
                    </div>
                  )}
                </>
              )}
              <div className="flex justify-between gap-4 border-t pt-2 font-semibold">
                <span>{previewCif ? `Total CIF ${preview.config.cif.port}` : 'Total for quantities listed'}</span>
                <span className="tabular-nums">
                  {fmtMoney(preview.summary.grandTotal, preview.config.currency)}
                  {preview.config.currency !== 'INR' && (
                    <span className="text-xs text-muted-foreground ml-1 font-normal">({fmtMoney(preview.summary.grandTotalInr, 'INR')})</span>
                  )}
                </span>
              </div>
              <p className="text-xs text-muted-foreground text-right">{preview.summary.freightLabel}.</p>
              {previewCif && preview.config.cif.validUntil && (
                <p className="text-xs text-muted-foreground text-right">
                  CIF rate{preview.config.cif.rateBy ? ` entered by ${preview.config.cif.rateBy}` : ''} · valid until{' '}
                  {formatDateTime(preview.config.cif.validUntil)}.
                </p>
              )}
              {preview.summary.totalWeightKg !== null && (
                <p className="text-xs text-muted-foreground text-right">
                  Quantities listed: {preview.summary.totalWeightKg.toLocaleString('en-IN')} kg
                  {preview.config.fob && preview.summary.payloadSharePercent !== undefined && preview.summary.payloadSharePercent !== null
                    ? ` · ${preview.summary.payloadSharePercent < 0.1 ? 'under 0.1' : preview.summary.payloadSharePercent.toLocaleString('en-IN', { maximumFractionDigits: 1 })}% of the ${(preview.config.fob.payloadKg / 1000).toLocaleString('en-IN')} t standard payload the rates are costed on`
                    : ''}
                </p>
              )}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

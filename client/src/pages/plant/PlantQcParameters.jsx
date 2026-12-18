import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import api, { apiError } from '@/lib/api';
import { ITEM_TYPE_SHORT, QC_DEFAULT_CHECK } from '@/lib/plant';
import PageHeader from '@/components/plant/PlantHeader';
import EmptyState from '@/components/shared/EmptyState';
import TableSkeleton from '@/components/shared/TableSkeleton';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Chip, FilterChip, Segmented } from '@/components/plant/PlantBits';
import LoadError from '@/components/plant/LoadError';
import { ClipboardCheck, Loader2, Pencil, Plus, Search, X } from 'lucide-react';

const KINDS = {
  incoming: {
    label: 'Incoming material',
    title: 'Checked when a delivery arrives',
    description: 'Raw and packing material. QC ticks these on the GRN before the material goes into the RM store.',
    suggestions: [
      'Colour and smell normal', 'No foreign matter', 'No insects or fungus', 'Packing intact, not torn or wet',
      'Within expiry / best before', 'Weight matches the bill', 'Moisture within limit', 'Vendor test certificate (COA) received',
      'Printing and size correct', 'Seal strength OK',
    ],
  },
  batch: {
    label: 'Finished batch (SKU)',
    title: 'Checked on every batch',
    description: 'Each SKU (pouch). Production ticks these when the batch is entered, before it is posted to the SFG store.',
    suggestions: [
      'Taste as standard', 'Colour as standard', 'Thickness / consistency correct', 'Fill weight within limit',
      'Pouch seal strong, no leak', 'Batch no. and dates printed clearly', 'Retort temperature and time recorded',
      'Salt within limit', 'pH within limit', 'No foreign matter',
    ],
  },
};

function ChecksDialog({ item, kind, onClose, onSaved }) {
  const [rows, setRows] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!item) return;
    setRows(item.checks.length ? [...item.checks] : ['']);
    setError('');
  }, [item]);

  const update = (i, v) => { setRows((r) => r.map((x, j) => (j === i ? v : x))); setError(''); };
  const remove = (i) => setRows((r) => r.filter((_, j) => j !== i));
  const have = new Set(rows.map((r) => r.trim().toLowerCase()));
  const add = (text = '') => setRows((r) => {
    // Fill an empty box first, else add a new line.
    const blank = r.findIndex((x) => !x.trim());
    if (text && blank >= 0) return r.map((x, j) => (j === blank ? text : x));
    return [...r, text];
  });

  const save = async () => {
    const checks = rows.map((r) => r.trim()).filter(Boolean);
    if (checks.some((c) => c.length > 160)) { setError('Keep each check under 160 letters'); return; }
    setBusy(true);
    try {
      const res = await api.put(`/pms/items/${item._id}/qc`, { checks });
      toast.success(res.data.message);
      onSaved();
      onClose();
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={Boolean(item)} onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent className="max-w-xl max-h-[92dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>QC checks — {item?.name}</DialogTitle>
          <DialogDescription>{KINDS[kind].title}. One check per line, in the order they are done.</DialogDescription>
        </DialogHeader>

        <ol className="space-y-2">
          {rows.map((r, i) => (
            <li key={i} className="flex items-center gap-2">
              <span className="w-6 shrink-0 text-right text-sm tabular-nums text-muted-foreground">{i + 1}.</span>
              <Input
                aria-label={`Check ${i + 1}`}
                className="h-10"
                value={r}
                maxLength={160}
                autoFocus={i === rows.length - 1 && !r}
                onChange={(e) => update(i, e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }}
                placeholder="e.g. Colour and smell normal"
              />
              <Button type="button" variant="ghost" size="icon" className="h-10 w-10 shrink-0" aria-label={`Remove check ${i + 1}`} onClick={() => remove(i)}>
                <X className="h-4 w-4" />
              </Button>
            </li>
          ))}
        </ol>
        {error && <p className="text-sm font-medium text-destructive">{error}</p>}
        {rows.length < 30 && (
          <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => add()}>
            <Plus className="h-4 w-4" /> Add a check
          </Button>
        )}

        <div>
          <p className="mb-2 text-xs font-medium text-muted-foreground">Common checks — click to add</p>
          <div className="flex flex-wrap gap-1.5">
            {KINDS[kind].suggestions.filter((s) => !have.has(s.toLowerCase())).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => add(s)}
                className="rounded-full border px-2.5 py-1 text-xs hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                + {s}
              </button>
            ))}
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="button" onClick={save} disabled={busy}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" />} Save checks
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Admin › QC Parameters: the checks for each item, in two lists — material
 * checked on arrival, and SKUs checked on every finished batch.
 */
export default function PlantQcParameters() {
  const [data, setData] = useState({ incoming: [], batch: [] });
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [kind, setKind] = useState('incoming');
  const [search, setSearch] = useState('');
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [editing, setEditing] = useState(null);

  const load = useCallback(() => api.get('/pms/qc-parameters')
    .then((res) => { setData(res.data.data); setMeta(res.data.meta); setError(''); })
    .catch((err) => { const message = apiError(err); setError(message); toast.error(message); })
    .finally(() => setLoading(false)), []);
  useEffect(() => { load(); }, [load]);

  const list = data[kind] || [];
  const missing = list.filter((i) => i.checks.length === 0).length;
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return list.filter((i) => (!onlyMissing || i.checks.length === 0)
      && (!q || `${i.name} ${i.code} ${i.category || ''}`.toLowerCase().includes(q)));
  }, [list, search, onlyMissing]);
  const canEdit = Boolean(meta?.canEdit);

  return (
    <div>
      <PageHeader title="QC Parameters" description="The checks QC does for each item: on material when it arrives, and on every finished batch of an SKU." />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Segmented
          aria-label="Which checks"
          value={kind}
          onChange={(k) => { setKind(k); setSearch(''); setOnlyMissing(false); }}
          options={[
            { value: 'incoming', label: `${KINDS.incoming.label} (${data.incoming.length})` },
            { value: 'batch', label: `${KINDS.batch.label} (${data.batch.length})` },
          ]}
        />
        {(missing > 0 || onlyMissing) && (
          <FilterChip active={onlyMissing} onClick={() => setOnlyMissing((v) => !v)}>
            No checks yet · {missing}
          </FilterChip>
        )}
        <div className="relative ml-auto w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input type="search" aria-label="Search items" placeholder="Search item" className="h-10 pl-9" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
      </div>

      <p className="mb-3 text-sm text-muted-foreground"><span className="font-medium text-foreground">{KINDS[kind].title}.</span> {KINDS[kind].description}</p>

      <Card className="overflow-hidden">
        {loading ? (
          <TableSkeleton rows={6} cols={3} />
        ) : list.length === 0 && error ? (
          <LoadError bare what="the QC checks" error={error} onRetry={() => { setLoading(true); load(); }} />
        ) : shown.length === 0 ? (
          <EmptyState
            icon={ClipboardCheck}
            title={list.length === 0 ? 'No items here yet' : 'Nothing matches'}
            description={list.length === 0
              ? (kind === 'batch' ? 'Add SKUs in the Recipe Master first.' : 'Add raw and packing material in Item Registration first.')
              : 'Try another name, or clear the filter.'}
          >
            {(onlyMissing || search) && <Button variant="outline" onClick={() => { setOnlyMissing(false); setSearch(''); }}>Clear filters</Button>}
          </EmptyState>
        ) : (
          <Table className="table-fixed">
            <TableHeader>
              <TableRow>
                <TableHead className="w-[30%]">Item</TableHead>
                <TableHead>Checks</TableHead>
                <TableHead className="w-28"><span className="sr-only">Edit</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((i) => (
                <TableRow key={i._id} className="align-top">
                  <TableCell className="py-3">
                    <p className="font-medium">{i.name}</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      <span className="font-mono">{i.code}</span> · {ITEM_TYPE_SHORT[i.type]}{i.category ? ` · ${i.category}` : ''}
                    </p>
                  </TableCell>
                  <TableCell className="py-3">
                    {i.checks.length === 0 ? (
                      <span className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                        <Chip tone="warn">No checks yet</Chip> Ticks &ldquo;{QC_DEFAULT_CHECK}&rdquo; until set
                      </span>
                    ) : (
                      <ol className="list-decimal space-y-0.5 pl-5 text-sm">
                        {i.checks.map((c) => <li key={c}>{c}</li>)}
                      </ol>
                    )}
                  </TableCell>
                  <TableCell className="py-2 text-right">
                    {canEdit && (
                      <Button variant="ghost" size="sm" onClick={() => setEditing(i)} aria-label={`Edit checks for ${i.name}`}>
                        {i.checks.length ? <><Pencil className="h-4 w-4" /> Edit</> : <><Plus className="h-4 w-4" /> Add</>}
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>

      <ChecksDialog item={editing} kind={kind} onClose={() => setEditing(null)} onSaved={load} />
    </div>
  );
}

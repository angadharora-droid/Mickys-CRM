import { Fragment, useCallback, useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import api, { apiError } from '@/lib/api';
import { formatCurrency } from '@/lib/utils';
import PageHeader from '@/components/shared/PageHeader';
import Pagination from '@/components/shared/Pagination';
import EmptyState from '@/components/shared/EmptyState';
import LoadError from '@/components/shared/LoadError';
import TableSkeleton from '@/components/shared/TableSkeleton';
import ConfirmDialog from '@/components/shared/ConfirmDialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ChevronDown, ChevronRight, Plus, Search, Tags, Pencil, Trash2, Link2 } from 'lucide-react';
import TallyLinksDialog from './TallyLinksDialog';

const schema = z.object({
  sku: z.string().min(1, 'Required'),
  productName: z.string().min(2, 'Required'),
  packSize: z.string().optional(),
  category: z.string().optional(),
  mrp: z.coerce.number().min(0, 'Must be ≥ 0'),
  netRate: z.coerce.number().min(0, 'Must be ≥ 0'),
  suggestiveMargin: z.coerce.number().min(0).max(100).optional(),
  gst: z.coerce.number().min(0).max(100),
});

const EMPTY = { sku: '', productName: '', packSize: '', category: '', mrp: 0, netRate: 0, suggestiveMargin: 0, gst: 18 };

const KIT_LABELS = { distributor: 'Distributor', institutional: 'Institutional', b2c: 'B2C (MRP)' };

export default function RateMaster() {
  const [linksOpen, setLinksOpen] = useState(false);
  const [kitType, setKitType] = useState('distributor');
  const [items, setItems] = useState([]);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [saving, setSaving] = useState(false);
  const [expandedRows, setExpandedRows] = useState({});

  const isDistributor = kitType === 'distributor';
  // B2C items are priced by their printed MRP (inclusive of all taxes) — the
  // net rate mirrors the MRP and GST is 0, so neither is edited directly.
  const isB2c = kitType === 'b2c';
  const { register, handleSubmit, reset, formState: { errors } } = useForm({ resolver: zodResolver(schema), defaultValues: EMPTY });

  const fetchItems = useCallback(async () => {
    setLoading(true);
    try {
      const params = { page, limit: 100, kitType };
      if (search) params.search = search;
      const { data } = await api.get('/rate-items', { params });
      setItems(data.data);
      setMeta(data.meta);
      setLoadError('');
    } catch (err) {
      setLoadError(apiError(err));
    } finally {
      setLoading(false);
    }
  }, [page, search, kitType]);

  useEffect(() => {
    const t = setTimeout(fetchItems, search ? 350 : 0);
    return () => clearTimeout(t);
  }, [fetchItems, search]);

  const toggleRow = (id) => setExpandedRows((c) => ({ ...c, [id]: !c[id] }));

  const openCreate = () => { setEditing(null); reset(isB2c ? { ...EMPTY, gst: 0 } : EMPTY); setDialogOpen(true); };
  const openEdit = (p) => {
    setEditing(p);
    reset({
      sku: p.sku, productName: p.productName, packSize: p.packSize || '', category: p.category || '',
      mrp: p.mrp, netRate: p.netRate, suggestiveMargin: p.suggestiveMargin || 0, gst: p.gst,
    });
    setDialogOpen(true);
  };

  const onSubmit = async (values) => {
    setSaving(true);
    try {
      // The B2C master has no separate net rate: the MRP is the price and it
      // is tax-inclusive, so the pipeline fields stay pinned to it.
      const payload = isB2c
        ? { ...values, kitType, netRate: values.mrp, gst: 0 }
        : { ...values, kitType };
      if (editing) {
        await api.put(`/rate-items/${editing._id}`, payload);
        toast.success('Rate updated');
      } else {
        await api.post('/rate-items', payload);
        toast.success('Rate created');
      }
      setDialogOpen(false);
      fetchItems();
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setSaving(false);
    }
  };

  const onDelete = async () => {
    setSaving(true);
    try {
      await api.delete(`/rate-items/${deleting._id}`);
      toast.success('Rate deactivated');
      setDeleting(null);
      fetchItems();
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setSaving(false);
    }
  };

  const kitLabel = KIT_LABELS[kitType];

  return (
    <div className="space-y-4">
      <PageHeader title="Rate Master" />
      <TallyLinksDialog open={linksOpen} onOpenChange={setLinksOpen} />

      {/* ---- first row: which price list, finding a rate, and the page's actions ---- */}
      <div className="workspace-toolbar">
        <Tabs value={kitType} onValueChange={(v) => { setKitType(v); setPage(1); setExpandedRows({}); }}>
          <TabsList aria-label="Price list">
            <TabsTrigger value="distributor">Distributor</TabsTrigger>
            <TabsTrigger value="institutional">Institutional</TabsTrigger>
            <TabsTrigger value="b2c">B2C (MRP)</TabsTrigger>
          </TabsList>
        </Tabs>
        <div className="relative min-w-[14rem] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            aria-label="Search rates"
            placeholder="Search name, SKU or category…"
            className="pl-9"
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1); }}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={() => setLinksOpen(true)}><Link2 className="h-4 w-4" /> Link to Tally</Button>
          <Button onClick={openCreate}><Plus className="h-4 w-4" /> New Rate</Button>
        </div>
      </div>

      <Card className="overflow-hidden">
        {loading ? (
          <TableSkeleton />
        ) : loadError ? (
          <LoadError bare what={`the ${kitLabel.toLowerCase()} rates`} error={loadError} onRetry={fetchItems} />
        ) : items.length === 0 ? (
          search ? (
            <EmptyState icon={Search} title="No matching rate" description="Try another name, SKU or category.">
              <Button variant="outline" onClick={() => { setSearch(''); setPage(1); }}>Clear search</Button>
            </EmptyState>
          ) : (
            <EmptyState icon={Tags} title="No rates yet" description={`Add ${kitType} rates so execs can build kits.`} />
          )
        ) : (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10 px-2 lg:hidden" />
                  <TableHead className="pl-5">Product</TableHead>
                  <TableHead className="hidden sm:table-cell">SKU</TableHead>
                  <TableHead className="text-right">MRP</TableHead>
                  {!isB2c && <TableHead className="text-right">Net</TableHead>}
                  {isDistributor && <TableHead className="text-right hidden md:table-cell">Margin</TableHead>}
                  {!isB2c && <TableHead className="text-right hidden lg:table-cell">GST</TableHead>}
                  <TableHead>Status</TableHead>
                  <TableHead className="w-24 pr-5"><span className="sr-only">Actions</span></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((p) => {
                  const isExpanded = !!expandedRows[p._id];
                  const ExpandIcon = isExpanded ? ChevronDown : ChevronRight;
                  return (
                    <Fragment key={p._id}>
                      <TableRow>
                        <TableCell className="px-2 lg:hidden">
                          <Button
                            type="button" variant="ghost" size="icon" className="h-8 w-8"
                            aria-label={isExpanded ? 'Hide details' : 'Show details'}
                            onClick={() => toggleRow(p._id)} aria-expanded={isExpanded}
                          >
                            <ExpandIcon className="h-4 w-4" />
                          </Button>
                        </TableCell>
                        <TableCell className="pl-5">
                          <p className="font-medium">{p.productName}</p>
                          <p className="text-xs text-muted-foreground">{p.packSize} {p.category ? `· ${p.category}` : ''}</p>
                        </TableCell>
                        <TableCell className="hidden sm:table-cell font-mono text-xs text-muted-foreground">{p.sku}</TableCell>
                        <TableCell className="text-right tabular-nums">{formatCurrency(p.mrp)}</TableCell>
                        {!isB2c && <TableCell className="text-right tabular-nums font-medium">{formatCurrency(p.netRate)}</TableCell>}
                        {isDistributor && <TableCell className="text-right tabular-nums hidden md:table-cell">{p.suggestiveMargin || 0}%</TableCell>}
                        {!isB2c && <TableCell className="text-right tabular-nums hidden lg:table-cell">{p.gst}%</TableCell>}
                        <TableCell><Badge variant={p.isActive ? 'secondary' : 'outline'}>{p.isActive ? 'Active' : 'Inactive'}</Badge></TableCell>
                        <TableCell className="pr-5">
                          <div className="flex justify-end gap-1">
                            <Button
                              variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground hover:text-foreground"
                              aria-label={`Edit ${p.productName}`} title="Edit"
                              onClick={() => openEdit(p)}
                            >
                              <Pencil className="h-4 w-4" />
                            </Button>
                            {p.isActive && (
                              <Button
                                variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                                aria-label={`Deactivate ${p.productName}`} title="Deactivate"
                                onClick={() => setDeleting(p)}
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                      {isExpanded && (
                        <TableRow className="bg-muted/25 hover:bg-muted/25 lg:hidden">
                          <TableCell colSpan={9} className="px-4 py-3">
                            <dl className="grid gap-3 text-sm grid-cols-2 sm:grid-cols-4">
                              {!isB2c && <div><dt className="eyebrow">GST</dt><dd className="mt-1 font-medium">{p.gst}%</dd></div>}
                              {isDistributor && <div><dt className="eyebrow">Margin</dt><dd className="mt-1 font-medium">{p.suggestiveMargin || 0}%</dd></div>}
                              <div><dt className="eyebrow">SKU</dt><dd className="mt-1 font-mono text-xs">{p.sku}</dd></div>
                            </dl>
                          </TableCell>
                        </TableRow>
                      )}
                    </Fragment>
                  );
                })}
              </TableBody>
            </Table>
            <Pagination meta={meta} onPageChange={setPage} />
          </>
        )}
      </Card>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editing ? 'Edit Rate' : 'New Rate'} · {kitLabel}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="rate-sku">SKU *</Label>
                <Input id="rate-sku" {...register('sku')} disabled={Boolean(editing)} />
                {errors.sku && <p className="text-sm text-destructive">{errors.sku.message}</p>}
              </div>
              <div className="space-y-2">
                <Label htmlFor="rate-name">Product name *</Label>
                <Input id="rate-name" {...register('productName')} />
                {errors.productName && <p className="text-sm text-destructive">{errors.productName.message}</p>}
              </div>
              <div className="space-y-2">
                <Label htmlFor="rate-pack">Pack size</Label>
                <Input id="rate-pack" placeholder="e.g. 100g" {...register('packSize')} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="rate-category">Category</Label>
                <Input id="rate-category" placeholder="e.g. Biscuits" {...register('category')} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="rate-mrp">MRP (₹) *</Label>
                <Input id="rate-mrp" type="number" step="any" min="0" {...register('mrp')} />
                {errors.mrp && <p className="text-sm text-destructive">{errors.mrp.message}</p>}
              </div>
              {!isB2c && (
                <div className="space-y-2">
                  <Label htmlFor="rate-net">Net rate (₹) *</Label>
                  <Input id="rate-net" type="number" step="any" min="0" {...register('netRate')} />
                  {errors.netRate && <p className="text-sm text-destructive">{errors.netRate.message}</p>}
                </div>
              )}
              {!isB2c && (
                <div className="space-y-2">
                  <Label htmlFor="rate-gst">GST % *</Label>
                  <Input id="rate-gst" type="number" step="any" min="0" max="100" {...register('gst')} />
                  {errors.gst && <p className="text-sm text-destructive">{errors.gst.message}</p>}
                </div>
              )}
              {isDistributor && (
                <div className="space-y-2">
                  <Label htmlFor="rate-margin">Suggestive margin %</Label>
                  <Input id="rate-margin" type="number" step="any" min="0" max="100" {...register('suggestiveMargin')} />
                </div>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {isB2c
                ? 'B2C items are listed at their printed MRP (inclusive of all taxes) on the price card — no net rate or GST is added.'
                : 'Net rate must be ≤ MRP. The net rate pre-fills the kit and can be edited per lead.'}
            </p>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDialogOpen(false)} disabled={saving}>Cancel</Button>
              <Button type="submit" disabled={saving}>{saving ? 'Saving…' : editing ? 'Save changes' : 'Create rate'}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Deactivate ${deleting?.productName}?`}
        description="It will no longer be loaded into new kits of this type."
        confirmLabel="Deactivate"
        loading={saving}
        onConfirm={onDelete}
      />
    </div>
  );
}

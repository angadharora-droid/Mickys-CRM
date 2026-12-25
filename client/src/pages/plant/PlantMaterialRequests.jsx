import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import api, { apiError } from '@/lib/api';
import { formatDate } from '@/lib/utils';
import { fmtQty, isAhead } from '@/lib/plant';
import PageHeader from '@/components/plant/PlantHeader';
import EmptyState from '@/components/shared/EmptyState';
import ConfirmDialog from '@/components/shared/ConfirmDialog';
import NoteDialog from '@/components/plant/NoteDialog';
import LoadError from '@/components/plant/LoadError';
import { Chip } from '@/components/plant/PlantBits';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Check, Hourglass, PackageCheck, RefreshCw, TriangleAlert, X } from 'lucide-react';

/** "Day shift · Line 1" — where and when the batch will be made. */
const shiftLine = (b) => [b.shift && (/shift/i.test(b.shift) ? b.shift : `${b.shift} shift`), b.line].filter(Boolean).join(' · ');

/**
 * Material for production: every batch production has started asks the RM
 * store for its material, and waits here until the store gives it (the
 * material moves to the production floor and the batch can be filled in) or
 * says why it cannot (the batch is cancelled and production sees the reason).
 * Production and planning see the same list, read-only.
 */
export default function PlantMaterialRequests() {
  const [rows, setRows] = useState(null);
  const [meta, setMeta] = useState({});
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [giving, setGiving] = useState(null);
  const [refusing, setRefusing] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get('/pms/material-requests');
      setRows(res.data.data);
      setMeta(res.data.meta || {});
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

  const give = async () => {
    setBusy(true);
    try {
      const res = await api.post(`/pms/batches/${giving._id}/give`);
      toast.success(res.data.message);
      setGiving(null);
      load();
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setBusy(false);
    }
  };

  const refuse = async (note) => {
    setBusy(true);
    try {
      const res = await api.post(`/pms/batches/${refusing._id}/refuse`, { note });
      toast.success(res.data.message);
      setRefusing(null);
      load();
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setBusy(false);
    }
  };

  const canGive = Boolean(meta.canGive);

  return (
    <div>
      <PageHeader title="Material for Production">
        <Button variant="outline" size="sm" onClick={load} disabled={loading}>
          <RefreshCw className={loading ? 'animate-spin' : ''} /> Refresh
        </Button>
      </PageHeader>

      {loading && !rows ? (
        <div className="space-y-4">
          <Skeleton className="h-48 w-full" />
          <Skeleton className="h-48 w-full" />
        </div>
      ) : !rows && error ? (
        <LoadError what="the material asked for" error={error} onRetry={load} />
      ) : rows.length === 0 ? (
        <Card>
          <EmptyState
            icon={Check}
            title="Nothing is waiting"
            description={canGive
              ? 'When production asks for a batch, the material it needs shows here for you to give.'
              : 'Every batch that was started has its material.'}
          />
        </Card>
      ) : (
        <div className="space-y-5">
          <p className="text-sm text-muted-foreground">
            {canGive
              ? 'Production cannot start these batches until you give the material. Giving it moves the quantities below from the RM store to the Day Store of production.'
              : 'These batches are waiting for the RM store to give their material.'}
          </p>
          {rows.map((b) => {
            const short = b.lines.filter((l) => l.short);
            return (
              <Card key={b._id} className="overflow-hidden">
                <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0 pb-3">
                  <div className="min-w-0">
                    <CardTitle className="flex flex-wrap items-center gap-2">
                      <Link to={`/plant/batches/${b._id}`} className="font-mono hover:underline">{b.number}</Link>
                      <span className="font-normal text-muted-foreground">{b.bomName}</span>
                    </CardTitle>
                    <CardDescription>
                      {fmtQty(b.plannedKg, 'kg')} · for {isAhead(b.date) ? 'tomorrow, ' : ''}{formatDate(b.date)}
                      {shiftLine(b) ? ` · ${shiftLine(b)}` : ''}
                      {b.askedBy?.name ? ` · asked by ${b.askedBy.name}` : ''}
                      {b.indent?.number ? ` · ${b.indent.number}` : ''}
                    </CardDescription>
                  </div>
                  {short.length > 0
                    ? <Chip tone="bad" icon={TriangleAlert}>{short.length} short in the store</Chip>
                    : <Chip tone="warn" icon={Hourglass}>Waiting for the store</Chip>}
                </CardHeader>
                <CardContent className="border-t p-0">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Material</TableHead>
                        <TableHead className="text-right">Asked for</TableHead>
                        <TableHead className="text-right">In the RM store</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {b.lines.map((l) => (
                        <TableRow key={l.item._id}>
                          <TableCell>
                            <p className="font-medium">{l.item.name}</p>
                            {l.item.code && <p className="font-mono text-xs text-muted-foreground">{l.item.code}</p>}
                          </TableCell>
                          <TableCell className="text-right text-base font-semibold tabular-nums">{fmtQty(l.qty, l.item.unit)}</TableCell>
                          <TableCell className={l.short ? 'text-right font-semibold tabular-nums text-destructive' : 'text-right tabular-nums text-muted-foreground'}>
                            {fmtQty(l.inStore, l.item.unit)}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                  {b.pouches?.length > 0 && (
                    <p className="border-t px-4 py-3 text-sm text-muted-foreground sm:px-6">
                      It also uses {b.pouches.map((p) => `${fmtQty(p.qty, p.item.unit)} of ${p.item.name}`).join(', ')} from the SFG store. You do not give these: they leave the SFG store when the batch is posted.
                    </p>
                  )}
                  {canGive && (
                    <div className="flex flex-wrap items-center justify-end gap-2 border-t px-4 py-3 sm:px-6">
                      {short.length > 0 && (
                        <p className="mr-auto text-sm text-destructive">
                          The store does not hold enough {short.map((l) => l.item.name).join(', ')}. Refuse it, and production can ask for less.
                        </p>
                      )}
                      <Button variant="outline" onClick={() => setRefusing(b)}>
                        <X className="h-4 w-4" /> Cannot give
                      </Button>
                      <Button onClick={() => setGiving(b)} disabled={short.length > 0}>
                        <PackageCheck className="h-4 w-4" /> Give material
                      </Button>
                    </div>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(giving)}
        onOpenChange={(v) => !v && !busy && setGiving(null)}
        title={giving ? `Give the material for ${giving.number}?` : ''}
        description={isAhead(giving?.date) ? 'The quantities move from the RM store to the Day Store now, and stay there until the batch is made tomorrow.' : 'The quantities move from the RM store to the Day Store now, and production can start the batch.'}
        confirmLabel="Give material"
        variant="default"
        loading={busy}
        onConfirm={give}
      />
      <NoteDialog
        open={Boolean(refusing)}
        onOpenChange={(v) => !v && setRefusing(null)}
        title={refusing ? `Not give the material for ${refusing.number}?` : ''}
        description="The batch is cancelled and production sees your reason. Nothing leaves the store."
        label="Why"
        placeholder="e.g. Kasuri methi not in stock — expected Thursday"
        required
        confirmLabel="Cannot give"
        variant="destructive"
        loading={busy}
        onConfirm={refuse}
      />
    </div>
  );
}

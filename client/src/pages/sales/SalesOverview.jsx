import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import api, { apiError } from '@/lib/api';
import useAutoRefresh from '@/lib/useAutoRefresh';
import { formatCurrency, formatDateTime } from '@/lib/utils';
import PageHeader from '@/components/shared/PageHeader';
import StatCard from '@/components/shared/StatCard';
import EmptyState from '@/components/shared/EmptyState';
import LoadError from '@/components/shared/LoadError';
import OrderFunnel from '@/components/sales/OrderFunnel';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  ArrowRight, Boxes, PackageCheck, IndianRupee, Tags, RefreshCw, ClipboardList, TriangleAlert,
} from 'lucide-react';

/**
 * Calmer funnel bars for this page: one flat tone and a slimmer track instead
 * of the tall gradient the shared OrderFunnel draws.
 */
const CALM_FUNNEL = '[&_.h-7]:h-3 [&_.bg-gradient-to-r]:bg-none [&_.bg-gradient-to-r]:bg-primary/60';

export default function SalesOverview() {
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [funnel, setFunnel] = useState(null);

  const fetchSummary = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setLoading(true);
    try {
      const { data } = await api.get('/stock/summary');
      setSummary(data.data);
      setError('');
    } catch (err) {
      if (!silent) {
        setError(apiError(err));
        toast.error(apiError(err));
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchSummary();
    // The funnel is its own card; a failure there must not blank the stock view.
    api.get('/sales-orders/funnel').then((r) => setFunnel(r.data.data)).catch(() => {});
  }, [fetchSummary]);
  useAutoRefresh((opts) => {
    fetchSummary(opts);
    api.get('/sales-orders/funnel').then((r) => setFunnel(r.data.data)).catch(() => {});
  });

  const totals = summary?.totals;
  const lastSync = summary?.lastSync;
  const syncText = lastSync
    ? `Stock synced from Tally ${formatDateTime(lastSync.at)} (${lastSync.itemCount} items${lastSync.by ? ` · by ${lastSync.by}` : ''})`
    : 'Live stock position from Tally';

  return (
    <div className="space-y-4">
      <PageHeader title="Sales Overview" description={syncText} />

      {/* The order funnel sits first: it is the one card every desk reads,
          and it stands whether or not Tally has synced yet. */}
      {funnel && (funnel.totals.booked > 0 || funnel.totals.cancelled > 0) && (
        <Card>
          <CardHeader className="flex-row items-start justify-between gap-3 space-y-0 pb-3">
            <div className="min-w-0">
              <CardTitle className="text-base font-semibold">Order pipeline</CardTitle>
              <CardDescription>Booking → payment → Tally invoice → dispatch → delivery → feedback, across every order</CardDescription>
            </div>
            <Button asChild variant="ghost" size="sm" className="shrink-0">
              <Link to="/sales/pipeline">Open pipeline <ArrowRight className="h-4 w-4" /></Link>
            </Button>
          </CardHeader>
          <CardContent>
            <OrderFunnel data={funnel} compact className={CALM_FUNNEL} />
          </CardContent>
        </Card>
      )}

      {loading && !summary ? (
        <div className="grid grid-cols-2 gap-4 xl:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-[108px] rounded-xl" />
          ))}
        </div>
      ) : error && !summary ? (
        <LoadError what="the stock overview" error={error} onRetry={() => fetchSummary()} />
      ) : !lastSync ? (
        <Card>
          <EmptyState
            icon={RefreshCw}
            title="No stock data yet"
            description="Export the Mickys Stock report from Tally as XML and upload it on the Stock page to bring your inventory in."
          >
            <Button asChild>
              <Link to="/sales/stock">Go to Stock page</Link>
            </Button>
          </EmptyState>
        </Card>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-4 xl:grid-cols-3">
            <StatCard
              title="Stock Items"
              value={totals.items.toLocaleString('en-IN')}
              hint={`Synced ${formatDateTime(lastSync.at)}${lastSync.by ? ` · by ${lastSync.by}` : ''}`}
              icon={Boxes}
            />
            <StatCard
              title="In Stock"
              value={totals.inStock.toLocaleString('en-IN')}
              hint="Items Tally holds a quantity of"
              icon={PackageCheck}
              tone="success"
            />
            <StatCard
              title="Stock Value in Tally"
              value={formatCurrency(totals.closingValue)}
              hint="Before open orders are taken off"
              icon={IndianRupee}
              tone="gold"
            />
            <StatCard
              title="Committed on Orders"
              value={formatCurrency(totals.reservedValue)}
              hint={`${totals.reservedItems.toLocaleString('en-IN')} item${totals.reservedItems === 1 ? '' : 's'} promised on sales orders`}
              icon={ClipboardList}
              tone="warning"
            />
            <StatCard
              title="Short (Oversold)"
              value={totals.shortItems.toLocaleString('en-IN')}
              hint={totals.shortItems > 0 ? 'Sold beyond stock — click to see them' : 'Nothing sold beyond stock'}
              icon={TriangleAlert}
              tone={totals.shortItems > 0 ? 'danger' : 'success'}
              to="/sales/stock?availability=short"
            />
            <StatCard title="Stock Groups" value={summary.byGroup.length} hint="Groups in Tally's stock list" icon={Tags} tone="muted" />
          </div>

          <div className="grid gap-4 lg:grid-cols-3">
            <Card className="overflow-hidden lg:col-span-2">
              <CardHeader className="pb-3">
                <CardTitle className="text-base font-semibold">Stock by group</CardTitle>
              </CardHeader>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Group</TableHead>
                      <TableHead className="text-right">Items</TableHead>
                      <TableHead className="text-right hidden sm:table-cell">In stock</TableHead>
                      <TableHead className="text-right">Short</TableHead>
                      <TableHead className="text-right hidden sm:table-cell">Closing value</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {summary.byGroup.map((g) => (
                      <TableRow key={g.group}>
                        <TableCell>
                          <Badge variant="secondary">{g.group}</Badge>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{g.items}</TableCell>
                        <TableCell className="text-right tabular-nums hidden sm:table-cell">{g.inStock}</TableCell>
                        <TableCell className={`text-right tabular-nums ${g.shortItems > 0 ? 'font-medium text-red-600' : 'text-muted-foreground'}`}>
                          {g.shortItems}
                        </TableCell>
                        <TableCell className="text-right tabular-nums hidden sm:table-cell">{formatCurrency(g.closingValue)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base font-semibold">Sales orders</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-sm text-muted-foreground">
                <p>
                  Every order that has not reached Tally yet holds its items back, so the stock page shows what is
                  genuinely left to sell rather than what Tally still counts.
                </p>
                {summary.orphanReservations?.items > 0 && (
                  <p>
                    {summary.orphanReservations.items} ordered item
                    {summary.orphanReservations.items === 1 ? '' : 's'} no longer exist in Tally&rsquo;s stock list,
                    so nothing is being held back for them.
                  </p>
                )}
                <Button asChild variant="ghost" size="sm" className="-ml-3">
                  <Link to="/sales/orders">Open Sales Orders <ArrowRight className="h-4 w-4" /></Link>
                </Button>
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}

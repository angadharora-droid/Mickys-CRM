import { useCallback, useEffect, useState } from 'react';
import api, { apiError } from '@/lib/api';
import PageHeader from '@/components/shared/PageHeader';
import StatCard from '@/components/shared/StatCard';
import LoadError from '@/components/shared/LoadError';
import LeadScoreSummary from '@/components/leads/LeadScoreSummary';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Skeleton } from '@/components/ui/skeleton';
import { Contact, Sparkles, Package, Send, Users, UserCheck, Trophy, Medal } from 'lucide-react';

export default function AdminDashboard() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get('/dashboard/admin');
      setData(res.data.data);
      setError('');
    } catch (err) {
      setError(apiError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  if (!loading && !data) {
    return (
      <div>
        <PageHeader title="Admin Dashboard" />
        <LoadError what="the dashboard" error={error} onRetry={load} />
      </div>
    );
  }

  const cards = data?.cards || {};
  const league = data?.charts?.execPerformance || [];
  const busy = loading && !data;

  return (
    <div className="space-y-6">
      <PageHeader title="Admin Dashboard" />

      {/* Four tiles a row at most, so every label reads in full. The tiles
          whose count is one filter of the leads list open that list. */}
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <StatCard title="Total Leads" value={cards.totalLeads} icon={Contact} tone="primary" loading={busy} to="/leads" />
        <StatCard title="New Leads" value={cards.newLeads} icon={Sparkles} tone="gold" loading={busy} to="/leads?status=new" />
        <StatCard title="Kits Generated" value={cards.generatedKits} icon={Package} tone="primary" loading={busy} />
        <StatCard title="Delivered" value={cards.deliveredKits} icon={Send} tone="success" loading={busy} to="/leads?status=delivered" />
        <StatCard title="Clients Made" value={cards.clients} icon={UserCheck} tone="success" loading={busy} to="/leads?stage=client" />
        <StatCard title="Score Points" value={cards.points?.toLocaleString('en-IN')} icon={Trophy} tone="gold" loading={busy} />
        <StatCard title="Active Execs" value={cards.activeExecs} icon={Users} tone="info" loading={busy} />
      </div>

      {busy ? (
        <div className="grid gap-4 lg:grid-cols-5">
          <Skeleton className="h-72 lg:col-span-2" />
          <Skeleton className="h-72 lg:col-span-3" />
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-5">
          <LeadScoreSummary scores={data?.scores} showExecutive className="lg:col-span-2" />

          {/* Per-executive league: where their leads sit on the funnel and the
              points they have earned on the score card. */}
          <Card className="lg:col-span-3">
            <CardHeader className="pb-3">
              <CardTitle className="text-base font-semibold flex items-center gap-2">
                <Medal className="h-4 w-4 text-muted-foreground" /> Score League
                <span className="text-xs font-normal text-muted-foreground">· by owner, ranked on points</span>
              </CardTitle>
            </CardHeader>
            <CardContent>
              {league.length === 0 ? (
                <p className="text-sm text-muted-foreground">No leads assigned yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="w-8">#</TableHead>
                        <TableHead>Owner</TableHead>
                        <TableHead className="text-right">Leads</TableHead>
                        <TableHead className="text-right">Kits</TableHead>
                        <TableHead className="text-right">Live</TableHead>
                        <TableHead className="text-right whitespace-nowrap">Clients made</TableHead>
                        <TableHead className="text-right whitespace-nowrap">Turned down</TableHead>
                        <TableHead className="text-right">Points</TableHead>
                        <TableHead className="text-right whitespace-nowrap">Avg / lead</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {league.map((e, i) => (
                        <TableRow key={e.name}>
                          <TableCell className="text-xs font-semibold text-muted-foreground tabular-nums">{i + 1}</TableCell>
                          <TableCell className="font-medium">{e.name}</TableCell>
                          <TableCell className="text-right tabular-nums">{e.leads}</TableCell>
                          <TableCell className="text-right tabular-nums">{e.kits}</TableCell>
                          <TableCell className="text-right tabular-nums">{e.live}</TableCell>
                          <TableCell className="text-right tabular-nums text-emerald-700 dark:text-emerald-400">{e.clients}</TableCell>
                          <TableCell className="text-right tabular-nums text-muted-foreground">{e.turnedDown}</TableCell>
                          <TableCell className="text-right font-semibold tabular-nums">{e.points.toLocaleString('en-IN')}</TableCell>
                          <TableCell className="text-right tabular-nums text-muted-foreground">{e.avgPoints}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}

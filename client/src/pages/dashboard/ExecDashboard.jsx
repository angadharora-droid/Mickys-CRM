import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api, { apiError } from '@/lib/api';
import PageHeader from '@/components/shared/PageHeader';
import StatCard from '@/components/shared/StatCard';
import LoadError from '@/components/shared/LoadError';
import LeadScoreSummary from '@/components/leads/LeadScoreSummary';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { CalendarDays, CalendarRange, Clock, Package, Send, Plus, UserCheck, Trophy } from 'lucide-react';

export default function ExecDashboard() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get('/dashboard/exec');
      setData(res.data.data);
      setError('');
    } catch (err) {
      setError(apiError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const cards = data?.cards || {};
  const busy = loading && !data;

  return (
    <div className="space-y-6">
      <PageHeader title="My Dashboard">
        <Button asChild>
          <Link to="/leads/new"><Plus className="h-4 w-4" /> New Lead</Link>
        </Button>
      </PageHeader>

      {!loading && !data ? (
        <LoadError what="your dashboard" error={error} onRetry={load} />
      ) : (
        <>
          {/* Four tiles a row at most, so every label reads in full. */}
          <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
            <StatCard title="New Today" value={cards.todayCount} icon={CalendarDays} tone="primary" loading={busy} />
            <StatCard title="This Month" value={cards.monthCount} icon={CalendarRange} tone="gold" loading={busy} />
            <StatCard title="In Progress" value={cards.openCount} icon={Clock} tone="warning" loading={busy} />
            <StatCard title="Kits Generated" value={cards.generatedCount} icon={Package} tone="primary" loading={busy} />
            <StatCard title="Delivered" value={cards.deliveredCount} icon={Send} tone="success" loading={busy} />
            <StatCard title="Clients Made" value={cards.clients} icon={UserCheck} tone="success" loading={busy} />
            <StatCard title="My Points" value={cards.points?.toLocaleString('en-IN')} icon={Trophy} tone="gold" loading={busy} />
          </div>

          {busy ? <Skeleton className="h-72" /> : <LeadScoreSummary scores={data?.scores} title="My Score Card" />}
        </>
      )}
    </div>
  );
}

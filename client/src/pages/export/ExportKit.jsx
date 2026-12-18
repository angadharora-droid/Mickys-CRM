import { useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { ROLES } from '@/lib/constants';
import PageHeader from '@/components/shared/PageHeader';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import Destinations from './Destinations';
import ExchangeRates from './ExchangeRates';

/**
 * Export Settings — the master data behind export-kit leads: destination
 * countries (CIR insurance / part-load freight), full-load container costs and
 * the daily exchange rates. Export kits themselves are built on a lead
 * (Leads → kit type "Export Kit").
 */
export default function ExportKit() {
  const { user } = useAuth();
  const isAdmin = user?.role === ROLES.ADMIN;
  const [tab, setTab] = useState('destinations');

  // The switch between the two lists heads each tab's first row, beside that
  // tab's own actions.
  const tabs = (
    <Tabs value={tab} onValueChange={setTab}>
      <TabsList aria-label="Export settings">
        <TabsTrigger value="destinations">Destinations</TabsTrigger>
        <TabsTrigger value="fx">Exchange Rates</TabsTrigger>
      </TabsList>
    </Tabs>
  );

  return (
    <div>
      <PageHeader title="Export Settings" />
      {tab === 'destinations' && <Destinations isAdmin={isAdmin} tabs={tabs} />}
      {tab === 'fx' && <ExchangeRates isAdmin={isAdmin} tabs={tabs} />}
    </div>
  );
}

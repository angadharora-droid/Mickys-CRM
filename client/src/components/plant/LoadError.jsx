import { BackLink } from './PlantBits';
import { CloudOff, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import EmptyState from '@/components/shared/EmptyState';

/**
 * The "could not load" state of a Plant page: what failed, why (the server's
 * own words) and one button to try again. Shown in place of the empty state,
 * so a failed load never reads as "nothing here".
 */
export default function LoadError({ what = 'this page', error, onRetry, icon = CloudOff, bare = false }) {
  const body = (
    <EmptyState icon={icon} title={`Could not load ${what}`} description={error || 'The server did not answer. Check the connection and try again.'}>
      {onRetry && (
        <Button variant="outline" onClick={onRetry}>
          <RefreshCw className="h-4 w-4" /> Try again
        </Button>
      )}
    </EmptyState>
  );
  return bare ? <div role="alert">{body}</div> : <Card role="alert">{body}</Card>;
}

/** A failed record should keep its URL so the user can retry or return to the list. */
export function RecordError({ to, label, error, onRetry }) {
  return (
    <div className="mx-auto max-w-3xl">
      <BackLink to={to}>{label}</BackLink>
      <LoadError what="this record" error={error} onRetry={onRetry} />
    </div>
  );
}

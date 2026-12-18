import { useLocation } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { usePlantView } from '@/lib/plantView';
import { plantBack } from '@/components/layout/plantNav';
import { BackLink } from '@/components/plant/PlantBits';

import SharedHeader from '@/components/shared/PageHeader';

// Working pages use the CRM header. Records keep their number and status in view.
export default function PageHeader({ title, description, children, showTitle = false, back: backTo }) {
  const location = useLocation();
  const { user } = useAuth();
  const view = usePlantView(user);
  const back = !showTitle && (backTo || plantBack(location.pathname, user, view, location.state));

  return (
    <>
      {back && <div className="print:hidden"><BackLink to={back.to}>{back.label}</BackLink></div>}
      <SharedHeader title={title} description={description} showTitle={showTitle}>
        {children}
      </SharedHeader>
    </>
  );
}

import { lazy } from 'react';
import { Routes, Route, Navigate, Outlet } from 'react-router-dom';
import { ROLES, MODULES, PIPELINE_MODULES, PLANT_MODULES, hasModule, canUseSalesPages } from '@/lib/constants';
import { useAuth } from '@/context/AuthContext';
import AppLayout from '@/components/layout/AppLayout';
import SalesLayout from '@/components/layout/SalesLayout';
import PlantLayout from '@/components/layout/PlantLayout';
import { isPlantPhone } from '@/lib/plantDevice';
import ProtectedRoute, { homeFor } from '@/components/layout/ProtectedRoute';
import EmptyState from '@/components/shared/EmptyState';
import { Card } from '@/components/ui/card';
import { ShieldOff } from 'lucide-react';

import Login from '@/pages/Login';
import Dashboard from '@/pages/dashboard/Dashboard';
import LeadList from '@/pages/leads/LeadList';
import LeadCreate from '@/pages/leads/LeadCreate';
import LeadDetail from '@/pages/leads/LeadDetail';
import LeadTracker from '@/pages/leads/LeadTracker';
import LeadPipeline from '@/pages/leads/LeadPipeline';
import MyRecords from '@/pages/leads/MyRecords';
import FollowUps from '@/pages/FollowUps';
import Reports from '@/pages/Reports';
import RateMaster from '@/pages/rate-master/RateMaster';
import ExportKit from '@/pages/export/ExportKit';
import CifRates from '@/pages/export/CifRates';
import UsersPage from '@/pages/users/Users';
import ActivityLogs from '@/pages/ActivityLogs';
import ChangePassword from '@/pages/ChangePassword';
import EmailSettings from '@/pages/EmailSettings';
import Settings from '@/pages/Settings';
import SalesOverview from '@/pages/sales/SalesOverview';
import StockList from '@/pages/sales/StockList';
import SalesOrders from '@/pages/sales/SalesOrders';
import SalesCustomers, { SalesCustomerForm } from '@/pages/sales/SalesCustomers';
import SalesReports from '@/pages/sales/SalesReports';
import SalesSettings from '@/pages/sales/SalesSettings';
import Pipeline from '@/pages/sales/Pipeline';
import Invoicing from '@/pages/sales/Invoicing';
import SalesRegister from '@/pages/sales/SalesRegister';
import Dispatch from '@/pages/sales/Dispatch';
import DayEndReport from '@/pages/sales/DayEndReport';
import NotFound from '@/pages/NotFound';

// Keep PMS screens out of the initial CRM bundle, including on blocked phones.
const plantPage = (load, name = 'default') => lazy(async () => ({ default: (await load())[name] }));
const PlantOverview = plantPage(() => import('@/pages/plant/PlantOverview'));
const PlantStock = plantPage(() => import('@/pages/plant/PlantStock'));
const PlantItems = plantPage(() => import('@/pages/plant/PlantItems'));
const PlantVendors = plantPage(() => import('@/pages/plant/PlantVendors'));
const PlantRecipes = plantPage(() => import('@/pages/plant/PlantRecipes'));
const RecipeForm = plantPage(() => import('@/pages/plant/PlantRecipes'), 'RecipeForm');
const PlantOpening = plantPage(() => import('@/pages/plant/PlantOpening'));
const OpeningForm = plantPage(() => import('@/pages/plant/PlantOpening'), 'OpeningForm');
const PlantSettings = plantPage(() => import('@/pages/plant/PlantSettings'));
const PlantIndents = plantPage(() => import('@/pages/plant/PlantIndents'));
const IndentForm = plantPage(() => import('@/pages/plant/PlantIndents'), 'IndentForm');
const IndentFromPlan = plantPage(() => import('@/pages/plant/PlantIndentBoard'), 'IndentFromPlan');
const PlantCop = plantPage(() => import('@/pages/plant/PlantCop'));
const PlantCogs = plantPage(() => import('@/pages/plant/PlantCogs'));
const PlantQcParameters = plantPage(() => import('@/pages/plant/PlantQcParameters'));
const PlantDayReports = plantPage(() => import('@/pages/plant/PlantDayReport'));
const DayReportForm = plantPage(() => import('@/pages/plant/PlantDayReport'), 'DayReportForm');
const PlantPurchaseOrders = plantPage(() => import('@/pages/plant/PlantPurchaseOrders'));
const PoForm = plantPage(() => import('@/pages/plant/PlantPurchaseOrders'), 'PoForm');
const PlantReceiving = plantPage(() => import('@/pages/plant/PlantReceiving'));
const GrnNew = plantPage(() => import('@/pages/plant/PlantReceiving'), 'GrnNew');
const PlantQc = plantPage(() => import('@/pages/plant/PlantReceiving'), 'PlantQc');
const PlantPapers = plantPage(() => import('@/pages/plant/PlantReceiving'), 'PlantPapers');
const PlantGrn = plantPage(() => import('@/pages/plant/PlantGrn'));
const PlantFloor = plantPage(() => import('@/pages/plant/PlantFloor'));
const MaterialIndentForm = plantPage(() => import('@/pages/plant/PlantFloor'), 'MaterialIndentForm');
const ReturnNew = plantPage(() => import('@/pages/plant/PlantFloor'), 'ReturnNew');
const SlipView = plantPage(() => import('@/pages/plant/PlantFloor'), 'SlipView');
const PlantBatches = plantPage(() => import('@/pages/plant/PlantBatches'));
const BatchForm = plantPage(() => import('@/pages/plant/PlantBatches'), 'BatchForm');
const PlantMaterialRequests = plantPage(() => import('@/pages/plant/PlantMaterialRequests'));
const PlantDayClose = plantPage(() => import('@/pages/plant/PlantDayClose'));
const PlantPacking = plantPage(() => import('@/pages/plant/PlantPacking'));
const PackingNew = plantPage(() => import('@/pages/plant/PlantPacking'), 'PackingNew');
const PackingView = plantPage(() => import('@/pages/plant/PlantPacking'), 'PackingView');
const PlantWastage = plantPage(() => import('@/pages/plant/PlantOuts'));
const PlantDispatch = plantPage(() => import('@/pages/plant/PlantOuts'), 'PlantDispatch');
const OutNew = plantPage(() => import('@/pages/plant/PlantOuts'), 'OutNew');
const OutView = plantPage(() => import('@/pages/plant/PlantOuts'), 'OutView');
const PlantCounts = plantPage(() => import('@/pages/plant/PlantCounts'));
const CountSheet = plantPage(() => import('@/pages/plant/PlantCounts'), 'CountSheet');
const PlantPlans = plantPage(() => import('@/pages/plant/PlantPlan'));
const PlanView = plantPage(() => import('@/pages/plant/PlantPlan'), 'PlanView');
const PlantCosting = plantPage(() => import('@/pages/plant/PlantCosting'));
const PlantStore = plantPage(() => import('@/pages/plant/PlantStore'));
const PlantProduction = plantPage(() => import('@/pages/plant/PlantProduction'));

/** Plant desks as the module names a route guard takes: desks('stores', 'management'). */
const desks = (...names) => names.map((n) => `pms_${n}`);

/** An account with no usable module assignment lands here instead of looping. */
function NoAccess() {
  return (
    <Card>
      <EmptyState
        icon={ShieldOff}
        title="No module assigned to your account"
        description="Ask an admin to assign you a module (Leads CRM, Sales Orders, Invoicing, Dispatch, the CIF Rate Desk or a Plant desk) under Users."
      />
    </Card>
  );
}

/** "/" is the Leads dashboard — users without the Leads module land on their
 *  own module's home instead. */
function LeadsHome() {
  const { user } = useAuth();
  if (user && !hasModule(user, MODULES.LEADS)) {
    const home = homeFor(user);
    return home === '/' ? <NoAccess /> : <Navigate to={home} replace />;
  }
  return <Dashboard />;
}

/** "/sales" is the stock overview for sales; the accounts and dispatch desks
 *  are sent to their own queue. */
function SalesHome() {
  const { user } = useAuth();
  if (canUseSalesPages(user)) return <SalesOverview />;
  const home = homeFor(user);
  return <Navigate to={home === '/sales' ? '/' : home} replace />;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />

      <Route
        element={
          <ProtectedRoute>
            <AppLayout />
          </ProtectedRoute>
        }
      >
        <Route path="/" element={<LeadsHome />} />

        <Route path="/leads" element={<LeadList />} />
        <Route
          path="/leads/new"
          element={
            <ProtectedRoute roles={[ROLES.SALES_EXEC, ROLES.ADMIN, ROLES.PR_MANAGER]}>
              <LeadCreate />
            </ProtectedRoute>
          }
        />
        <Route path="/leads/:id" element={<LeadDetail />} />
        <Route path="/pipeline" element={<LeadPipeline />} />
        <Route path="/follow-ups" element={<FollowUps />} />
        <Route path="/reports" element={<Reports />} />
        <Route
          path="/my-records"
          element={
            <ProtectedRoute roles={[ROLES.SALES_EXEC, ROLES.PR_MANAGER]}>
              <MyRecords />
            </ProtectedRoute>
          }
        />
        <Route
          path="/lead-tracker"
          element={
            <ProtectedRoute roles={[ROLES.ADMIN]}>
              <LeadTracker />
            </ProtectedRoute>
          }
        />

        <Route
          path="/export"
          element={
            <ProtectedRoute roles={[ROLES.ADMIN]}>
              <ExportKit />
            </ProtectedRoute>
          }
        />
        {/* The CIF rate desk: the rate user's queue (admins can read it). */}
        <Route
          path="/cif-rates"
          element={
            <ProtectedRoute module={MODULES.CIF_RATES}>
              <CifRates />
            </ProtectedRoute>
          }
        />
        <Route
          path="/rate-master"
          element={
            <ProtectedRoute roles={[ROLES.ADMIN]}>
              <RateMaster />
            </ProtectedRoute>
          }
        />
        <Route
          path="/users"
          element={
            <ProtectedRoute roles={[ROLES.ADMIN]}>
              <UsersPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/activity-logs"
          element={
            <ProtectedRoute roles={[ROLES.ADMIN]}>
              <ActivityLogs />
            </ProtectedRoute>
          }
        />
        <Route path="/change-password" element={<ChangePassword />} />
        <Route path="/email-settings" element={<EmailSettings />} />
        <Route
          path="/settings"
          element={
            <ProtectedRoute roles={[ROLES.ADMIN]}>
              <Settings />
            </ProtectedRoute>
          }
        />
      </Route>

      {/* Sales Order module — its own shell with a separate sidebar/nav,
          shared by three desks: sales (sales_orders), accounts (invoicing)
          and dispatch. The shell opens to any of them; each page then
          requires its own module. */}
      <Route
        element={
          <ProtectedRoute modules={PIPELINE_MODULES}>
            <SalesLayout />
          </ProtectedRoute>
        }
      >
        <Route path="/sales" element={<SalesHome />} />

        {/* Order booking pages: the sales module plus a role that may book. */}
        <Route
          element={
            <ProtectedRoute roles={[ROLES.ADMIN, ROLES.SALES_EXEC]} module={MODULES.SALES_ORDERS}>
              <Outlet />
            </ProtectedRoute>
          }
        >
          <Route path="/sales/stock" element={<StockList />} />
          <Route path="/sales/orders" element={<SalesOrders />} />
          <Route path="/sales/customers" element={<SalesCustomers />} />
          <Route path="/sales/customers/new" element={<SalesCustomerForm />} />
          <Route path="/sales/customers/:id" element={<SalesCustomerForm />} />
          {/* Sales execs run these too — the server scopes every report to the
              orders they booked, so no admin-only wrapper here. */}
          <Route path="/sales/reports" element={<SalesReports />} />
        </Route>

        {/* The funnel is every desk's view of the same orders. */}
        <Route path="/sales/pipeline" element={<Pipeline />} />
        <Route
          path="/sales/invoicing"
          element={
            <ProtectedRoute module={MODULES.INVOICING}>
              <Invoicing />
            </ProtectedRoute>
          }
        />
        {/* The Tally sales register: read by sales and accounts alike. */}
        <Route
          path="/sales/register"
          element={
            <ProtectedRoute modules={[MODULES.SALES_ORDERS, MODULES.INVOICING]}>
              <SalesRegister />
            </ProtectedRoute>
          }
        />
        <Route
          path="/sales/dispatch"
          element={
            <ProtectedRoute module={MODULES.DISPATCH}>
              <Dispatch />
            </ProtectedRoute>
          }
        />
        {/* Management's end-of-day sheet: sales, team KPI, dues, production
            and closing stock — admins only. */}
        <Route
          path="/sales/day-end"
          element={
            <ProtectedRoute roles={[ROLES.ADMIN]}>
              <DayEndReport />
            </ProtectedRoute>
          }
        />
        <Route
          path="/sales/settings"
          element={
            <ProtectedRoute roles={[ROLES.ADMIN]}>
              <SalesSettings />
            </ProtectedRoute>
          }
        />
      </Route>

      {/* Plant (PMS) — purchase, stores, production and stock, in its own
          shell. It opens to any plant desk (User.modules pms_*); a screen that
          belongs to particular desks names them. The server checks the same
          desks on every write. */}
      <Route
        element={
          isPlantPhone() ? <div data-pms-blocked="" /> : <ProtectedRoute modules={PLANT_MODULES}>
            <PlantLayout />
          </ProtectedRoute>
        }
      >
        <Route path="/plant" element={<PlantOverview />} />
        {/* Closing the plant for the day: every desk sees what holds it up; management closes it. */}
        <Route path="/plant/day-close" element={<PlantDayClose />} />
        <Route path="/plant/stock" element={<PlantStock />} />
        {/* One page per store (rm | sfg | fg): its stock status and its own work. */}
        <Route path="/plant/store/:key" element={<PlantStore />} />
        {/* The floor starts its batches from the day's plan, not from a free button. */}
        <Route
          path="/plant/production"
          element={
            <ProtectedRoute modules={desks('production', 'planning', 'management')}>
              <PlantProduction />
            </ProtectedRoute>
          }
        />
        {/* Physical count against the book; the differences are management's to settle. */}
        <Route path="/plant/counts" element={<PlantCounts />} />
        <Route path="/plant/counts/:id" element={<CountSheet />} />
        {/* The monthly plan: planning prepares it, management approves it, every desk can read it. */}
        <Route path="/plant/plan" element={<PlantPlans />} />
        <Route path="/plant/plan/:id" element={<PlanView />} />
        {/* Cost beside selling price: management and accounts only. */}
        <Route
          path="/plant/day-report"
          element={
            <ProtectedRoute modules={desks('production', 'planning', 'management', 'accounts')}>
              <PlantDayReports />
            </ProtectedRoute>
          }
        />
        <Route
          path="/plant/day-report/:date"
          element={
            <ProtectedRoute modules={desks('production', 'planning', 'management', 'accounts')}>
              <DayReportForm />
            </ProtectedRoute>
          }
        />
        <Route
          path="/plant/admin/qc"
          element={
            <ProtectedRoute modules={desks('qc', 'management', 'planning', 'production')}>
              <PlantQcParameters />
            </ProtectedRoute>
          }
        />
        <Route
          path="/plant/cop"
          element={
            <ProtectedRoute modules={desks('management', 'accounts')}>
              <PlantCop />
            </ProtectedRoute>
          }
        />
        <Route
          path="/plant/cogs"
          element={
            <ProtectedRoute modules={desks('management', 'accounts')}>
              <PlantCogs />
            </ProtectedRoute>
          }
        />
        <Route
          path="/plant/costing"
          element={
            <ProtectedRoute modules={desks('management', 'accounts')}>
              <PlantCosting />
            </ProtectedRoute>
          }
        />
        {/* Buying: indent -> purchase order -> GRN -> QC -> accounts. Every
            plant desk can read the papers (rates stay hidden from the desks
            that do not work with money); starting one belongs to its desk. */}
        <Route path="/plant/indents" element={<PlantIndents />} />
        <Route
          path="/plant/indents/new"
          element={
            <ProtectedRoute modules={desks('stores', 'production', 'planning', 'purchase', 'management')}>
              <IndentForm />
            </ProtectedRoute>
          }
        />
        <Route
          path="/plant/indents/plan"
          element={
            <ProtectedRoute modules={desks('stores', 'production', 'planning', 'purchase', 'management')}>
              <IndentFromPlan />
            </ProtectedRoute>
          }
        />
        <Route path="/plant/indents/:id" element={<IndentForm />} />
        <Route path="/plant/purchase-orders" element={<PlantPurchaseOrders />} />
        <Route
          path="/plant/purchase-orders/new"
          element={
            <ProtectedRoute modules={desks('purchase', 'management')}>
              <PoForm />
            </ProtectedRoute>
          }
        />
        <Route path="/plant/purchase-orders/:id" element={<PoForm />} />
        <Route path="/plant/receiving" element={<PlantReceiving />} />
        <Route
          path="/plant/receiving/new"
          element={
            <ProtectedRoute modules={desks('stores', 'management')}>
              <GrnNew />
            </ProtectedRoute>
          }
        />
        <Route path="/plant/grn/:id" element={<PlantGrn />} />
        <Route
          path="/plant/qc"
          element={
            <ProtectedRoute modules={desks('qc', 'management')}>
              <PlantQc />
            </ProtectedRoute>
          }
        />
        <Route
          path="/plant/papers"
          element={
            <ProtectedRoute modules={desks('accounts', 'purchase', 'management')}>
              <PlantPapers />
            </ProtectedRoute>
          }
        />
        {/* Making: production raises a material indent and the material moves
            from the RM store to the floor at once; the floor cooks a batch into
            pouches (SFG) and packs them into boxes (FG). */}
        <Route path="/plant/slips/:id" element={<SlipView />} />
        <Route path="/plant/floor" element={<PlantFloor />} />
        <Route path="/plant/material-indents/:id" element={<MaterialIndentForm />} />
        <Route
          path="/plant/returns/new"
          element={
            <ProtectedRoute modules={desks('stores', 'production', 'management')}>
              <ReturnNew />
            </ProtectedRoute>
          }
        />
        {/* A batch's material: the RM store gives it, or says why it cannot. */}
        <Route
          path="/plant/material-requests"
          element={
            <ProtectedRoute modules={desks('stores', 'production', 'planning', 'management')}>
              <PlantMaterialRequests />
            </ProtectedRoute>
          }
        />
        <Route path="/plant/batches" element={<PlantBatches />} />
        <Route path="/plant/batches/:id" element={<BatchForm />} />
        <Route path="/plant/packing" element={<PlantPacking />} />
        <Route
          path="/plant/packing/new"
          element={
            <ProtectedRoute modules={desks('production', 'management')}>
              <PackingNew />
            </ProtectedRoute>
          }
        />
        <Route path="/plant/packing/:id" element={<PackingView />} />
        {/* Going out of stock: wastage, free samples and FG dispatch. */}
        <Route path="/plant/wastage" element={<PlantWastage />} />
        <Route
          path="/plant/wastage/new"
          element={
            <ProtectedRoute modules={desks('stores', 'production', 'qc', 'management')}>
              <OutNew />
            </ProtectedRoute>
          }
        />
        <Route path="/plant/dispatch" element={<PlantDispatch />} />
        <Route
          path="/plant/dispatch/new"
          element={
            <ProtectedRoute modules={desks('stores', 'management')}>
              <OutNew kind="dispatch" />
            </ProtectedRoute>
          }
        />
        <Route path="/plant/outs/:id" element={<OutView />} />
        <Route path="/plant/items" element={<PlantItems />} />
        {/* Rates are money: the desks that work with it. Purchase keeps them up to date. */}
        <Route
          path="/plant/vendors"
          element={
            <ProtectedRoute modules={desks('purchase', 'accounts', 'planning', 'management')}>
              <PlantVendors />
            </ProtectedRoute>
          }
        />
        {/* Admin registers vendors and items; Purchase uses the same lists. */}
        <Route
          element={
            <ProtectedRoute modules={desks('management')}>
              <Outlet />
            </ProtectedRoute>
          }
        >
          <Route path="/plant/admin/vendors" element={<PlantVendors />} />
          <Route path="/plant/admin/items" element={<PlantItems />} />
        </Route>
        <Route path="/plant/recipes" element={<PlantRecipes />} />
        <Route
          path="/plant/recipes/new"
          element={
            <ProtectedRoute modules={desks('production', 'planning', 'management')}>
              <RecipeForm />
            </ProtectedRoute>
          }
        />
        <Route path="/plant/recipes/:id" element={<RecipeForm />} />
        <Route
          element={
            <ProtectedRoute modules={desks('stores', 'management')}>
              <Outlet />
            </ProtectedRoute>
          }
        >
          <Route path="/plant/opening" element={<PlantOpening />} />
          <Route path="/plant/opening/new" element={<OpeningForm />} />
          <Route path="/plant/opening/:id" element={<OpeningForm />} />
        </Route>
        <Route
          path="/plant/settings"
          element={
            <ProtectedRoute modules={desks('management')}>
              <PlantSettings />
            </ProtectedRoute>
          }
        />
      </Route>

      <Route path="/404" element={<NotFound />} />
      <Route path="*" element={<Navigate to="/404" replace />} />
    </Routes>
  );
}

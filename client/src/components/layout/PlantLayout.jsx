import { Suspense, useState, useEffect, useLayoutEffect, useRef } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { registerServiceWorker, syncPushSubscription } from '@/lib/push';
import './plant.css';
import PlantSidebar from './PlantSidebar';
import Header from './Header';
import { Menu, PanelLeft } from 'lucide-react';
import PlantMobileNav from './PlantMobileNav';
import PlantSearch from './PlantSearch';
import { plantPageName } from './plantNav';

export default function PlantLayout() {
  const [collapsed, setCollapsed] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const { pathname } = useLocation();
  const main = useRef(null);
  const title = pathname === '/plant' ? 'Plant overview' : plantPageName(pathname);

  useLayoutEffect(() => {
    document.body.classList.add('pms-active');
    const previous = document.title;
    document.title = title + ' · Micky’s PMS';
    main.current.scrollTop = 0;
    setSidebarOpen(false);
    return () => { document.title = previous; document.body.classList.remove('pms-active'); };
  }, [pathname, title]);

  useEffect(() => {
    registerServiceWorker().then(() => syncPushSubscription());
  }, []);

  useEffect(() => {
    if (!sidebarOpen) return;
    const previous = document.activeElement;
    const desktop = window.matchMedia('(min-width: 1024px)');
    const close = () => setSidebarOpen(false);
    const escape = (event) => {
      if (event.key === 'Escape' && !event.defaultPrevented) close();
    };
    document.querySelector('.plant-shell aside button[aria-label="Close menu"]')?.focus();
    desktop.addEventListener('change', close);
    window.addEventListener('keydown', escape);
    return () => {
      desktop.removeEventListener('change', close);
      window.removeEventListener('keydown', escape);
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, [sidebarOpen]);

  // Same document-scroll lock as AppLayout: the shell owns the viewport and
  // <main> scrolls internally.
  useEffect(() => {
    const html = document.documentElement;
    const { overflow: prevHtml } = html.style;
    const { overflow: prevBody } = document.body.style;
    html.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';
    return () => {
      html.style.overflow = prevHtml;
      document.body.style.overflow = prevBody;
    };
  }, []);

  return (
    <div className="plant-shell bg-background flex h-[100dvh] overflow-hidden print:block print:h-auto print:overflow-visible">
      <PlantSidebar collapsed={collapsed} open={sidebarOpen} onClose={() => setSidebarOpen(false)} />
      <div inert={sidebarOpen ? '' : undefined} className="flex min-w-0 flex-1 flex-col overflow-hidden print:block print:overflow-visible">
        <Header plant>
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <button className="pms-menu lg:hidden" aria-label="Open menu" onClick={() => setSidebarOpen(true)}><Menu /></button>
            <button className="pms-menu hidden lg:grid" aria-label={collapsed ? 'Show sidebar' : 'Hide sidebar'} onClick={() => setCollapsed((old) => !old)}><PanelLeft /></button>
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold">{title}</p>
              <p className="truncate text-xs text-muted-foreground">
                {new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' })}
              </p>
            </div>
            <PlantSearch disabled={sidebarOpen} />
          </div>
        </Header>
        <main ref={main} aria-label={title} className="min-w-0 flex-1 overflow-y-auto print:overflow-visible">
          <div className="mx-auto w-full max-w-[1600px] px-4 pb-8 pt-4 lg:px-6 mb-safe-nav lg:mb-0 print:max-w-none print:p-0 print:mb-0">
            <Suspense fallback={<p role="status" className="py-8 text-center text-sm text-muted-foreground">Loading {title}…</p>}>
              <Outlet />
            </Suspense>
          </div>
        </main>
      </div>
      <PlantMobileNav open={sidebarOpen} onMenuClick={() => setSidebarOpen(true)} />
    </div>
  );
}

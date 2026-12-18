import { useEffect, useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowUpRight, Search, ClipboardCheck, Truck, Trash2, Factory, BookOpen, Boxes, Scale } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { usePlantView } from '@/lib/plantView';
import { plantItemVisible, plantSections } from './plantNav';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';

const workPages = [
  { to: '/plant/receiving', label: 'Receiving (GRN)', icon: Truck, desks: ['stores', 'purchase', 'management'] },
  { to: '/plant/counts', label: 'Stock count', icon: ClipboardCheck, desks: ['stores', 'management'] },
  { to: '/plant/wastage', label: 'Wastage & samples', icon: Trash2, desks: ['stores', 'production', 'qc', 'management'] },
  { to: '/plant/floor', label: 'Material on the floor', icon: Factory, desks: ['production', 'planning', 'management'] },
  { to: '/plant/batches', label: 'All batches', icon: Boxes, desks: ['production', 'planning', 'management'] },
  { to: '/plant/opening', label: 'Opening stock', icon: BookOpen, desks: ['stores', 'management'] },
  { to: '/plant/costing', label: 'Costing reports', icon: Scale, desks: ['management', 'accounts'] },
];

export default function PlantSearch({ disabled }) {
  const { user } = useAuth();
  const view = usePlantView(user);
  const navigate = useNavigate();
  const list = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const trigger = useRef(null);
  const words = query.trim().toLowerCase().split(/\s+/);
  const groups = plantSections(user, view);
  groups.push({ label: 'Other pages', items: workPages.filter((item) => plantItemVisible(user, item, view)) });
  const results = groups.flatMap((group) => group.items.map((item) => ({ ...item, section: group.label })))
    .filter((i) => words.every((w) => [i.section, i.label, i.tabLabel, i.to].join(' ').toLowerCase().includes(w)));
  const go = (item) => {
    if (!item) return;
    setOpen(false);
    navigate(item.to);
  };

  useEffect(() => {
    const key = (e) => {
      if (disabled || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'k' || document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      trigger.current?.click();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [disabled]);
  useEffect(() => {
    if (open) document.getElementById(list + active)?.scrollIntoView({ block: 'nearest' });
  }, [open, list, query, active]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <button type="button" ref={trigger} aria-label="Find a page" className="pms-search" onClick={() => { setQuery(''); setActive(0); setOpen(true); }}>
        <Search className="h-4 w-4" /><span className="hidden sm:inline">Find a page</span><kbd className="ml-auto hidden lg:block">Ctrl K</kbd>
      </button>
      <DialogContent className="gap-0 overflow-hidden p-0 sm:p-0" aria-describedby={undefined}
        onCloseAutoFocus={(e) => { e.preventDefault(); trigger.current?.focus(); }}>
        <DialogTitle className="sr-only">Find a plant page</DialogTitle>
        <div className="flex items-center gap-3 border-b px-5 pr-12">
          <Search className="h-5 w-5 text-muted-foreground" />
          <input autoFocus role="combobox" aria-label="Find a plant page" aria-expanded aria-controls={list}
            aria-activedescendant={results[active] ? list + active : undefined}
            className="h-14 flex-1 bg-transparent outline-none" placeholder="Search pages and departments"
            value={query} onChange={(e) => { setQuery(e.target.value); setActive(0); }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Enter') { e.preventDefault(); go(results[active]); }
              if (['ArrowUp', 'ArrowDown'].includes(e.key) && results.length) {
                e.preventDefault();
                setActive((active + (e.key === 'ArrowUp' ? -1 : 1) + results.length) % results.length);
              }
            }} />
        </div>
        <div id={list} role="listbox" aria-label="Pages" className="max-h-[55vh] overflow-y-auto p-2">
          {results.map((item, i) => (
            <button key={item.to} id={list + i} role="option" tabIndex={-1} aria-selected={i === active}
              className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-sm aria-selected:bg-accent aria-selected:text-accent-foreground"
              onMouseMove={() => setActive(i)} onClick={() => go(item)}>
              <item.icon className="h-4 w-4" />{item.label}
              <span className="ml-auto text-xs text-muted-foreground">{item.section}</span><ArrowUpRight className="h-4 w-4" />
            </button>
          ))}
          {!results.length && <p role="status" className="p-6 text-center text-sm text-muted-foreground">No matching pages for this desk.</p>}
        </div>
      </DialogContent>
    </Dialog>
  );
}

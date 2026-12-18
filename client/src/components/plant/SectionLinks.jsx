import { useEffect, useRef, useState } from 'react';

// Shortcuts stay in reach while a long sheet scrolls. The sections remain
// mounted so jumping between them preserves any work already entered.
export default function SectionLinks({ sections }) {
  const nav = useRef(null);
  const [active, setActive] = useState(sections[0][0]);
  useEffect(() => {
    const main = nav.current.closest('main');
    const nodes = sections.map(([id]) => document.getElementById(id)).filter(Boolean);
    const update = () => {
      const start = main.getBoundingClientRect().top + nav.current.offsetHeight + 48;
      const passed = nodes.filter((node) => node.getBoundingClientRect().top <= start);
      const atEnd = main.scrollTop > 0 && main.scrollTop + main.clientHeight >= main.scrollHeight - 2;
      setActive((atEnd ? nodes.at(-1) : passed.at(-1) || nodes[0])?.id);
    };
    update();
    main.addEventListener('scroll', update, { passive: true });
    return () => main.removeEventListener('scroll', update);
  }, [sections]);

  useEffect(() => {
    const bar = nav.current;
    const item = bar.querySelector('[aria-current]');
    if (!item) return;
    const left = item.getBoundingClientRect().left - bar.getBoundingClientRect().left;
    if (left < 0 || left + item.offsetWidth > bar.clientWidth) {
      bar.scrollLeft += left - (bar.clientWidth - item.offsetWidth) / 2;
    }
  }, [active]);

  return (
    <nav ref={nav} className="pms-sections print:hidden" aria-label="On this page">
      {sections.map(([id, label]) => (
        <button key={id} type="button" aria-current={active === id ? 'location' : undefined}
          onClick={() => {
            const target = document.getElementById(id);
            if (!target) return;
            target.focus({ preventScroll: true });
            target.scrollIntoView({ block: 'start' });
          }}>
          {label}
        </button>
      ))}
    </nav>
  );
}

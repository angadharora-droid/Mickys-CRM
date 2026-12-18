import { useSyncExternalStore } from 'react';
import { ROLES } from '@/lib/constants';

/**
 * "Show the menu of" — an admin, or someone who sits at several plant desks,
 * can narrow the Plant menu to what one desk uses (the switcher at the top of
 * the Plant sidebar). It only hides menu entries: what the account can open
 * is unchanged, and the choice is kept on this device.
 */
const KEY = 'plant.menuDesk';

/** Offered in this order: management first, then the way goods travel. */
const VIEW_ORDER = ['management', 'purchase', 'stores', 'qc', 'production', 'planning', 'accounts'];

const listeners = new Set();

const read = () => {
  try {
    return localStorage.getItem(KEY) || '';
  } catch {
    return '';
  }
};

/** Narrow the menu to one desk; '' shows everything again. */
export const setPlantView = (desk) => {
  try {
    if (desk) localStorage.setItem(KEY, desk);
    else localStorage.removeItem(KEY);
  } catch {
    /* private mode: the choice just does not stick */
  }
  listeners.forEach((l) => l());
};

const subscribe = (l) => {
  listeners.add(l);
  window.addEventListener('storage', l);
  return () => {
    listeners.delete(l);
    window.removeEventListener('storage', l);
  };
};

/** The desks this user can narrow the menu to: all of them for an admin, their own otherwise. */
export const viewableDesks = (user) =>
  VIEW_ORDER.filter((d) => user?.role === ROLES.ADMIN || user?.modules?.includes(`pms_${d}`));

/** The desk the menu is narrowed to, or '' for everything this user can open. */
export function usePlantView(user) {
  const stored = useSyncExternalStore(subscribe, read, () => '');
  const desks = viewableDesks(user);
  return desks.length > 1 && desks.includes(stored) ? stored : '';
}

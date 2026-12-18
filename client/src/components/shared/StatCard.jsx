import StatTile from '@/components/shared/StatTile';

/**
 * The older name of the stat tile, kept so every page that uses it draws the
 * same tile as the rest of the site (components/plant/StatTile).
 */
const TONES = { primary: 'primary', gold: 'gold', success: 'success', warning: 'warning', danger: 'destructive' };

export default function StatCard({ title, value, icon, hint, tone = 'primary', to, onClick, loading, className }) {
  return <StatTile label={title} value={value ?? '—'} icon={icon} hint={hint} tone={TONES[tone] || tone} to={to} onClick={onClick} loading={loading} className={className} />;
}

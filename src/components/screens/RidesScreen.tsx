import React, { useMemo, useState } from 'react';
import { Navigation, Plus, Search } from 'lucide-react';
import { useAppState } from '../../state/AppState';
import { isOpenRide } from '../../lib/rides';
import { formatNaira } from '../../utils/currency';
import { RideCard } from '../rides/RideParts';
import { cn, LinkButton } from '../ui/Button';
import { Container, EmptyState, PageTitle, SectionLabel } from '../ui/Layout';

type HistoryFilter = 'all' | 'completed' | 'cancelled';
const monthOf = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { timeZone: 'Africa/Lagos', month: 'long', year: 'numeric' });

/** The customer's chauffeur rides: current and upcoming first, then a searchable history by month. */
export const RidesScreen: React.FC = () => {
  const { rides, profile } = useAppState();
  const [filter, setFilter] = useState<HistoryFilter>('all');
  const [query, setQuery] = useState('');
  const current = rides.filter(isOpenRide).sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
  const past = rides.filter((r) => !isOpenRide(r));
  const q = query.trim().toLowerCase();
  const history = past
    .filter((r) => filter === 'all' || r.status === filter)
    .filter((r) => !q || [r.id, r.pickupAddress, r.dropoffAddress, r.driverName ?? '', r.rideClassName].some((v) => v.toLowerCase().includes(q)));
  const groups = useMemo(() => {
    const map = new Map<string, typeof history>();
    for (const r of history) map.set(monthOf(r.scheduledAt), [...(map.get(monthOf(r.scheduledAt)) ?? []), r]);
    return [...map.entries()];
  }, [history]);
  const completed = past.filter((r) => r.status === 'completed');
  const spent = completed.reduce((s, r) => s + r.totalAmount, 0);

  return (
    <Container className="max-w-4xl">
      <PageTitle
        title="Rides"
        subtitle="A chauffeur-driven car, now or at a time you choose"
        action={<LinkButton to="/rides/new" size="sm"><Plus className="size-4" /> Request a ride</LinkButton>}
      />

      {!profile ? (
        <EmptyState
          icon={<Navigation className="size-7" />}
          title="Sign in to request a ride"
          description="Book a professional driver by the hour — airport runs, events and business days."
          action={<LinkButton to="/signin?next=/rides/new">Sign in</LinkButton>}
        />
      ) : rides.length === 0 ? (
        <EmptyState
          icon={<Navigation className="size-7" />}
          title="No rides yet"
          description="Tell us where to pick you up and where you’re going. A driver accepts, and you’re notified straight away."
          action={<LinkButton to="/rides/new">Request a ride</LinkButton>}
        />
      ) : (
        <div className="space-y-8 pb-6">
          {current.length > 0 && (
            <section>
              <SectionLabel>Current & upcoming</SectionLabel>
              <div className="grid gap-3 lg:grid-cols-2">{current.map((r) => <RideCard key={r.id} ride={r} />)}</div>
            </section>
          )}
          {past.length > 0 && (
            <section>
              <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
                <SectionLabel className="mb-0">Ride history</SectionLabel>
                <p className="text-sm text-ink-soft">{completed.length} completed · {formatNaira(spent)} total</p>
              </div>
              <div className="mb-4 flex flex-col gap-2 sm:flex-row">
                <div className="flex gap-1" role="tablist" aria-label="Filter history">
                  {(['all', 'completed', 'cancelled'] as const).map((f) => (
                    <button key={f} type="button" role="tab" aria-selected={filter === f} onClick={() => setFilter(f)}
                      className={cn('min-h-11 rounded-xl px-4 text-sm font-bold capitalize', filter === f ? 'bg-ink text-white' : 'bg-white text-ink-muted hover:text-ink')}>
                      {f}
                    </button>
                  ))}
                </div>
                <label className="relative block sm:ml-auto sm:w-64">
                  <span className="sr-only">Search rides</span>
                  <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-ink-soft" />
                  <input className="field pl-10" placeholder="Address, driver or ride ID" value={query} onChange={(e) => setQuery(e.target.value)} />
                </label>
              </div>
              {groups.length === 0 && <p className="rounded-3xl border border-dashed border-line p-5 text-sm text-ink-soft">No rides match.</p>}
              <div className="space-y-6">
                {groups.map(([month, list]) => (
                  <div key={month}>
                    <p className="mb-2 text-sm font-bold text-ink-muted">{month}</p>
                    <div className="grid gap-3 lg:grid-cols-2">{list.map((r) => <RideCard key={r.id} ride={r} />)}</div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </Container>
  );
};

import React, { useEffect, useMemo, useState } from 'react';
import { Coins, CreditCard, FileText, MessageSquare, PhoneCall, Search, TrendingUp, UserCheck, X } from 'lucide-react';
import { DispatchSheet } from './DispatchSheet';
import type { Customer, Driver, Ride, RideRating, RideStatus, SurgeSetting, TollGate } from '../../types/car';
import { backend } from '../../lib/backend';
import { formatRideTime, formatSurge, isOpenRide, rideWhen } from '../../lib/rides';
import { Link } from 'react-router-dom';
import { Stars } from '../rides/RideExtras';
import { formatNaira } from '../../utils/currency';
import { RideRoute, RideStatusPill } from '../rides/RideParts';
import { Button, cn } from '../ui/Button';
import { Card, EmptyState } from '../ui/Layout';
import { Sheet } from '../ui/Sheet';
import { Pill, Stat } from './AdminParts';

type Filter = 'open' | RideStatus | 'all';
const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: 'open', label: 'Open' },
  { id: 'requested', label: 'Needs driver' },
  { id: 'accepted', label: 'Assigned' },
  { id: 'in_progress', label: 'On the road' },
  { id: 'completed', label: 'Completed' },
  { id: 'cancelled', label: 'Cancelled' },
  { id: 'all', label: 'All' }
];

const CANCEL_REASONS = ['No driver available at that time', 'Customer asked us to cancel', 'Pick-up area not covered', 'Other'];

const SURGE_OPTIONS: Array<{ value: SurgeSetting; label: string }> = [
  { value: 'auto', label: 'Auto' },
  { value: '1', label: 'Off' },
  { value: '1.25', label: '×1.25' },
  { value: '1.5', label: '×1.5' },
  { value: '2', label: '×2' }
];

interface Props {
  rides: Ride[];
  drivers: Driver[];
  ratings: RideRating[];
  surge: SurgeSetting;
  customers: Customer[];
  run: (action: () => Promise<unknown>, success?: string) => Promise<boolean>;
  onMessage: (customerId: string) => void;
}

/** Ride dispatch: see every request, assign or reassign drivers, cancel, and record payment. */
export const RidesPanel: React.FC<Props> = ({ rides, drivers, ratings, surge, customers, run, onMessage }) => {
  const [dispatching, setDispatching] = useState(false);
  const [tolls, setTolls] = useState<TollGate[]>([]);
  useEffect(() => { void backend.listTollGates().then(setTolls).catch(() => {}); }, []);
  const [filter, setFilter] = useState<Filter>('open');
  const [query, setQuery] = useState('');
  const [assigning, setAssigning] = useState<Ride | null>(null);
  const [cancelling, setCancelling] = useState<Ride | null>(null);
  const [reason, setReason] = useState(CANCEL_REASONS[0]);
  const [note, setNote] = useState('');

  const q = query.trim().toLowerCase();
  const list = useMemo(
    () =>
      rides
        .filter((r) => (filter === 'all' ? true : filter === 'open' ? isOpenRide(r) : r.status === filter))
        .filter((r) => !q || [r.id, r.customerName, r.customerPhone, r.driverName ?? '', r.pickupAddress, r.dropoffAddress].some((v) => v.toLowerCase().includes(q)))
        .sort((a, b) => (isOpenRide(a) ? a.scheduledAt.localeCompare(b.scheduledAt) : b.scheduledAt.localeCompare(a.scheduledAt))),
    [rides, filter, q]
  );

  const waiting = rides.filter((r) => r.status === 'requested');
  const overdue = waiting.filter((r) => Date.parse(r.scheduledAt) < Date.now() + 30 * 60000);
  const online = drivers.filter((d) => d.online).length;
  const busyDriver = (d: Driver, ride: Ride) =>
    rides.some((r) => r.id !== ride.id && r.driverId === d.id && (r.status === 'accepted' || r.status === 'in_progress') &&
      Date.parse(r.scheduledAt) < Date.parse(ride.endsAt) && Date.parse(ride.scheduledAt) < Date.parse(r.endsAt));

  const cancel = async () => {
    if (!cancelling) return;
    const text = [reason === 'Other' ? '' : reason, note.trim()].filter(Boolean).join('. ');
    const ok = await run(() => backend.cancelRide(cancelling.id, text), `${cancelling.id} cancelled — customer notified`);
    if (ok) setCancelling(null);
  };

  return (
    <div>
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Needs a driver" value={waiting.length} tone={waiting.length ? 'text-amber-700' : undefined} hint={overdue.length ? `${overdue.length} due within 30 min` : undefined} />
        <Stat label="On the road" value={rides.filter((r) => r.status === 'in_progress').length} />
        <Stat label="Drivers online" value={`${online} / ${drivers.length}`} />
        <Stat label="Unpaid, completed" value={formatNaira(rides.filter((r) => r.status === 'completed' && r.paymentStatus !== 'paid').reduce((s, r) => s + r.totalAmount, 0))} />
      </div>

      <div className="mb-5 flex flex-wrap items-center gap-3 rounded-3xl border border-line bg-ink p-4 text-white shadow-card">
        <PhoneCall className="size-5" />
        <p className="min-w-0 flex-1 text-sm"><span className="font-bold">Booking for someone on the phone or at the desk?</span> Create the ride here and assign a driver straight away.</p>
        <Button variant="light" size="sm" onClick={() => setDispatching(true)}>New booking</Button>
      </div>
      <DispatchSheet open={dispatching} onClose={() => setDispatching(false)} customers={customers} run={run} />

      <div className="mb-5 flex flex-wrap items-center gap-3 rounded-3xl border border-line bg-white p-4 shadow-card">
        <TrendingUp className="size-5 text-brand" />
        <div className="min-w-0 flex-1">
          <p className="font-bold">Surge pricing</p>
          <p className="text-sm text-ink-soft">Auto follows demand (open requests per online driver, up to ×2). Rides booked over 2 h ahead never surge.</p>
        </div>
        <div className="flex flex-wrap gap-1" role="radiogroup" aria-label="Surge pricing">
          {SURGE_OPTIONS.map((o) => (
            <button key={o.value} type="button" role="radio" aria-checked={surge === o.value}
              onClick={() => void run(() => backend.admin.setSurgeSetting(o.value), o.value === 'auto' ? 'Surge follows demand' : o.value === '1' ? 'Surge off' : `Surge fixed at ${o.label}`)}
              className={cn('min-h-11 rounded-xl px-3.5 text-sm font-bold', surge === o.value ? 'bg-ink text-white' : 'bg-surface-2 text-ink-muted hover:text-ink')}>
              {o.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="-mx-4 flex gap-1 overflow-x-auto px-4 no-scrollbar sm:mx-0 sm:px-0">
          {FILTERS.map((f) => (
            <button key={f.id} type="button" onClick={() => setFilter(f.id)} aria-pressed={filter === f.id}
              className={cn('min-h-11 shrink-0 rounded-xl px-3.5 text-sm font-bold', filter === f.id ? 'bg-ink text-white' : 'bg-white text-ink-muted hover:text-ink')}>
              {f.label}
            </button>
          ))}
        </div>
        <label className="relative block sm:ml-auto sm:w-72">
          <span className="sr-only">Search rides</span>
          <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-ink-soft" />
          <input className="field pl-10" placeholder="Ride, customer, driver, address" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
      </div>

      <div className="mt-4 space-y-3">
        {list.length === 0 && <EmptyState icon={<UserCheck className="size-7" />} title="No rides here" description="Ride requests from customers appear here as they come in." />}
        {list.map((r) => (
          <article key={r.id} className="rounded-3xl border border-line bg-white p-4 shadow-card">
            <div className="flex flex-wrap items-start gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono text-xs font-bold text-ink-soft">{r.id}</span>
                  <RideStatusPill ride={r} />
                  <Pill className={r.paymentStatus === 'paid' ? 'bg-emerald-50 text-emerald-700' : r.paymentStatus === 'refunded' ? 'bg-surface-2 text-ink-muted' : 'bg-amber-50 text-amber-800'}>{r.paymentStatus}</Pill>
                  {r.isAsap && isOpenRide(r) && <Pill className="bg-brand text-white">Now</Pill>}
                  {r.surgeMultiplier > 1 && <Pill className="bg-amber-50 text-amber-800">{formatSurge(r.surgeMultiplier)}</Pill>}
                  {r.promoCode && <Pill className="bg-emerald-50 text-emerald-700">{r.promoCode}</Pill>}
                  {r.bookedVia === 'staff' && <Pill className="bg-surface-2 text-ink-muted">Booked by staff</Pill>}
                  {r.zoneName && <Pill className="bg-violet-50 text-violet-700">{r.zoneName}</Pill>}
                  {r.tollAmount > 0 && <Pill className="bg-surface-2 text-ink-muted">Tolls {formatNaira(r.tollAmount)}</Pill>}
                </div>
                <p className="mt-1 font-bold">{r.customerName} · {r.rideClassName} · {r.passengers} pax</p>
                {r.serviceName && <p className="text-xs font-bold uppercase tracking-wider text-ink-soft">{r.serviceName}</p>}
                <p className="text-sm text-ink-muted">{rideWhen(r)} · {r.hours} h · {r.customerPhone}</p>
                <div className="mt-2"><RideRoute ride={r} compact /></div>
                {r.notes && <p className="mt-1 text-sm text-ink-muted">“{r.notes}”</p>}
                <p className="mt-2 text-sm">
                  {r.driverName ? <>Driver: <span className="font-bold">{r.driverName}</span>{r.driverPhone ? ` · ${r.driverPhone}` : ''}</> : <span className="font-semibold text-amber-800">No driver yet</span>}
                </p>
                {(() => {
                  const rt = ratings.find((x) => x.rideId === r.id);
                  return rt ? (
                    <p className={cn('mt-1 flex flex-wrap items-center gap-2 text-sm', rt.rating <= 3 && 'font-semibold text-brand')}>
                      <Stars value={rt.rating} /> {rt.tags.join(' · ')}{rt.comment ? ` — “${rt.comment}”` : ''}
                    </p>
                  ) : null;
                })()}
                {r.status === 'cancelled' && (
                  <p className="text-sm text-ink-soft">Cancelled by {r.cancelledBy ?? 'unknown'}{r.cancelReason ? ` — ${r.cancelReason}` : ''}</p>
                )}
              </div>
              <p className="shrink-0 text-right font-extrabold">{formatNaira(r.totalAmount)}</p>
            </div>
            <div className="mt-3 flex flex-wrap gap-2 border-t border-line pt-3">
              {(r.status === 'requested' || r.status === 'accepted') && (
                <Button size="sm" variant={r.status === 'requested' ? 'primary' : 'secondary'} onClick={() => setAssigning(r)}>
                  <UserCheck className="size-4" /> {r.driverId ? 'Reassign' : 'Assign driver'}
                </Button>
              )}
              {r.paymentStatus !== 'paid' && r.paymentStatus !== 'refunded' && r.status !== 'cancelled' && (
                <Button size="sm" variant="secondary" onClick={() => void run(() => backend.admin.markRidePaid(r.id), `${r.id} marked paid`)}>
                  <CreditCard className="size-4" /> Mark paid
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => onMessage(r.customerId)}><MessageSquare className="size-4" /> Message</Button>
              {(r.status === 'accepted' || r.status === 'in_progress' || r.status === 'completed') && tolls.length > 0 && (
                <select className="field h-11 w-auto py-0 text-sm" aria-label={`Add toll to ${r.id}`} value=""
                  onChange={(e) => e.target.value && void run(() => backend.admin.addToll(r.id, e.target.value), 'Toll added to the fare')}>
                  <option value="">+ Toll…</option>
                  {tolls.map((t) => <option key={t.id} value={t.id}>{t.name} ({formatNaira(t.amount)})</option>)}
                </select>
              )}
              <Link to={`/invoice/ride/${r.id}`} className="inline-flex min-h-11 items-center gap-1.5 rounded-xl px-3 text-sm font-bold text-ink-muted hover:bg-surface-2 hover:text-ink">
                <FileText className="size-4" /> Invoice
              </Link>
              {isOpenRide(r) && (
                <Button size="sm" variant="danger" onClick={() => { setReason(CANCEL_REASONS[0]); setNote(''); setCancelling(r); }}>
                  <X className="size-4" /> Cancel
                </Button>
              )}
            </div>
          </article>
        ))}
      </div>

      <Sheet open={assigning !== null} onClose={() => setAssigning(null)} title={`Assign ${assigning?.id ?? ''}`} description={assigning ? `${formatRideTime(assigning.scheduledAt)} · ${assigning.hours} h · ${assigning.pickupAddress}` : undefined}>
        {drivers.length === 0 ? (
          <p className="text-sm text-ink-soft">No driver accounts yet. An admin can make a customer a driver in the Customers tab.</p>
        ) : (
          <Card className="divide-y divide-line overflow-hidden">
            {assigning && drivers.map((d) => {
              const busy = busyDriver(d, assigning);
              const current = assigning.driverId === d.id;
              return (
                <div key={d.id} className="flex min-h-16 items-center gap-3 p-4">
                  <span className={cn('size-2.5 shrink-0 rounded-full', d.online ? 'bg-emerald-500' : 'bg-line')} aria-label={d.online ? 'Online' : 'Offline'} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-bold">{d.fullName}</span>
                    <span className="block truncate text-sm text-ink-soft">{d.phone || d.email} · {d.online ? 'online' : 'offline'}{busy ? ' · has a ride then' : ''}</span>
                  </span>
                  <Button size="sm" variant={current ? 'secondary' : 'dark'} disabled={current || busy}
                    onClick={async () => { if (await run(() => backend.admin.assignRide(assigning.id, d.id), `${d.fullName} assigned — customer and driver notified`)) setAssigning(null); }}>
                    {current ? 'Assigned' : 'Assign'}
                  </Button>
                </div>
              );
            })}
          </Card>
        )}
      </Sheet>

      <Sheet
        open={cancelling !== null}
        onClose={() => setCancelling(null)}
        size="sm"
        title={`Cancel ${cancelling?.id ?? ''}?`}
        description="The customer (and driver, if assigned) are told by email, SMS and push."
        footer={<Button block variant="primary" onClick={() => void cancel()}>Cancel ride</Button>}
      >
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            {CANCEL_REASONS.map((x) => (
              <button key={x} type="button" aria-pressed={reason === x} onClick={() => setReason(x)}
                className={cn('min-h-11 rounded-xl border px-3 text-sm font-bold', reason === x ? 'border-ink bg-ink text-white' : 'border-line bg-white text-ink-muted')}>
                {x}
              </button>
            ))}
          </div>
          <textarea className="field min-h-20" placeholder="Note for the customer (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
      </Sheet>
    </div>
  );
};

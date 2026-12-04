import React, { useEffect, useState } from 'react';
import { Ban, CarTaxiFront, MessageSquare, Search, ShieldCheck } from 'lucide-react';
import type { Booking, Customer, Ride, Role } from '../../types/car';
import { backend } from '../../lib/backend';
import { formatDate } from '../../lib/dates';
import { formatNaira } from '../../utils/currency';
import { Button, cn } from '../ui/Button';
import { Card } from '../ui/Layout';
import { Sheet } from '../ui/Sheet';
import { Pill, StatusPill } from './AdminParts';
import { completedTrips, loyaltyFor } from '../../lib/loyalty';
import { useAppState } from '../../state/AppState';
import { DeactivateSheet } from './UserActions';

type RoleFilter = 'all' | 'customer' | 'driver' | 'team' | 'deactivated';
const ROLE_LABEL: Record<Role, string> = { customer: 'Customer', driver: 'Driver', staff: 'Staff', manager: 'Manager', admin: 'Admin' };

interface Props {
  customers: Customer[];
  bookings: Booking[];
  rides: Ride[];
  run: (action: () => Promise<unknown>, success?: string) => Promise<boolean>;
  onMessage: (customerId: string) => void;
}

const bookingsOf = (c: Customer, bookings: Booking[]) =>
  bookings.filter((b) => (b.customerId ? b.customerId === c.id : b.driverInfo.email.toLowerCase() === c.email.toLowerCase()));

/** Every account — customers, drivers and team — with search, role filters, roles and deactivation. */
export const CustomersPanel: React.FC<Props> = ({ customers, bookings, rides, run, onMessage }) => {
  const { profile } = useAppState();
  const isAdmin = profile?.role === 'admin';
  const isManager = isAdmin || profile?.role === 'manager';
  const [query, setQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState<RoleFilter>('all');
  const [deactivating, setDeactivating] = useState<Customer | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [notes, setNotes] = useState('');
  const selected = customers.find((c) => c.id === selectedId) ?? null;
  useEffect(() => setNotes(selected?.notes ?? ''), [selected?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const q = query.trim().toLowerCase();
  const list = customers
    .filter((c) => roleFilter === 'deactivated' ? c.deactivated : !c.deactivated && (roleFilter === 'all' || (roleFilter === 'team' ? ['staff', 'manager', 'admin'].includes(c.role) : c.role === roleFilter)))
    .filter((c) => !q || [c.fullName, c.email, c.phone, c.licenseNumber].some((v) => v.toLowerCase().includes(q)));

  const history = selected ? bookingsOf(selected, bookings) : [];
  const spend = history.filter((b) => b.paymentStatus !== 'refunded').reduce((s, b) => s + b.totalAmount, 0);

  const count = (f: RoleFilter) => customers.filter((c) => f === 'deactivated' ? c.deactivated : !c.deactivated && (f === 'all' || (f === 'team' ? ['staff', 'manager', 'admin'].includes(c.role) : c.role === f))).length;
  const ridesOf = (c: Customer) => rides.filter((r) => r.customerId === c.id);
  const canManage = (c: Customer) => isManager && c.id !== profile?.id && c.email !== profile?.email && (isAdmin || !['staff', 'manager', 'admin'].includes(c.role));

  return (
    <div>
      <div className="mb-3 flex gap-1 overflow-x-auto no-scrollbar" role="tablist" aria-label="Filter users">
        {([['all', 'Everyone'], ['customer', 'Customers'], ['driver', 'Drivers'], ['team', 'Team'], ['deactivated', 'Deactivated']] as const).map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={roleFilter === id} onClick={() => setRoleFilter(id)}
            className={cn('min-h-11 shrink-0 rounded-xl px-3.5 text-sm font-bold', roleFilter === id ? 'bg-ink text-white' : 'bg-white text-ink-muted hover:text-ink')}>
            {label} <span className="opacity-60">{count(id)}</span>
          </button>
        ))}
      </div>
      <label className="relative block sm:w-80">
        <span className="sr-only">Search customers</span>
        <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-ink-soft" />
        <input className="field pl-10" placeholder="Name, email, phone, licence" value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>

      <Card className="mt-4 divide-y divide-line overflow-hidden">
        {list.length === 0 && <p className="p-5 text-sm text-ink-soft">No customers found.</p>}
        {list.map((c) => {
          const count = bookingsOf(c, bookings).length;
          return (
            <button key={c.id} type="button" onClick={() => setSelectedId(c.id)} className="flex min-h-16 w-full items-center gap-3 p-4 text-left hover:bg-surface">
              <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-surface-2 font-bold">
                {c.fullName.split(' ').map((w) => w[0]).slice(0, 2).join('') || '?'}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2">
                  <span className="truncate font-bold">{c.fullName || c.email}</span>
                  {c.licenseVerified && <ShieldCheck className="size-4 shrink-0 text-emerald-600" aria-label="Licence verified" />}
                  {c.role !== 'customer' && <Pill className="bg-sky-50 text-sky-700">{ROLE_LABEL[c.role]}</Pill>}
                  {c.deactivated && <Pill className="bg-brand-soft text-brand">Deactivated</Pill>}
                  {c.blocked && <Pill className="bg-brand-soft text-brand">Blocked</Pill>}
                </span>
                <span className="block truncate text-sm text-ink-soft">{c.email} · {c.phone || 'no phone'}</span>
              </span>
              <span className="shrink-0 text-right text-sm text-ink-muted">
                {count + ridesOf(c).length} {count + ridesOf(c).length === 1 ? 'trip' : 'trips'}
                <span className="block text-xs font-bold">{loyaltyFor(completedTrips(bookingsOf(c, bookings))).tier.name}</span>
              </span>
            </button>
          );
        })}
      </Card>

      <Sheet open={selected !== null} onClose={() => setSelectedId(null)} title={selected?.fullName || selected?.email || ''} description={selected?.email} size="lg">
        {selected && (
          <div className="space-y-5">
            <div className="grid grid-cols-2 gap-3 text-sm">
              <div><p className="text-xs font-bold uppercase text-ink-soft">Phone</p><p className="font-bold">{selected.phone || '—'}</p></div>
              <div><p className="text-xs font-bold uppercase text-ink-soft">Customer since</p><p className="font-bold">{new Date(selected.createdAt).toLocaleDateString('en-GB')}</p></div>
              <div><p className="text-xs font-bold uppercase text-ink-soft">Licence</p><p className="font-bold">{selected.licenseNumber || '—'}</p><p className="text-ink-soft">{selected.licenseExpiry && `Exp ${selected.licenseExpiry}`}</p></div>
              <div><p className="text-xs font-bold uppercase text-ink-soft">Lifetime spend</p><p className="font-bold">{formatNaira(spend)}</p></div>
            </div>

            {selected.deactivated && (
              <p className="rounded-2xl bg-brand-soft p-3 text-sm text-brand"><span className="font-bold">Deactivated.</span> {selected.deactivationReason}</p>
            )}
            {isAdmin && selected.id !== profile?.id && selected.email !== profile?.email && (
              <label className="flex flex-wrap items-center gap-3 text-sm">
                <span className="font-bold text-ink-muted">Role</span>
                <select className="field w-auto min-w-40" value={selected.role}
                  onChange={(e) => void run(() => backend.admin.setUserRole(selected.id, e.target.value as Role), `${selected.fullName || 'User'} is now ${ROLE_LABEL[e.target.value as Role]}`)}>
                  {(Object.keys(ROLE_LABEL) as Role[]).map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
                </select>
                <span className="text-ink-soft">See Team &amp; roles for what each role can do.</span>
              </label>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant={selected.licenseVerified ? 'secondary' : 'dark'}
                onClick={() => void run(() => backend.admin.updateCustomer(selected.id, { licenseVerified: !selected.licenseVerified }), selected.licenseVerified ? 'Verification removed' : 'Licence verified')}
              >
                <ShieldCheck className="size-4" /> {selected.licenseVerified ? 'Unverify licence' : 'Mark licence verified'}
              </Button>
              <Button size="sm" variant="secondary" onClick={() => { setSelectedId(null); onMessage(selected.id); }}>
                <MessageSquare className="size-4" /> Message
              </Button>
              <Button
                size="sm"
                variant="danger"
                onClick={() => void run(() => backend.admin.updateCustomer(selected.id, { blocked: !selected.blocked }), selected.blocked ? 'Customer unblocked' : 'Customer blocked from new bookings')}
              >
                <Ban className="size-4" /> {selected.blocked ? 'Allow bookings' : 'Block bookings'}
              </Button>
              {canManage(selected) && (selected.deactivated
                ? <Button size="sm" variant="secondary" onClick={() => void run(() => backend.admin.setUserActive(selected.id, true, ''), 'Account reactivated')}>Reactivate account</Button>
                : <Button size="sm" variant="danger" onClick={() => setDeactivating(selected)}>Deactivate account</Button>)}
            </div>

            <div>
              <label htmlFor="cust-notes" className="mb-1.5 block text-sm font-bold text-ink-muted">Internal notes</label>
              <textarea id="cust-notes" className="field min-h-24" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Only staff can see this" />
              <Button size="sm" variant="dark" className="mt-2" disabled={notes === selected.notes} onClick={() => void run(() => backend.admin.updateCustomer(selected.id, { notes }), 'Notes saved')}>
                Save notes
              </Button>
            </div>

            {ridesOf(selected).length > 0 && (
              <div>
                <p className="mb-2 text-sm font-bold text-ink-muted">Rides ({ridesOf(selected).length})</p>
                <ul className="divide-y divide-line rounded-2xl border border-line">
                  {ridesOf(selected).slice(0, 10).map((r) => (
                    <li key={r.id} className="flex items-center justify-between gap-3 p-3 text-sm">
                      <span className="min-w-0"><span className="block truncate font-bold">{r.pickupAddress} → {r.dropoffAddress}</span><span className="block text-ink-soft">{r.id} · {r.status.replace('_', ' ')}</span></span>
                      <span className="shrink-0 font-bold">{formatNaira(r.totalAmount)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div>
              <p className="mb-2 text-sm font-bold text-ink-muted">Bookings ({history.length})</p>
              <ul className="divide-y divide-line rounded-2xl border border-line">
                {history.length === 0 && <li className="p-3 text-sm text-ink-soft">No bookings yet.</li>}
                {history.map((b) => (
                  <li key={b.id} className={cn('flex items-center justify-between gap-3 p-3 text-sm')}>
                    <span className="min-w-0">
                      <span className="block truncate font-bold">{b.car.name}</span>
                      <span className="block text-ink-soft">{b.id} · {formatDate(b.pickupDate)}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2"><StatusPill booking={b} /><span className="font-bold">{formatNaira(b.totalAmount)}</span></span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}
      </Sheet>
      <DeactivateSheet user={deactivating ? { id: deactivating.id, name: deactivating.fullName || deactivating.email } : null} onClose={() => setDeactivating(null)}
        run={async (fn, m) => { const ok = await run(fn, m); if (ok) setSelectedId(null); return ok; }} />
    </div>
  );
};

import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, CalendarClock, CarFront, CheckCircle2, ChevronRight, FileText, Gift, Heart, MessageSquare, Navigation, ShieldAlert, UserRound, Wallet } from 'lucide-react';
import type { RideClass, RideService, ServiceZone } from '../../types/car';
import { backend } from '../../lib/backend';
import { formatDate } from '../../lib/dates';
import { DEFAULT_RIDE_CLASSES, formatRideTime, isOpenRide, RIDE_STATUS, vehiclesFor } from '../../lib/rides';
import { useAppState } from '../../state/AppState';
import { formatNaira } from '../../utils/currency';
import { Field } from '../booking/BookingParts';
import { TripSearchForm } from '../forms/TripSearchForm';
import { Button, cn, LinkButton } from '../ui/Button';
import { Card, Container, EmptyState, PageTitle, SectionLabel } from '../ui/Layout';

type Upcoming = { kind: 'ride' | 'rental'; id: string; at: number; title: string; detail: string; status: string; tone: string; to: string };

/**
 * Customer web booking panel: book a chauffeur ride or a rental from one card, then see upcoming trips,
 * invoices, wallet and account checks side by side. Designed for desktop browsers; works on phones too.
 */
export const AccountScreen: React.FC = () => {
  const { profile, rides, bookings, verification } = useAppState();
  const navigate = useNavigate();
  const [tab, setTab] = useState<'ride' | 'rental'>('ride');
  const [classes, setClasses] = useState<RideClass[]>(DEFAULT_RIDE_CLASSES);
  const [zones, setZones] = useState<ServiceZone[]>([]);
  const [services, setServices] = useState<RideService[]>([]);
  const [quick, setQuick] = useState({ service: '', zone: '', cls: '', pickup: '', dropoff: '' });
  const [balance, setBalance] = useState<number | null>(null);

  useEffect(() => {
    void backend.listRideClasses().then(setClasses).catch(() => {});
    void backend.listRideServices().then((s) => { setServices(s); setQuick((q) => ({ ...q, service: q.service || s[0]?.id || '', cls: q.cls || s[0]?.vehicles[0]?.rideClassId || '' })); }).catch(() => {});
    void backend.listZones().then(({ zones: z }) => { setZones(z); setQuick((q) => ({ ...q, zone: q.zone || z[0]?.id || '' })); }).catch(() => {});
  }, []);
  useEffect(() => {
    if (profile) void backend.getWallet().then((w) => setBalance(w.balance)).catch(() => setBalance(null));
  }, [profile?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const upcoming = useMemo<Upcoming[]>(() => {
    const out: Upcoming[] = [];
    for (const r of rides.filter(isOpenRide)) {
      out.push({ kind: 'ride', id: r.id, at: Date.parse(r.scheduledAt), title: `${r.rideClassName} · ${r.pickupAddress} → ${r.dropoffAddress}`,
        detail: `${r.isAsap ? 'Now' : formatRideTime(r.scheduledAt)}${r.stops.length ? ` · ${r.stops.length} stop${r.stops.length > 1 ? 's' : ''}` : ''}`,
        status: RIDE_STATUS[r.status].label, tone: RIDE_STATUS[r.status].tone, to: `/rides/${r.id}` });
    }
    for (const b of bookings.filter((x) => x.status === 'upcoming' || x.status === 'active')) {
      out.push({ kind: 'rental', id: b.id, at: Date.parse(`${b.pickupDate}T12:00:00`), title: `${b.car.name} rental`,
        detail: `${formatDate(b.pickupDate)} ${b.pickupTime} → ${formatDate(b.returnDate)} · ${b.pickupLocation}`,
        status: b.status === 'active' ? 'In progress' : b.managementStatus === 'pending' ? 'Awaiting confirmation' : 'Confirmed',
        tone: b.status === 'active' ? 'bg-emerald-50 text-emerald-700' : 'bg-sky-50 text-sky-700', to: `/bookings/${b.id}` });
    }
    return out.sort((a, b) => a.at - b.at);
  }, [rides, bookings]);

  const invoices = useMemo(() => [
    ...rides.filter((r) => r.status === 'completed' || r.paymentStatus === 'paid').map((r) => ({ id: r.id, at: r.completedAt ?? r.createdAt, label: `${r.rideClassName} ride`, total: r.totalAmount, to: `/invoice/ride/${r.id}` })),
    ...bookings.filter((b) => b.status === 'completed' || b.paymentStatus === 'paid').map((b) => ({ id: b.id, at: b.createdAt, label: `${b.car.name} rental`, total: b.totalAmount, to: `/invoice/booking/${b.id}` }))
  ].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 8), [rides, bookings]);

  if (!profile) {
    return (
      <Container className="max-w-md py-12">
        <EmptyState icon={<UserRound className="size-7" />} title="Sign in to your account" description="Book rides and rentals, see upcoming trips, invoices and your wallet in one place."
          action={<LinkButton to="/signin?next=/account">Sign in or create account</LinkButton>} />
      </Container>
    );
  }

  const continueRide = (e: React.FormEvent) => {
    e.preventDefault();
    const q = new URLSearchParams({ service: quick.service, zone: quick.zone, class: quick.cls, pickup: quick.pickup, dropoff: quick.dropoff });
    navigate(`/rides/new?${q.toString()}`);
  };
  const checks = [
    { ok: profile.phoneVerified, label: profile.phoneVerified ? 'Phone verified' : 'Verify your phone', to: '/verify-phone?next=/account' },
    { ok: verification?.status === 'verified', label: verification?.status === 'verified' ? 'Driver checks done (rentals)' : 'Verify to rent a car', to: '/verify' }
  ];

  return (
    <Container className="max-w-6xl pb-12">
      <PageTitle title={`Hello, ${profile.fullName.split(' ')[0]}`} subtitle="Book, track and manage everything in one place." />
      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <div className="space-y-6">
          <Card className="overflow-hidden">
            <div className="flex border-b border-line" role="tablist" aria-label="What would you like to book?">
              {([['ride', 'Chauffeur ride', Navigation], ['rental', 'Rent a car', CarFront]] as const).map(([id, label, Icon]) => (
                <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
                  className={cn('inline-flex min-h-14 flex-1 items-center justify-center gap-2 text-sm font-extrabold', tab === id ? 'border-b-2 border-brand text-ink' : 'text-ink-soft hover:text-ink')}>
                  <Icon className="size-4" /> {label}
                </button>
              ))}
            </div>
            <div className="p-5">
              {tab === 'ride' ? (
                <form onSubmit={continueRide} className="grid gap-3 sm:grid-cols-2">
                  <Field label="Service" className="sm:col-span-2">
                    <select className="field" value={quick.service} onChange={(e) => {
                      const next = services.find((s) => s.id === e.target.value);
                      setQuick({ ...quick, service: e.target.value, cls: next?.vehicles.some((v) => v.rideClassId === quick.cls) ? quick.cls : next?.vehicles[0]?.rideClassId ?? '' });
                    }}>
                      {services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select>
                  </Field>
                  <Field label="Pick-up area">
                    <select className="field" value={quick.zone} onChange={(e) => setQuick({ ...quick, zone: e.target.value })}>
                      {zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
                    </select>
                  </Field>
                  <Field label="Vehicle">
                    <select className="field" value={quick.cls} onChange={(e) => setQuick({ ...quick, cls: e.target.value })}>
                      {vehiclesFor(services.find((s) => s.id === quick.service), classes).map(({ cls: c }) => <option key={c.id} value={c.id}>{c.name} · from {formatNaira(c.pricePerHour)}/h</option>)}
                    </select>
                  </Field>
                  <Field label="Pick-up address"><input className="field" value={quick.pickup} onChange={(e) => setQuick({ ...quick, pickup: e.target.value })} placeholder="Hotel, street or landmark" /></Field>
                  <Field label="Drop-off address"><input className="field" value={quick.dropoff} onChange={(e) => setQuick({ ...quick, dropoff: e.target.value })} placeholder="Where to?" /></Field>
                  <div className="flex flex-wrap items-center justify-between gap-3 sm:col-span-2">
                    <p className="text-sm text-ink-soft">Next: choose now or a time, hours, stops and promo code.</p>
                    <Button type="submit" size="lg">Continue <ArrowRight className="size-4" /></Button>
                  </div>
                </form>
              ) : (
                <div className="rounded-3xl bg-ink p-4"><TripSearchForm navigateOnSubmit /></div>
              )}
            </div>
          </Card>

          <section>
            <SectionLabel>Upcoming trips</SectionLabel>
            {upcoming.length === 0 ? (
              <Card className="p-5 text-sm text-ink-soft">Nothing booked yet — your rides and rentals will show here.</Card>
            ) : (
              <Card className="divide-y divide-line overflow-hidden">
                {upcoming.map((u) => (
                  <Link key={`${u.kind}-${u.id}`} to={u.to} className="flex items-center gap-3 p-4 hover:bg-surface">
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-surface-2">{u.kind === 'ride' ? <Navigation className="size-4" /> : <CarFront className="size-4" />}</span>
                    <span className="min-w-0 flex-1"><span className="block truncate text-sm font-bold">{u.title}</span><span className="block truncate text-sm text-ink-soft">{u.detail}</span></span>
                    <span className={cn('hidden shrink-0 rounded-full px-2.5 py-1 text-xs font-bold sm:inline', u.tone)}>{u.status}</span>
                    <ChevronRight className="size-5 shrink-0 text-ink-faint" />
                  </Link>
                ))}
              </Card>
            )}
          </section>

          <section>
            <SectionLabel>Recent invoices</SectionLabel>
            <Card className="divide-y divide-line overflow-hidden">
              {invoices.length === 0 && <p className="p-5 text-sm text-ink-soft">Invoices appear here after a paid or completed trip.</p>}
              {invoices.map((i) => (
                <Link key={i.id} to={i.to} className="flex items-center gap-3 p-4 hover:bg-surface">
                  <FileText className="size-5 shrink-0 text-ink-soft" />
                  <span className="min-w-0 flex-1"><span className="block truncate text-sm font-bold">{i.label}</span><span className="text-sm text-ink-soft">{i.id} · {new Date(i.at).toLocaleDateString('en-GB')}</span></span>
                  <span className="shrink-0 font-bold">{formatNaira(i.total)}</span>
                </Link>
              ))}
            </Card>
          </section>
        </div>

        <aside className="space-y-4">
          <Card className="p-5">
            <p className="flex items-center gap-2 text-sm font-bold text-ink-muted"><Wallet className="size-4" /> Wallet</p>
            <p className="mt-1 text-3xl font-extrabold">{balance === null ? '…' : formatNaira(balance)}</p>
            <LinkButton to="/wallet" variant="secondary" size="sm" block className="mt-3">Top up or view transactions</LinkButton>
          </Card>
          <Card className="divide-y divide-line overflow-hidden">
            {checks.map((c) => (
              <Link key={c.label} to={c.to} className="flex items-center gap-3 p-4 hover:bg-surface">
                {c.ok ? <CheckCircle2 className="size-5 text-emerald-600" /> : <ShieldAlert className="size-5 text-amber-600" />}
                <span className={cn('flex-1 text-sm font-bold', !c.ok && 'text-amber-900')}>{c.label}</span>
                {!c.ok && <ChevronRight className="size-5 text-ink-faint" />}
              </Link>
            ))}
          </Card>
          <Card className="divide-y divide-line overflow-hidden">
            {[
              { to: '/rides', icon: CalendarClock, label: 'All rides' },
              { to: '/bookings', icon: CarFront, label: 'All rentals' },
              { to: '/messages', icon: MessageSquare, label: 'Messages' },
              { to: '/favorites', icon: Heart, label: 'Saved cars' },
              { to: '/wallet#invite', icon: Gift, label: 'Invite friends' },
              { to: '/profile', icon: UserRound, label: 'Profile & settings' }
            ].map((l) => (
              <Link key={l.to} to={l.to} className="flex min-h-12 items-center gap-3 px-4 text-sm font-bold hover:bg-surface">
                <l.icon className="size-4 text-ink-soft" /> <span className="flex-1">{l.label}</span> <ChevronRight className="size-4 text-ink-faint" />
              </Link>
            ))}
          </Card>
        </aside>
      </div>
    </Container>
  );
};

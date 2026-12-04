import React, { useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft, BarChart3, CalendarClock, CalendarRange, CarFront, CarTaxiFront, ChevronDown, ClipboardList, Coins, HeartHandshake, Inbox,
  LayoutDashboard, Loader2, Map as MapIcon, MapPinned, Megaphone, Navigation, Send, Settings, ShieldAlert, ShieldCheck, Star, TicketPercent,
  UserCog, Users
} from 'lucide-react';
import { useAppState } from '../../state/AppState';
import { backend, managementStatusOf } from '../../lib/backend';
import { Logo } from '../layout/AppShell';
import { cn, LinkButton } from '../ui/Button';
import { Container, EmptyState } from '../ui/Layout';
import { Sheet } from '../ui/Sheet';
import { Toaster } from '../ui/Toaster';
import { AnalyticsPanel } from './AnalyticsPanel';
import { BookingsPanel } from './BookingsPanel';
import { BroadcastsPanel } from './BroadcastsPanel';
import { CustomersPanel } from './CustomersPanel';
import { DriversPanel } from './DriversPanel';
import { ExperiencePanel } from './ExperiencePanel';
import { FleetPanel } from './FleetPanel';
import { InboxPanel } from './InboxPanel';
import { LiveMapPanel } from './LiveMapPanel';
import { OutboxPanel } from './OutboxPanel';
import { OverviewPanel } from './OverviewPanel';
import { PromosPanel } from './PromosPanel';
import { ReviewsPanel } from './ReviewsPanel';
import { RidesPanel } from './RidesPanel';
import { SchedulePanel } from './SchedulePanel';
import { SettingsPanel, TeamPanel } from './TeamPanel';
import { SosBanner } from './SosBanner';
import { useAdminData } from './useAdminData';
import { VehiclesPanel } from './VehiclesPanel';
import { VerificationPanel } from './VerificationPanel';
import { TollsPanel, ZonesPanel } from './ZonesPanel';

type Level = 'staff' | 'manager' | 'admin';
interface Page { id: string; label: string; icon: React.ElementType; description: string; level?: Level }
const GROUPS: Array<{ label: string; pages: Page[] }> = [
  { label: 'Operations', pages: [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard, description: 'What needs attention today.' },
    { id: 'map', label: 'Live map', icon: MapIcon, description: 'Every driver, ride and SOS on one map, updated every 10 seconds.' },
    { id: 'rides', label: 'Rides & dispatch', icon: Navigation, description: 'Ride requests, manual bookings, assigning drivers, surge pricing.' },
    { id: 'schedule', label: 'Schedule', icon: CalendarClock, description: 'Upcoming rides and rental hand-overs. Assign drivers and move times.' },
    { id: 'bookings', label: 'Rental bookings', icon: ClipboardList, description: 'Approve, start and complete car rentals.' },
    { id: 'calendar', label: 'Fleet availability', icon: CalendarRange, description: '14-day fleet calendar and maintenance blocks.' }
  ] },
  { label: 'People', pages: [
    { id: 'users', label: 'Users', icon: Users, description: 'Every account: search, roles, block bookings, deactivate.' },
    { id: 'drivers', label: 'Drivers', icon: CarTaxiFront, description: 'Driver status, ratings, earnings and document checks.' },
    { id: 'verification', label: 'Customer checks', icon: ShieldCheck, description: 'Review customer identity and licence documents.' },
    { id: 'inbox', label: 'Inbox', icon: Inbox, description: 'Conversations with customers and drivers.' }
  ] },
  { label: 'Fleet & pricing', pages: [
    { id: 'vehicles', label: 'Vehicles', icon: CarFront, description: 'Rental listings: photos, prices, packages, rules.' },
    { id: 'zones', label: 'Areas & fares', icon: MapPinned, description: 'Service areas (geofences) and location-based ride fares.' },
    { id: 'tolls', label: 'Tolls', icon: Coins, description: 'Toll gates drivers can add to a ride.' },
    { id: 'promos', label: 'Promotions & coupons', icon: TicketPercent, description: 'Promo codes for rentals and rides, personal coupons and limits.' }
  ] },
  { label: 'Customers & growth', pages: [
    { id: 'analytics', label: 'Reports', icon: BarChart3, description: 'Revenue, volumes, cancellations, ratings, top drivers and cars. Export CSV.' },
    { id: 'broadcasts', label: 'Push notifications', icon: Megaphone, description: 'Send push, email or SMS to customers, drivers or one person.' },
    { id: 'experience', label: 'Experience', icon: HeartHandshake, description: 'Ratings, repeat customers and follow-ups.' },
    { id: 'reviews', label: 'Reviews', icon: Star, description: 'Publish, hide and reply to car reviews.' },
    { id: 'notifications', label: 'Message log', icon: Send, description: 'Every automated email, SMS and push.' }
  ] },
  { label: 'Admin', pages: [
    { id: 'team', label: 'Team & roles', icon: UserCog, description: 'Staff, managers and admins, and what each role can do.' },
    { id: 'settings', label: 'Settings', icon: Settings, description: 'Business settings: alerts, emergency phone, referral reward, rules.', level: 'manager' }
  ] }
];
const ALL = GROUPS.flatMap((g) => g.pages);
// Old links (?tab=customers) keep working.
const ALIASES: Record<string, string> = { customers: 'users' };

/** Operations console for staff, managers and admins. */
export const AdminScreen: React.FC = () => {
  const { profile, authReady, isStaff } = useAppState();
  const [params, setParams] = useSearchParams();
  const requested = ALIASES[params.get('tab') ?? ''] ?? params.get('tab');
  const role = profile?.role;
  const level: Level = role === 'admin' ? 'admin' : role === 'manager' ? 'manager' : 'staff';
  const rank = { staff: 0, manager: 1, admin: 2 };
  const visible = (p: Page) => rank[level] >= rank[p.level ?? 'staff'];
  const page = ALL.find((p) => p.id === requested && visible(p)) ?? ALL[0];
  const allowed = authReady && isStaff;
  const { data, loading, run } = useAdminData(allowed);
  const [thread, setThread] = useState<{ customerId: string; bookingId: string | null } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);

  if (!authReady) return <div className="flex min-h-dvh items-center justify-center"><Loader2 className="size-8 animate-spin text-ink-soft" /></div>;
  if (!profile) return <Navigate to="/signin?next=/admin" replace />;
  if (!isStaff) {
    return (
      <Container className="max-w-md py-16">
        <EmptyState icon={<ShieldAlert className="size-7" />} title="Staff only" description="Your account doesn’t have access to the management dashboard." action={<LinkButton to="/" variant="dark">Back to the site</LinkButton>} />
      </Container>
    );
  }

  const go = (id: string) => {
    setParams({ tab: id }, { replace: false });
    setMenuOpen(false);
    window.scrollTo({ top: 0 });
  };
  const openThread = (customerId: string, bookingId: string | null = null) => {
    setThread({ customerId, bookingId });
    go('inbox');
  };
  const isManager = level !== 'staff';
  const isAdmin = level === 'admin';

  const badges: Record<string, number> = {
    bookings: data.bookings.filter((b) => managementStatusOf(b) === 'pending').length,
    rides: data.rides.filter((r) => r.status === 'requested').length,
    experience: data.reviews.filter((r) => r.followUp === 'open').length,
    drivers: data.driverDocsPending,
    map: data.sos.filter((a) => a.status === 'open').length,
    inbox: (() => {
      const last = new Map<string, string>();
      [...data.messages].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).forEach((m) => last.set(m.customerId, m.sender));
      return [...last.values()].filter((s) => s === 'customer').length;
    })()
  };

  const Nav: React.FC = () => (
    <nav aria-label="Dashboard" className="space-y-5">
      {GROUPS.map((g) => {
        const pages = g.pages.filter(visible);
        if (!pages.length) return null;
        return (
          <div key={g.label}>
            <p className="mb-1.5 px-3 text-[11px] font-extrabold uppercase tracking-wider text-ink-soft">{g.label}</p>
            <ul className="space-y-0.5">
              {pages.map((p) => (
                <li key={p.id}>
                  <button type="button" aria-current={page.id === p.id ? 'page' : undefined} onClick={() => go(p.id)}
                    className={cn('flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-sm font-bold transition-colors',
                      page.id === p.id ? 'bg-ink text-white' : 'text-ink-muted hover:bg-surface-2 hover:text-ink')}>
                    <p.icon className="size-[18px] shrink-0" />
                    <span className="flex-1">{p.label}</span>
                    {Boolean(badges[p.id]) && <span className="rounded-full bg-brand px-1.5 text-[11px] font-extrabold leading-5 text-white">{badges[p.id]}</span>}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </nav>
  );
  const totalBadges = Object.values(badges).reduce((a, b) => a + b, 0);

  return (
    <div className="min-h-dvh bg-surface">
      <header className="pt-safe sticky top-0 z-40 border-b border-line bg-white/95 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-[1440px] items-center gap-3 px-4 sm:px-6">
          <Logo />
          <span className="rounded-lg bg-ink px-2 py-1 text-xs font-extrabold uppercase tracking-wider text-white">{level}</span>
          {backend.isDemo && <span className="hidden rounded-lg bg-amber-100 px-2 py-1 text-xs font-bold text-amber-900 sm:inline">Demo data</span>}
          <button type="button" onClick={() => setMenuOpen(true)} className="ml-auto inline-flex min-h-11 items-center gap-2 rounded-xl border border-line px-3 text-sm font-bold lg:hidden" aria-haspopup="dialog">
            <page.icon className="size-4" /> {page.label}
            {totalBadges > 0 && <span className="rounded-full bg-brand px-1.5 text-[11px] font-extrabold leading-5 text-white">{totalBadges}</span>}
            <ChevronDown className="size-4 opacity-60" />
          </button>
          <Link to="/" className="inline-flex min-h-11 items-center gap-1.5 rounded-xl px-3 text-sm font-bold text-ink-muted hover:bg-surface-2 hover:text-ink lg:ml-auto">
            <ArrowLeft className="size-4" /> <span className="hidden sm:inline">Customer site</span>
          </Link>
        </div>
      </header>
      <SosBanner alerts={data.sos} run={run} />

      <div className="mx-auto flex max-w-[1440px] gap-8 px-4 sm:px-6">
        <aside className="sticky top-16 hidden h-[calc(100dvh-4rem)] w-60 shrink-0 overflow-y-auto py-6 lg:block">
          <Nav />
          <p className="mt-6 px-3 text-xs text-ink-soft">Signed in as {profile.fullName}</p>
        </aside>

        <main className="min-w-0 flex-1 py-6 pb-16">
          <div className="mb-5">
            <h1 className="text-2xl font-extrabold tracking-tight">{page.label}</h1>
            <p className="mt-0.5 text-sm text-ink-soft">{page.description}</p>
          </div>
          {loading ? (
            <div className="flex justify-center py-20"><Loader2 className="size-8 animate-spin text-ink-soft" /></div>
          ) : (
            <>
              {page.id === 'overview' && <OverviewPanel data={data} run={run} onMessage={openThread} />}
              {page.id === 'map' && <LiveMapPanel data={data} onOpenRide={() => go('rides')} />}
              {page.id === 'rides' && <RidesPanel rides={data.rides} drivers={data.drivers} ratings={data.ratings} surge={data.surge} customers={data.customers} run={run} onMessage={(id) => openThread(id)} />}
              {page.id === 'schedule' && <SchedulePanel rides={data.rides} bookings={data.bookings} drivers={data.drivers} run={run} />}
              {page.id === 'bookings' && <BookingsPanel bookings={data.bookings} run={run} onMessage={openThread} />}
              {page.id === 'calendar' && <FleetPanel cars={data.cars} bookings={data.bookings} blocks={data.blocks} run={run} />}
              {page.id === 'users' && <CustomersPanel customers={data.customers} bookings={data.bookings} rides={data.rides} run={run} onMessage={(id) => openThread(id)} />}
              {page.id === 'drivers' && <DriversPanel rides={data.rides} isManager={isManager} run={run} onMessage={(id) => openThread(id)} />}
              {page.id === 'verification' && <VerificationPanel run={run} />}
              {page.id === 'inbox' && <InboxPanel messages={data.messages} customers={data.customers} selected={thread} onSelect={setThread} run={run} />}
              {page.id === 'vehicles' && <VehiclesPanel cars={data.cars} run={run} />}
              {page.id === 'zones' && <ZonesPanel canEdit={isManager} run={run} />}
              {page.id === 'tolls' && <TollsPanel canEdit={isManager} run={run} />}
              {page.id === 'promos' && <PromosPanel promos={data.promos} customers={data.customers} run={run} />}
              {page.id === 'analytics' && <AnalyticsPanel data={data} />}
              {page.id === 'broadcasts' && <BroadcastsPanel customers={data.customers} promos={data.promos} canSend={isManager} run={run} />}
              {page.id === 'experience' && <ExperiencePanel data={data} run={run} onMessage={openThread} />}
              {page.id === 'reviews' && <ReviewsPanel reviews={data.reviews} cars={data.cars} run={run} />}
              {page.id === 'notifications' && <OutboxPanel outbox={data.outbox} />}
              {page.id === 'team' && <TeamPanel users={data.customers} meId={data.customers.find((c) => c.email === profile.email)?.id ?? profile.id} isAdmin={isAdmin} run={run} />}
              {page.id === 'settings' && <SettingsPanel isAdmin={isAdmin} run={run} />}
            </>
          )}
        </main>
      </div>

      <Sheet open={menuOpen} onClose={() => setMenuOpen(false)} title="Go to" size="sm"><Nav /></Sheet>
      <Toaster />
    </div>
  );
};

export default AdminScreen;

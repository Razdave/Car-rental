import React, { useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import type { Booking, Ride } from '../../types/car';
import { managementStatusOf } from '../../lib/backend';
import { formatNaira } from '../../utils/currency';
import { Button, cn } from '../ui/Button';
import { Card, SectionLabel } from '../ui/Layout';
import { Stat } from './AdminParts';
import type { AdminData } from './useAdminData';

type Range = 7 | 30 | 90;
// Categorical slots 1–2 of the validated reference palette (blue, orange) — passes CVD and contrast checks on white.
const SERIES = { rentals: '#2a78d6', rides: '#eb6834' } as const;
const LAGOS = 'Africa/Lagos';
const dayKey = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: LAGOS });
const shortDay = (key: string) => new Date(`${key}T12:00:00+01:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

const rideRevenue = (r: Ride) => (r.status === 'completed' || r.paymentStatus === 'paid' ? (r.paymentStatus === 'refunded' ? 0 : r.totalAmount) : 0);
const bookingRevenue = (b: Booking) => (['paid', 'authorized'].includes(b.paymentStatus ?? 'paid') ? b.totalAmount : 0);

function toCsv(rows: Array<Record<string, string | number>>) {
  if (!rows.length) return '';
  const head = Object.keys(rows[0]);
  const esc = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
  return [head.join(','), ...rows.map((r) => head.map((h) => esc(r[h] ?? '')).join(','))].join('\n');
}
function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  URL.revokeObjectURL(url);
}

/** Stacked daily revenue: rentals + rides, with a hover tooltip per day. */
const RevenueChart: React.FC<{ days: Array<{ key: string; rentals: number; rides: number }> }> = ({ days }) => {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...days.map((d) => d.rentals + d.rides));
  const nice = 10 ** Math.floor(Math.log10(max));
  const top = Math.ceil(max / nice) * nice;
  const W = 720, H = 220, padL = 56, padB = 24, plotW = W - padL - 8, plotH = H - padB - 8;
  const bw = plotW / days.length;
  const barW = Math.max(2, bw - 2); // 2px surface gap between adjacent bars
  const y = (v: number) => 8 + plotH - (v / top) * plotH;
  const ticks = [0, top / 2, top];
  const h = hover !== null ? days[hover] : null;
  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-56 w-full" role="img" aria-label="Revenue per day, rentals and rides" onMouseLeave={() => setHover(null)}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={padL} x2={W - 8} y1={y(t)} y2={y(t)} stroke="#e5e5e8" strokeWidth={1} />
            <text x={padL - 8} y={y(t) + 4} textAnchor="end" className="fill-ink-soft text-[11px]">{t >= 1e6 ? `₦${t / 1e6}m` : t >= 1e3 ? `₦${t / 1e3}k` : `₦${t}`}</text>
          </g>
        ))}
        {days.map((d, i) => {
          const x = padL + i * bw + 1;
          const rentTop = y(d.rentals);
          const rideTop = y(d.rentals + d.rides);
          const showLabel = days.length <= 14 || i % Math.ceil(days.length / 10) === 0;
          return (
            <g key={d.key} onMouseEnter={() => setHover(i)}>
              <rect x={padL + i * bw} y={8} width={bw} height={plotH} fill="transparent" />
              {d.rentals > 0 && <rect x={x} y={rentTop} width={barW} height={y(0) - rentTop} fill={SERIES.rentals} rx={d.rides ? 0 : 4} />}
              {d.rides > 0 && <rect x={x} y={rideTop} width={barW} height={Math.max(0, rentTop - rideTop - (d.rentals ? 2 : 0))} fill={SERIES.rides} rx={4} />}
              {hover === i && <rect x={padL + i * bw} y={8} width={bw} height={plotH} fill="#0b0b0b" fillOpacity={0.04} />}
              {showLabel && <text x={x + barW / 2} y={H - 6} textAnchor="middle" className="fill-ink-soft text-[10px]">{shortDay(d.key)}</text>}
            </g>
          );
        })}
        <line x1={padL} x2={W - 8} y1={y(0)} y2={y(0)} stroke="#c9c9ce" strokeWidth={1} />
      </svg>
      {h && (
        <div className="pointer-events-none absolute top-0 rounded-xl border border-line bg-white px-3 py-2 text-xs shadow-lift" style={{ left: `${Math.min(72, ((hover! + 0.5) / days.length) * 100)}%` }}>
          <p className="font-bold">{shortDay(h.key)}</p>
          <p className="flex items-center gap-1.5"><span className="size-2 rounded-sm" style={{ background: SERIES.rentals }} /> Rentals {formatNaira(h.rentals)}</p>
          <p className="flex items-center gap-1.5"><span className="size-2 rounded-sm" style={{ background: SERIES.rides }} /> Rides {formatNaira(h.rides)}</p>
          <p className="mt-0.5 font-bold">Total {formatNaira(h.rentals + h.rides)}</p>
        </div>
      )}
    </div>
  );
};

/** Reports for a period: revenue, volumes, cancellations, ratings, drivers, cars, areas and promo codes. */
export const AnalyticsPanel: React.FC<{ data: AdminData }> = ({ data }) => {
  const [range, setRange] = useState<Range>(30);
  const since = Date.now() - range * 86400000;
  const rides = data.rides.filter((r) => Date.parse(r.scheduledAt) >= since && Date.parse(r.scheduledAt) <= Date.now() + 86400000);
  const bookings = data.bookings.filter((b) => Date.parse(b.createdAt) >= since);

  const days = useMemo(() => {
    const keys: string[] = [];
    for (let i = range - 1; i >= 0; i--) keys.push(dayKey(new Date(Date.now() - i * 86400000).toISOString()));
    const map = new Map(keys.map((k) => [k, { key: k, rentals: 0, rides: 0 }]));
    for (const b of bookings) { const d = map.get(dayKey(b.createdAt)); if (d) d.rentals += bookingRevenue(b); }
    for (const r of rides) { const d = map.get(dayKey(r.scheduledAt)); if (d) d.rides += rideRevenue(r); }
    return [...map.values()];
  }, [rides, bookings, range]);

  const rentalRevenue = bookings.reduce((s, b) => s + bookingRevenue(b), 0);
  const ridesRevenue = rides.reduce((s, r) => s + rideRevenue(r), 0);
  const completedRides = rides.filter((r) => r.status === 'completed');
  const cancelledRides = rides.filter((r) => r.status === 'cancelled');
  const noDriver = cancelledRides.filter((r) => r.cancelledBy === 'system').length;
  const ratings = data.ratings.filter((x) => rides.some((r) => r.id === x.rideId));
  const avgRating = ratings.length ? ratings.reduce((s, x) => s + x.rating, 0) / ratings.length : null;
  const accepted = rides.filter((r) => r.acceptedAt);
  const avgAcceptMin = accepted.length ? accepted.reduce((s, r) => s + (Date.parse(r.acceptedAt!) - Date.parse(r.createdAt)) / 60000, 0) / accepted.length : null;
  const bookingCancelRate = bookings.length ? bookings.filter((b) => managementStatusOf(b) === 'cancelled').length / bookings.length : 0;

  const topDrivers = useMemo(() => {
    const m = new Map<string, { name: string; rides: number; revenue: number; ratings: number[] }>();
    for (const r of completedRides) {
      if (!r.driverId) continue;
      const e = m.get(r.driverId) ?? { name: r.driverName ?? 'Driver', rides: 0, revenue: 0, ratings: [] };
      e.rides++;
      e.revenue += rideRevenue(r);
      const rt = data.ratings.find((x) => x.rideId === r.id);
      if (rt) e.ratings.push(rt.rating);
      m.set(r.driverId, e);
    }
    return [...m.values()].sort((a, b) => b.revenue - a.revenue).slice(0, 8);
  }, [completedRides, data.ratings]);
  const topCars = useMemo(() => {
    const m = new Map<string, { name: string; bookings: number; revenue: number }>();
    for (const b of bookings) {
      const e = m.get(b.carId) ?? { name: b.car.name, bookings: 0, revenue: 0 };
      e.bookings++;
      e.revenue += bookingRevenue(b);
      m.set(b.carId, e);
    }
    return [...m.values()].sort((a, b) => b.revenue - a.revenue).slice(0, 8);
  }, [bookings]);
  const byArea = useMemo(() => {
    const m = new Map<string, { rides: number; revenue: number }>();
    for (const r of rides) {
      const k = r.zoneName ?? 'No area';
      const e = m.get(k) ?? { rides: 0, revenue: 0 };
      e.rides++;
      e.revenue += rideRevenue(r);
      m.set(k, e);
    }
    return [...m.entries()].sort((a, b) => b[1].revenue - a[1].revenue);
  }, [rides]);
  const promoUse = useMemo(() => {
    const m = new Map<string, { uses: number; discount: number }>();
    for (const r of rides) if (r.promoCode) { const e = m.get(r.promoCode) ?? { uses: 0, discount: 0 }; e.uses++; e.discount += r.discount; m.set(r.promoCode, e); }
    for (const b of bookings) if (b.discount > 0) { const k = 'Rental discounts'; const e = m.get(k) ?? { uses: 0, discount: 0 }; e.uses++; e.discount += b.discount; m.set(k, e); }
    return [...m.entries()].sort((a, b) => b[1].discount - a[1].discount);
  }, [rides, bookings]);

  const exportCsv = () => {
    download(`aurevon-rides-${range}d.csv`, toCsv(rides.map((r) => ({
      id: r.id, scheduled: r.scheduledAt, status: r.status, class: r.rideClassName, area: r.zoneName ?? '', customer: r.customerName, driver: r.driverName ?? '',
      hours: r.hours, surge: r.surgeMultiplier, base: r.baseAmount, pickup_fee: r.pickupFee, tolls: r.tollAmount, tax: r.taxAmount, discount: r.discount,
      promo: r.promoCode ?? '', total: r.totalAmount, payment: r.paymentStatus, method: r.paymentMethod ?? '', booked_via: r.bookedVia
    }))));
    download(`aurevon-rentals-${range}d.csv`, toCsv(bookings.map((b) => ({
      id: b.id, created: b.createdAt, pickup: `${b.pickupDate} ${b.pickupTime}`, return: `${b.returnDate} ${b.returnTime}`, car: b.car.name,
      customer: b.driverInfo.fullName, status: managementStatusOf(b), base: b.basePrice, tax: b.taxAmount, discount: b.discount, total: b.totalAmount, payment: b.paymentStatus ?? ''
    }))));
  };

  const pct = (n: number) => `${Math.round(n * 100)}%`;
  const Table: React.FC<{ head: string[]; rows: React.ReactNode[][]; empty: string }> = ({ head, rows, empty }) => (
    <Card className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead><tr className="border-b border-line text-left text-xs uppercase tracking-wider text-ink-soft">{head.map((h, i) => <th key={h} className={cn('px-4 py-2.5 font-bold', i > 0 && 'text-right')}>{h}</th>)}</tr></thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={head.length} className="px-4 py-4 text-ink-soft">{empty}</td></tr>}
          {rows.map((r, i) => <tr key={i} className="border-b border-line last:border-0">{r.map((c, j) => <td key={j} className={cn('px-4 py-2.5', j > 0 && 'text-right tabular-nums', j === 0 && 'font-semibold')}>{c}</td>)}</tr>)}
        </tbody>
      </table>
    </Card>
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex gap-1 rounded-2xl bg-surface-2 p-1" role="radiogroup" aria-label="Period">
          {([7, 30, 90] as Range[]).map((r) => (
            <button key={r} type="button" role="radio" aria-checked={range === r} onClick={() => setRange(r)}
              className={cn('min-h-10 rounded-xl px-4 text-sm font-bold', range === r ? 'bg-white text-ink shadow-sm' : 'text-ink-muted')}>
              Last {r} days
            </button>
          ))}
        </div>
        <Button size="sm" variant="secondary" className="ml-auto" onClick={exportCsv}><Download className="size-4" /> Export CSV</Button>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Revenue" value={formatNaira(rentalRevenue + ridesRevenue)} hint={`Rentals ${formatNaira(rentalRevenue)} · rides ${formatNaira(ridesRevenue)}`} />
        <Stat label="Rides completed" value={completedRides.length} hint={`${rides.length} requested · avg ${completedRides.length ? formatNaira(Math.round(ridesRevenue / completedRides.length)) : '—'}`} />
        <Stat label="Rentals booked" value={bookings.length} hint={`${pct(bookingCancelRate)} cancelled`} />
        <Stat label="Ride rating" value={avgRating ? `${avgRating.toFixed(2)} ★` : '—'} hint={`${ratings.length} ratings`} />
        <Stat label="Ride cancellations" value={rides.length ? pct(cancelledRides.length / rides.length) : '—'} hint={`${noDriver} had no driver`} />
        <Stat label="Time to accept" value={avgAcceptMin === null ? '—' : `${Math.round(avgAcceptMin)} min`} hint="Request → driver accepted" />
        <Stat label="Booked by staff" value={rides.filter((r) => r.bookedVia === 'staff').length} hint="Manual dispatch" />
        <Stat label="Tolls passed on" value={formatNaira(rides.reduce((s, r) => s + r.tollAmount, 0))} />
      </div>

      <Card className="p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <p className="font-bold">Revenue per day</p>
          <div className="flex gap-4 text-sm text-ink-muted" aria-label="Legend">
            <span className="flex items-center gap-1.5"><span className="size-3 rounded-sm" style={{ background: SERIES.rentals }} /> Rentals</span>
            <span className="flex items-center gap-1.5"><span className="size-3 rounded-sm" style={{ background: SERIES.rides }} /> Rides</span>
          </div>
        </div>
        <RevenueChart days={days} />
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer font-bold text-ink-muted">Show as table</summary>
          <div className="mt-2 max-h-64 overflow-y-auto">
            <table className="w-full"><tbody>{days.filter((d) => d.rentals + d.rides).map((d) => (
              <tr key={d.key} className="border-b border-line"><td className="py-1.5">{shortDay(d.key)}</td><td className="text-right">{formatNaira(d.rentals)}</td><td className="text-right">{formatNaira(d.rides)}</td></tr>
            ))}</tbody></table>
          </div>
        </details>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <section><SectionLabel>Top drivers</SectionLabel>
          <Table head={['Driver', 'Rides', 'Revenue', 'Rating']} empty="No completed rides in this period."
            rows={topDrivers.map((d) => [d.name, d.rides, formatNaira(d.revenue), d.ratings.length ? `${(d.ratings.reduce((a, b) => a + b, 0) / d.ratings.length).toFixed(1)} ★` : '—'])} />
        </section>
        <section><SectionLabel>Top rental cars</SectionLabel>
          <Table head={['Car', 'Bookings', 'Revenue']} empty="No rentals in this period." rows={topCars.map((c) => [c.name, c.bookings, formatNaira(c.revenue)])} />
        </section>
        <section><SectionLabel>Rides by area</SectionLabel>
          <Table head={['Area', 'Rides', 'Revenue']} empty="No rides in this period." rows={byArea.map(([k, v]) => [k, v.rides, formatNaira(v.revenue)])} />
        </section>
        <section><SectionLabel>Promotions</SectionLabel>
          <Table head={['Code', 'Uses', 'Discount given']} empty="No discounts in this period." rows={promoUse.map(([k, v]) => [k, v.uses, formatNaira(v.discount)])} />
        </section>
      </div>
      <p className="text-xs text-ink-soft">Based on the latest 500 rides and bookings loaded in the dashboard. Ride revenue counts completed or paid rides, minus refunds.</p>
    </div>
  );
};

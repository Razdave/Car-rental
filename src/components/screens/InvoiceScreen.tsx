import React, { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { FileX, Loader2, Printer } from 'lucide-react';
import type { Booking, Ride } from '../../types/car';
import { backend } from '../../lib/backend';
import { formatDate } from '../../lib/dates';
import { bookingDurationLabel } from '../../lib/pricing';
import { formatRideTime, formatSurge } from '../../lib/rides';
import { useAppState } from '../../state/AppState';
import { formatNaira } from '../../utils/currency';
import { Button, cn } from '../ui/Button';
import { Container, DetailHeader, EmptyState } from '../ui/Layout';

/**
 * Who issues the invoice. Replace with your registered business name, address, RC number and TIN
 * before using these invoices for tax purposes.
 */
export const BUSINESS = {
  name: 'Aurevon',
  address: ['Marian Road', 'Calabar, Cross River State', 'Nigeria'],
  email: 'bookings@aurevon.example',
  registration: ''
};

interface Line { label: string; detail?: string; amount: number }
interface InvoiceData {
  number: string;
  issued: string;
  billTo: { name: string; email: string; phone: string };
  title: string;
  service: string[];
  lines: Line[];
  total: number;
  status: 'Paid' | 'Unpaid' | 'Refunded' | 'Cancelled';
  paidNote?: string;
  footnote?: string;
}

const statusOf = (payment: string | undefined, cancelled: boolean): InvoiceData['status'] =>
  payment === 'refunded' ? 'Refunded' : payment === 'paid' ? 'Paid' : cancelled ? 'Cancelled' : 'Unpaid';

function rideInvoice(r: Ride): InvoiceData {
  return {
    number: `INV-${r.id}`,
    issued: r.completedAt ?? r.createdAt,
    billTo: { name: r.customerName, email: r.customerEmail, phone: r.customerPhone },
    title: r.serviceName ?? 'Chauffeur ride',
    service: [
      `${r.rideClassName}${r.driverName ? ` · driver ${r.driverName}` : ''}`,
      `${r.pickupAddress} → ${r.dropoffAddress}`,
      `${r.isAsap ? 'Requested' : 'Scheduled'} ${formatRideTime(r.scheduledAt)} · ${r.hours} h · ${r.passengers} passenger${r.passengers > 1 ? 's' : ''}`
    ],
    lines: [
      { label: 'Chauffeur service', detail: `${formatNaira(r.unitPrice)}/h × ${r.hours} h${r.surgeMultiplier > 1 ? ` × ${formatSurge(r.surgeMultiplier).slice(1)} demand` : ''}`, amount: r.baseAmount },
      ...(r.pickupFee ? [{ label: 'Pickup fee', detail: r.zoneName ?? undefined, amount: r.pickupFee }] : []),
      { label: 'Tax (8%)', amount: r.taxAmount },
      ...(r.discount ? [{ label: `Promo ${r.promoCode ?? ''}`.trim(), amount: -r.discount }] : []),
      ...r.tolls.map((t) => ({ label: `Toll: ${t.name}`, detail: 'Passed on at cost', amount: t.amount }))
    ],
    total: r.totalAmount,
    status: statusOf(r.paymentStatus, r.status === 'cancelled'),
    paidNote: r.paidAt ? `Paid ${formatRideTime(r.paidAt)}${r.paymentMethod ? ` · ${r.paymentMethod}` : ''}` : undefined
  };
}

function bookingInvoice(b: Booking): InvoiceData {
  const extrasTotal = b.totalAmount + b.discount - b.taxAmount - b.basePrice;
  const cancelled = b.status === 'cancelled';
  return {
    number: `INV-${b.id}`,
    issued: b.createdAt,
    billTo: { name: b.driverInfo.fullName, email: b.driverInfo.email, phone: b.driverInfo.phone },
    title: 'Car rental',
    service: [
      `${b.car.name}${b.packageName ? ` · ${b.packageName}` : ''}`,
      `${formatDate(b.pickupDate)} ${b.pickupTime} → ${formatDate(b.returnDate)} ${b.returnTime} (${bookingDurationLabel(b)})`,
      `${b.pickupLocation}${b.returnLocation !== b.pickupLocation ? ` → ${b.returnLocation}` : ''}`
    ],
    lines: [
      { label: b.packageName ? `Package: ${b.packageName}` : 'Rental', detail: bookingDurationLabel(b), amount: b.basePrice },
      ...(extrasTotal > 0 ? [{ label: 'Add-ons', detail: b.extraServices.map((e) => e.name).join(', '), amount: extrasTotal }] : []),
      { label: 'Tax (8%)', amount: b.taxAmount },
      ...(b.discount ? [{ label: 'Discount', amount: -b.discount }] : [])
    ],
    total: b.totalAmount,
    status: statusOf(b.paymentStatus ?? 'paid', cancelled),
    footnote: b.depositAmount ? `A refundable security deposit of ${formatNaira(b.depositAmount)} is charged separately and isn’t part of this invoice.` : undefined
  };
}

/** Printable invoice for a ride or a rental (/invoice/ride/:id, /invoice/booking/:id). Print → Save as PDF. */
export const InvoiceScreen: React.FC = () => {
  const { kind, id } = useParams();
  const { rides, bookings, isStaff, authReady } = useAppState();
  const [data, setData] = useState<InvoiceData | null | undefined>(undefined);

  useEffect(() => {
    if (!authReady) return;
    const find = async () => {
      if (kind === 'ride') {
        const r = rides.find((x) => x.id === id) ?? (isStaff ? (await backend.admin.listRides()).find((x) => x.id === id) : undefined);
        return r ? rideInvoice(r) : null;
      }
      if (kind === 'booking') {
        const b = bookings.find((x) => x.id === id) ?? (isStaff ? (await backend.admin.listBookings()).find((x) => x.id === id) : undefined);
        return b ? bookingInvoice(b) : null;
      }
      return null;
    };
    void find().then(setData).catch(() => setData(null));
  }, [authReady, kind, id, rides, bookings, isStaff]);

  if (data === undefined) return <div className="flex justify-center py-20"><Loader2 className="size-8 animate-spin text-ink-soft" /></div>;
  if (data === null) {
    return (
      <>
        <DetailHeader fallback="/" title="Invoice" />
        <Container className="max-w-md py-10">
          <EmptyState icon={<FileX className="size-7" />} title="Invoice not found" description="Sign in with the account that made this booking or ride." />
        </Container>
      </>
    );
  }

  return (
    <>
      <div className="print:hidden">
        <DetailHeader fallback={kind === 'ride' ? `/rides/${id}` : `/bookings/${id}`} title="Invoice" actions={<Button size="sm" variant="dark" onClick={() => window.print()}><Printer className="size-4" /> Print / PDF</Button>} />
      </div>
      <Container className="max-w-3xl py-6 print:max-w-none print:p-0">
        <article className="rounded-3xl border border-line bg-white p-6 shadow-card sm:p-10 print:rounded-none print:border-0 print:shadow-none">
          <header className="flex flex-wrap items-start justify-between gap-6">
            <div>
              <p className="text-2xl font-extrabold tracking-tight">{BUSINESS.name}</p>
              {BUSINESS.address.map((l) => <p key={l} className="text-sm text-ink-muted">{l}</p>)}
              <p className="text-sm text-ink-muted">{BUSINESS.email}</p>
              {BUSINESS.registration && <p className="text-sm text-ink-muted">{BUSINESS.registration}</p>}
            </div>
            <div className="text-right">
              <p className="text-xs font-bold uppercase tracking-wider text-ink-soft">Invoice</p>
              <p className="font-mono text-lg font-extrabold">{data.number}</p>
              <p className="text-sm text-ink-muted">Issued {new Date(data.issued).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}</p>
              <span className={cn('mt-2 inline-block rounded-full px-3 py-1 text-xs font-extrabold uppercase tracking-wider',
                data.status === 'Paid' ? 'bg-emerald-50 text-emerald-700' : data.status === 'Unpaid' ? 'bg-amber-50 text-amber-800' : 'bg-surface-2 text-ink-muted')}>
                {data.status}
              </span>
            </div>
          </header>

          <section className="mt-8 grid gap-6 sm:grid-cols-2">
            <div>
              <p className="text-xs font-bold uppercase tracking-wider text-ink-soft">Billed to</p>
              <p className="mt-1 font-bold">{data.billTo.name}</p>
              {data.billTo.email && <p className="text-sm text-ink-muted">{data.billTo.email}</p>}
              {data.billTo.phone && <p className="text-sm text-ink-muted">{data.billTo.phone}</p>}
            </div>
            <div>
              <p className="text-xs font-bold uppercase tracking-wider text-ink-soft">{data.title}</p>
              {data.service.map((l) => <p key={l} className="mt-1 text-sm">{l}</p>)}
            </div>
          </section>

          <table className="mt-8 w-full text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs uppercase tracking-wider text-ink-soft">
                <th className="py-2 font-bold">Description</th>
                <th className="py-2 text-right font-bold">Amount</th>
              </tr>
            </thead>
            <tbody>
              {data.lines.map((l) => (
                <tr key={l.label} className="border-b border-line">
                  <td className="py-3"><p className="font-semibold">{l.label}</p>{l.detail && <p className="text-ink-soft">{l.detail}</p>}</td>
                  <td className={cn('py-3 text-right font-semibold', l.amount < 0 && 'text-emerald-700')}>{l.amount < 0 ? '−' : ''}{formatNaira(Math.abs(l.amount))}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td className="pt-4 text-base font-extrabold">Total (NGN)</td>
                <td className="pt-4 text-right text-xl font-extrabold">{formatNaira(data.total)}</td>
              </tr>
            </tfoot>
          </table>
          {data.paidNote && <p className="mt-4 text-sm text-ink-muted">{data.paidNote}</p>}
          {data.footnote && <p className="mt-2 text-sm text-ink-muted">{data.footnote}</p>}
          <p className="mt-10 text-xs text-ink-soft">Thank you for choosing {BUSINESS.name}. Questions about this invoice? Message us in the app.</p>
        </article>
      </Container>
    </>
  );
};

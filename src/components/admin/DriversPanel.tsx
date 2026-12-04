import React, { useEffect, useState } from 'react';
import { CheckCircle2, FileText, MessageSquare, Phone, Search, ShieldAlert, Star, UserX, XCircle } from 'lucide-react';
import type { DriverDetail, DriverDocKind, DriverDocument, Ride } from '../../types/car';
import { backend } from '../../lib/backend';
import { formatNaira } from '../../utils/currency';
import { Button, cn } from '../ui/Button';
import { Card, EmptyState } from '../ui/Layout';
import { Sheet } from '../ui/Sheet';
import { Pill } from './AdminParts';
import { DeactivateSheet } from './UserActions';

export const DOC_LABEL: Record<DriverDocKind, string> = {
  licence: 'Driving licence',
  vehicle_registration: 'Vehicle registration',
  insurance: 'Insurance certificate',
  roadworthiness: 'Roadworthiness certificate'
};
const KINDS = Object.keys(DOC_LABEL) as DriverDocKind[];
const today = () => new Date().toISOString().slice(0, 10);

export const docState = (docs: DriverDocument[]) => {
  const approved = KINDS.filter((k) => docs.some((d) => d.kind === k && d.status === 'approved' && (!d.expiry || d.expiry >= today()))).length;
  const pending = docs.filter((d) => d.status === 'pending').length;
  const rejected = docs.filter((d) => d.status === 'rejected').length;
  return { approved, pending, rejected, ok: approved === KINDS.length };
};

const DocPreview: React.FC<{ refId: string }> = ({ refId }) => {
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (refId) void backend.verificationDocUrl(refId).then(setUrl).catch(() => setUrl(''));
  }, [refId]);
  if (!refId) return <span className="text-xs text-ink-soft">No file (demo)</span>;
  const pdf = refId.endsWith('.pdf') || url.startsWith('data:application/pdf');
  return (
    <a href={url} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-xl border border-line">
      {pdf || !url ? <span className="flex h-20 items-center justify-center gap-2 text-sm font-bold"><FileText className="size-4" /> Open file</span> : <img src={url} alt="Document" className="h-24 w-full object-cover" />}
    </a>
  );
};

/** Driver roster: status, rating, vehicle, documents (review), earnings, deactivate. */
export const DriversPanel: React.FC<{
  rides: Ride[];
  isManager: boolean;
  run: (action: () => Promise<unknown>, success?: string) => Promise<boolean>;
  onMessage: (id: string) => void;
}> = ({ rides, isManager, run, onMessage }) => {
  const [drivers, setDrivers] = useState<DriverDetail[]>([]);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'online' | 'docs' | 'deactivated'>('all');
  const [open, setOpen] = useState<DriverDetail | null>(null);
  const [rejecting, setRejecting] = useState<DriverDocKind | null>(null);
  const [reason, setReason] = useState('');
  const [deactivating, setDeactivating] = useState<DriverDetail | null>(null);

  const load = () => backend.admin.listDriverDetails().then((d) => {
    setDrivers(d);
    setOpen((cur) => (cur ? d.find((x) => x.id === cur.id) ?? null : null));
  }).catch(() => {});
  useEffect(() => {
    void load();
    return backend.admin.onChange(() => void load());
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (fn: () => Promise<unknown>, msg?: string) => {
    const ok = await run(fn, msg);
    await load();
    return ok;
  };
  const q = query.trim().toLowerCase();
  const list = drivers
    .filter((d) => filter === 'all' ? !d.deactivated : filter === 'online' ? d.online && !d.deactivated : filter === 'docs' ? docState(d.documents).pending > 0 : d.deactivated)
    .filter((d) => !q || [d.fullName, d.phone, d.email, d.vehicle].some((v) => v.toLowerCase().includes(q)));
  const stats = (id: string) => {
    const mine = rides.filter((r) => r.driverId === id);
    const done = mine.filter((r) => r.status === 'completed');
    return { done: done.length, revenue: done.reduce((s, r) => s + r.totalAmount, 0), active: mine.filter((r) => r.status === 'accepted' || r.status === 'in_progress').length };
  };
  const awaiting = drivers.filter((d) => docState(d.documents).pending > 0).length;

  return (
    <div>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="flex gap-1 overflow-x-auto no-scrollbar">
          {([['all', 'Active'], ['online', 'Online now'], ['docs', `Documents to review${awaiting ? ` (${awaiting})` : ''}`], ['deactivated', 'Deactivated']] as const).map(([id, label]) => (
            <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}
              className={cn('min-h-11 shrink-0 rounded-xl px-3.5 text-sm font-bold', filter === id ? 'bg-ink text-white' : 'bg-white text-ink-muted hover:text-ink')}>
              {label}
            </button>
          ))}
        </div>
        <label className="relative block sm:ml-auto sm:w-72">
          <span className="sr-only">Search drivers</span>
          <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-ink-soft" />
          <input className="field pl-10" placeholder="Name, phone, plate" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
      </div>
      <p className="mt-2 text-sm text-ink-soft">To add a driver, they sign in once; then an admin makes them a driver in Users.</p>

      <div className="mt-4 grid gap-3 lg:grid-cols-2">
        {list.length === 0 && <div className="lg:col-span-2"><EmptyState icon={<UserX className="size-7" />} title="No drivers here" description="Try another filter." /></div>}
        {list.map((d) => {
          const s = stats(d.id);
          const docs = docState(d.documents);
          return (
            <button key={d.id} type="button" onClick={() => setOpen(d)} className="rounded-3xl border border-line bg-white p-4 text-left shadow-card hover:shadow-lift">
              <div className="flex items-start gap-3">
                <span className="relative flex size-12 shrink-0 items-center justify-center rounded-full bg-surface-2 font-extrabold">
                  {d.fullName.split(' ').map((w) => w[0]).slice(0, 2).join('')}
                  <span className={cn('absolute -right-0.5 -top-0.5 size-3.5 rounded-full ring-2 ring-white', d.online ? 'bg-emerald-500' : 'bg-line')} aria-label={d.online ? 'Online' : 'Offline'} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate font-bold">{d.fullName}</span>
                    {d.deactivated ? <Pill className="bg-brand-soft text-brand">Deactivated</Pill>
                      : docs.ok ? <Pill className="bg-emerald-50 text-emerald-700">Documents OK</Pill>
                      : docs.pending ? <Pill className="bg-sky-50 text-sky-700">{docs.pending} to review</Pill>
                      : <Pill className="bg-amber-50 text-amber-800">{docs.approved}/4 approved</Pill>}
                  </span>
                  <span className="block truncate text-sm text-ink-muted">{d.vehicle || 'No vehicle on file'}</span>
                  <span className="block text-sm text-ink-soft">{d.phone || d.email}</span>
                </span>
              </div>
              <div className="mt-3 grid grid-cols-3 gap-2 border-t border-line pt-3 text-center text-sm">
                <span><span className="block font-extrabold">{d.ratingAvg ? `${d.ratingAvg.toFixed(1)}★` : '—'}</span><span className="text-xs text-ink-soft">{d.ratingCount} ratings</span></span>
                <span><span className="block font-extrabold">{s.done}</span><span className="text-xs text-ink-soft">rides{s.active ? ` · ${s.active} active` : ''}</span></span>
                <span><span className="block font-extrabold">{formatNaira(s.revenue)}</span><span className="text-xs text-ink-soft">fares</span></span>
              </div>
            </button>
          );
        })}
      </div>

      <Sheet open={open !== null} onClose={() => setOpen(null)} title={open?.fullName ?? ''} description={open ? `${open.online ? 'Online' : 'Offline'} · ${open.vehicle || 'no vehicle on file'}` : undefined} size="lg">
        {open && (
          <div className="space-y-5">
            <div className="flex flex-wrap gap-2">
              {open.phone && <a href={`tel:${open.phone}`} className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-ink px-4 text-sm font-bold text-white"><Phone className="size-4" /> Call</a>}
              <Button size="sm" variant="secondary" onClick={() => { setOpen(null); onMessage(open.id); }}><MessageSquare className="size-4" /> Message</Button>
              {open.ratingAvg !== null && <span className="inline-flex min-h-11 items-center gap-1 text-sm font-bold"><Star className="size-4 fill-amber-400 text-amber-400" /> {open.ratingAvg.toFixed(2)} ({open.ratingCount})</span>}
              {isManager && (
                open.deactivated
                  ? <Button size="sm" variant="secondary" onClick={() => void act(() => backend.admin.setUserActive(open.id, true, ''), `${open.fullName} reactivated`)}>Reactivate</Button>
                  : <Button size="sm" variant="danger" onClick={() => setDeactivating(open)}><ShieldAlert className="size-4" /> Deactivate</Button>
              )}
            </div>
            <div>
              <p className="mb-2 text-sm font-bold text-ink-muted">Documents — drivers can go online only when all four are approved and in date</p>
              <div className="space-y-3">
                {KINDS.map((k) => {
                  const doc = open.documents.find((d) => d.kind === k);
                  const expired = doc?.expiry && doc.expiry < today();
                  return (
                    <div key={k} className="grid gap-3 rounded-2xl border border-line p-3 sm:grid-cols-[120px_1fr]">
                      {doc ? <DocPreview refId={doc.docRef} /> : <span className="flex h-20 items-center justify-center rounded-xl border border-dashed border-line text-xs text-ink-soft">Not uploaded</span>}
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-bold">{DOC_LABEL[k]}</p>
                          {doc && <Pill className={expired ? 'bg-brand-soft text-brand' : doc.status === 'approved' ? 'bg-emerald-50 text-emerald-700' : doc.status === 'rejected' ? 'bg-brand-soft text-brand' : 'bg-sky-50 text-sky-700'}>{expired ? 'expired' : doc.status}</Pill>}
                        </div>
                        {doc && <p className="text-sm text-ink-soft">{doc.number || 'No number'}{doc.expiry ? ` · expires ${new Date(doc.expiry).toLocaleDateString('en-GB')}` : ''} · sent {new Date(doc.submittedAt).toLocaleDateString('en-GB')}</p>}
                        {doc?.reason && <p className="text-sm text-brand">{doc.reason}</p>}
                        {doc && doc.status !== 'approved' && (
                          <div className="mt-2 flex gap-2">
                            <Button size="sm" variant="dark" onClick={() => void act(() => backend.admin.reviewDriverDocument(open.id, k, 'approved', ''), `${DOC_LABEL[k]} approved`)}><CheckCircle2 className="size-4" /> Approve</Button>
                            <Button size="sm" variant="danger" onClick={() => { setReason(''); setRejecting(k); }}><XCircle className="size-4" /> Reject</Button>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </Sheet>

      <Sheet open={rejecting !== null} onClose={() => setRejecting(null)} size="sm" title={`Reject ${rejecting ? DOC_LABEL[rejecting].toLowerCase() : ''}`} description="The driver is emailed this reason and can upload again."
        footer={<Button block onClick={async () => { if (open && rejecting && (await act(() => backend.admin.reviewDriverDocument(open.id, rejecting, 'rejected', reason), 'Document rejected — driver told why'))) setRejecting(null); }}>Reject document</Button>}>
        <textarea className="field min-h-24" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. The photo is blurred — the expiry date can’t be read" />
      </Sheet>
      <DeactivateSheet user={deactivating ? { id: deactivating.id, name: deactivating.fullName } : null} onClose={() => setDeactivating(null)} run={(fn, m) => act(fn, m)} />
    </div>
  );
};

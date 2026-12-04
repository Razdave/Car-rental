import React, { useEffect, useState } from 'react';
import { Pencil, Plus, TicketPercent } from 'lucide-react';
import type { Customer, PromoCode, ServiceZone } from '../../types/car';
import { AVAILABLE_LOCATIONS } from '../../data/cars';
import { backend } from '../../lib/backend';
import { formatNaira } from '../../utils/currency';
import { Field } from '../booking/BookingParts';
import { Button, cn } from '../ui/Button';
import { Card, EmptyState } from '../ui/Layout';
import { Sheet } from '../ui/Sheet';
import { Pill } from './AdminParts';

type Draft = Omit<PromoCode, 'uses'>;
const EMPTY: Draft = { code: '', kind: 'percent', value: 10, appliesTo: 'all', description: '', validFrom: null, validTo: null, maxUses: null, active: true, customerId: null, oncePerCustomer: false, zoneIds: null, locationIds: null };
const APPLIES: Record<PromoCode['appliesTo'], string> = { all: 'Rentals & rides', rentals: 'Rentals only', rides: 'Rides only' };
const day = (iso: string | null) => (iso ? iso.slice(0, 10) : '');

/** Promo codes for rentals and chauffeur rides. Codes never stack with rental packages. */
export const PromosPanel: React.FC<{ promos: PromoCode[]; customers: Customer[]; run: (action: () => Promise<unknown>, success?: string) => Promise<boolean> }> = ({ promos, customers, run }) => {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [zones, setZones] = useState<ServiceZone[]>([]);
  useEffect(() => { void backend.admin.listAllZones().then((z) => setZones(z.zones)).catch(() => {}); }, []);
  const toggleIn = (list: string[] | null, id: string) => {
    const next = (list ?? []).includes(id) ? (list ?? []).filter((x) => x !== id) : [...(list ?? []), id];
    return next.length ? next : null;
  };
  const [isNew, setIsNew] = useState(true);
  const now = new Date().toISOString();
  const live = (p: PromoCode) => p.active && (!p.validFrom || p.validFrom <= now) && (!p.validTo || p.validTo >= now) && (p.maxUses === null || p.uses < p.maxUses);

  const save = async () => {
    if (!draft) return;
    const ok = await run(() => backend.admin.savePromoCode(draft), `${draft.code.toUpperCase()} saved`);
    if (ok) setDraft(null);
  };

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink-muted">Customers enter codes at rental checkout or when requesting a ride. Usage limits are enforced on the server.</p>
        <Button size="sm" onClick={() => { setDraft({ ...EMPTY }); setIsNew(true); }}><Plus className="size-4" /> New code</Button>
      </div>
      {promos.length === 0 ? (
        <EmptyState icon={<TicketPercent className="size-7" />} title="No promo codes" description="Create one for a campaign, a partner or a loyal customer." />
      ) : (
        <Card className="divide-y divide-line overflow-hidden">
          {promos.map((p) => (
            <div key={p.code} className="flex flex-wrap items-center gap-3 p-4">
              <span className="font-mono text-base font-extrabold tracking-wider">{p.code}</span>
              <Pill className={live(p) ? 'bg-emerald-50 text-emerald-700' : 'bg-surface-2 text-ink-muted'}>{live(p) ? 'Live' : p.active ? 'Not live' : 'Off'}</Pill>
              <span className="min-w-0 flex-1 text-sm text-ink-muted">
                <span className="font-bold text-ink">{p.kind === 'percent' ? `${p.value}% off` : `${formatNaira(p.value)} off`}</span> · {APPLIES[p.appliesTo]}
                {p.customerId ? ` · for ${customers.find((c) => c.id === p.customerId)?.fullName ?? 'one customer'}` : ''}
                {p.oncePerCustomer ? ' · once per customer' : ''}
                {p.zoneIds ? ` · rides in ${p.zoneIds.map((id) => zones.find((z) => z.id === id)?.name ?? id).join(', ')}` : ''}
                {p.locationIds ? ` · rentals from ${p.locationIds.map((id) => AVAILABLE_LOCATIONS.find((l) => l.id === id)?.name ?? id).join(', ')}` : ''}
                {p.description ? ` · ${p.description}` : ''}
                <span className="block text-ink-soft">
                  Used {p.uses}{p.maxUses !== null ? ` / ${p.maxUses}` : ''}{p.validTo ? ` · ends ${new Date(p.validTo).toLocaleDateString('en-GB')}` : ''}
                </span>
              </span>
              <Button size="sm" variant="ghost" onClick={() => { const { uses: _u, ...d } = p; setDraft(d); setIsNew(false); }}><Pencil className="size-4" /> Edit</Button>
            </div>
          ))}
        </Card>
      )}

      <Sheet open={draft !== null} onClose={() => setDraft(null)} title={isNew ? 'New promo code' : `Edit ${draft?.code}`} footer={<Button block size="lg" onClick={() => void save()}>Save code</Button>}>
        {draft && (
          <div className="space-y-4">
            <Field label="Code" hint="3–20 letters or numbers, e.g. WEEKEND15">
              <input className="field font-mono uppercase" disabled={!isNew} value={draft.code} onChange={(e) => setDraft({ ...draft, code: e.target.value.replace(/[^a-z0-9]/gi, '').toUpperCase() })} />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Type">
                <select className="field" value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value as PromoCode['kind'] })}>
                  <option value="percent">Percent off</option>
                  <option value="fixed">Amount off (₦)</option>
                </select>
              </Field>
              <Field label={draft.kind === 'percent' ? 'Percent' : 'Amount (₦)'}>
                <input className="field" inputMode="numeric" value={draft.value} onChange={(e) => setDraft({ ...draft, value: Number(e.target.value.replace(/\D/g, '')) || 0 })} />
              </Field>
            </div>
            <Field label="Applies to">
              <select className="field" value={draft.appliesTo} onChange={(e) => setDraft({ ...draft, appliesTo: e.target.value as PromoCode['appliesTo'] })}>
                {Object.entries(APPLIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </Field>
            <Field label="Description (staff only)">
              <input className="field" value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} placeholder="e.g. Instagram campaign, Dec 2026" />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Starts">
                <input className="field" type="date" value={day(draft.validFrom)} onChange={(e) => setDraft({ ...draft, validFrom: e.target.value ? `${e.target.value}T00:00:00+01:00` : null })} />
              </Field>
              <Field label="Ends">
                <input className="field" type="date" value={day(draft.validTo)} onChange={(e) => setDraft({ ...draft, validTo: e.target.value ? `${e.target.value}T23:59:59+01:00` : null })} />
              </Field>
            </div>
            <Field label="Usage limit" hint="Leave empty for unlimited">
              <input className="field" inputMode="numeric" value={draft.maxUses ?? ''} onChange={(e) => setDraft({ ...draft, maxUses: e.target.value ? Number(e.target.value.replace(/\D/g, '')) : null })} />
            </Field>
            {draft.appliesTo !== 'rentals' && (
              <fieldset>
                <legend className="mb-1.5 text-sm font-bold text-ink-muted">Region — rides (leave all off for everywhere)</legend>
                <div className="flex flex-wrap gap-2">
                  {zones.map((z) => (
                    <button key={z.id} type="button" aria-pressed={Boolean(draft.zoneIds?.includes(z.id))} onClick={() => setDraft({ ...draft, zoneIds: toggleIn(draft.zoneIds, z.id) })}
                      className={cn('min-h-10 rounded-xl border px-3 text-sm font-bold', draft.zoneIds?.includes(z.id) ? 'border-ink bg-ink text-white' : 'border-line bg-white text-ink-muted')}>
                      {z.name}
                    </button>
                  ))}
                </div>
              </fieldset>
            )}
            {draft.appliesTo !== 'rides' && (
              <fieldset>
                <legend className="mb-1.5 text-sm font-bold text-ink-muted">Region — rentals by pick-up hub (leave all off for everywhere)</legend>
                <div className="flex flex-wrap gap-2">
                  {AVAILABLE_LOCATIONS.map((l) => (
                    <button key={l.id} type="button" aria-pressed={Boolean(draft.locationIds?.includes(l.id))} onClick={() => setDraft({ ...draft, locationIds: toggleIn(draft.locationIds, l.id) })}
                      className={cn('min-h-10 rounded-xl border px-3 text-sm font-bold', draft.locationIds?.includes(l.id) ? 'border-ink bg-ink text-white' : 'border-line bg-white text-ink-muted')}>
                      {l.name}
                    </button>
                  ))}
                </div>
              </fieldset>
            )}
            <Field label="Personal coupon" hint="Only this customer can use the code (e.g. an apology or birthday coupon)">
              <select className="field" value={draft.customerId ?? ''} onChange={(e) => setDraft({ ...draft, customerId: e.target.value || null })}>
                <option value="">Anyone</option>
                {customers.filter((c) => c.role === 'customer' && !c.deactivated).map((c) => <option key={c.id} value={c.id}>{c.fullName || c.email} · {c.phone || c.email}</option>)}
              </select>
            </Field>
            <label className="flex min-h-11 items-center gap-3 text-sm font-bold">
              <input type="checkbox" className="size-5 accent-brand" checked={draft.oncePerCustomer} onChange={(e) => setDraft({ ...draft, oncePerCustomer: e.target.checked })} />
              Once per customer
            </label>
            <label className="flex min-h-11 items-center gap-3 text-sm font-bold">
              <input type="checkbox" className="size-5 accent-brand" checked={draft.active} onChange={(e) => setDraft({ ...draft, active: e.target.checked })} />
              <span className={cn(!draft.active && 'text-ink-soft')}>Active</span>
            </label>
          </div>
        )}
      </Sheet>
    </div>
  );
};

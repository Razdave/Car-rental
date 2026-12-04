import React, { useEffect, useState } from 'react';
import { Check, Minus, Search, UserPlus } from 'lucide-react';
import type { Customer, Role } from '../../types/car';
import { backend } from '../../lib/backend';
import { Field } from '../booking/BookingParts';
import { Button, cn } from '../ui/Button';
import { Card, SectionLabel } from '../ui/Layout';
import { Pill } from './AdminParts';

type Run = (action: () => Promise<unknown>, success?: string) => Promise<boolean>;
const TEAM: Role[] = ['staff', 'manager', 'admin'];
const LABEL: Record<Role, string> = { customer: 'Customer', driver: 'Driver', staff: 'Staff', manager: 'Manager', admin: 'Admin' };

/** What each role can do — mirrors the checks in the database (is_staff / is_manager / is_admin). */
const PERMISSIONS: Array<{ label: string; staff: boolean; manager: boolean; admin: boolean }> = [
  { label: 'Bookings, rides, dispatch, schedule, live map', staff: true, manager: true, admin: true },
  { label: 'Verify customers and driver documents', staff: true, manager: true, admin: true },
  { label: 'Inbox, reviews, SOS alerts', staff: true, manager: true, admin: true },
  { label: 'Edit vehicles, availability and surge', staff: true, manager: true, admin: true },
  { label: 'Promo codes, areas & fares, tolls', staff: false, manager: true, admin: true },
  { label: 'Send push / email / SMS broadcasts', staff: false, manager: true, admin: true },
  { label: 'Deactivate customers and drivers', staff: false, manager: true, admin: true },
  { label: 'Change roles, deactivate team members', staff: false, manager: false, admin: true },
  { label: 'Business settings', staff: false, manager: false, admin: true }
];

export const TeamPanel: React.FC<{ users: Customer[]; meId: string; isAdmin: boolean; run: Run }> = ({ users, meId, isAdmin, run }) => {
  const [search, setSearch] = useState('');
  const team = users.filter((u) => TEAM.includes(u.role));
  const q = search.trim().toLowerCase();
  const candidates = q.length >= 2 ? users.filter((u) => !TEAM.includes(u.role) && !u.deactivated && [u.fullName, u.email, u.phone].some((v) => v.toLowerCase().includes(q))).slice(0, 5) : [];
  return (
    <div className="space-y-6">
      <section>
        <SectionLabel>Team</SectionLabel>
        <Card className="divide-y divide-line overflow-hidden">
          {team.map((u) => (
            <div key={u.id} className="flex flex-wrap items-center gap-3 p-4">
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2 font-bold">{u.fullName || u.email}{u.deactivated && <Pill className="bg-brand-soft text-brand">Deactivated</Pill>}{u.id === meId && <Pill className="bg-surface-2 text-ink-muted">You</Pill>}</span>
                <span className="block text-sm text-ink-soft">{u.email} · {u.phone || 'no phone'}</span>
              </span>
              {isAdmin && u.id !== meId ? (
                <select className="field w-auto min-w-36" aria-label={`Role for ${u.fullName}`} value={u.role}
                  onChange={(e) => void run(() => backend.admin.setUserRole(u.id, e.target.value as Role), `${u.fullName || u.email} is now ${LABEL[e.target.value as Role]}`)}>
                  {(['staff', 'manager', 'admin', 'customer'] as Role[]).map((r) => <option key={r} value={r}>{r === 'customer' ? 'Remove from team' : LABEL[r]}</option>)}
                </select>
              ) : <Pill className="bg-sky-50 text-sky-700">{LABEL[u.role]}</Pill>}
            </div>
          ))}
        </Card>
      </section>

      {isAdmin && (
        <section>
          <SectionLabel>Add a team member</SectionLabel>
          <Card className="space-y-3 p-5">
            <p className="text-sm text-ink-soft">They sign in to the app once (any method), then you find them here and choose their role.</p>
            <label className="relative block">
              <span className="sr-only">Find a person</span>
              <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-ink-soft" />
              <input className="field pl-10" placeholder="Name, email or phone" value={search} onChange={(e) => setSearch(e.target.value)} />
            </label>
            {candidates.map((u) => (
              <div key={u.id} className="flex flex-wrap items-center gap-2 rounded-2xl border border-line p-3">
                <span className="min-w-0 flex-1 text-sm"><span className="font-bold">{u.fullName || u.email}</span> · {u.email || u.phone} · {LABEL[u.role]}</span>
                {TEAM.map((r) => (
                  <Button key={r} size="sm" variant="secondary" onClick={() => void run(() => backend.admin.setUserRole(u.id, r), `${u.fullName || u.email} added as ${LABEL[r]}`).then(() => setSearch(''))}>
                    <UserPlus className="size-4" /> {LABEL[r]}
                  </Button>
                ))}
              </div>
            ))}
          </Card>
        </section>
      )}

      <section>
        <SectionLabel>What each role can do</SectionLabel>
        <Card className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="border-b border-line text-left text-xs uppercase tracking-wider text-ink-soft"><th className="px-4 py-2.5">Permission</th>{TEAM.map((r) => <th key={r} className="px-4 py-2.5 text-center">{LABEL[r]}</th>)}</tr></thead>
            <tbody>
              {PERMISSIONS.map((p) => (
                <tr key={p.label} className="border-b border-line last:border-0">
                  <td className="px-4 py-2.5">{p.label}</td>
                  {TEAM.map((r) => (
                    <td key={r} className="px-4 py-2.5 text-center">
                      {p[r as 'staff' | 'manager' | 'admin'] ? <Check className="mx-auto size-4 text-emerald-700" aria-label="Yes" /> : <Minus className="mx-auto size-4 text-ink-faint" aria-label="No" />}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </section>
    </div>
  );
};

const SETTINGS: Array<{ key: string; label: string; hint: string; type?: 'onoff' }> = [
  { key: 'ops_email', label: 'Operations email', hint: 'Staff alerts: new bookings, failed payments, low ratings, SOS.' },
  { key: 'ops_phone', label: 'Emergency phone (SOS texts)', hint: 'A number someone answers 24/7, in +234… format.' },
  { key: 'referral_reward', label: 'Referral reward (₦)', hint: 'Paid to both people after a referred friend’s first trip.' },
  { key: 'ride_surge_cap', label: 'Highest automatic surge', hint: 'Between 1 and 3 (e.g. 2 = fares at most double).' },
  { key: 'driver_docs_required', label: 'Drivers need approved documents to go online', hint: 'Licence, vehicle registration, insurance and roadworthiness.', type: 'onoff' },
  { key: 'require_phone_verification', label: 'Customers verify their phone before booking', hint: 'A code by SMS or WhatsApp. Staff bookings are exempt.', type: 'onoff' },
  { key: 'call_masking', label: 'Call masking', hint: 'Customers and drivers call through the Aurevon number and never see each other’s phone. Needs Twilio set up (masked-call function).', type: 'onoff' }
];

export const SettingsPanel: React.FC<{ isAdmin: boolean; run: Run }> = ({ isAdmin, run }) => {
  const [values, setValues] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState<Record<string, string>>({});
  const load = () => backend.admin.getSettings().then((s) => { setValues(s); setSaved(s); }).catch(() => {});
  useEffect(() => { void load(); }, []);
  return (
    <Card className="max-w-2xl divide-y divide-line">
      {!isAdmin && <p className="p-4 text-sm text-amber-900">Only admins can change these settings.</p>}
      {SETTINGS.map((s) => (
        <div key={s.key} className="flex flex-wrap items-end gap-3 p-4">
          {s.type === 'onoff' ? (
            <label className="flex flex-1 items-start gap-3">
              <input type="checkbox" className="mt-1 size-5 accent-brand" disabled={!isAdmin} checked={(values[s.key] ?? (s.key === 'call_masking' ? 'off' : 'on')) === 'on'}
                onChange={(e) => { const v = e.target.checked ? 'on' : 'off'; setValues({ ...values, [s.key]: v }); void run(() => backend.admin.setSetting(s.key, v), 'Setting saved').then(load); }} />
              <span><span className="block text-sm font-bold">{s.label}</span><span className="block text-sm text-ink-soft">{s.hint}</span></span>
            </label>
          ) : (
            <>
              <Field label={s.label} hint={s.hint} className="min-w-0 flex-1">
                <input className="field" disabled={!isAdmin} value={values[s.key] ?? ''} onChange={(e) => setValues({ ...values, [s.key]: e.target.value })} />
              </Field>
              {isAdmin && <Button size="sm" variant="dark" className={cn(values[s.key] === saved[s.key] && 'invisible')} onClick={() => void run(() => backend.admin.setSetting(s.key, values[s.key] ?? ''), `${s.label} saved`).then(load)}>Save</Button>}
            </>
          )}
        </div>
      ))}
      <p className="p-4 text-xs text-ink-soft">Surge level is set on the Rides page. Payment, email and SMS provider keys are server secrets and aren’t editable here.</p>
    </Card>
  );
};

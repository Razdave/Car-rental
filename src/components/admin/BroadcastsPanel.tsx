import React, { useEffect, useState } from 'react';
import { BellRing, Loader2, Mail, MessageSquareText, Send } from 'lucide-react';
import type { Broadcast, Customer, PromoCode } from '../../types/car';
import { backend, type BroadcastInput } from '../../lib/backend';
import { Field } from '../booking/BookingParts';
import { Button, cn } from '../ui/Button';
import { Card, SectionLabel } from '../ui/Layout';
import { Pill } from './AdminParts';

const AUDIENCE: Record<Broadcast['audience'], string> = { customers: 'All customers', drivers: 'All drivers', staff: 'Team', everyone: 'Everyone', user: 'One person' };
const CHANNELS: Array<{ id: Broadcast['channels'][number]; label: string; icon: React.ElementType }> = [
  { id: 'push', label: 'Push', icon: BellRing },
  { id: 'email', label: 'Email', icon: Mail },
  { id: 'sms', label: 'SMS', icon: MessageSquareText }
];
const EMPTY: BroadcastInput = { audience: 'customers', kind: 'promotion', title: '', body: '', url: '/rides/new', channels: ['push'], userId: null, promoCode: null };

/** Send push notifications (and optionally email/SMS) to customers, drivers or one person. */
export const BroadcastsPanel: React.FC<{
  customers: Customer[];
  promos: PromoCode[];
  canSend: boolean;
  run: (action: () => Promise<unknown>, success?: string) => Promise<boolean>;
}> = ({ customers, promos, canSend, run }) => {
  const [draft, setDraft] = useState<BroadcastInput>(EMPTY);
  const [history, setHistory] = useState<Broadcast[]>([]);
  const [busy, setBusy] = useState(false);
  const load = () => backend.admin.listBroadcasts().then(setHistory).catch(() => {});
  useEffect(() => { void load(); }, []);

  const send = async () => {
    setBusy(true);
    let sent: Broadcast | null = null;
    const ok = await run(async () => { sent = await backend.admin.sendBroadcast(draft); });
    setBusy(false);
    if (ok && sent) {
      setDraft({ ...EMPTY, kind: draft.kind, audience: draft.audience });
      void load();
    }
  };
  const toggle = (c: Broadcast['channels'][number]) => setDraft((d) => ({ ...d, channels: d.channels.includes(c) ? d.channels.filter((x) => x !== c) : [...d.channels, c] }));

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_380px]">
      <Card className="space-y-4 p-5">
        {!canSend && <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Only managers and admins can send messages. You can see what was sent.</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Type">
            <select className="field" value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value as Broadcast['kind'] })}>
              <option value="promotion">Promotion — only people who opted in to offers</option>
              <option value="service">Service update — everyone in the audience</option>
            </select>
          </Field>
          <Field label="Send to">
            <select className="field" value={draft.audience} onChange={(e) => setDraft({ ...draft, audience: e.target.value as Broadcast['audience'] })}>
              {Object.entries(AUDIENCE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </Field>
        </div>
        {draft.audience === 'user' && (
          <Field label="Person">
            <select className="field" value={draft.userId ?? ''} onChange={(e) => setDraft({ ...draft, userId: e.target.value || null })}>
              <option value="">Choose…</option>
              {customers.filter((c) => !c.deactivated).map((c) => <option key={c.id} value={c.id}>{c.fullName || c.email} · {c.role}</option>)}
            </select>
          </Field>
        )}
        <Field label="Title" hint={`${draft.title.length}/80 — shown as the notification heading`}>
          <input className="field" maxLength={80} value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} placeholder="Weekend offer: 15% off rides" />
        </Field>
        <Field label="Message" hint={`${draft.body.length}/300`}>
          <textarea className="field min-h-24" maxLength={300} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} placeholder="Book a chauffeur this Saturday and save." />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Opens page" hint="A page in the app, e.g. /rides/new or /explore"><input className="field" value={draft.url} onChange={(e) => setDraft({ ...draft, url: e.target.value })} /></Field>
          <Field label="Attach a promo code (optional)">
            <select className="field" value={draft.promoCode ?? ''} onChange={(e) => setDraft({ ...draft, promoCode: e.target.value || null })}>
              <option value="">None</option>
              {promos.filter((p) => p.active).map((p) => <option key={p.code} value={p.code}>{p.code}</option>)}
            </select>
          </Field>
        </div>
        <div>
          <p className="mb-1.5 text-sm font-bold text-ink-muted">Channels</p>
          <div className="flex flex-wrap gap-2">
            {CHANNELS.map((c) => (
              <button key={c.id} type="button" aria-pressed={draft.channels.includes(c.id)} onClick={() => toggle(c.id)}
                className={cn('inline-flex min-h-11 items-center gap-2 rounded-xl border px-4 text-sm font-bold', draft.channels.includes(c.id) ? 'border-ink bg-ink text-white' : 'border-line bg-white text-ink-muted')}>
                <c.icon className="size-4" /> {c.label}
              </button>
            ))}
          </div>
          <p className="mt-1.5 text-xs text-ink-soft">Push reaches devices that turned notifications on. SMS goes only to people who allow texts. Messages are sent from a queue within a few minutes.</p>
        </div>
        <div className="rounded-2xl bg-ink p-4 text-white" aria-label="Preview">
          <p className="text-xs font-bold uppercase tracking-wider text-white/60">Preview</p>
          <p className="mt-1 font-bold">{draft.title || 'Title'}</p>
          <p className="text-sm text-white/80">{draft.body || 'Message'}{draft.promoCode ? ` Use code ${draft.promoCode}.` : ''}</p>
        </div>
        <Button size="lg" block disabled={!canSend || busy || draft.title.trim().length < 3 || !draft.body.trim() || !draft.channels.length} onClick={() => void send()}>
          {busy ? <Loader2 className="size-5 animate-spin" /> : <Send className="size-5" />} Send now
        </Button>
      </Card>

      <section>
        <SectionLabel>Sent</SectionLabel>
        <Card className="divide-y divide-line overflow-hidden">
          {history.length === 0 && <p className="p-5 text-sm text-ink-soft">Nothing sent yet.</p>}
          {history.map((b) => (
            <div key={b.id} className="p-4">
              <div className="flex flex-wrap items-center gap-1.5">
                <Pill className={b.kind === 'promotion' ? 'bg-amber-50 text-amber-800' : 'bg-sky-50 text-sky-700'}>{b.kind}</Pill>
                <span className="text-xs text-ink-soft">{AUDIENCE[b.audience]} · {b.channels.join(', ')} · {new Date(b.createdAt).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' })}</span>
              </div>
              <p className="mt-1 font-bold">{b.title}</p>
              <p className="text-sm text-ink-muted">{b.body}</p>
              <p className="mt-1 text-xs font-bold">{b.recipients} recipient{b.recipients === 1 ? '' : 's'}{b.promoCode ? ` · code ${b.promoCode}` : ''}</p>
            </div>
          ))}
        </Card>
      </section>
    </div>
  );
};

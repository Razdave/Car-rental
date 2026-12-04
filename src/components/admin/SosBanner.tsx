import React, { useState } from 'react';
import { ExternalLink, Phone, Siren } from 'lucide-react';
import type { SosAlert } from '../../types/car';
import { backend } from '../../lib/backend';
import { mapsUrl } from '../../lib/share';
import { Button } from '../ui/Button';
import { Container } from '../ui/Layout';
import { Sheet } from '../ui/Sheet';

/** Open SOS alerts, pinned above every dashboard tab until a staff member resolves them. */
export const SosBanner: React.FC<{ alerts: SosAlert[]; run: (action: () => Promise<unknown>, success?: string) => Promise<boolean> }> = ({ alerts, run }) => {
  const open = alerts.filter((a) => a.status === 'open');
  const [resolving, setResolving] = useState<SosAlert | null>(null);
  const [note, setNote] = useState('');
  if (!open.length) return null;
  return (
    <div className="border-b border-brand/30 bg-brand-soft" role="alert">
      <Container className="space-y-2 py-3">
        {open.map((a) => (
          <div key={a.id} className="flex flex-wrap items-center gap-3 rounded-2xl bg-white p-3 shadow-card">
            <span className="flex size-10 shrink-0 animate-pulse items-center justify-center rounded-full bg-brand text-white"><Siren className="size-5" /></span>
            <div className="min-w-0 flex-1">
              <p className="font-extrabold text-brand">SOS · {a.role} · {a.userName}</p>
              <p className="text-sm text-ink-muted">
                {new Date(a.createdAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}
                {a.rideId ? ` · ride ${a.rideId}` : ''}{a.bookingId ? ` · booking ${a.bookingId}` : ''}
                {a.message ? ` · “${a.message}”` : ''}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {a.userPhone && (
                <a href={`tel:${a.userPhone.replace(/\s/g, '')}`} className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-ink px-4 text-sm font-bold text-white hover:bg-brand"><Phone className="size-4" /> Call</a>
              )}
              {a.lat !== null && a.lng !== null && (
                <a href={mapsUrl(a.lat, a.lng)} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-line bg-white px-4 text-sm font-bold hover:bg-surface-2">
                  Location <ExternalLink className="size-3.5" />
                </a>
              )}
              <Button size="sm" variant="secondary" onClick={() => { setNote(''); setResolving(a); }}>Resolve</Button>
            </div>
          </div>
        ))}
      </Container>
      <Sheet open={resolving !== null} onClose={() => setResolving(null)} size="sm" title="Resolve SOS alert" description="Record what was done. This is kept in the audit log."
        footer={<Button block onClick={async () => { if (resolving && (await run(() => backend.admin.resolveSos(resolving.id, note), 'Alert resolved'))) setResolving(null); }}>Mark resolved</Button>}>
        <textarea className="field min-h-24" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Called the customer, police not needed, replacement car sent" />
      </Sheet>
    </div>
  );
};

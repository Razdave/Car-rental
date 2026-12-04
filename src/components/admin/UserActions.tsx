import React, { useEffect, useState } from 'react';
import { backend } from '../../lib/backend';
import { Button } from '../ui/Button';
import { Sheet } from '../ui/Sheet';

const REASONS = ['Repeated no-shows or late cancellations', 'Abusive or unsafe behaviour', 'Fraud or chargebacks', 'Left the company', 'Requested account closure'];

/** Ask for a reason, then deactivate: sign-in is blocked and any staff/driver access stops immediately. */
export const DeactivateSheet: React.FC<{
  user: { id: string; name: string } | null;
  onClose: () => void;
  run: (action: () => Promise<unknown>, success?: string) => Promise<boolean>;
}> = ({ user, onClose, run }) => {
  const [reason, setReason] = useState('');
  useEffect(() => setReason(''), [user?.id]);
  return (
    <Sheet
      open={user !== null}
      onClose={onClose}
      size="sm"
      title={`Deactivate ${user?.name ?? ''}?`}
      description="They’re signed out everywhere and can’t sign in. History, invoices and payments are kept. You can reactivate them any time."
      footer={<Button block variant="primary" disabled={reason.trim().length < 5} onClick={async () => { if (user && (await run(() => backend.admin.setUserActive(user.id, false, reason), `${user.name} deactivated`))) onClose(); }}>Deactivate account</Button>}
    >
      <div className="space-y-3">
        <div className="flex flex-wrap gap-2">
          {REASONS.map((r) => (
            <button key={r} type="button" onClick={() => setReason(r)} aria-pressed={reason === r}
              className={reason === r ? 'min-h-10 rounded-xl border border-ink bg-ink px-3 text-sm font-bold text-white' : 'min-h-10 rounded-xl border border-line bg-white px-3 text-sm font-bold text-ink-muted'}>
              {r}
            </button>
          ))}
        </div>
        <label className="block">
          <span className="mb-1.5 block text-sm font-bold text-ink-muted">Reason (kept in the audit log)</span>
          <textarea className="field min-h-20" value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
      </div>
    </Sheet>
  );
};

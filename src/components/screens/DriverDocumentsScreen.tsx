import React, { useEffect, useRef, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { CheckCircle2, Clock, FileUp, Loader2, XCircle } from 'lucide-react';
import type { DriverDocKind, DriverDocument } from '../../types/car';
import { backend } from '../../lib/backend';
import { useAppState } from '../../state/AppState';
import { DOC_LABEL } from '../admin/DriversPanel';
import { Field } from '../booking/BookingParts';
import { Button, cn } from '../ui/Button';
import { Card, Container, DetailHeader } from '../ui/Layout';

const HINTS: Record<DriverDocKind, string> = {
  licence: 'Front of your driving licence, all four corners visible.',
  vehicle_registration: 'Vehicle licence / proof of ownership for the car you drive.',
  insurance: 'Current insurance certificate (third-party or comprehensive).',
  roadworthiness: 'Current roadworthiness certificate.'
};

const DocRow: React.FC<{ kind: DriverDocKind; doc: DriverDocument | undefined; onSaved: () => void }> = ({ kind, doc, onSaved }) => {
  const { showToast } = useAppState();
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [number, setNumber] = useState(doc?.number ?? '');
  const [expiry, setExpiry] = useState(doc?.expiry ?? '');
  const [busy, setBusy] = useState(false);
  const expired = doc?.expiry && doc.expiry < new Date().toISOString().slice(0, 10);
  const state = !doc ? 'missing' : expired ? 'expired' : doc.status;
  const submit = async () => {
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) return showToast('Files must be under 10 MB', 'error');
    setBusy(true);
    try {
      await backend.driver.submitDocument(kind, file, number, expiry || null);
      showToast(`${DOC_LABEL[kind]} sent for review`, 'success');
      setFile(null);
      onSaved();
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Upload failed', 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="font-extrabold">{DOC_LABEL[kind]}</p>
          <p className="text-sm text-ink-soft">{HINTS[kind]}</p>
        </div>
        <span className={cn('inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs font-bold',
          state === 'approved' ? 'bg-emerald-50 text-emerald-700' : state === 'pending' ? 'bg-sky-50 text-sky-700' : state === 'missing' ? 'bg-surface-2 text-ink-muted' : 'bg-brand-soft text-brand')}>
          {state === 'approved' ? <CheckCircle2 className="size-3.5" /> : state === 'pending' ? <Clock className="size-3.5" /> : state !== 'missing' ? <XCircle className="size-3.5" /> : null}
          {state === 'missing' ? 'Not uploaded' : state === 'pending' ? 'In review' : state}
        </span>
      </div>
      {doc?.reason && state === 'rejected' && <p className="mt-2 rounded-xl bg-brand-soft p-3 text-sm text-brand">{doc.reason}</p>}
      {state !== 'approved' || file ? (
        <div className="mt-4 space-y-3">
          <input ref={fileRef} type="file" accept="image/*,application/pdf" className="sr-only" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          <Button variant="secondary" size="sm" onClick={() => fileRef.current?.click()}><FileUp className="size-4" /> {file ? file.name : doc ? 'Replace file' : 'Choose photo or PDF'}</Button>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Number"><input className="field" value={number} onChange={(e) => setNumber(e.target.value)} /></Field>
            <Field label="Expiry date"><input className="field" type="date" value={expiry} onChange={(e) => setExpiry(e.target.value)} /></Field>
          </div>
          <Button size="sm" disabled={!file || busy} onClick={() => void submit()}>{busy && <Loader2 className="size-4 animate-spin" />} Send for review</Button>
        </div>
      ) : (
        <p className="mt-3 text-sm text-ink-soft">{doc?.number}{doc?.expiry ? ` · expires ${new Date(doc.expiry).toLocaleDateString('en-GB')}` : ''} · <button type="button" className="font-bold underline" onClick={() => fileRef.current?.click()}>Replace</button>
          <input ref={fileRef} type="file" accept="image/*,application/pdf" className="sr-only" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></p>
      )}
    </Card>
  );
};

/** Drivers upload the four documents staff must approve before they can go online. */
export const DriverDocumentsScreen: React.FC = () => {
  const { profile, authReady, isDriver, isStaff } = useAppState();
  const [docs, setDocs] = useState<DriverDocument[] | null>(null);
  const load = () => backend.driver.listDocuments().then(setDocs).catch(() => setDocs([]));
  useEffect(() => { void load(); }, []);
  if (authReady && !profile) return <Navigate to="/signin?next=/driver/documents" replace />;
  if (authReady && !isDriver && !(backend.isDemo && isStaff)) return <Navigate to="/driver" replace />;
  const kinds = Object.keys(DOC_LABEL) as DriverDocKind[];
  return (
    <>
      <DetailHeader fallback="/driver" title="Driver documents" />
      <Container className="max-w-2xl space-y-4 py-6">
        <p className="text-sm text-ink-muted">Our team checks each document, usually within a working day. You can go online once all four are approved. Keep them in date — expired documents take you offline automatically.</p>
        {docs === null ? <Loader2 className="mx-auto size-8 animate-spin text-ink-soft" /> : kinds.map((k) => <DocRow key={k + (docs.find((d) => d.kind === k)?.submittedAt ?? '')} kind={k} doc={docs.find((d) => d.kind === k)} onSaved={() => void load()} />)}
      </Container>
    </>
  );
};

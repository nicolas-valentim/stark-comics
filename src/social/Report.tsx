import { useState } from 'react';
import { api } from '../cloud/account';
import { Button, Sheet } from '../components/ui';
import { toast } from '../lib/ui-store';

export function ReportSheet({ open, onClose, username, reasons }: { open: boolean; onClose(): void; username: string; reasons: string[] }) {
  const [reason, setReason] = useState(reasons[0]);
  const [details, setDetails] = useState('');
  return (
    <Sheet open={open} onClose={onClose} title={`Denunciar @${username}`}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await api('POST', 'denuncias', { username, reason, details });
            toast('Denúncia registrada para o administrador.', 'ok');
            onClose();
          } catch (err) {
            toast((err as Error).message, 'erro');
          }
        }}
      >
        {reasons.map((r) => (
          <label key={r} className="flex min-h-12 items-center gap-4">
            <input type="radio" name="motivo" checked={reason === r} onChange={() => setReason(r)} className="size-5 accent-[var(--blue)]" /> {r}
          </label>
        ))}
        <label className="mt-3 block">
          O que aconteceu? (opcional)
          <textarea maxLength={1000} rows={3} value={details} onChange={(e) => setDetails(e.target.value)} className="mt-1.5 w-full rounded-lg bg-bg p-4 ring-1 ring-line outline-none focus:ring-2 focus:ring-blue" />
        </label>
        <p className="mt-2 text-sm text-dim">A pessoa não fica sabendo. Se quiser, bloqueie também.</p>
        <Button type="submit" variant="primary" className="mt-5 ml-1">
          Enviar denúncia
        </Button>
      </form>
    </Sheet>
  );
}

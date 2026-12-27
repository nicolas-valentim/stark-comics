import { useState } from 'react';
import { CircleCheck, CloudAlert, LoaderCircle, Smartphone } from 'lucide-react';
import { account, setAutoUpload } from '../cloud/account';
import { claim, statusFor, sync, unclaimed } from '../cloud/sync';
import { retryUpload, transfers } from '../cloud/transfer';
import { Button, ProgressBar, Sheet, Toggle } from '../components/ui';
import { formatBytes, library, plural } from '../lib/library';
import { createStore } from '../lib/store';

const migration = createStore<{ open: boolean; ids: string[] | null }>({ open: false, ids: null });
export const openMigration = () => migration.set({ open: true, ids: null });

/** Aviso para quem tem conta, mas ainda tem HQs que os outros aparelhos não veem. */
export function OnlyHere({ className = '' }: { className?: string }) {
  const me = account.use((a) => a.me);
  const waiting = library.use((l) => l.comics).filter((c) => !c.owner).length;
  if (!me || !waiting) return null;
  return (
    <div className={`flex flex-wrap items-center gap-x-5 gap-y-3 rounded-xl bg-panel p-4 ring-1 ring-line ${className}`}>
      <Smartphone className="shrink-0 text-gold" />
      <p className="min-w-0 flex-1 basis-56">
        {waiting === 1 ? '1 quadrinho está só neste aparelho' : `${waiting} quadrinhos estão só neste aparelho`}
        <span className="block text-sm text-dim">Envie para a conta e {waiting === 1 ? 'ele aparece' : 'eles aparecem'} nos outros também.</span>
      </p>
      <Button variant="primary" onClick={openMigration}>
        Enviar para a conta
      </Button>
    </div>
  );
}

/** Leva a biblioteca deste aparelho para a conta: conta, pede autorização, envia e confirma. */
export function MigrationSheet() {
  const { open, ids } = migration.use((m) => m);
  const comics = library.use((l) => l.comics);
  const me = account.use((a) => a.me);
  const auto = account.use((a) => a.autoUpload);
  const live = transfers.use((t) => t.list);
  const syncing = sync.use((s) => s);
  const [skip, setSkip] = useState<Set<string>>(new Set());
  const [history, setHistory] = useState(true);
  const close = () => migration.set({ open: false });
  const waiting = comics.filter((c) => !c.owner);
  const chosen = waiting.filter((c) => !skip.has(c.id));
  const bytes = chosen.reduce((n, c) => n + c.sizeBytes, 0);
  const free = me ? me.usage.quota - me.usage.used : 0;
  const sessions = open ? unclaimed().sessions.length : 0;

  const moving = ids ? comics.filter((c) => ids.includes(c.id)) : [];
  const done = moving.filter((c) => c.cloudFile);
  const failed = moving.filter((c) => c.uploadError);
  const finished = ids && done.length + failed.length === moving.length;

  return (
    <Sheet open={open && !!me} onClose={close} title={!ids ? 'Levar sua biblioteca para a conta' : finished ? 'Migração concluída' : 'Enviando sua biblioteca'}>
      {!ids ? (
        <>
          <p>
            Encontrei {plural(waiting.length, 'quadrinho', 'quadrinhos')} neste aparelho. Ao autorizar, os arquivos, as capas e o progresso são enviados para a sua conta, e só você tem acesso a eles.
          </p>
          <p className="mt-2 text-dim">Nada é apagado daqui: as cópias locais continuam para ler offline.</p>
          <ul className="mt-5 max-h-64 divide-y divide-line overflow-y-auto rounded-xl bg-bg px-4 ring-1 ring-line">
            {waiting.map((c) => (
              <li key={c.id}>
                <label className="flex min-h-13 items-center gap-4 py-2">
                  <input
                    type="checkbox"
                    checked={!skip.has(c.id)}
                    onChange={() => setSkip((s) => { const n = new Set(s); if (!n.delete(c.id)) n.add(c.id); return n; })}
                    className="size-6 accent-[var(--blue)]"
                  />
                  <span className="min-w-0 flex-1 truncate">{c.title}</span>
                  <span className="text-sm text-dim tabular-nums">{formatBytes(c.sizeBytes)}</span>
                </label>
              </li>
            ))}
          </ul>
          <div className="mt-3">
            {sessions > 0 && <Toggle label="Levar também o histórico de leitura" hint={`${plural(sessions, 'sessão', 'sessões')}, com datas e tempo.`} value={history} onChange={setHistory} />}
            <Toggle label="Guardar na conta tudo o que eu importar" hint="Você pode mudar isso em Ajustes > Conta e nuvem." value={auto} onChange={setAutoUpload} />
          </div>
          {bytes > free && <p className="mt-3 text-gold">A seleção tem {formatBytes(bytes)} e sua conta tem {formatBytes(free)} livres. O que não couber fica só neste aparelho.</p>}
          <div className="mt-6 flex flex-wrap justify-end gap-3">
            <Button variant="quiet" onClick={close}>
              Agora não
            </Button>
            <Button
              variant="primary"
              disabled={!chosen.length && !(history && sessions)}
              onClick={() => {
                const list = chosen.map((c) => c.id);
                migration.set({ ids: list });
                void claim(list, history);
              }}
            >
              {chosen.length ? `Autorizar envio de ${chosen.length}` : 'Levar histórico'}
            </Button>
          </div>
        </>
      ) : (
        <>
          <ProgressBar value={moving.length ? (done.length + Object.values(live).reduce((n, t) => n + (t.kind === 'envio' ? t.fraction : 0), 0)) / moving.length : 1} />
          <p className="mt-3" role="status">
            {done.length} de {moving.length} na nuvem
            {failed.length > 0 && `, ${plural(failed.length, 'não enviado', 'não enviados')}`}.
            {!finished && (syncing.state === 'offline' || syncing.state === 'erro' ? ` ${syncing.message} O envio continua de onde parou assim que der.` : ' Pode fechar esta janela: o envio segue com o app aberto.')}
          </p>
          <ul className="mt-4 divide-y divide-line">
            {moving.map((c) => {
              const s = statusFor(c, !!live[c.id]);
              return (
                <li key={c.id} className="flex min-h-14 items-center gap-4 py-2">
                  {s === 'sincronizado' || c.cloudFile ? <CircleCheck className="shrink-0 text-blue" /> : s === 'erro' ? <CloudAlert className="shrink-0 text-red-ink" /> : <LoaderCircle className={`shrink-0 text-dim ${live[c.id] ? 'animate-spin' : ''}`} />}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{c.title}</span>
                    <span className="text-sm text-dim tabular-nums">{c.uploadError ?? (c.cloudFile ? 'Sincronizado' : live[c.id] ? `Enviando ${Math.round(live[c.id].fraction * 100)}%` : 'Na fila')}</span>
                  </span>
                  {c.uploadError && <Button onClick={() => void retryUpload(c.id)}>Tentar de novo</Button>}
                </li>
              );
            })}
          </ul>
          <Button className="mt-5 w-full" onClick={close}>
            {finished ? 'Pronto' : 'Continuar em segundo plano'}
          </Button>
        </>
      )}
    </Sheet>
  );
}

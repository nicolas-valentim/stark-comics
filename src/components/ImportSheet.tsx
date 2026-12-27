import { BookOpen, CircleAlert, CircleCheck, FileUp, LoaderCircle, X } from 'lucide-react';
import { clearFinished, dismissJob, jobs, pickFiles, retryDuplicate, type Job } from '../lib/importer';
import { formatBytes, plural } from '../lib/library';
import { openComic } from '../lib/open';
import { ui } from '../lib/ui-store';
import { account, setAutoUpload } from '../cloud/account';
import { Button, IconButton, ProgressBar, Sheet, Toggle } from './ui';

export function ImportSheet() {
  const open = ui.use((s) => s.importOpen);
  const list = jobs.use((s) => s.list);
  const me = account.use((a) => a.me);
  const auto = account.use((a) => a.autoUpload);
  const active = list.some((j) => j.state === 'fila' || j.state === 'ativo');
  const close = () => {
    ui.set({ importOpen: false });
    clearFinished();
  };
  return (
    <Sheet open={open} onClose={close} title="Importar quadrinhos">
      <DropTarget compact={list.length > 0} />
      {me && (
        <div className="mt-3">
          <Toggle
            label="Guardar na minha conta"
            hint={auto ? `Vai para @${me.username} e aparece nos seus outros aparelhos.` : 'O que você importar fica só neste aparelho.'}
            value={auto}
            onChange={setAutoUpload}
          />
        </div>
      )}
      {list.length > 0 && (
        <ul className="mt-5 divide-y divide-line">
          {list.map((j) => (
            <Row key={j.id} job={j} onOpen={close} />
          ))}
        </ul>
      )}
      {active && <p className="mt-4 text-sm text-dim">Você pode fechar esta janela. A importação continua enquanto o app estiver aberto.</p>}
    </Sheet>
  );
}

export function DropTarget({ compact }: { compact?: boolean }) {
  return (
    <button
      type="button"
      onClick={pickFiles}
      className={`flex w-full items-center gap-5 rounded-xl border-2 border-dashed border-line bg-bg/60 px-6 transition-colors hover:border-blue active:border-blue ${compact ? 'py-4 text-left' : 'h-full flex-col justify-center py-12 text-center'}`}
    >
      <FileUp size={compact ? 26 : 40} className="shrink-0 text-blue" />
      <span>
        <span className="block font-semibold">{compact ? 'Escolher mais arquivos' : 'Escolher arquivos'}</span>
        <span className="block text-sm text-dim">CBR, CBZ ou ZIP com imagens. Também dá para arrastar para cá.</span>
      </span>
    </button>
  );
}

function Row({ job: j, onOpen }: { job: Job; onOpen(): void }) {
  return (
    <li className="flex items-center gap-4 py-3.5">
      {j.state === 'pronto' ? (
        <CircleCheck className="shrink-0 text-gold" />
      ) : j.state === 'erro' ? (
        <CircleAlert className="shrink-0 text-red-ink" />
      ) : (
        <LoaderCircle className={`shrink-0 text-dim ${j.state === 'ativo' ? 'animate-spin' : ''}`} />
      )}
      <div className="min-w-0 flex-1">
        <p className="truncate">{j.comic?.title ?? j.name}</p>
        {j.state === 'fila' && <p className="text-sm text-dim">Na fila, {formatBytes(j.file.size)}</p>}
        {j.state === 'ativo' && (
          <>
            <p className="text-sm text-dim tabular-nums">
              {j.phase} {j.fraction > 0 && `${Math.round(j.fraction * 100)}%`}
            </p>
            <ProgressBar value={j.fraction} className="mt-2" />
          </>
        )}
        {j.state === 'pronto' && <p className="text-sm text-dim">{plural(j.comic!.pageCount, 'página', 'páginas')} prontas para ler</p>}
        {j.warning && <p className="text-sm text-gold">{j.warning}</p>}
        {j.state === 'erro' && <p className="text-sm text-dim">{j.message}</p>}
      </div>
      {j.state === 'pronto' && (
        <Button
          onClick={() => {
            onOpen();
            openComic(j.comic!.id);
          }}
        >
          <BookOpen size={19} /> Ler
        </Button>
      )}
      {j.code === 'duplicado' && <Button onClick={() => retryDuplicate(j.id)}>Importar de novo</Button>}
      {j.state === 'erro' && (
        <IconButton label="Dispensar" onClick={() => dismissJob(j.id)}>
          <X size={20} />
        </IconButton>
      )}
    </li>
  );
}

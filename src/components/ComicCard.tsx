import { useRef, type PointerEvent, type ReactNode } from 'react';
import { BookOpen, Check, Download, Ellipsis, Pencil, RotateCcw, Star, Trash2 } from 'lucide-react';
import type { Comic } from '../lib/db';
import {
  askDelete,
  askRename,
  askRestart,
  findComic,
  formatBytes,
  formatWhen,
  library,
  progressOf,
  statusOf,
  toggleFavorite,
  useCover,
} from '../lib/library';
import { openComic } from '../lib/open';
import { ui } from '../lib/ui-store';
import { claim } from '../cloud/sync';
import { download, retryUpload } from '../cloud/transfer';
import { account } from '../cloud/account';
import { SyncBadge, SyncLine } from '../social/bits';
import { Button, ProgressBar, Sheet } from './ui';

/** Capa que inclina na direção do dedo, como uma revista na mão. */
export function Cover({ comic, className = '' }: { comic: Comic; className?: string }) {
  const url = useCover(comic.id);
  return (
    <div className={`cover ${className}`}>
      {url ? (
        <img src={url} alt="" draggable={false} decoding="async" />
      ) : (
        <div className="grid h-full place-items-center p-3 text-center font-display text-sm text-dim">{comic.title}</div>
      )}
    </div>
  );
}

export function useTilt() {
  const ref = useRef<HTMLButtonElement>(null);
  const tilt = (e: PointerEvent) => {
    const el = ref.current?.querySelector<HTMLElement>('.cover');
    if (!el) return;
    const r = ref.current!.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width - 0.5;
    const y = (e.clientY - r.top) / r.height - 0.5;
    el.style.setProperty('--ry', `${x * 22}deg`);
    el.style.setProperty('--rx', `${-y * 14}deg`);
    el.style.setProperty('--gx', `${(x + 0.5) * 100}%`);
    el.style.setProperty('--gy', `${(y + 0.5) * 100}%`);
  };
  const rest = () => {
    const el = ref.current?.querySelector<HTMLElement>('.cover');
    for (const p of ['--ry', '--rx', '--gx', '--gy']) el?.style.removeProperty(p);
  };
  return {
    ref,
    onPointerDown: tilt,
    onPointerMove: (e: PointerEvent) => e.pointerType === 'mouse' && tilt(e),
    onPointerUp: rest,
    onPointerLeave: rest,
    onPointerCancel: rest,
  };
}

export function ComicCard({ comic: c }: { comic: Comic }) {
  const tilt = useTilt();
  const status = statusOf(c);
  return (
    <article className="min-w-0">
      <div className="relative">
        <button
          type="button"
          {...tilt}
          onClick={() => openComic(c.id)}
          aria-label={`Ler ${c.title}`}
          className="cover-hit block w-full pr-1 text-left"
        >
          <Cover comic={c} />
        </button>
        {status === 'concluida' && (
          <span className="absolute top-2 left-3 flex items-center gap-1 rounded-md bg-black/75 px-2 py-1 text-xs text-gold">
            <Check size={14} /> Lida
          </span>
        )}
        {status === 'nova' && <span className="burst pointer-events-none absolute -top-4 -left-3 grid size-17 -rotate-12 place-items-center bg-red text-[17px] text-white">Nova!</span>}
        <span className="pointer-events-none absolute right-3 bottom-2">
          <SyncBadge comic={c} />
        </span>
        <button
          type="button"
          aria-pressed={c.favorite}
          aria-label={c.favorite ? 'Remover dos favoritos' : 'Adicionar aos favoritos'}
          onClick={() => toggleFavorite(c.id)}
          className="absolute top-0 right-1 grid size-12 place-items-center active:scale-90"
        >
          <span className="grid size-9 place-items-center rounded-lg bg-black/65">
            <Star size={19} className={c.favorite ? 'fill-gold text-gold' : 'text-white/85'} />
          </span>
        </button>
      </div>
      <div className="mt-3 flex items-start" data-comic={c.id}>
        <div className="min-w-0 flex-1">
          <h3 className="line-clamp-2 text-[19px] leading-[1.08] font-bold">{c.title}</h3>
          <p className="mt-0.5 text-sm text-dim tabular-nums">
            {status === 'lendo' ? `${c.lastPage + 1} de ${c.pageCount}` : `${c.pageCount} páginas`}
          </p>
        </div>
        <button
          type="button"
          aria-label={`Opções de ${c.title}`}
          onClick={() => ui.set({ menuFor: c.id })}
          className="-mt-2 -mr-1 grid size-12 shrink-0 place-items-center rounded-lg text-dim hover:text-ink"
        >
          <Ellipsis />
        </button>
      </div>
      {status === 'lendo' && <ProgressBar value={progressOf(c)} className="mt-1.5" />}
    </article>
  );
}

export function ComicMenu() {
  const id = ui.use((s) => s.menuFor);
  const me = account.use((a) => a.me);
  library.use((l) => l.comics);
  const c = findComic(id);
  const shown = useRef(c);
  if (c) shown.current = c;
  const x = shown.current;
  const close = () => ui.set({ menuFor: undefined });
  const run = (f: () => unknown) => () => {
    close();
    void f();
  };
  const facts: [string, ReactNode][] = x
    ? [
        ['Páginas', x.pageCount],
        ['Progresso', x.finishedAt ? 'Concluída' : x.lastReadAt ? `Página ${x.lastPage + 1} (${Math.round(progressOf(x) * 100)}%)` : 'Não iniciada'],
        ['Última leitura', x.lastReadAt ? formatWhen(x.lastReadAt) : 'Nunca'],
        ['Importada', formatWhen(x.importedAt)],
        ['Arquivo', `${x.format.toUpperCase()}, ${formatBytes(x.sizeBytes)}`],
      ]
    : [];
  return (
    <Sheet open={!!id && !!c} onClose={close} title={x?.title ?? ''}>
      {x && (
        <>
          <div className="flex gap-6">
            <Cover comic={x} className="w-28 shrink-0 self-start" />
            <dl className="grid min-w-0 flex-1 grid-cols-[auto_1fr] content-start gap-x-4 gap-y-1.5 text-[15px]">
              {facts.map(([k, v]) => (
                <div key={k} className="contents">
                  <dt className="text-dim">{k}</dt>
                  <dd className="tabular-nums">{v}</dd>
                </div>
              ))}
            </dl>
          </div>
          {me && (
            <div className="mt-5 rounded-xl bg-bg p-4 ring-1 ring-line">
              <SyncLine comic={x} />
              {!x.owner && <Button className="mt-3" onClick={() => void claim([x.id], false)}>Enviar para a conta</Button>}
              {x.uploadError && <Button className="mt-3" onClick={() => void retryUpload(x.id)}>Tentar de novo</Button>}
            </div>
          )}
          {x.local === false ? (
            <Button variant="primary" className="mt-6 ml-1 w-[calc(100%-0.5rem)]" onClick={run(() => download(x.id))}>
              <Download size={20} /> Baixar para ler offline
            </Button>
          ) : (
            <Button variant="primary" className="mt-6 ml-1 w-[calc(100%-0.5rem)]" onClick={run(() => openComic(x.id))}>
              <BookOpen size={20} />
              {x.lastReadAt ? 'Continuar leitura' : 'Começar a ler'}
            </Button>
          )}
          <div className="mt-3 grid grid-cols-2 gap-3">
            <Button onClick={run(() => toggleFavorite(x.id))}>
              <Star size={19} className={x.favorite ? 'fill-gold text-gold' : ''} />
              {x.favorite ? 'Desfavoritar' : 'Favoritar'}
            </Button>
            <Button onClick={run(() => askRename(x.id))}>
              <Pencil size={19} /> Renomear
            </Button>
            <Button onClick={run(() => askRestart(x.id))} disabled={!x.lastReadAt}>
              <RotateCcw size={19} /> Reiniciar
            </Button>
            <Button variant="danger" onClick={run(() => askDelete([x.id]))}>
              <Trash2 size={19} /> Excluir
            </Button>
          </div>
        </>
      )}
    </Sheet>
  );
}

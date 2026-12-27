import { Trash2 } from 'lucide-react';
import { Button, Empty } from '../components/ui';
import { activeOf, formatDuration } from '../../shared/stats.js';
import type { Session } from '../lib/db';
import { clearHistory, findComic, formatWhen, library, plural, useCover } from '../lib/library';
import { openComic } from '../lib/open';
import { confirmAction, toast } from '../lib/ui-store';

const minutes = (s: Session) => formatDuration(activeOf(s));

export function SessionRow({ session: s }: { session: Session }) {
  library.use((l) => l.comics);
  const comic = findComic(s.comicId);
  const url = useCover(comic?.id);
  return (
    <li>
      <button
        type="button"
        disabled={!comic}
        onClick={() => comic && openComic(comic.id)}
        className="flex w-full items-center gap-4 py-3 text-left disabled:opacity-60"
      >
        <span className="h-16 w-11 shrink-0 overflow-hidden rounded-sm bg-raised">
          {url && <img src={url} alt="" className="h-full w-full object-cover" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate">{comic?.title ?? s.title}</span>
          <span className="block text-sm text-dim tabular-nums">
            {comic ? `Páginas ${s.fromPage + 1} a ${s.toPage + 1}` : 'Não está mais na biblioteca'}
          </span>
        </span>
        <span className="shrink-0 text-right text-sm text-dim">
          <span className="block text-ink">{formatWhen(s.startedAt)}</span>
          {minutes(s)}
        </span>
      </button>
    </li>
  );
}

export function History() {
  const sessions = library.use((s) => s.sessions);
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const days = Array.from({ length: 14 }, (_, i) => {
    const d = new Date(start);
    d.setDate(d.getDate() - 13 + i);
    const next = new Date(d);
    next.setDate(next.getDate() + 1);
    const n = sessions.filter((s) => s.startedAt >= +d && s.startedAt < +next).reduce((a, s) => a + s.pagesRead, 0);
    return { d, n };
  });
  const max = Math.max(1, ...days.map((d) => d.n));
  const total = days.reduce((a, d) => a + d.n, 0);

  return (
    <div className="mx-auto max-w-4xl px-5 pt-6 pb-32 md:px-9 md:pb-20">
      <header className="flex items-center gap-4">
        <h1 className="flex-1 text-4xl md:text-5xl">Histórico</h1>
        {sessions.length > 0 && (
          <Button
            variant="quiet"
            onClick={async () => {
              const ok = await confirmAction({
                title: 'Limpar histórico?',
                body: 'As sessões de leitura são apagadas. Os quadrinhos e o progresso de cada um continuam.',
                confirm: 'Limpar histórico',
                danger: true,
              });
              if (ok) {
                await clearHistory();
                toast('Histórico limpo.', 'ok');
              }
            }}
          >
            <Trash2 size={19} /> Limpar
          </Button>
        )}
      </header>
      {sessions.length ? (
        <>
          <section className="mt-6 rounded-2xl bg-panel p-6 ring-1 ring-line">
            <h2 className="text-2xl">{plural(total, 'página lida', 'páginas lidas')} em 14 dias</h2>
            <div className="mt-5 flex h-36 gap-1.5" role="img" aria-label={days.map((d) => `${d.d.toLocaleDateString('pt-BR')}: ${d.n}`).join('; ')}>
              {days.map(({ d, n }) => (
                <div key={+d} className="flex flex-1 flex-col items-center justify-end gap-1.5 text-xs text-dim tabular-nums">
                  {n > 0 && <span className="text-ink">{n}</span>}
                  <span className={`w-full max-w-9 rounded-t-[3px] ${n ? 'bg-blue shadow-[0_0_14px_var(--glow)]' : 'bg-line'}`} style={{ height: n ? `${Math.max(6, (n / max) * 96)}px` : 3 }} />
                  <span>{d.getDate()}</span>
                </div>
              ))}
            </div>
          </section>
          <ul className="mt-6 divide-y divide-line">
            {sessions.slice(0, 200).map((s) => (
              <SessionRow key={s.id} session={s} />
            ))}
          </ul>
        </>
      ) : (
        <Empty title="Nenhuma sessão ainda">Abra um quadrinho e suas leituras ficam registradas aqui, com data, páginas e duração.</Empty>
      )}
    </div>
  );
}

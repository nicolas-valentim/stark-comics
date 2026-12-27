import { useDeferredValue, useState } from 'react';
import { ListChecks, Plus, Search, Trash2, X } from 'lucide-react';
import { ComicCard, Cover } from '../components/ComicCard';
import { Button, Empty, IconButton } from '../components/ui';
import type { Comic } from '../lib/db';
import { askDelete, fold, formatBytes, library, plural, SORTS, sortComics, statusOf, type SortKey } from '../lib/library';
import { OnlyHere } from '../social/Migration';
import { ui } from '../lib/ui-store';
import { libraryView, type Filter } from './library-view';

const FILTERS: [Filter, string, (c: Comic) => boolean][] = [
  ['todas', 'Todas', () => true],
  ['lendo', 'Lendo', (c) => statusOf(c) === 'lendo'],
  ['novas', 'Não iniciadas', (c) => statusOf(c) === 'nova'],
  ['concluidas', 'Concluídas', (c) => statusOf(c) === 'concluida'],
  ['favoritas', 'Favoritas', (c) => c.favorite],
];

export function Library() {
  const comics = library.use((s) => s.comics);
  const query = libraryView.use((s) => s.query);
  const sort = libraryView.use((s) => s.sort);
  const filter = libraryView.use((s) => s.filter);
  const q = useDeferredValue(fold(query.trim()));
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [limit, setLimit] = useState(60);

  const test = FILTERS.find(([f]) => f === filter)![2];
  const shown = sortComics(comics.filter((c) => test(c) && fold(c.title).includes(q)), sort);
  const toggle = (id: string) =>
    setPicked((p) => {
      const n = new Set(p);
      if (!n.delete(id)) n.add(id);
      return n;
    });

  return (
    <div className="px-5 pt-6 pb-32 md:px-9 md:pb-20">
      <header className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-4xl md:text-5xl">Biblioteca</h1>
          <p className="mt-1 text-dim">
            {plural(comics.length, 'quadrinho', 'quadrinhos')}, {formatBytes(comics.reduce((n, c) => n + c.sizeBytes, 0))}
          </p>
        </div>
        {comics.length > 0 && (
          <IconButton label={picked ? 'Sair da seleção' : 'Selecionar vários'} active={!!picked} onClick={() => setPicked(picked ? null : new Set())}>
            {picked ? <X /> : <ListChecks />}
          </IconButton>
        )}
      </header>

      <OnlyHere className="mt-6" />
      {comics.length > 0 ? (
        <>
          <div className="mt-6 flex flex-wrap gap-3">
            <label className="relative min-w-60 flex-1">
              <Search size={20} className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-dim" />
              <input
                type="search"
                value={query}
                onChange={(e) => libraryView.set({ query: e.target.value })}
                placeholder="Buscar por nome"
                aria-label="Buscar por nome"
                className="h-12 w-full rounded-lg bg-panel pr-4 pl-12 ring-1 ring-line outline-none placeholder:text-dim focus:ring-2 focus:ring-blue"
              />
            </label>
            <select
              value={sort}
              onChange={(e) => libraryView.set({ sort: e.target.value as SortKey })}
              aria-label="Ordenar"
              className="h-12 rounded-lg bg-panel px-4 ring-1 ring-line outline-none focus:ring-2 focus:ring-blue"
            >
              {Object.entries(SORTS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
          <div className="no-bar -mx-5 mt-3 flex gap-2 overflow-x-auto px-5 py-1 md:-mx-9 md:px-9" role="group" aria-label="Filtrar">
            {FILTERS.map(([f, label, t]) => (
              <button
                key={f}
                type="button"
                aria-pressed={filter === f}
                onClick={() => libraryView.set({ filter: f })}
                className={`min-h-12 shrink-0 rounded-lg px-4 text-[15px] ${filter === f ? 'bg-blue font-semibold text-bg shadow-[0_0_18px_var(--glow)]' : 'bg-panel text-dim ring-1 ring-line'}`}
              >
                {label} <span className="ml-1 font-display tabular-nums opacity-70">{comics.filter(t).length}</span>
              </button>
            ))}
          </div>

          {shown.length ? (
            <div className="mt-7 grid grid-cols-2 gap-x-6 gap-y-9 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
              {shown.slice(0, limit).map((c) =>
                picked ? (
                  <button
                    key={c.id}
                    type="button"
                    role="checkbox"
                    aria-checked={picked.has(c.id)}
                    aria-label={c.title}
                    onClick={() => toggle(c.id)}
                    className={`rounded-xl p-2 text-left ${picked.has(c.id) ? 'bg-red/25 ring-2 ring-red' : 'opacity-80'}`}
                  >
                    <Cover comic={c} className="mr-1" />
                    <span className="mt-2 line-clamp-2 block text-[15px]">{c.title}</span>
                    <span className="text-sm text-dim">{formatBytes(c.sizeBytes)}</span>
                  </button>
                ) : (
                  <ComicCard key={c.id} comic={c} />
                ),
              )}
            </div>
          ) : (
            <Empty title="Nada por aqui">
              {q ? `Nenhum quadrinho com "${query.trim()}" neste filtro.` : 'Nenhum quadrinho neste filtro.'}
            </Empty>
          )}
          {shown.length > limit && (
            <Button className="mx-auto mt-8 flex" onClick={() => setLimit(limit + 60)}>
              Mostrar mais {Math.min(60, shown.length - limit)}
            </Button>
          )}
        </>
      ) : (
        <Empty
          title="A estante está vazia"
          action={
            <Button variant="primary" onClick={() => ui.set({ importOpen: true })}>
              <Plus size={21} /> Importar quadrinhos
            </Button>
          }
        >
          Importe arquivos CBR, CBZ ou ZIP para montar sua coleção.
        </Empty>
      )}

      {picked && picked.size > 0 && (
        <div className="glass fixed inset-x-4 bottom-24 z-30 mx-auto flex max-w-xl items-center gap-4 rounded-xl p-3 pl-6 shadow-2xl ring-1 ring-line md:bottom-6">
          <span className="flex-1">
            {plural(picked.size, 'selecionado', 'selecionados')},{' '}
            {formatBytes(comics.filter((c) => picked.has(c.id)).reduce((n, c) => n + c.sizeBytes, 0))}
          </span>
          <Button variant="danger" onClick={async () => (await askDelete([...picked])) && setPicked(null)}>
            <Trash2 size={19} /> Excluir
          </Button>
        </div>
      )}
    </div>
  );
}

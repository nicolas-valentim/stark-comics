import { motion } from 'motion/react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { BookOpenText, Eye, ExternalLink, FileText, Globe2, Lightbulb, LoaderCircle, PenTool, RefreshCw, ScanEye, Sparkles, Users, type LucideIcon } from 'lucide-react';
import type { Insight, InsightKind } from '../../shared/insights.js';
import type { ComicMeta } from '../../shared/stats.js';
import { Button, Sheet } from '../components/ui';
import { authorizePages, notesUpTo, pageImage } from '../jarvis/chat';
import { ai, AIError, askInsights, checkAI, type ShippedImage } from '../jarvis/remote';
import { db, type Comic } from '../lib/db';
import { patchComic, useCover } from '../lib/library';
import { currentPage, reading } from '../lib/reading';
import { createStore } from '../lib/store';
import { promptText } from '../lib/ui-store';
import { useThumb } from '../reader/page-source';

export const insights = createStore<{ open: boolean; topic: InsightKind }>({ open: false, topic: 'sabia' });

const TOPICS: { id: InsightKind; label: string; Icon: LucideIcon; color: string }[] = [
  { id: 'pagina', label: 'Nesta página', Icon: ScanEye, color: '#00c8ff' },
  { id: 'sabia', label: 'Você sabia?', Icon: Lightbulb, color: '#ffd23f' },
  { id: 'hq', label: 'Da HQ', Icon: BookOpenText, color: '#ff5f70' },
  { id: 'personagens', label: 'Personagens', Icon: Users, color: '#b98cff' },
  { id: 'bastidores', label: 'Bastidores', Icon: PenTool, color: '#ff9a4d' },
  { id: 'referencias', label: 'Referências', Icon: Eye, color: '#3fe0b0' },
  { id: 'universo', label: 'Universo', Icon: Globe2, color: '#7fb4ff' },
];

/** O que o próprio arquivo já conta: funciona sem IA e sem internet. */
function fromFile(m: ComicMeta | undefined, topic: InsightKind): Insight[] {
  if (!m || m.source !== 'arquivo') return [];
  const out: Insight[] = [];
  const add = (title: string, v?: string | string[]) => {
    const text = Array.isArray(v) ? v.join(', ') : v;
    if (text) out.push({ title, text, basis: 'arquivo' });
  };
  if (topic === 'hq') add('Ficha da edição', [m.series && `${m.series}${m.number ? ` nº ${m.number}` : ''}`, m.publisher, m.year].filter(Boolean).join(', '));
  if (topic === 'bastidores') {
    add('Roteiro', m.writers);
    add('Arte', m.artists);
    add('Edição', m.editors);
  }
  if (topic === 'personagens') add('Quem aparece', m.characters);
  return out;
}

export function InsightsPanel({ comic }: { comic: Comic }) {
  const { open, topic } = insights.use((s) => s);
  return (
    <Sheet open={open} onClose={() => insights.set({ open: false })} title="Stark Insights" side>
      <Panel comic={comic} topic={topic} />
    </Sheet>
  );
}

function Panel({ comic, topic }: { comic: Comic; topic: InsightKind }) {
  const pages = reading.use((s) => s.pages);
  const cover = useCover(comic.id);
  const state = ai.use((s) => s);
  const page = Math.max(0, ...pages);
  const key = topic === 'pagina' ? `pagina-${page}` : topic;
  const [items, setItems] = useState<Insight[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [edition, setEdition] = useState<Partial<ComicMeta> | null>(null);
  const stop = useRef<AbortController | null>(null);
  const def = TOPICS.find((t) => t.id === topic)!;
  const local = fromFile(comic.meta, topic);

  useEffect(() => {
    let on = true;
    setItems(null);
    setNote('');
    void db()
      .then((d) => d.get('insights', [comic.id, key]))
      .then((r) => on && setItems(r?.items ?? []), () => on && setItems([]));
    return () => {
      on = false;
      stop.current?.abort();
    };
  }, [comic.id, key]);
  useEffect(() => {
    if (ai.get().state !== 'pronta') void checkAI();
  }, []);

  const search = async () => {
    const had = items ?? [];
    setBusy(true);
    setNote('');
    const c = (stop.current = new AbortController());
    try {
      let images: ShippedImage[] = [];
      if (topic === 'pagina') {
        if (!(await authorizePages(comic, pages))) return setNote('Sem a sua autorização, a página não é enviada. As outras categorias não precisam dela.');
        images = (await Promise.all(pages.slice(0, 2).map((p) => pageImage(comic.id, p)))).filter((x): x is ShippedImage => !!x);
      }
      const limit = currentPage();
      const r = await askInsights(
        { topic, title: comic.title, meta: comic.meta, page: limit + 1, totalPages: comic.pageCount, notes: (await notesUpTo(comic.id, limit)).slice(-60).map((n) => ({ page: n.page + 1, text: n.text })), avoid: had.map((i) => i.title) },
        images,
        c.signal,
      );
      if (c.signal.aborted) return;
      if (!r) return setNote('A IA respondeu em um formato que não reconheci. Tente de novo.');
      if (r.edition && !comic.meta?.publisher) setEdition(r.edition);
      if (!r.items.length) return setNote(had.length ? 'Não encontrei mais nada que eu possa afirmar com segurança.' : 'Não encontrei nada que eu possa afirmar com segurança sobre esta edição. Prefiro não inventar.');
      const next = [...had, ...r.items];
      setItems(next);
      await (await db()).put('insights', { comicId: comic.id, key, at: Date.now(), items: next });
    } catch (e) {
      if (!c.signal.aborted) setNote(e instanceof AIError ? e.message : 'Algo falhou ao buscar. Tente de novo.');
    } finally {
      setBusy(false);
    }
  };

  const correct = async () => {
    const v = await promptText({ title: 'Qual é esta edição?', body: 'O nome certo melhora as curiosidades.', confirm: 'Salvar', input: { label: 'Série, número, ano e editora', value: [comic.meta?.series ?? comic.title, comic.meta?.number, comic.meta?.year, comic.meta?.publisher].filter(Boolean).join(', ') } });
    if (!v?.trim()) return;
    const [series, number, year, publisher] = v.split(',').map((x) => x.trim());
    await patchComic(comic.id, { meta: { ...comic.meta, series, number, year, publisher, source: 'confirmada' }, metaAt: Date.now() });
    await (await db()).delete('insights', IDBKeyRange.bound([comic.id, ''], [comic.id, '\uffff']));
    setItems([]);
    setEdition(null);
  };

  const cards = [...local, ...(items ?? [])];
  const ready = state.state === 'pronta';
  return (
    <div>
      <div className="relative -mx-6 mb-4 overflow-hidden px-6 py-5">
        {cover && <img src={cover} alt="" className="absolute inset-0 h-full w-full object-cover object-[50%_30%] opacity-50" />}
        <div className="absolute inset-0 bg-linear-to-r from-panel via-panel/80 to-panel/30" />
        <div className="halftone absolute inset-0 opacity-35 [mask-image:linear-gradient(90deg,transparent_40%,black)]" aria-hidden="true" />
        <p className="relative text-lg font-semibold">{comic.title}</p>
        <p className="relative text-sm text-dim">Página {page + 1} de {comic.pageCount}. Nada adiante dela é revelado.</p>
      </div>

      <div role="tablist" aria-label="Categorias" className="no-bar -mx-6 flex gap-2 overflow-x-auto px-6 pb-1">
        {TOPICS.map(({ id, label, Icon, color }) => (
          <button key={id} type="button" role="tab" aria-selected={id === topic} onClick={() => insights.set({ topic: id })} className={`flex min-h-12 shrink-0 items-center gap-2 rounded-lg px-3.5 text-[15px] ${id === topic ? 'font-semibold text-[#0b0f16]' : 'bg-raised text-dim'}`} style={id === topic ? { background: color, boxShadow: `0 0 18px ${color}80` } : undefined}>
            <Icon size={18} /> {label}
          </button>
        ))}
      </div>

      {edition && (
        <div className="mt-4 rounded-xl bg-raised p-4">
          <p>Identifiquei: <strong>{[edition.series && `${edition.series}${edition.number ? ` nº ${edition.number}` : ''}`, edition.year, edition.publisher].filter(Boolean).join(', ')}</strong>. Está certo?</p>
          <div className="mt-3 flex gap-2">
            <Button onClick={() => { void patchComic(comic.id, { meta: { ...comic.meta, ...edition, source: 'confirmada' }, metaAt: Date.now() }); setEdition(null); }}>Está certo</Button>
            <Button variant="quiet" onClick={correct}>Corrigir</Button>
          </div>
        </div>
      )}

      <div className="mt-4 space-y-3" aria-live="polite">
        {cards.map((c, i) => (
          <motion.div key={`${key}-${i}-${c.title}`} initial={{ opacity: 0, x: 30 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: Math.min(i, 5) * 0.06, duration: 0.35 }}>
            {topic === 'sabia' ? <Reveal item={c} color={def.color} /> : <Card item={c} color={def.color} Icon={def.Icon} comicId={comic.id} />}
          </motion.div>
        ))}
      </div>

      {busy ? (
        <div className="mt-5 flex items-center gap-3" role="status">
          <LoaderCircle className="animate-spin text-blue" />
          <span className="flex-1">Consultando os arquivos...</span>
          <Button variant="quiet" onClick={() => stop.current?.abort()}>Parar</Button>
        </div>
      ) : ready ? (
        items && (
          <div className="mt-5">
            {!items.length && !note && <p className="mb-4 text-dim">{topic === 'pagina' ? 'Envio uma cópia reduzida da página que está na tela e conto o que há de interessante nela.' : 'Busco fatos sobre esta edição e mostro de onde vieram.'}</p>}
            <Button variant={items.length ? 'secondary' : 'primary'} className={items.length ? 'w-full' : 'ml-1'} onClick={search}>
              {items.length ? <RefreshCw size={18} /> : <Sparkles size={19} />} {items.length ? 'Buscar outras' : topic === 'pagina' ? 'Analisar esta página' : 'Descobrir curiosidades'}
            </Button>
          </div>
        )
      ) : (
        <p className="mt-5 text-dim">
          {state.state === 'verificando' ? 'Verificando a conexão com a IA...' : `${state.reason ?? 'A IA não está disponível.'} ${cards.length ? 'Por enquanto, mostro o que já está neste aparelho.' : 'Sem ela, só consigo mostrar a ficha que vem dentro do arquivo, e esta HQ não traz uma para esta categoria.'}`}
        </p>
      )}
      {note && <p role="status" className="mt-4">{note}</p>}
      {ready && (
        <button type="button" onClick={correct} className="mt-4 min-h-12 text-sm text-dim underline">
          Não é esta edição? Corrigir
        </button>
      )}
    </div>
  );
}

const BASIS: Record<Insight['basis'], string> = {
  fonte: 'Confirmado em:',
  conhecimento: 'Conhecimento da IA, sem fonte conferida',
  pagina: 'Observado na página',
  arquivo: 'Da ficha do arquivo',
};

function Proof({ item }: { item: Insight }): ReactNode {
  return (
    <p className="mt-3 flex flex-wrap items-center gap-x-3 text-sm text-dim">
      {item.basis === 'arquivo' && <FileText size={15} />}
      {BASIS[item.basis]}
      {item.sources?.map((s) => (
        <a key={s.url} href={s.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-9 items-center gap-1 text-blue underline">
          {new URL(s.url).hostname.replace(/^www\./, '')} <ExternalLink size={13} />
        </a>
      ))}
    </p>
  );
}

function Card({ item, color, Icon, comicId }: { item: Insight; color: string; Icon: LucideIcon; comicId: string }) {
  const thumb = useThumb(comicId, (item.page ?? 1) - 1, item.page !== undefined);
  return (
    <article className="flex gap-4 rounded-xl bg-raised p-4">
      {thumb ? (
        <img src={thumb} alt="" className="h-24 w-16 shrink-0 rounded-sm object-cover" />
      ) : (
        <span className="grid size-11 shrink-0 place-items-center rounded-lg" style={{ background: `${color}26`, color }}>
          <Icon size={22} />
        </span>
      )}
      <div className="min-w-0">
        <h3 className="text-xl">{item.title}</h3>
        <p className="mt-1">{item.text}</p>
        <Proof item={item} />
      </div>
    </article>
  );
}

/** "Você sabia?": a pergunta primeiro, a resposta ao tocar. */
function Reveal({ item, color }: { item: Insight; color: string }) {
  const [on, setOn] = useState(false);
  return (
    <article className="relative overflow-hidden rounded-xl bg-raised">
      <button type="button" aria-expanded={on} onClick={() => setOn(!on)} className="flex w-full items-center gap-4 p-4 text-left">
        <span className="burst grid size-16 shrink-0 place-items-center text-3xl text-[#10131a]" style={{ background: color }}>
          {on ? '!' : '?'}
        </span>
        <span>
          <span className="block font-display text-xl leading-tight font-bold [font-stretch:80%]">{item.title}</span>
          {!on && <span className="text-sm text-dim">Toque para revelar</span>}
        </span>
      </button>
      {on && (
        <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} transition={{ duration: 0.3 }} className="px-4">
          <p>{item.text}</p>
          <div className="pb-4">
            <Proof item={item} />
          </div>
        </motion.div>
      )}
    </article>
  );
}

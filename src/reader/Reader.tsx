import { AnimatePresence, motion } from 'motion/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  EyeOff,
  File,
  GalleryVertical,
  LayoutGrid,
  Lightbulb,
  Maximize,
  Minimize,
  Minus,
  MoveHorizontal,
  MoveVertical,
  Plus,
  Scan,
  SlidersHorizontal,
  Sparkles,
  Star,
} from 'lucide-react';
import { Button, Empty, IconButton, Range, Segmented, Sheet, Toggle } from '../components/ui';
import { download } from '../cloud/transfer';
import { insights, InsightsPanel } from '../insights/Insights';
import { chat } from '../jarvis/chat';
import { SyncLine } from '../social/bits';
import { JarvisButton } from '../jarvis/Panel';
import type { Comic, Session } from '../lib/db';
import { account } from '../cloud/account';
import { askRestart, findComic, library, markRead, nextIssue, saveSession, toggleFavorite, uid } from '../lib/library';
import { openComic } from '../lib/open';
import { setFullscreen } from '../lib/pwa';
import { reading } from '../lib/reading';
import { back, go } from '../lib/router';
import { settings } from '../lib/settings';
import { promptText, ui } from '../lib/ui-store';
import { PagedView, type ReaderApi } from './PagedView';
import { ScrollView } from './ScrollView';
import { useThumb } from './page-source';

export function ReaderRoute({ id }: { id?: string }) {
  const comic = library.use((s) => s.comics.find((c) => c.id === id));
  if (!comic)
    return (
      <Empty title="Este quadrinho não está mais aqui" action={<Button onClick={() => go('biblioteca')}>Ir para a biblioteca</Button>}>
        Ele pode ter sido excluído deste aparelho.
      </Empty>
    );
  if (comic.local === false)
    return (
      <Empty title={comic.title} action={<Button onClick={back}>Voltar</Button>}>
        <span className="block">Esta HQ está na sua conta, mas ainda não foi baixada neste aparelho.</span>
        <span className="mt-5 block text-left text-ink"><SyncLine comic={comic} /></span>
        <Button variant="primary" className="mt-6" onClick={() => void download(comic.id)}>Baixar para ler</Button>
      </Empty>
    );
  return <Reader key={comic.id} comic={comic} />;
}

function useLandscape() {
  const q = matchMedia('(min-aspect-ratio: 11/10)');
  const [on, setOn] = useState(q.matches);
  useEffect(() => {
    const f = () => setOn(q.matches);
    q.addEventListener('change', f);
    return () => q.removeEventListener('change', f);
  }, []);
  return on;
}

function useWakeLock(on: boolean) {
  useEffect(() => {
    if (!on || !('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | undefined;
    let gone = false;
    const get = () => {
      if (document.visibilityState === 'visible')
        navigator.wakeLock.request('screen').then((l) => (gone ? void l.release() : (lock = l)), () => {});
    };
    get();
    document.addEventListener('visibilitychange', get);
    return () => {
      gone = true;
      document.removeEventListener('visibilitychange', get);
      void lock?.release();
    };
  }, [on]);
}

function Reader({ comic }: { comic: Comic }) {
  const S = settings.use((s) => s);
  const landscape = useLandscape();
  const mode = S.reading === 'auto' ? (landscape ? 'double' : 'single') : S.reading;
  const api = useRef<ReaderApi>(null);
  // Uma HQ concluída reabre do começo; as outras, de onde parou.
  const [start] = useState(() => (comic.lastPage >= comic.pageCount - 1 ? 0 : comic.lastPage));
  const [pages, setPages] = useState<number[]>([start]);
  const pageRef = useRef(start);
  const [zoom, setZoom] = useState(1);
  const [controls, setControls] = useState(true);
  const [panel, setPanel] = useState<'none' | 'thumbs' | 'view' | 'end'>('none');
  const [full, setFull] = useState(!!document.fullscreenElement);
  const jarvisOpen = chat.use((s) => s.open);
  const insightsOpen = insights.use((s) => s.open);
  const asking = ui.use((s) => !!s.ask);
  useWakeLock(S.keepAwake);

  /* ---------- Progresso e sessão ---------- */

  const blank = (): Session => ({
    id: uid(),
    comicId: comic.id,
    title: comic.title,
    startedAt: Date.now(),
    endedAt: Date.now(),
    fromPage: pageRef.current,
    toPage: pageRef.current,
    pagesRead: 0,
    activeMs: 0,
    owner: account.get().me?.id,
  });
  const session = useRef<Session>(null as unknown as Session);
  session.current ??= blank();
  const save = () => {
    const s = session.current;
    if (!s.pagesRead) return;
    s.dirty = s.owner ? Date.now() : undefined;
    void saveSession({ ...s }).catch(() => {});
  };
  // Só conta tempo com a tela visível e algum sinal de leitura nos últimos 3 minutos.
  const lastSign = useRef(Date.now());
  useEffect(() => {
    const IDLE = 180_000;
    let before = Date.now();
    let unsaved = 0;
    const tick = () => {
      const now = Date.now();
      const step = Math.min(now - before, 10_000);
      before = now;
      if (document.visibilityState !== 'visible') return;
      const idle = now - lastSign.current;
      if (idle > 15 * 60_000 && session.current.pagesRead) {
        // Parou de ler há muito tempo: a próxima página abre outra sessão.
        save();
        session.current = blank();
        visited.current.clear();
      }
      if (idle > IDLE) return;
      session.current.activeMs! += step;
      session.current.endedAt = now;
      if ((unsaved += step) >= 30_000) {
        unsaved = 0;
        save();
      }
    };
    const sign = () => {
      tick();
      // Voltando de uma pausa, o intervalo parado não conta.
      lastSign.current = Date.now();
    };
    const timer = setInterval(tick, 5000);
    const events = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchmove'] as const;
    for (const e of events) addEventListener(e, sign, { passive: true, capture: true });
    return () => {
      tick();
      clearInterval(timer);
      for (const e of events) removeEventListener(e, sign, { capture: true });
    };
  }, []);
  const visited = useRef(new Set<number>());

  const onPages = useCallback(
    (visible: number[]) => {
      setPages((p) => (p.length === visible.length && p.every((x, i) => x === visible[i]) ? p : visible));
      pageRef.current = visible[0];
      reading.set({ comicId: comic.id, pages: visible });
      const wasDone = !!findComic(comic.id)?.finishedAt;
      markRead(comic.id, visible);
      if (!wasDone && findComic(comic.id)?.finishedAt) session.current.finished = true;
      lastSign.current = Date.now();
      const before = visited.current.size;
      visible.forEach((p) => visited.current.add(p));
      if (visited.current.size !== before) {
        if (!session.current.pagesRead) session.current.startedAt = Date.now();
        Object.assign(session.current, {
          endedAt: Date.now(),
          fromPage: Math.min(...visited.current),
          toPage: Math.max(...visited.current),
          pagesRead: visited.current.size,
        });
        save();
      }
    },
    [comic.id],
  );

  useEffect(() => {
    reading.set({
      comicId: comic.id,
      api: {
        next: () => api.current?.next(),
        prev: () => api.current?.prev(),
        goto: (p) => api.current?.goto(p),
        zoom: (f) => api.current?.zoom(f),
        resetZoom: () => api.current?.resetZoom(),
      },
    });
    const close = () => {
      save();
    };
    const hidden = () => document.visibilityState === 'hidden' && close();
    const fs = () => setFull(!!document.fullscreenElement);
    document.addEventListener('visibilitychange', hidden);
    document.addEventListener('fullscreenchange', fs);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      document.removeEventListener('fullscreenchange', fs);
      close();
      reading.set({ comicId: undefined, pages: [], api: undefined });
      insights.set({ open: false });
      if (settings.get().autoFullscreen) void setFullscreen(false);
    };
  }, [comic.id]);

  /* ---------- Controles que somem ---------- */

  const [poke, setPoke] = useState(0);
  const busy = panel !== 'none' || jarvisOpen || insightsOpen || asking;
  useEffect(() => {
    if (!controls || busy || !S.hideAfter) return;
    const t = setTimeout(() => setControls(false), S.hideAfter * 1000);
    return () => clearTimeout(t);
  }, [controls, busy, poke, S.hideAfter]);
  // Virar a página recolhe os controles.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) first.current = false;
    else if (!sliding.current) setControls(false);
  }, [pages]);
  const sliding = useRef(false);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (busy || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.target instanceof HTMLElement && e.target.closest('input,textarea,select')) return;
      const a = api.current;
      const map: Record<string, () => void> = {
        ArrowRight: () => a?.next(),
        ArrowLeft: () => a?.prev(),
        ArrowDown: () => a?.next(),
        ArrowUp: () => a?.prev(),
        PageDown: () => a?.next(),
        PageUp: () => a?.prev(),
        Home: () => a?.goto(0),
        End: () => a?.goto(comic.pageCount - 1),
        '+': () => a?.zoom(1.3),
        '=': () => a?.zoom(1.3),
        '-': () => a?.zoom(1 / 1.3),
        '0': () => a?.resetZoom(),
        f: () => void setFullscreen(!document.fullscreenElement),
        d: () => settings.set({ reading: mode === 'double' ? 'single' : 'double' }),
        t: () => setPanel('thumbs'),
        i: () => insights.set({ open: true }),
        j: () => chat.set({ open: true }),
        g: () => void askPage(),
        Escape: () => (controls ? back() : setControls(true)),
      };
      if (e.key === ' ' && !(e.target instanceof HTMLButtonElement)) {
        e.preventDefault();
        return e.shiftKey ? a?.prev() : a?.next();
      }
      const f = map[e.key.length === 1 ? e.key.toLowerCase() : e.key];
      if (f) {
        e.preventDefault();
        f();
      }
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  });

  const askPage = async () => {
    const v = await promptText({
      title: 'Ir para a página',
      confirm: 'Ir',
      input: { label: `De 1 a ${comic.pageCount}`, value: String(pages[0] + 1) },
    });
    const n = Number.parseInt(v ?? '', 10);
    if (n) api.current?.goto(Math.min(comic.pageCount, Math.max(1, n)) - 1);
  };

  const last = Math.max(...pages);
  const label = pages.length > 1 ? `${pages[0] + 1}-${last + 1}` : `${last + 1}`;
  const next = panel === 'end' ? nextIssue(comic) : undefined;
  const shared = {
    comic,
    startPage: pageRef.current,
    settings: S,
    api,
    onPages,
    onZoom: setZoom,
    onTap: () => {
      setControls((c) => !c);
      setPoke((n) => n + 1);
    },
    onEnd: () => setPanel('end'),
  };
  const show = controls && panel !== 'end';
  const bar = { duration: 0.22, ease: [0.2, 0.8, 0.3, 1] as const };

  return (
    <div className="fade-in fixed inset-0 z-20 bg-bg" onPointerDownCapture={() => setPoke((n) => n + 1)}>
      {mode === 'scroll' ? <ScrollView key="scroll" {...shared} /> : <PagedView key="paged" {...shared} double={mode === 'double'} />}

      {/* Fio de progresso, visível mesmo com os controles recolhidos */}
      {!S.focusMode && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[3px] bg-ink/10" aria-hidden="true">
          <div className="h-full origin-left bg-blue transition-transform duration-300" style={{ transform: `scaleX(${(last + 1) / comic.pageCount})` }} />
        </div>
      )}
      {!S.focusMode && !show && (
        <span className="pointer-events-none absolute right-3 bottom-3 rounded-md bg-black/60 px-2 py-0.5 font-display text-sm text-white/85 tabular-nums">
          {label} / {comic.pageCount}
        </span>
      )}

      <AnimatePresence>
        {show && (
          <motion.header
            key="top"
            initial={{ y: '-100%' }}
            animate={{ y: 0 }}
            exit={{ y: '-100%' }}
            transition={bar}
            className="glass absolute inset-x-0 top-0 flex items-center gap-1 px-2 pt-[env(safe-area-inset-top)] shadow-lg md:px-4"
          >
            <IconButton label="Voltar" onClick={back}>
              <ArrowLeft />
            </IconButton>
            <h1 className="min-w-0 flex-1 truncate px-2 py-5 text-2xl">{comic.title}</h1>
            <Button onClick={() => insights.set({ open: true })} aria-label="Stark Insights" className="!px-4 text-gold">
              <Lightbulb size={20} /> <span className="font-display font-bold uppercase [font-stretch:80%] max-md:hidden">Stark Insights</span>
            </Button>
            <IconButton label={comic.favorite ? 'Remover dos favoritos' : 'Adicionar aos favoritos'} onClick={() => toggleFavorite(comic.id)}>
              <Star className={comic.favorite ? 'fill-gold text-gold' : ''} />
            </IconButton>
            <IconButton label={full ? 'Sair da tela cheia' : 'Tela cheia'} onClick={() => setFullscreen(!full)}>
              {full ? <Minimize /> : <Maximize />}
            </IconButton>
            <IconButton label="Ajustes de leitura" onClick={() => setPanel('view')}>
              <SlidersHorizontal />
            </IconButton>
          </motion.header>
        )}
        {show && (
          <motion.footer
            key="bottom"
            initial={{ y: '100%' }}
            animate={{ y: 0 }}
            exit={{ y: '100%' }}
            transition={bar}
            className="glass absolute inset-x-0 bottom-0 flex flex-wrap items-center gap-x-3 px-4 pt-1 pb-[calc(0.25rem+env(safe-area-inset-bottom))] shadow-[0_-8px_24px_rgb(0_0_0/0.3)] md:flex-nowrap md:px-6 md:py-3"
          >
            <button
              type="button"
              onClick={askPage}
              aria-label={`Página ${label} de ${comic.pageCount}. Ir para outra página`}
              className="order-2 min-h-12 shrink-0 rounded-lg px-3 font-display text-lg tabular-nums hover:bg-raised md:order-none"
            >
              {label} <span className="text-dim">/ {comic.pageCount}</span>
            </button>
            <PageSlider
              page={pages[0]}
              count={comic.pageCount}
              comicId={comic.id}
              onStart={() => (sliding.current = true)}
              onEnd={(p) => {
                api.current?.goto(p);
                setTimeout(() => (sliding.current = false), 900);
              }}
            />
            <div className="order-3 ml-auto flex items-center md:order-none md:ml-0">
              {zoom > 1.01 && (
                <Button variant="quiet" onClick={() => api.current?.resetZoom()} className="font-display tabular-nums">
                  {Math.round(zoom * 100)}%
                </Button>
              )}
              <IconButton label="Miniaturas" onClick={() => setPanel('thumbs')}>
                <LayoutGrid />
              </IconButton>
              <IconButton
                label="Leitura sem distrações"
                active={S.focusMode}
                onClick={() => {
                  settings.set({ focusMode: !S.focusMode });
                  setControls(false);
                }}
              >
                <EyeOff />
              </IconButton>
              <JarvisButton inline />
            </div>
          </motion.footer>
        )}
      </AnimatePresence>

      <Sheet open={panel === 'thumbs'} onClose={() => setPanel('none')} title="Páginas" wide>
        <Thumbs
          comic={comic}
          current={pages}
          onPick={(p) => {
            setPanel('none');
            api.current?.goto(p);
          }}
        />
      </Sheet>

      <Sheet open={panel === 'view'} onClose={() => setPanel('none')} title="Ajustes de leitura" side>
        <ViewPanel zoom={zoom} api={() => api.current} />
      </Sheet>

      <InsightsPanel comic={comic} />

      <Sheet open={panel === 'end'} onClose={() => setPanel('none')} title="Fim da edição">
        <p className="caption mb-5 text-lg">{next ? 'Continua na próxima edição...' : 'Fim... por enquanto!'}</p>
        <p className="text-dim">
          Você chegou ao final de <span className="text-ink">{comic.title}</span>.
        </p>
        <div className="mt-6 grid gap-3">
          {next && (
            <Button variant="primary" onClick={() => openComic(next.id)}>
              <BookOpen size={20} /> Ler {next.title}
            </Button>
          )}
          <Button variant={next ? 'secondary' : 'primary'} onClick={back}>
            Voltar ao app
          </Button>
          <Button
            onClick={async () => {
              setPanel('none');
              if (await askRestart(comic.id)) api.current?.goto(0);
            }}
          >
            Reiniciar leitura
          </Button>
          <Button variant="quiet" onClick={() => setPanel('none')}>
            Continuar na última página
          </Button>
        </div>
      </Sheet>
    </div>
  );
}

/** Barra de páginas com prévia: só navega ao soltar. */
function PageSlider({ page, count, comicId, onStart, onEnd }: { page: number; count: number; comicId: string; onStart(): void; onEnd(p: number): void }) {
  const [drag, setDrag] = useState<number | null>(null);
  const v = drag ?? page;
  const thumb = useThumb(comicId, v, drag !== null);
  const end = () => {
    if (drag !== null) onEnd(drag);
    setDrag(null);
  };
  return (
    <div className="relative order-1 w-full md:order-none md:w-auto md:flex-1">
      {drag !== null && (
        <div
          className="pointer-events-none absolute bottom-14 w-28 -translate-x-1/2 overflow-hidden rounded-lg bg-raised text-center shadow-2xl ring-1 ring-line"
          style={{ left: `clamp(3.5rem, ${(v / Math.max(1, count - 1)) * 100}%, calc(100% - 3.5rem))` }}
        >
          <div className="aspect-[0.66]">{thumb && <img src={thumb} alt="" className="h-full w-full object-cover" />}</div>
          <span className="block py-1 font-display tabular-nums">{v + 1}</span>
        </div>
      )}
      <input
        type="range"
        min={0}
        max={Math.max(1, count - 1)}
        value={v}
        aria-label="Página"
        aria-valuetext={`Página ${v + 1} de ${count}`}
        onPointerDown={onStart}
        onChange={(e) => {
          onStart();
          setDrag(Math.min(count - 1, Number(e.target.value)));
        }}
        onPointerUp={end}
        onKeyUp={end}
        onBlur={end}
        style={{ ['--fill' as string]: `${(v / Math.max(1, count - 1)) * 100}%` }}
        className="block"
      />
    </div>
  );
}

function Thumbs({ comic, current, onPick }: { comic: Comic; current: number[]; onPick(p: number): void }) {
  return (
    <div className="grid grid-cols-3 gap-4 pt-1 sm:grid-cols-5 md:grid-cols-6">
      {comic.dims.map((_, i) => (
        <Thumb key={i} comic={comic} page={i} on={current.includes(i)} read={comic.readPages.includes(i)} onPick={onPick} />
      ))}
    </div>
  );
}

function Thumb({ comic, page, on, read, onPick }: { comic: Comic; page: number; on: boolean; read: boolean; onPick(p: number): void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false);
  const url = useThumb(comic.id, page, visible);
  useEffect(() => {
    const el = ref.current!;
    if (on) el.scrollIntoView({ block: 'center' });
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { rootMargin: '300px' });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <button ref={ref} type="button" onClick={() => onPick(page)} aria-current={on} aria-label={`Página ${page + 1}${read ? ', lida' : ''}`}>
      <span className={`block aspect-[0.66] overflow-hidden rounded-md bg-raised ${on ? 'ring-3 ring-blue shadow-[0_0_18px_var(--glow)]' : ''}`}>
        {url && <img src={url} alt="" className="h-full w-full object-cover" />}
      </span>
      <span className={`mt-1 block text-center font-display text-sm tabular-nums ${on ? 'font-semibold text-ink' : read ? 'text-ink/80' : 'text-dim'}`}>
        {page + 1}
      </span>
    </button>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mb-6">
      <h3 className="mb-2.5 text-xl">{title}</h3>
      {children}
    </section>
  );
}

function ViewPanel({ zoom, api }: { zoom: number; api(): ReaderApi | null }) {
  const S = settings.use((s) => s);
  return (
    <>
      <Group title="Modo">
        <Segmented
          label="Modo de leitura"
          value={S.reading}
          onChange={(reading) => settings.set({ reading })}
          options={[
            { value: 'auto', label: 'Auto', icon: <Sparkles size={20} /> },
            { value: 'single', label: 'Uma', icon: <File size={20} /> },
            { value: 'double', label: 'Duas', icon: <BookOpen size={20} /> },
            { value: 'scroll', label: 'Rolagem', icon: <GalleryVertical size={20} /> },
          ]}
        />
      </Group>
      <Group title="Ajustar página">
        <Segmented
          label="Ajustar página"
          value={S.fit}
          onChange={(fit) => settings.set({ fit })}
          options={[
            { value: 'screen', label: 'À tela', icon: <Scan size={20} /> },
            { value: 'width', label: 'À largura', icon: <MoveHorizontal size={20} /> },
            { value: 'height', label: 'À altura', icon: <MoveVertical size={20} /> },
          ]}
        />
      </Group>
      <Group title="Zoom">
        <div className="flex items-center gap-2">
          <Button onClick={() => api()?.zoom(1 / 1.3)} aria-label="Diminuir zoom">
            <Minus size={20} />
          </Button>
          <Button className="flex-1 font-display tabular-nums" onClick={() => api()?.resetZoom()}>
            {Math.round(zoom * 100)}%
          </Button>
          <Button onClick={() => api()?.zoom(1.3)} aria-label="Aumentar zoom">
            <Plus size={20} />
          </Button>
        </div>
      </Group>
      {S.reading !== 'scroll' && (
        <Group title="Virada de página">
          <Segmented
            label="Virada de página"
            value={S.transition}
            onChange={(transition) => settings.set({ transition })}
            options={[
              { value: 'flip', label: 'Page Flip 3D' },
              { value: 'slide', label: 'Slide' },
              { value: 'instant', label: 'Instantâneo' },
            ]}
          />
          <div className="mt-3">
            <Toggle label="Animações" value={S.animations} onChange={(animations) => settings.set({ animations })} />
            <Range
              label="Velocidade"
              min={0.5}
              max={2}
              step={0.25}
              value={S.flipSpeed}
              format={(v) => `${v.toLocaleString('pt-BR')}x`}
              onChange={(flipSpeed) => settings.set({ flipSpeed })}
            />
          </div>
        </Group>
      )}
      <Button className="w-full" onClick={() => go('ajustes')}>
        Todos os ajustes
      </Button>
    </>
  );
}


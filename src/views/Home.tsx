import { OnlyHere } from '../social/Migration';
import { useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ArrowRight, BookOpen, Download, HardDrive, Play } from 'lucide-react';
import { ComicCard, Cover, useTilt } from '../components/ComicCard';
import { DropTarget } from '../components/ImportSheet';
import { Button } from '../components/ui';
import { Pulse } from '../jarvis/Panel';
import { chat } from '../jarvis/chat';
import type { Comic } from '../lib/db';
import {
  formatBytes,
  library,
  nextIssue,
  plural,
  progressOf,
  sortComics,
  statusOf,
  useCoverArt,
} from '../lib/library';
import { openComic } from '../lib/open';
import { go } from '../lib/router';
import { settings } from '../lib/settings';
import { isLow, useStorageInfo } from '../lib/storage';
import { addDays, formatWeek } from '../../shared/stats.js';
import { sir } from '../jarvis/manner';
import { thisWeek, useReading } from '../lib/reading-stats';
import { playRecap, recapView, seenRecap } from '../recap/data';
import { SessionRow } from './History';
import { libraryView } from './library-view';

const greeting = () => {
  const h = new Date().getHours();
  return h < 5 ? 'Boa madrugada' : h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite';
};

export function Home() {
  const comics = library.use((s) => s.comics);
  const sessions = library.use((s) => s.sessions);
  settings.use((s) => s.jarvisAddress + s.userName);
  const [storage] = useStorageInfo();

  const going = sortComics(comics.filter((c) => statusOf(c) === 'lendo'), 'lidos');
  const recent = sortComics(comics, 'recentes');
  const hero = going[0] ?? recent.find((c) => statusOf(c) === 'nova') ?? sortComics(comics, 'lidos')[0];
  const favorites = sortComics(comics.filter((c) => c.favorite), 'lidos');

  // Destaques: o que está em leitura primeiro, depois o que chegou e ainda não foi aberto.
  const slides = [...new Set([...going.slice(0, 3), ...recent.filter((c) => statusOf(c) === 'nova'), ...sortComics(comics, 'lidos')])].slice(0, 5);

  return (
    <div className="pb-32 md:pb-24">
      {hero ? (
        <>
          <Billboard slides={slides} />
          <JarvisLine greeting={`${greeting()}, ${sir()}.`} text={remark(hero)} />
          <RecapCall />
          <OnlyHere className="mx-5 mt-6 md:mx-9" />
          {storage && isLow(storage) && (
            <button
              type="button"
              onClick={() => go('ajustes')}
              className="mx-5 mt-6 flex w-[calc(100%-2.5rem)] items-center gap-4 rounded-xl bg-raised px-5 py-4 text-left ring-1 ring-gold/50 md:mx-9 md:w-[calc(100%-4.5rem)]"
            >
              <HardDrive className="shrink-0 text-gold" />
              <span className="flex-1">
                O espaço está acabando: restam {formatBytes(Math.max(0, storage.quota - storage.usage))} para novos quadrinhos.
              </span>
              <span className="text-dim">Gerenciar</span>
            </button>
          )}
          {going.length > 1 && <Row title="Continue lendo" items={going.slice(1)} />}
          <Row title="Adicionados recentemente" items={recent.slice(0, 14)} />
          <Row
            title="Favoritos"
            items={favorites}
            more={favorites.length > 0 ? () => (libraryView.set({ filter: 'favoritas', query: '' }), go('biblioteca')) : undefined}
            empty="Toque na estrela de uma capa para guardá-la aqui."
          />
          <Stats comics={comics} />
          <section className="mt-14 px-5 md:px-9">
            <SectionHead title="Minha biblioteca" more={() => (libraryView.set({ filter: 'todas', query: '' }), go('biblioteca'))} />
            <div className="grid grid-cols-2 gap-x-6 gap-y-8 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
              {sortComics(comics, 'nome')
                .slice(0, 12)
                .map((c) => (
                  <ComicCard key={c.id} comic={c} />
                ))}
            </div>
          </section>
          <section className="mt-14 px-5 md:px-9">
            <SectionHead title="Histórico de leitura" more={sessions.length ? () => go('historico') : undefined} />
            {sessions.length ? (
              <ul className="divide-y divide-line">
                {sessions.slice(0, 5).map((s) => (
                  <SessionRow key={s.id} session={s} />
                ))}
              </ul>
            ) : (
              <p className="text-dim">Suas sessões de leitura aparecem aqui.</p>
            )}
          </section>
        </>
      ) : (
        <Welcome />
      )}
    </div>
  );
}

function Welcome() {
  return (
    <section className="relative overflow-hidden px-5 py-10 md:px-9 md:py-14">
      <div className="halftone absolute inset-0 opacity-45 [mask-image:linear-gradient(115deg,transparent_35%,black)]" aria-hidden="true" />
      <div className="relative mx-auto grid max-w-6xl gap-10 md:min-h-[52dvh] md:grid-cols-2 md:items-center">
        <div>
          <p className="caption text-lg">Edição nº 1: o começo de tudo...</p>
          <h2 className="mt-6 text-5xl [text-shadow:0_0_30px_var(--glow)] md:text-7xl">Traga seu primeiro quadrinho</h2>
          <p className="mt-5 max-w-prose text-lg text-dim">
            As páginas são extraídas e guardadas neste aparelho. Nada é enviado para a internet, e a leitura continua funcionando offline.
          </p>
        </div>
        <div className="relative md:h-80">
          <span className="burst absolute -top-12 -right-3 z-10 grid h-28 w-36 rotate-6 place-items-center bg-red text-3xl text-white">Vuush!</span>
          <div className="h-full bg-panel/90">
            <DropTarget />
          </div>
        </div>
      </div>
      <JarvisLine greeting={`${greeting()}, ${sir()}.`} text="Sistemas prontos. Falta só a leitura." />
    </section>
  );
}

const remark = (c: Comic) => {
  const left = c.pageCount - c.lastPage - 1;
  const status = statusOf(c);
  if (status === 'nova') return 'Esta permanece fechada. Apenas uma observação.';
  if (status === 'concluida') return 'Tudo lido. Sugiro providenciar mais material.';
  return left <= 5 ? `${left === 1 ? 'Resta' : 'Restam'} ${plural(left, 'página', 'páginas')}. Seria uma pena parar agora.` : `Marquei a página ${c.lastPage + 1}. Quando desejar.`;
};

/** Destaque da abertura: um painel por quadrinho, passado com o dedo. */
function Billboard({ slides }: { slides: Comic[] }) {
  const track = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(0);
  const show = (i: number) =>
    track.current?.scrollTo({ left: i * track.current.clientWidth, behavior: settings.get().animations ? 'smooth' : 'instant' });
  return (
    <section aria-label="Destaques" className="relative">
      <div className="[clip-path:polygon(0_0,100%_0,100%_calc(100%-3.2vw),0_100%)]">
        <div
          ref={track}
          onScroll={(e) => setAt(Math.round(e.currentTarget.scrollLeft / e.currentTarget.clientWidth))}
          className="no-bar flex snap-x snap-mandatory overflow-x-auto overscroll-x-contain"
        >
          {slides.map((c, i) => (
            <Slide key={c.id} comic={c} near={Math.abs(i - at) <= 1} />
          ))}
        </div>
      </div>
      {/* Tubo de neon na calha entre o destaque e o resto da página */}
      <svg viewBox="0 0 100 3.2" preserveAspectRatio="none" aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-[3.2vw] w-full overflow-visible drop-shadow-[0_0_10px_var(--blue)]">
        <line x1="0" y1="3.2" x2="100" y2="0" stroke="var(--blue)" strokeWidth="4" vectorEffect="non-scaling-stroke" />
      </svg>
      {slides.length > 1 && (
        <div className="absolute inset-x-0 bottom-[calc(3.2vw+0.25rem)] flex justify-center">
          {slides.map((c, i) => (
            <button key={c.id} type="button" onClick={() => show(i)} aria-label={`Destaque ${i + 1}: ${c.title}`} aria-current={i === at} className="grid h-12 w-12 place-items-center">
              <span className={`h-2 w-9 -skew-x-[24deg] ${i === at ? 'tube' : 'bg-white/45'}`} />
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function Slide({ comic: c, near }: { comic: Comic; near: boolean }) {
  const art = useCoverArt(c.id, near);
  const tilt = useTilt();
  const status = statusOf(c);
  const next = status === 'concluida' ? nextIssue(c) : undefined;
  return (
    <article className="relative flex min-h-[27rem] w-full shrink-0 snap-start snap-always items-center overflow-hidden bg-panel md:min-h-[min(62dvh,38rem)]">
      {art && <img src={art} alt="" draggable={false} decoding="async" className="absolute inset-0 h-full w-full object-cover object-[50%_32%]" />}
      <div className="absolute inset-0 bg-linear-to-r from-bg via-bg/80 to-bg/15" />
      <div className="absolute inset-0 bg-linear-to-t from-bg/80 to-transparent to-40%" />
      <div className="halftone absolute inset-0 opacity-50 [mask-image:linear-gradient(100deg,black,transparent_48%)]" aria-hidden="true" />
      <div className="relative flex w-full items-center gap-12 px-5 pt-8 pb-24 md:px-14">
        <div className="min-w-0 flex-1">
          <p className="caption text-base md:text-lg">
            {status === 'lendo' ? `Enquanto isso, na página ${c.lastPage + 1}...` : status === 'nova' ? 'Uma nova história começa...' : 'Fim... ou será que não?'}
          </p>
          <h2 className="mt-5 line-clamp-3 max-w-3xl text-5xl [text-shadow:0_2px_18px_rgb(0_0_0/0.8)] md:text-7xl">{c.title}</h2>
          <Telemetry comic={c} />
          <Button variant="primary" className="mt-7 ml-2 min-h-15 !px-9 text-xl" onClick={() => openComic(next?.id ?? c.id)}>
            {c.local === false && !next ? <Download size={22} /> : <BookOpen size={22} />}
            {next ? `Ler ${next.title}` : status === 'lendo' ? 'Continuar' : status === 'nova' ? 'Começar a ler' : 'Abrir'}
          </Button>
        </div>
        <button type="button" {...tilt} onClick={() => openComic(c.id)} aria-label={`Ler ${c.title}`} className="cover-hit hidden w-52 shrink-0 rotate-3 sm:block md:w-60 lg:mr-10 lg:w-64">
          <Cover comic={c} />
        </button>
      </div>
    </article>
  );
}

/** Régua de páginas: cada traço é uma página (ou um grupo delas), lida ou por ler. */
function Telemetry({ comic: c }: { comic: Comic }) {
  const n = Math.min(c.pageCount, 60);
  const read = new Set(c.readPages.map((p) => Math.floor((p / c.pageCount) * n)));
  const here = Math.floor((c.lastPage / c.pageCount) * n);
  return (
    <div className="mt-6 max-w-lg">
      <div className="flex h-8 -skew-x-[14deg] items-end gap-[3px]" aria-hidden="true">
        {Array.from({ length: n }, (_, i) => (
          <span key={i} className={`flex-1 ${i === here && c.lastReadAt ? 'h-full bg-white' : read.has(i) ? 'h-3/5 bg-blue' : 'h-2/5 bg-white/30'}`} />
        ))}
      </div>
      <p className="mt-2.5 font-display text-xl font-semibold tabular-nums [font-stretch:85%]">
        {c.lastReadAt ? `Página ${c.lastPage + 1} de ${c.pageCount}` : `${c.pageCount} páginas`}
        {c.lastReadAt && <span className="ml-3 text-blue">{Math.round(progressOf(c) * 100)}%</span>}
      </p>
    </div>
  );
}

function JarvisLine({ greeting, text }: { greeting: string; text: string }) {
  const enabled = settings.use((s) => s.jarvisEnabled);
  if (!enabled) return null;
  return (
    <button type="button" aria-label={`J.A.R.V.I.S.: ${greeting} ${text}`} onClick={() => chat.set({ open: true })} className="relative mt-6 flex items-end gap-6 pr-24 pl-5 text-left md:px-9">
      <span className="grid size-15 shrink-0 place-items-center rounded-2xl bg-panel text-blue shadow-[0_0_24px_var(--glow)] ring-2 ring-blue">
        <Pulse className="h-7" />
      </span>
      <span className="balloon mb-2 text-lg leading-snug">
        {greeting} {text}
      </span>
    </button>
  );
}

/** Progresso geral contado como uma tira de quatro quadros. */
function Stats({ comics }: { comics: Comic[] }) {
  const total = comics.reduce((n, c) => n + c.pageCount, 0);
  const read = comics.reduce((n, c) => n + Math.round(progressOf(c) * c.pageCount), 0);
  const count = (s: string) => comics.filter((c) => statusOf(c) === s).length;
  const small = [
    { n: count('concluida'), label: 'concluídas', look: 'bg-gold text-[#10131a]', cut: { '--a': '2rem', '--b': '0px' } },
    { n: count('lendo'), label: 'em andamento', look: 'bg-red text-white', cut: { '--a': '0px', '--b': '2rem' } },
    { n: count('nova'), label: 'não iniciadas', look: 'bg-raised text-ink', cut: { '--a': '2rem', '--b': '0px' } },
  ];
  return (
    <section className="mt-14 px-5 md:px-9" aria-label="Progresso geral de leitura">
      <SectionHead title="Sua jornada até aqui" />
      <div className="strip grid grid-cols-3 gap-2.5 md:grid-cols-[2.2fr_1fr_1fr_1fr]">
        <div className="relative col-span-3 overflow-hidden bg-blue p-6 text-[#03131c] md:col-span-1" style={{ ['--b' as string]: '2rem' }}>
          <div className="halftone absolute inset-0 opacity-25 [--dot:#03131c] [mask-image:linear-gradient(to_left,black,transparent_70%)]" aria-hidden="true" />
          <p className="relative font-sfx text-7xl leading-none tabular-nums">{Math.round((read / total) * 100)}%</p>
          <p className="relative mt-2 font-semibold">
            da biblioteca lida, {read.toLocaleString('pt-BR')} de {total.toLocaleString('pt-BR')} páginas
          </p>
        </div>
        {small.map((p) => (
          <div key={p.label} className={`flex flex-col justify-end py-6 pr-3 pl-6 md:pl-9 ${p.look}`} style={p.cut as CSSProperties}>
            <p className="font-sfx text-5xl leading-none tabular-nums">{p.n}</p>
            <p className="mt-2 leading-tight font-semibold">{p.label}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

/** Toda segunda-feira, a semana que terminou vira um convite. Fica até ser vista. */
function RecapCall() {
  const { weeks } = useReading();
  recapView.use((s) => s.playing);
  const last = addDays(thisWeek(), -7);
  if (!weeks.includes(last) || seenRecap() >= last) return null;
  return (
    <button type="button" onClick={() => playRecap(last)} className="relative mx-5 mt-8 flex w-[calc(100%-2.5rem)] items-center gap-5 overflow-hidden bg-[linear-gradient(115deg,#2b0a6b,#b4007a_60%,#f0142f)] p-6 text-left text-white md:mx-9 md:w-[calc(100%-4.5rem)] md:p-8">
      <span className="halftone absolute inset-0 opacity-30 [--dot:#fff] [mask-image:linear-gradient(110deg,transparent_40%,black)]" aria-hidden="true" />
      <span className="relative min-w-0 flex-1">
        <span className="block font-display text-4xl leading-none font-extrabold uppercase [font-stretch:72%] md:text-5xl">Seu Stark Recap chegou</span>
        <span className="mt-2 block text-lg">Semana de {formatWeek(last)}</span>
      </span>
      <span className="relative grid size-16 shrink-0 place-items-center bg-white text-[#7a0fb0] [clip-path:polygon(12%_0,100%_0,88%_100%,0_100%)]">
        <Play size={30} className="fill-current" />
      </span>
    </button>
  );
}

function SectionHead({ title, more }: { title: string; more?: () => void }) {
  return (
    <div className="mb-5 flex min-h-12 items-center gap-5">
      <h2 className="text-3xl md:text-4xl">{title}</h2>
      <span className="tube h-[2px] flex-1 opacity-70" aria-hidden="true" />
      {more && (
        <Button variant="quiet" onClick={more} className="-mr-3">
          Ver tudo <ArrowRight size={18} />
        </Button>
      )}
    </div>
  );
}

function Row({ title, items, more, empty }: { title: string; items: Comic[]; more?: () => void; empty?: ReactNode }) {
  return (
    <section className="mt-14">
      <div className="px-5 md:px-9">
        <SectionHead title={title} more={more} />
        {!items.length && <p className="text-dim">{empty}</p>}
      </div>
      {items.length > 0 && (
        <div className="no-bar flex snap-x scroll-px-5 gap-6 overflow-x-auto px-5 pt-5 pb-3 md:scroll-px-9 md:px-9">
          {items.map((c) => (
            <div key={c.id} className="w-36 shrink-0 snap-start md:w-44">
              <ComicCard comic={c} />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

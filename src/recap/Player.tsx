import { AnimatePresence, animate, motion } from 'motion/react';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Pause, Play, Share2, X } from 'lucide-react';
import { formatDuration, type Summary } from '../../shared/stats.js';
import { Button, IconButton, Logo } from '../components/ui';
import { useCover } from '../lib/library';
import { settings } from '../lib/settings';
import { buildRecap, dayName, markSeen, recapView, type Recap } from './data';

const SECONDS = 8;
const ease = [0.16, 1, 0.3, 1] as const;

export function RecapPlayer() {
  const week = recapView.use((s) => s.playing);
  return <AnimatePresence>{week && <Show key={week} week={week} />}</AnimatePresence>;
}

interface Scene {
  id: string;
  /** Fundo próprio de cada tela. */
  bg: string;
  ink: string;
  view: ReactNode;
}

function Show({ week }: { week: string }) {
  const r = useMemo(() => buildRecap(week), [week]);
  const animated = settings.use((s) => s.animations);
  const scenes = useMemo(() => build(r), [r]);
  const [[at, dir], setAt] = useState<[number, number]>([0, 1]);
  const [paused, setPaused] = useState(!animated);
  const [held, setHeld] = useState(false);
  const [progress, setProgress] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const sharing = recapView.use((s) => !!s.sharing);
  const last = at === scenes.length - 1;
  const close = () => recapView.set({ playing: undefined });
  const move = (to: number) => {
    if (to < 0 || to >= scenes.length || to === at) return;
    setProgress(0);
    setAt([to, to > at ? 1 : -1]);
  };

  useEffect(() => {
    markSeen(week);
    root.current?.focus();
  }, []);

  useEffect(() => {
    if (paused || held || last || sharing) return;
    let before = performance.now();
    let raf = requestAnimationFrame(function tick(now) {
      const dt = now - before;
      before = now;
      setProgress((p) => Math.min(1, p + dt / 1000 / SECONDS));
      raf = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(raf);
  }, [at, paused, held, last, sharing]);
  useEffect(() => {
    if (progress >= 1) move(at + 1);
  }, [progress]);

  // O botão tocado pode sumir com a tela: o foco volta para a apresentação.
  useEffect(() => {
    if (!root.current?.contains(document.activeElement)) root.current?.focus();
  }, [at]);

  const scene = scenes[at];
  const press = useRef({ x: 0, t: 0 });
  return (
    <motion.div
      ref={root}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={`Stark Recap, ${r.label}`}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.3 }}
      onKeyDown={(e) => {
        if (sharing) return;
        if (e.key === 'ArrowRight' || e.key === ' ') (e.preventDefault(), move(at + 1));
        if (e.key === 'ArrowLeft') move(at - 1);
        if (e.key === 'Escape') close();
      }}
      className="fixed inset-0 z-[60] overflow-hidden bg-black outline-none"
      style={{ color: scene.ink }}
    >
      <AnimatePresence initial={false} custom={dir}>
        <motion.section
          key={scene.id}
          custom={dir}
          variants={{
            // Corte diagonal entre telas, como a calha entre dois quadros.
            enter: (d: number) => ({ clipPath: d > 0 ? 'polygon(130% 0, 130% 0, 100% 100%, 100% 100%)' : 'polygon(0 0, 0 0, -30% 100%, -30% 100%)', zIndex: 2 }),
            rest: { clipPath: 'polygon(0% 0, 130% 0, 100% 100%, -30% 100%)', zIndex: 2 },
            leave: { zIndex: 1, scale: 0.94 },
          }}
          initial="enter"
          animate="rest"
          exit="leave"
          transition={{ duration: animated ? 0.75 : 0, ease }}
          className="absolute inset-0 overflow-hidden"
          style={{ background: scene.bg, color: scene.ink }}
          data-scene={scene.id}
          onPointerDown={(e) => {
            press.current = { x: e.clientX, t: e.timeStamp };
            setHeld(true);
          }}
          onPointerUp={(e) => {
            setHeld(false);
            const dx = e.clientX - press.current.x;
            if (Math.abs(dx) > 60) return move(at + (dx < 0 ? 1 : -1));
            if (e.timeStamp - press.current.t > 300 || (e.target as HTMLElement).closest('button')) return;
            if (!last || e.clientX < innerWidth * 0.3) move(at + (e.clientX < innerWidth * 0.3 ? -1 : 1));
          }}
          onPointerCancel={() => setHeld(false)}
        >
          {scene.view}
        </motion.section>
      </AnimatePresence>

      <header className="pointer-events-none absolute inset-x-0 top-0 z-10 px-4 pt-[calc(0.75rem+env(safe-area-inset-top))] md:px-8">
        <div className="flex gap-1.5" role="progressbar" aria-label="Progresso da apresentação" aria-valuemin={1} aria-valuemax={scenes.length} aria-valuenow={at + 1}>
          {scenes.map((s, i) => (
            <span key={s.id} className="h-1.5 flex-1 -skew-x-[24deg] overflow-hidden bg-current/30">
              <span className="block h-full origin-left bg-current" style={{ transform: `scaleX(${i < at ? 1 : i === at ? (last || paused ? 1 : progress) : 0})` }} />
            </span>
          ))}
        </div>
        <div className="pointer-events-auto mt-2 flex items-center justify-between">
          <span className="font-display font-bold uppercase [font-stretch:80%]">Stark Recap</span>
          <span className="flex items-center">
            {!last && (
              <>
                <IconButton label={paused ? 'Continuar' : 'Pausar'} onClick={() => setPaused(!paused)} className="!text-current hover:!bg-black/20">
                  {paused ? <Play /> : <Pause />}
                </IconButton>
                <button type="button" onClick={() => move(scenes.length - 1)} className="min-h-12 px-3 font-semibold">
                  Pular
                </button>
              </>
            )}
            <IconButton label="Fechar retrospectiva" onClick={close} className="!text-current hover:!bg-black/20">
              <X />
            </IconButton>
          </span>
        </div>
      </header>

      <footer className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex items-center justify-between gap-3 p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] md:p-8">
        <Button onClick={() => move(at - 1)} disabled={at === 0} className="pointer-events-auto !bg-black/35 !text-white !ring-white/25 disabled:!opacity-0">
          <ArrowLeft size={20} /> Voltar
        </Button>
        {last ? (
          <Button variant="primary" onClick={() => recapView.set({ sharing: week })} className="pointer-events-auto mr-2 min-h-14 text-xl">
            <Share2 size={21} /> Compartilhar
          </Button>
        ) : (
          <Button onClick={() => move(at + 1)} className="pointer-events-auto !bg-black/35 !text-white !ring-white/25">
            Próxima <ArrowRight size={20} />
          </Button>
        )}
      </footer>
    </motion.div>
  );
}

/* ---------- Peças ---------- */

const rise = (delay = 0) => ({ initial: { y: 70, opacity: 0 }, animate: { y: 0, opacity: 1 }, transition: { delay: 0.35 + delay, duration: 0.7, ease } });
const slam = (delay = 0) => ({ initial: { scale: 2.6, opacity: 0, rotate: -9 }, animate: { scale: 1, opacity: 1, rotate: 0 }, transition: { delay: 0.35 + delay, duration: 0.45, ease } });

function Count({ to, format = (n) => Math.round(n).toLocaleString('pt-BR') }: { to: number; format?: (n: number) => string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!settings.get().animations) return;
    ref.current!.textContent = format(0);
    const c = animate(0, to, { duration: 1.5, delay: 0.45, ease: 'easeOut', onUpdate: (v) => ref.current && (ref.current.textContent = format(v)) });
    return () => {
      c.stop();
      if (ref.current) ref.current.textContent = format(to);
    };
  }, [to]);
  return <span ref={ref}>{format(to)}</span>;
}

function Rays({ color, className = '', speed = 60 }: { color: string; className?: string; speed?: number }) {
  return (
    <motion.div
      aria-hidden="true"
      className={`absolute top-1/2 left-1/2 size-[240vmax] ${className}`}
      style={{ x: '-50%', y: '-50%', background: `repeating-conic-gradient(${color} 0deg 7deg, transparent 7deg 18deg)`, maskImage: 'radial-gradient(circle, transparent 6%, black 40%)' }}
      animate={{ rotate: 360 }}
      transition={{ duration: speed, repeat: Infinity, ease: 'linear' }}
    />
  );
}

const Dots = ({ color, mask, className = '' }: { color: string; mask: string; className?: string }) => (
  <motion.div
    aria-hidden="true"
    className={`halftone absolute -inset-20 [background-size:18px_18px] ${className}`}
    style={{ ['--dot' as string]: color, maskImage: mask }}
    animate={{ x: [0, 18], y: [0, 18] }}
    transition={{ duration: 3, repeat: Infinity, ease: 'linear' }}
  />
);

const Frame = ({ children, className = '' }: { children: ReactNode; className?: string }) => (
  <div className={`relative mx-auto flex h-full max-w-6xl flex-col justify-center px-6 pt-24 pb-28 md:px-14 ${className}`}>{children}</div>
);
const Line = ({ children, delay = 0, className = '' }: { children: ReactNode; delay?: number; className?: string }) => (
  <motion.p {...rise(delay)} className={`font-display text-3xl leading-tight font-bold [font-stretch:85%] md:text-5xl ${className}`}>
    {children}
  </motion.p>
);
const HUGE = 'font-sfx leading-[0.85] tabular-nums';

function BigCover({ id, className = '' }: { id?: string; className?: string }) {
  const url = useCover(id);
  return <div className={`cover ${className}`}>{url && <img src={url} alt="" />}</div>;
}

/* ---------- Telas ---------- */

function build(r: Recap): Scene[] {
  const s = r.now;
  const when = r.partial ? 'nesta semana, até agora' : 'nesta semana';
  const scenes: Scene[] = [
    { id: 'abertura', bg: 'radial-gradient(circle at 50% 45%, #0b4b7a, #05070d 70%)', ink: '#fff', view: <Opening r={r} /> },
    { id: 'tempo', bg: 'linear-gradient(140deg, #2b0a6b, #7a0fb0 55%, #ff2d8a)', ink: '#fff', view: <Time s={s} when={when} /> },
    { id: 'paginas', bg: 'linear-gradient(200deg, #ff5a1f, #e3102d 60%, #8a0020)', ink: '#fff', view: <Pages s={s} when={when} /> },
  ];
  if (s.top) scenes.push({ id: 'mais-lido', bg: '#05070d', ink: '#fff', view: <Top s={s} /> });
  if (s.bestDay) scenes.push({ id: 'dia', bg: 'linear-gradient(160deg, #ffe14d, #ffb300)', ink: '#10131a', view: <Day s={s} /> });
  scenes.push({ id: 'concluidos', bg: 'linear-gradient(150deg, #00c8ff, #0070ff)', ink: '#03131c', view: <Finished s={s} /> });
  if (s.character) scenes.push({ id: 'personagem', bg: 'linear-gradient(150deg, #ff3d6e, #6a00b8)', ink: '#fff', view: <Hero s={s} /> });
  if (r.style) scenes.push({ id: 'estilo', bg: 'radial-gradient(circle at 50% 50%, #3a1078, #0a0416 75%)', ink: '#fff', view: <Style r={r} /> });
  scenes.push({ id: 'evolucao', bg: '#0b101a', ink: '#fff', view: <Evolution r={r} /> });
  scenes.push({ id: 'final', bg: 'radial-gradient(circle at 75% 20%, #14407a, #05070d 65%)', ink: '#fff', view: <Finale r={r} /> });
  return scenes;
}

function Opening({ r }: { r: Recap }) {
  return (
    <>
      <Rays color="rgb(0 200 255 / 0.22)" />
      <Dots color="#00c8ff" mask="radial-gradient(circle, transparent 35%, black 100%)" className="opacity-60" />
      <Frame className="items-center text-center">
        <motion.div {...slam()}>
          <Logo className="h-24 md:h-36" />
        </motion.div>
        <h2 className="mt-8 text-[clamp(3.2rem,11vw,8.5rem)]">
          {['Seu universo', 'em quadrinhos.'].map((t, i) => (
            <motion.span key={t} className="block" initial={{ x: i ? 200 : -200, opacity: 0, skewX: -18 }} animate={{ x: 0, opacity: 1, skewX: 0 }} transition={{ delay: 0.5 + i * 0.15, duration: 0.8, ease }}>
              {t}
            </motion.span>
          ))}
        </h2>
        <motion.p {...rise(0.6)} className="caption mt-8 text-xl md:text-2xl">
          {r.partial ? 'Parcial da semana de' : 'Semana de'} {r.label}
        </motion.p>
      </Frame>
    </>
  );
}

function Time({ s, when }: { s: Summary; when: string }) {
  const max = Math.max(...s.hours, 1);
  const hours = s.activeMs / 3_600_000;
  return (
    <>
      <Dots color="#ffffff" mask="linear-gradient(120deg, transparent 50%, black)" className="opacity-25" />
      <Frame>
        <div className="grid items-center gap-8 md:grid-cols-[1.25fr_1fr]">
          <div>
            <Line>Você passou</Line>
            <motion.p {...slam(0.15)} className={`${HUGE} my-3 origin-left text-[clamp(5rem,17vw,12rem)]`}>
              {hours >= 1 ? <Count to={hours} format={(n) => n.toLocaleString('pt-BR', { maximumFractionDigits: 1, minimumFractionDigits: 1 })} /> : <Count to={Math.round(s.activeMs / 60000)} />}
            </motion.p>
            <Line delay={0.3}>{hours >= 1 ? 'horas' : 'minutos'} explorando histórias {when}.</Line>
            <motion.p {...rise(0.6)} className="mt-6 max-w-xl text-lg md:text-xl">
              {s.sessions === 1 ? 'Em 1 sessão' : `Em ${s.sessions} sessões`}
              {s.longest && `. A maior durou ${formatDuration(s.longest.activeMs)}, com ${s.longest.title}`}.
              {s.bestHour !== undefined && ` Seu horário mais comum: ${s.bestHour} h.`}
            </motion.p>
            {s.estimated && <p className="mt-3 text-sm opacity-80">Parte do tempo é estimada: vem de sessões anteriores à medição de leitura ativa.</p>}
          </div>
          <svg viewBox="-110 -110 220 220" className="mx-auto w-full max-w-md max-md:hidden" role="img" aria-label="Leitura por hora do dia">
            {s.hours.map((v, h) => {
              const len = 6 + (v / max) * 58;
              return (
                <motion.rect
                  key={h}
                  x={-5}
                  width={10}
                  y={-38 - len}
                  height={len}
                  rx={2}
                  fill={v === max && v > 1 ? '#ffd23f' : '#fff'}
                  fillOpacity={v ? 1 : 0.25}
                  transform={`rotate(${h * 15})`}
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  transition={{ delay: 0.5 + h * 0.035 }}
                />
              );
            })}
            {[0, 6, 12, 18].map((h) => (
              <text key={h} x={Math.sin((h * Math.PI) / 12) * 26} y={-Math.cos((h * Math.PI) / 12) * 26 + 4} textAnchor="middle" fontSize="12" fontWeight="700" fill="#fff">
                {h}h
              </text>
            ))}
          </svg>
        </div>
      </Frame>
    </>
  );
}

function Pages({ s, when }: { s: Summary; when: string }) {
  return (
    <>
      <div className="absolute inset-0 [perspective:1400px]" aria-hidden="true">
        {Array.from({ length: 16 }, (_, i) => (
          <motion.span
            key={i}
            className="absolute top-1/2 left-[74%] h-[50vh] w-[min(33vh,22vw)] origin-left bg-linear-to-r from-[#d9d4c8] to-white shadow-xl max-md:left-1/2 max-md:opacity-40"
            style={{ y: '-50%' }}
            initial={{ rotateY: 0 }}
            animate={{ rotateY: [0, -178] }}
            transition={{ delay: 0.5 + i * 0.2, duration: 1.1, ease: 'easeInOut', repeat: Infinity, repeatDelay: 16 * 0.2 }}
          />
        ))}
      </div>
      <Dots color="#5c0014" mask="linear-gradient(300deg, black, transparent 60%)" className="opacity-50" />
      <Frame>
        <Line>Você virou</Line>
        <motion.p {...slam(0.15)} className={`${HUGE} my-3 origin-left text-[clamp(6.5rem,24vw,17rem)] [text-shadow:6px_6px_0_rgb(0_0_0/0.35)]`}>
          <Count to={s.pages} />
        </motion.p>
        <Line delay={0.3}>{s.pages === 1 ? 'página' : 'páginas'} {when}.</Line>
        <motion.p {...rise(0.6)} className="mt-6 text-lg md:text-xl">
          {s.explored === 1 ? 'Em 1 quadrinho.' : `Espalhadas por ${s.explored} quadrinhos.`}
        </motion.p>
      </Frame>
    </>
  );
}

function Top({ s }: { s: Summary }) {
  const url = useCover(s.top!.comicId);
  return (
    <>
      {url && <img src={url} alt="" className="absolute inset-0 h-full w-full scale-125 object-cover opacity-60 blur-2xl saturate-150" />}
      <Rays color="rgb(255 255 255 / 0.14)" speed={40} />
      <div className="absolute inset-0 bg-linear-to-t from-black/85 via-black/30 to-black/50" />
      <Frame>
        <div className="grid items-center gap-8 md:grid-cols-[auto_1fr] md:gap-16">
          <motion.div initial={{ scale: 3, opacity: 0, rotate: 24 }} animate={{ scale: 1, opacity: 1, rotate: -4 }} transition={{ delay: 0.8, duration: 0.5, ease }} className="relative mx-auto w-[min(46vw,19rem)]">
            <BigCover id={s.top!.comicId} />
            <motion.span initial={{ scale: 0 }} animate={{ scale: 1 }} transition={{ delay: 1.2, type: 'spring', bounce: 0.5 }} className="burst absolute -top-10 -right-14 grid h-28 w-36 rotate-12 place-items-center bg-red text-4xl text-white">
              Pou!
            </motion.span>
          </motion.div>
          <div className="max-md:text-center">
            <Line>Seu quadrinho mais lido foi</Line>
            <motion.h2 {...rise(0.7)} className="mt-4 text-5xl md:text-7xl">
              {s.top!.title}
            </motion.h2>
            <motion.p {...rise(0.9)} className="mt-5 text-lg md:text-xl">
              {s.top!.pages === 1 ? '1 página' : `${s.top!.pages.toLocaleString('pt-BR')} páginas`} em {formatDuration(s.top!.activeMs)}.
            </motion.p>
          </div>
        </div>
      </Frame>
    </>
  );
}

function Day({ s }: { s: Summary }) {
  const max = Math.max(...s.days.map((d) => d.activeMs), 1);
  return (
    <>
      <Dots color="#c77a00" mask="linear-gradient(200deg, black, transparent 60%)" className="opacity-50" />
      <Frame>
        <Line>Seu dia favorito para ler foi</Line>
        <motion.h2 {...slam(0.2)} className="my-3 origin-left text-[clamp(4rem,15vw,11rem)]">
          {dayName(s.bestDay!.day)}
        </motion.h2>
        <div className="mt-4 flex h-[30vh] max-h-72 items-end gap-2 md:gap-3">
          {s.days.map((d, i) => (
            <div key={d.day} className="flex h-full flex-1 flex-col justify-end text-center">
              {d.activeMs > 0 && (
                <motion.span {...rise(0.7 + i * 0.05)} className="mb-1 text-sm font-semibold max-md:hidden">
                  {formatDuration(d.activeMs)}
                </motion.span>
              )}
              <motion.span
                className={`block origin-bottom -skew-x-6 ${d.day === s.bestDay!.day ? 'bg-red' : 'bg-[#10131a]'}`}
                style={{ height: `${Math.max(2, (d.activeMs / max) * 78)}%` }}
                initial={{ scaleY: 0 }}
                animate={{ scaleY: 1 }}
                transition={{ delay: 0.55 + i * 0.07, duration: 0.6, ease }}
              />
              <span className="mt-2 font-display font-bold uppercase [font-stretch:75%]">{dayName(d.day).slice(0, 3)}</span>
            </div>
          ))}
        </div>
        <motion.p {...rise(1)} className="mt-6 text-lg font-semibold md:text-xl">
          {s.streak > 1 ? `Sua maior sequência foi de ${s.streak} dias seguidos.` : 'Um dia de leitura já conta uma história.'}
        </motion.p>
      </Frame>
    </>
  );
}

function Finished({ s }: { s: Summary }) {
  const n = s.finished.length;
  return (
    <>
      <Rays color="rgb(255 255 255 / 0.16)" speed={90} />
      <Frame>
        <div className="grid items-center gap-8 md:grid-cols-2">
          <div>
            {n ? (
              <>
                <Line>Você concluiu</Line>
                <motion.p {...slam(0.15)} className={`${HUGE} my-3 origin-left text-[clamp(8rem,28vw,19rem)] text-white [text-shadow:7px_7px_0_#03131c]`}>
                  <Count to={n} />
                </motion.p>
                <Line delay={0.3}>{n === 1 ? 'quadrinho' : 'quadrinhos'}, da capa ao fim.</Line>
              </>
            ) : (
              <>
                <Line>Nenhum final desta vez.</Line>
                <motion.h2 {...slam(0.2)} className="my-4 origin-left text-6xl text-white md:text-8xl">
                  Continua...
                </motion.h2>
                <Line delay={0.3}>Os melhores arcos levam tempo.</Line>
              </>
            )}
          </div>
          <div className="relative mx-auto h-[38vh] w-full max-w-md max-md:h-[26vh]">
            {(n ? s.finished.map((f) => f.comicId) : s.top ? [s.top.comicId] : []).slice(0, 5).map((id, i, a) => (
              <motion.div
                key={id}
                className="absolute top-0 left-1/2 h-full"
                initial={{ y: 400, rotate: 0, x: '-50%' }}
                animate={{ y: 0, rotate: (i - (a.length - 1) / 2) * 11, x: `${-50 + (i - (a.length - 1) / 2) * 34}%` }}
                transition={{ delay: 0.6 + i * 0.1, duration: 0.8, ease }}
              >
                <BigCover id={id} className="h-full" />
              </motion.div>
            ))}
          </div>
        </div>
      </Frame>
    </>
  );
}

function Hero({ s }: { s: Summary }) {
  return (
    <>
      <Rays color="rgb(255 255 255 / 0.13)" speed={50} />
      <Frame className="items-center text-center">
        <Line>O personagem da sua semana foi</Line>
        <motion.h2 {...slam(0.3)} className="mt-5 text-[clamp(3.5rem,13vw,10rem)]">
          {s.character!.name}
        </motion.h2>
        <motion.p {...rise(0.7)} className="mt-6 text-lg md:text-xl">
          Presente nas HQs de {s.character!.pages.toLocaleString('pt-BR')} páginas que você leu, segundo a ficha dos arquivos.
        </motion.p>
      </Frame>
    </>
  );
}

function Style({ r }: { r: Recap }) {
  return (
    <>
      <motion.div
        aria-hidden="true"
        className="absolute top-1/2 left-1/2 size-[75vmin] rounded-full blur-3xl will-change-transform"
        style={{ x: '-50%', y: '-50%', background: 'conic-gradient(#00c8ff, #ff2d8a, #ffd23f, #7a0fb0, #00c8ff)' }}
        animate={{ rotate: 360, scale: [1, 1.15, 1] }}
        transition={{ rotate: { duration: 14, repeat: Infinity, ease: 'linear' }, scale: { duration: 5, repeat: Infinity } }}
      />
      <Frame className="items-center text-center [perspective:1200px]">
        <Line>Seu estilo de leitor é</Line>
        <motion.div initial={{ rotateY: 180, scale: 0.6, opacity: 0 }} animate={{ rotateY: 0, scale: 1, opacity: 1 }} transition={{ delay: 0.7, duration: 1.1, ease }} className="mt-7 w-full max-w-2xl bg-black/65 p-8 shadow-2xl ring-2 ring-white/70 md:p-12">
          <h2 className="text-5xl md:text-7xl">{r.style!.name}</h2>
          <p className="caption mt-7 text-lg md:text-xl">{r.style!.reason}</p>
        </motion.div>
      </Frame>
    </>
  );
}

function Evolution({ r }: { r: Recap }) {
  const show = (k: string, v: number) => (k === 'activeMs' ? formatDuration(v) : v.toLocaleString('pt-BR'));
  const time = r.changes[0];
  const first = r.before.sessions === 0;
  const prev = r.partial ? 'semana passada' : 'semana anterior';
  return (
    <>
      <motion.div aria-hidden="true" initial={{ x: '60%' }} animate={{ x: '0%' }} transition={{ duration: 1, ease, delay: 0.2 }} className="absolute inset-y-0 right-0 w-[62%] bg-[linear-gradient(200deg,#ff2d8a,#7a0fb0)] [clip-path:polygon(28%_0,100%_0,100%_100%,0_100%)]" />
      <Dots color="#ffffff" mask="linear-gradient(90deg, transparent 45%, black)" className="opacity-20" />
      <Frame>
        <Line>{first ? 'Este é o ponto de partida.' : time.percent === undefined || time.percent === 0 ? `No mesmo ritmo da ${prev}.` : time.percent > 0 ? `${time.percent}% mais leitura que na ${prev}.` : `${-time.percent}% menos leitura que na ${prev}.`}</Line>
        <div className="mt-8 w-full">
          <div className="flex justify-between pb-2 text-lg font-semibold">
            <span>{r.partial ? 'Semana passada' : 'Semana anterior'}</span>
            <span>{r.partial ? 'Esta semana, até agora' : 'Esta semana'}</span>
          </div>
          {r.changes.map((c, i) => (
            <motion.div key={c.key} {...rise(0.3 + i * 0.12)} className="grid grid-cols-[1fr_auto_1fr] items-center gap-4 border-t border-white/25 py-3 md:py-4">
              <span className="font-sfx text-4xl opacity-85 md:text-6xl">{show(c.key, c.before)}</span>
              <span className="text-center text-sm md:text-lg">{c.label}</span>
              <span className="text-right font-sfx text-4xl md:text-6xl">{show(c.key, c.after)}</span>
            </motion.div>
          ))}
        </div>
        {r.partial && !first && <motion.p {...rise(0.9)} className="mt-4">A semana ainda não acabou: os números podem subir.</motion.p>}
      </Frame>
    </>
  );
}

function Finale({ r }: { r: Recap }) {
  const s = r.now;
  const cells: { v: string; l: string; look: string; cut?: CSSProperties }[] = [
    { v: formatDuration(s.activeMs), l: 'de leitura', look: 'bg-blue text-[#03131c] col-span-2' },
    { v: s.pages.toLocaleString('pt-BR'), l: 'páginas', look: 'bg-red' },
    { v: String(s.finished.length), l: s.finished.length === 1 ? 'concluído' : 'concluídos', look: 'bg-gold text-[#10131a]' },
    { v: String(s.sessions), l: s.sessions === 1 ? 'sessão' : 'sessões', look: 'bg-[#7a0fb0]' },
    { v: s.bestDay ? dayName(s.bestDay.day) : '', l: 'dia favorito', look: 'bg-white text-[#10131a]' },
    { v: r.style?.name ?? '', l: 'seu estilo', look: 'bg-[#ff2d8a] col-span-2' },
  ];
  return (
    <>
      <Dots color="#00c8ff" mask="linear-gradient(240deg, black, transparent 60%)" className="opacity-50" />
      <Frame className="!max-w-5xl">
        <motion.h2 {...rise()} className="mb-5 text-4xl md:text-6xl">
          Sua semana em uma página
        </motion.h2>
        <div className="grid min-h-0 grid-cols-[auto_1fr] gap-2.5">
          <motion.div initial={{ x: -160, opacity: 0 }} animate={{ x: 0, opacity: 1 }} transition={{ delay: 0.4, duration: 0.7, ease }} className="relative w-[26vw] max-w-60 overflow-hidden bg-raised">
            {s.top && <FillCover id={s.top.comicId} />}
          </motion.div>
          <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-[1fr_1.3fr_1fr_1fr]">
            {cells.filter((c) => c.v).map((c, i) => (
              <motion.div key={c.l} initial={{ scale: 0.4, opacity: 0, rotate: i % 2 ? 6 : -6 }} animate={{ scale: 1, opacity: 1, rotate: 0 }} transition={{ delay: 0.5 + i * 0.09, duration: 0.5, ease }} className={`flex min-w-0 flex-col justify-end p-3 max-md:text-sm md:min-h-32 md:p-5 ${c.look}`}>
                <span className={`font-sfx leading-none ${c.look.includes('col-span-2') ? 'text-[1.65rem] md:text-5xl' : 'text-[1.65rem] whitespace-nowrap md:text-5xl lg:text-[2.7rem]'}`}>{c.v}</span>
                <span className="mt-1 font-semibold">{c.l}</span>
              </motion.div>
            ))}
          </div>
        </div>
        <motion.p {...rise(1)} className="caption mt-6 self-start text-lg max-md:hidden">
          Continua na próxima semana...
        </motion.p>
      </Frame>
    </>
  );
}

function FillCover({ id }: { id: string }) {
  const url = useCover(id);
  return url ? <img src={url} alt="" className="absolute inset-0 h-full w-full object-cover" /> : null;
}

import { memo, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import { flushSync } from 'react-dom';
import { ImageOff, LoaderCircle } from 'lucide-react';
import type { Comic } from '../lib/db';
import { effectiveTransition, type Settings } from '../lib/settings';
import { FlipEngine, gutterCss } from './flip-engine';
import { buildSpreads, place, type Part, type Placement, type Size } from './layout';
import { PageSource, usePage } from './page-source';

export interface ReaderApi {
  next(): void;
  prev(): void;
  goto(page: number): void;
  zoom(factor: number): void;
  resetZoom(): void;
}

interface Props {
  comic: Comic;
  startPage: number;
  double: boolean;
  settings: Settings;
  api: Ref<ReaderApi>;
  onPages(visible: number[]): void;
  onZoom(scale: number): void;
  onTap(): void;
  onEnd(): void;
}

interface View {
  s: number;
  x: number;
  y: number;
}

type Gesture =
  | { kind: 'idle' }
  | { kind: 'pending' | 'none'; sx: number; sy: number; t: number }
  | { kind: 'pan'; sx: number; sy: number; vx0: number; vy0: number }
  | { kind: 'turn'; dir: 1 | -1; sx: number; mode: 'flip' | 'slide' | 'instant'; gain: number }
  | { kind: 'pinch'; d0: number; s0: number; px: number; py: number };

/** Sai com vontade e pousa devagar, como uma folha de papel. */
const easePage = (t: number) => {
  const s = t * t * (3 - 2 * t);
  return s + (1 - (1 - t) ** 3 - s) * 0.35;
};
const easeOut = (t: number) => 1 - (1 - t) ** 3;

export function PagedView({ comic, startPage, double, settings: S, api, onPages, onZoom, onTap, onEnd }: Props) {
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const layersRef = useRef<HTMLDivElement>(null);
  const engine = useRef<FlipEngine | null>(null);
  const [stage, setStage] = useState<Size | null>(null);
  const [source] = useState(() => new PageSource(comic.id, comic.pageCount));

  const spreads = useMemo(() => buildSpreads(comic.dims, double, S.coverAlone), [comic.dims, double, S.coverAlone]);
  const spreadOf = (page: number, list = spreads) => Math.max(0, list.findIndex((s) => s.pages.includes(page)));

  const pageRef = useRef(startPage);
  const [cur, setCur] = useState(() => spreadOf(startPage));
  // Ao trocar entre uma e duas páginas, continua na mesma página.
  const [seen, setSeen] = useState(spreads);
  let index = Math.min(cur, spreads.length - 1);
  if (seen !== spreads) {
    index = spreadOf(pageRef.current);
    setSeen(spreads);
    setCur(index);
  }

  const placements = useMemo(() => {
    const m = new Map<number, Placement>();
    if (stage)
      for (const i of [index - 1, index, index + 1])
        if (spreads[i]) m.set(i, place(spreads[i], comic.dims, stage, S.fit, double));
    return m;
  }, [stage, index, spreads, comic.dims, S.fit, double]);

  const view = useRef<View>({ s: 1, x: 0, y: 0 });
  const anim = useRef<{ stop(): void; finish(): void } | null>(null);
  const L = useRef({ index, spreads, placements, stage, S, double, onPages, onZoom, onTap, onEnd });
  L.current = { index, spreads, placements, stage, S, double, onPages, onZoom, onTap, onEnd };

  /* ---------- Palco ---------- */

  useLayoutEffect(() => {
    const el = stageRef.current!;
    const measure = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (w && h) setStage((s) => (s && s.w === w && s.h === h ? s : { w, h }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    engine.current = new FlipEngine(canvasRef.current!);
    return () => {
      ro.disconnect();
      letGo();
      anim.current?.stop();
      engine.current?.dispose();
      source.dispose();
    };
  }, [source]);

  useEffect(() => {
    const near: number[] = [];
    for (const i of [index, index + 1, index - 1, index + 2, index + 3]) near.push(...(spreads[i]?.pages ?? []));
    source.keep(near);
    const pages = spreads[index].pages;
    if (!pages.includes(pageRef.current)) pageRef.current = pages[0];
    L.current.onPages(pages);
  }, [index, spreads, source]);

  // Deixa as páginas vizinhas prontas na placa de vídeo, uma por vez e nunca durante uma virada.
  useEffect(() => {
    const e = engine.current;
    if (!e?.ok || !stage || effectiveTransition(S) !== 'flip') return;
    let live = true;
    let busy = false;
    const calm = () => new Promise<void>((ok) => {
      const wait = () => (turn.current || anim.current ? setTimeout(wait, 60) : ok());
      wait();
    });
    const near = [index, index + 1, index - 1, index + 2].filter((i) => spreads[i]);
    const parts = near.flatMap((i) => (placements.get(i) ?? place(spreads[i], comic.dims, stage, S.fit, double)).parts);
    const fill = async () => {
      if (busy) return;
      busy = true;
      for (const part of parts) {
        const size = e.target(part);
        const blob = source.blob(part.page);
        if (!live) break;
        if (!blob || e.has(part.page, size)) continue;
        try {
          const bitmap = await createImageBitmap(blob, { resizeWidth: size.w, resizeHeight: size.h, resizeQuality: 'high' });
          await calm();
          if (live) e.upload(part.page, bitmap, size);
          bitmap.close();
        } catch {
          /* sem redimensionamento neste navegador: a virada usa a imagem já aberta */
        }
      }
      busy = false;
    };
    e.keep(new Set(parts.map((p) => p.page)));
    e.onRestored = () => void fill();
    void fill();
    const off = source.subscribe(() => void fill());
    return () => {
      live = false;
      off();
    };
  }, [index, spreads, placements, stage, S.fit, S.transition, S.animations, double, source, comic.dims]);

  /* ---------- Enquadramento ---------- */

  const paint = () => {
    const el = layersRef.current?.querySelector<HTMLElement>('[data-current]');
    const { s, x, y } = view.current;
    if (el) el.style.transform = `translate3d(${x}px,${y}px,0) scale(${s})`;
  };

  const clamp = (v: View): View => {
    const { stage: st, placements: ps, index: i } = L.current;
    const p = ps.get(i);
    if (!st || !p) return v;
    const axis = (pos: number, size: number, room: number) =>
      size <= room ? (room - size) / 2 : Math.min(0, Math.max(room - size, pos));
    return { s: v.s, x: axis(v.x, p.w * v.s, st.w), y: axis(v.y, p.h * v.s, st.h) };
  };

  const setView = (v: View) => {
    const changed = v.s !== view.current.s;
    view.current = clamp(v);
    paint();
    if (changed) L.current.onZoom(view.current.s);
  };

  // Repouso ao entrar em uma página nova ou mudar o enquadramento.
  const lastRest = useRef({ index: -1, stage, fit: S.fit, double });
  useLayoutEffect(() => {
    const p = placements.get(index);
    if (!p) return;
    const r = lastRest.current;
    const samePlace = r.index === index && r.stage === stage && r.fit === S.fit && r.double === double;
    if (samePlace) return paint();
    const turned = r.index !== index && r.stage === stage && r.fit === S.fit && r.double === double;
    lastRest.current = { index, stage, fit: S.fit, double };
    const s = turned && S.keepZoom ? view.current.s : 1;
    setView({ s, x: s === 1 ? p.x : view.current.x, y: s === 1 ? p.y : 0 });
  });

  const zoomAt = (factor: number, px: number, py: number, animated = false) => {
    const v = view.current;
    const s = Math.min(L.current.S.maxZoom, Math.max(1, v.s * factor));
    const k = s / v.s;
    const to = clamp({ s, x: px - (px - v.x) * k, y: py - (py - v.y) * k });
    if (!animated || !L.current.S.animations) return setView(to);
    const from = { ...v };
    run(220, easeOut, (t) => {
      view.current = {
        s: from.s + (to.s - from.s) * t,
        x: from.x + (to.x - from.x) * t,
        y: from.y + (to.y - from.y) * t,
      };
      paint();
    }, () => L.current.onZoom(view.current.s));
  };

  /* ---------- Animação ---------- */

  function run(ms: number, ease: (t: number) => number, step: (t: number) => void, done: () => void) {
    anim.current?.finish();
    let raf = 0;
    let last = 0;
    let elapsed = 0;
    let frames = 0;
    let spent = 0;
    const end = () => {
      cancelAnimationFrame(raf);
      anim.current = null;
    };
    const tick = (now: number) => {
      // Conta a partir do primeiro quadro, e um quadro atrasado não faz a folha pular.
      if (last) {
        elapsed += Math.min(34, now - last);
        spent += now - last;
        frames++;
      }
      last = now;
      const t = Math.min(1, elapsed / ms);
      step(ease(t));
      if (t < 1) raf = requestAnimationFrame(tick);
      else {
        end();
        if (turn.current?.mode === 'flip' && frames > 8) engine.current?.report(spent / frames);
        done();
      }
    };
    anim.current = {
      stop: end,
      finish() {
        end();
        step(1);
        done();
      },
    };
    raf = requestAnimationFrame(tick);
  }

  /* ---------- Virada ---------- */

  const turn = useRef<{ dir: 1 | -1; mode: 'flip' | 'slide'; p: number; skew: number; v: number } | null>(null);
  const drag = useRef<{ goal: number; raf: number; last: number } | null>(null);

  /** A folha persegue o dedo uma vez por quadro, com um leve peso. */
  function follow(goal: number) {
    if (drag.current) return void (drag.current.goal = goal);
    const d = { goal, raf: 0, last: performance.now() };
    drag.current = d;
    const tick = (now: number) => {
      const t = turn.current;
      if (!t || drag.current !== d) return;
      const dt = Math.min(50, Math.max(1, now - d.last));
      d.last = now;
      const p = t.p + (d.goal - t.p) * (1 - Math.exp(-dt / 38));
      t.v = t.v * 0.6 + ((p - t.p) / dt) * 0.4;
      if (Math.abs(p - t.p) > 0.0004) setProgress(p);
      d.raf = requestAnimationFrame(tick);
    };
    d.raf = requestAnimationFrame(tick);
  }
  const letGo = () => {
    if (drag.current) cancelAnimationFrame(drag.current.raf);
    drag.current = null;
  };

  const showCanvas = (on: boolean) => {
    canvasRef.current!.style.visibility = on ? 'visible' : 'hidden';
    layersRef.current!.style.opacity = on ? '0' : '1';
  };

  const slideTo = (offset: number) => {
    const el = layersRef.current!;
    const neighbour = el.querySelector<HTMLElement>(`[data-offset="${offset < 0 ? 1 : -1}"]`);
    el.style.transform = `translate3d(${offset}px,0,0)`;
    el.querySelectorAll<HTMLElement>('[data-offset]').forEach((n) => {
      n.style.visibility = n === neighbour && offset ? 'visible' : 'hidden';
    });
  };

  function beginTurn(dir: 1 | -1, skew: number): 'flip' | 'slide' | 'instant' {
    const { S, stage, placements: ps, index: i, double } = L.current;
    const mode = effectiveTransition(S);
    if (mode === 'instant' || !stage) return 'instant';
    const here = ps.get(i)!;
    const there = ps.get(i + dir);
    if (!there) return 'instant';
    if (view.current.s !== 1) {
      view.current = { s: 1, x: here.x, y: here.y };
      paint();
      L.current.onZoom(1);
    }
    let used: 'flip' | 'slide' = 'slide';
    if (mode === 'flip') {
      const now = { x: view.current.x, y: view.current.y };
      const rest = { x: there.x, y: there.y };
      const ok = engine.current!.begin({
        stage,
        double,
        before: dir > 0 ? here : there,
        after: dir > 0 ? there : here,
        beforeAt: dir > 0 ? now : rest,
        afterAt: dir > 0 ? rest : now,
        image: source.image,
      });
      if (ok) used = 'flip';
    }
    turn.current = { dir, mode: used, p: 0, skew, v: 0 };
    setProgress(0);
    if (used === 'flip') showCanvas(true);
    return used;
  }

  /** p vai de 0 (página atual) a 1 (página de destino), nos dois sentidos. */
  function setProgress(p: number) {
    const t = turn.current!;
    t.p = p;
    if (t.mode === 'flip') engine.current!.draw(t.dir > 0 ? p : 1 - p, t.skew);
    else slideTo(-t.dir * p * L.current.stage!.w);
  }

  function settle(complete: boolean, fromDrag: boolean) {
    letGo();
    const t = turn.current!;
    const from = t.p;
    const to = complete ? 1 : 0;
    const base = t.mode === 'flip' ? 640 : 300;
    const ms = Math.max(140, (base * (fromDrag ? 0.4 + 0.6 * Math.abs(to - from) : 1)) / L.current.S.flipSpeed);
    // Continua na velocidade em que o dedo soltou, sem tranco.
    const pace = Math.min(3, Math.max(0, (t.v * ms * (complete ? 1 : -1)) / Math.max(0.02, Math.abs(to - from))));
    const release = (k: number) => (k ** 3 - 2 * k ** 2 + k) * pace + (3 - 2 * k) * k * k;
    run(ms, fromDrag ? (t.mode === 'flip' ? release : easeOut) : easePage, (k) => setProgress(from + (to - from) * k), () => {
      turn.current = null;
      if (complete) commit(L.current.index + t.dir);
      if (t.mode === 'slide') {
        layersRef.current!.style.transform = '';
        layersRef.current!.querySelectorAll<HTMLElement>('[data-offset]').forEach((n) => (n.style.visibility = ''));
      } else {
        layersRef.current!.style.opacity = '1';
        // O canvas só sai depois que o DOM pintou a página nova por baixo dele.
        requestAnimationFrame(() => requestAnimationFrame(() => !turn.current && showCanvas(false)));
      }
    });
  }

  function commit(i: number) {
    pageRef.current = L.current.spreads[i].pages[0];
    flushSync(() => setCur(i));
  }

  const step = (dir: 1 | -1, skew = 0.55) => {
    anim.current?.finish();
    const target = L.current.index + dir;
    if (target >= L.current.spreads.length) return L.current.onEnd();
    if (target < 0) return;
    if (beginTurn(dir, skew) === 'instant') commit(target);
    else settle(true, false);
  };

  useImperativeHandle(api, () => ({
    next: () => step(1),
    prev: () => step(-1),
    goto(page) {
      anim.current?.finish();
      const i = spreadOf(Math.min(comic.pageCount - 1, Math.max(0, page)), L.current.spreads);
      if (i === L.current.index) return;
      if (Math.abs(i - L.current.index) === 1) step(i > L.current.index ? 1 : -1);
      else commit(i);
      pageRef.current = page;
    },
    zoom: (f) => {
      const st = L.current.stage;
      if (st) zoomAt(f, st.w / 2, st.h / 2, true);
    },
    resetZoom() {
      const p = L.current.placements.get(L.current.index);
      if (p) setView({ s: 1, x: p.x, y: p.y });
    },
  }));

  /* ---------- Toque ---------- */

  useEffect(() => {
    const el = stageRef.current!;
    const pts = new Map<number, { x: number; y: number }>();
    let g: Gesture = { kind: 'idle' };
    let trail: { x: number; y: number; t: number }[] = [];
    let tapTimer = 0;
    let wheelLock = 0;

    const local = (e: { clientX: number; clientY: number }) => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const speed = () => {
      const last = trail[trail.length - 1];
      const first = trail.find((p) => last.t - p.t < 90) ?? last;
      const dt = Math.max(8, last.t - first.t);
      return { x: (last.x - first.x) / dt, y: (last.y - first.y) / dt };
    };
    const room = () => {
      const p = L.current.placements.get(L.current.index);
      const st = L.current.stage;
      if (!p || !st) return { x: false, y: false };
      return { x: p.w * view.current.s > st.w + 1, y: p.h * view.current.s > st.h + 1 };
    };

    const down = (e: PointerEvent) => {
      if (e.button !== 0 || !L.current.stage) return;
      el.setPointerCapture(e.pointerId);
      const p = local(e);
      pts.set(e.pointerId, p);
      if (pts.size === 1) {
        anim.current?.finish();
        trail = [{ ...p, t: e.timeStamp }];
        g = { kind: 'pending', sx: p.x, sy: p.y, t: e.timeStamp };
      } else if (pts.size === 2 && L.current.S.pinch) {
        if (g.kind === 'turn' && turn.current) {
          letGo();
          setProgress(0);
          settle(false, true);
          anim.current?.finish();
        }
        const [a, b] = [...pts.values()];
        const c = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        const v = view.current;
        g = {
          kind: 'pinch',
          d0: Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)),
          s0: v.s,
          px: (c.x - v.x) / v.s,
          py: (c.y - v.y) / v.s,
        };
      }
    };

    const move = (e: PointerEvent) => {
      if (!pts.has(e.pointerId)) return;
      const p = local(e);
      pts.set(e.pointerId, p);
      const st = L.current.stage!;

      if (g.kind === 'pinch') {
        if (pts.size < 2) return;
        const [a, b] = [...pts.values()];
        const c = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        const s = Math.min(L.current.S.maxZoom, Math.max(1, (g.s0 * Math.hypot(a.x - b.x, a.y - b.y)) / g.d0));
        setView({ s, x: c.x - g.px * s, y: c.y - g.py * s });
        return;
      }
      trail.push({ ...p, t: e.timeStamp });
      if (trail.length > 12) trail.shift();

      if (g.kind === 'pending') {
        const dx = p.x - g.sx;
        const dy = p.y - g.sy;
        if (Math.hypot(dx, dy) < 9) return;
        const r = room();
        const sideways = Math.abs(dx) > Math.abs(dy);
        if (sideways && !r.x) {
          const dir = dx < 0 ? 1 : -1;
          if (L.current.S.navigation === 'tap') g = { ...g, kind: 'none' };
          else if (!L.current.spreads[L.current.index + dir]) {
            g = { ...g, kind: 'none' };
            if (dir === 1) L.current.onEnd();
          } else {
            const mode = beginTurn(dir, Math.max(-1, Math.min(1, (g.sy / st.h - 0.5) * 2.4)));
            // Quem começa perto da borda acompanha a folha; quem começa no meio puxa um pouco mais.
            const travel = dir > 0 ? g.sx : st.w - g.sx;
            g = { kind: 'turn', dir, sx: p.x, mode, gain: st.w / Math.max(st.w * 0.45, travel) };
          }
        } else if (r.x || r.y) g = { kind: 'pan', sx: p.x, sy: p.y, vx0: view.current.x, vy0: view.current.y };
        else g = { ...g, kind: 'none' };
      }

      if (g.kind === 'pan') setView({ s: view.current.s, x: g.vx0 + p.x - g.sx, y: g.vy0 + p.y - g.sy });
      if (g.kind === 'turn' && turn.current) {
        const f = Math.min(1, Math.max(0, (-(p.x - g.sx) * g.dir * g.gain) / st.w));
        // Avançando, a borda sai da direita; voltando, sai da esquerda.
        const q = FlipEngine.progressForEdge(1 - 2 * f);
        follow(g.mode === 'flip' ? (g.dir > 0 ? q : 1 - FlipEngine.progressForEdge(-1 + 2 * f)) : f);
      }
    };

    const up = (e: PointerEvent) => {
      if (!pts.delete(e.pointerId)) return;
      const p = local(e);
      const was = g;
      if (pts.size) {
        // Sobrou um dedo depois da pinça: continua arrastando a página ampliada.
        const [q] = pts.values();
        g = { kind: 'pan', sx: q.x, sy: q.y, vx0: view.current.x, vy0: view.current.y };
        trail = [{ ...q, t: e.timeStamp }];
        return;
      }
      g = { kind: 'idle' };
      const cancelled = e.type === 'pointercancel';

      if (was.kind === 'turn') {
        const v = speed().x * -was.dir;
        const go = !cancelled && (v > 0.35 || (v > -0.25 && (turn.current ? (drag.current?.goal ?? turn.current.p) > 0.42 : (was.sx - p.x) * was.dir > 50)));
        if (turn.current) settle(go, true);
        else if (go) commit(L.current.index + was.dir);
      } else if (was.kind === 'pan' && !cancelled) {
        const v = speed();
        if (Math.hypot(v.x, v.y) > 0.25 && L.current.S.animations) {
          const from = { ...view.current };
          run(520, easeOut, (t) => {
            view.current = clamp({ s: from.s, x: from.x + v.x * 180 * t, y: from.y + v.y * 180 * t });
            paint();
          }, () => {});
        }
      } else if (was.kind === 'pending' && !cancelled && e.timeStamp - was.t < 450) tap(p);
    };

    const tap = (p: { x: number; y: number }) => {
      const { S, stage: st } = L.current;
      const zoomed = view.current.s > 1.01;
      const zone = p.x / st!.w;
      if (!zoomed && S.navigation !== 'swipe' && (zone < 0.28 || zone > 0.72)) {
        step(zone > 0.5 ? 1 : -1, p.y / st!.h > 0.5 ? 0.55 : -0.55);
        return;
      }
      if (!S.doubleTap) return L.current.onTap();
      if (tapTimer) {
        clearTimeout(tapTimer);
        tapTimer = 0;
        if (zoomed) zoomAt(1 / view.current.s, p.x, p.y, true);
        else zoomAt(S.doubleTapZoom, p.x, p.y, true);
      } else
        tapTimer = window.setTimeout(() => {
          tapTimer = 0;
          L.current.onTap();
        }, 230);
    };

    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const p = local(e);
      if (e.ctrlKey) return zoomAt(Math.exp(-e.deltaY * 0.01), p.x, p.y);
      const r = room();
      const v = view.current;
      if (r.x || r.y) {
        const before = v.y;
        setView({ s: v.s, x: v.x - e.deltaX, y: v.y - e.deltaY });
        if (view.current.y !== before || v.s > 1.01) return;
      }
      const d = Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      if (Math.abs(d) < 12 || e.timeStamp < wheelLock) return;
      wheelLock = e.timeStamp + 420;
      step(d > 0 ? 1 : -1);
    };

    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('wheel', wheel, { passive: false });
    return () => {
      clearTimeout(tapTimer);
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      el.removeEventListener('wheel', wheel);
    };
  }, []);

  return (
    <div ref={stageRef} className="absolute inset-0 touch-none overflow-hidden select-none" data-testid="stage">
      <div ref={layersRef} className="absolute inset-0">
        {stage &&
          [index - 1, index, index + 1].map((i) => {
            const p = placements.get(i);
            if (!p) return null;
            const current = i === index;
            return (
              <div
                key={i}
                {...(current ? { 'data-current': '' } : { 'data-offset': i - index })}
                className={`absolute top-0 left-0 origin-top-left ${current ? 'will-change-transform' : 'invisible'}`}
                style={{
                  width: p.w,
                  height: p.h,
                  ...(current ? {} : { transform: `translate3d(${p.x + (i - index) * stage.w}px,${p.y}px,0)` }),
                }}
                aria-hidden={!current}
              >
                {p.parts.map((part) => (
                  <PageImage key={part.page} part={part} source={source} />
                ))}
              </div>
            );
          })}
      </div>
      <canvas ref={canvasRef} className="pointer-events-none invisible absolute inset-0 h-full w-full" />
    </div>
  );
}

const PageImage = memo(function PageImage({ part, source }: { part: Part; source: PageSource }) {
  const { url, failed } = usePage(source, part.page);
  const box = { left: part.x, width: part.w, height: part.h };
  return (
    <div className="absolute top-0 bg-panel" style={box}>
      {url ? (
        <img
          src={url}
          alt={`Página ${part.page + 1}`}
          decoding="sync"
          draggable={false}
          className="pointer-events-none h-full w-full"
        />
      ) : (
        <div className="grid h-full place-items-center text-center text-dim">
          {failed ? (
            <span>
              <ImageOff className="mx-auto mb-2" />
              Não consegui abrir a página {part.page + 1}
            </span>
          ) : (
            <LoaderCircle className="animate-spin" aria-label="Carregando página" />
          )}
        </div>
      )}
      {part.side !== 'single' && (
        <div
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              part.side === 'left'
                ? gutterCss('to left')
                : part.side === 'right'
                  ? gutterCss('to right')
                  : `${gutterCss('to left')} left / 50% 100% no-repeat, ${gutterCss('to right')} right / 50% 100% no-repeat`,
          }}
        />
      )}
    </div>
  );
});

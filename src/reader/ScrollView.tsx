import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import { ImageOff } from 'lucide-react';
import type { Comic } from '../lib/db';
import type { Settings } from '../lib/settings';
import type { ReaderApi } from './PagedView';
import { PageSource, usePage } from './page-source';

const GAP = 10;

interface Props {
  comic: Comic;
  startPage: number;
  settings: Settings;
  api: Ref<ReaderApi>;
  onPages(visible: number[]): void;
  onZoom(scale: number): void;
  onTap(): void;
  onEnd(): void;
}

/** Rolagem vertical contínua. Só as páginas próximas da tela são carregadas. */
export function ScrollView({ comic, startPage, settings: S, api, onPages, onZoom, onTap, onEnd }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [scale, setScale] = useState(1);
  const [range, setRange] = useState<[number, number]>([startPage, startPage]);
  const [source] = useState(() => new PageSource(comic.id, comic.pageCount));
  const page = useRef(startPage);
  /** Ponto da página que deve ficar parado quando o tamanho muda. */
  const anchor = useRef({ page: startPage, frac: 0, at: 0 });

  const base = useMemo(() => {
    if (!size) return 0;
    if (S.fit === 'width') return Math.min(size.w, 1400);
    const d = comic.dims[0];
    const byHeight = size.h * (d.w / d.h);
    return Math.min(size.w, S.fit === 'height' ? byHeight : Math.max(byHeight, Math.min(size.w, 900)));
  }, [size, S.fit, comic.dims]);

  const width = Math.round(base * scale);
  const { tops, total } = useMemo(() => {
    let y = 0;
    const tops = comic.dims.map((d) => {
      const t = y;
      y += Math.round((width * d.h) / d.w) + GAP;
      return t;
    });
    return { tops, total: y };
  }, [comic.dims, width]);
  const heightOf = (i: number) => (tops[i + 1] ?? total) - tops[i] - GAP;

  const L = useRef({ tops, heightOf, S, scale, size, onPages, onZoom, onTap, onEnd });
  L.current = { tops, heightOf, S, scale, size, onPages, onZoom, onTap, onEnd };

  const indexAt = (y: number) => {
    const t = L.current.tops;
    let a = 0;
    let b = t.length - 1;
    while (a < b) {
      const m = (a + b + 1) >> 1;
      if (t[m] <= y) a = m;
      else b = m - 1;
    }
    return a;
  };

  useLayoutEffect(() => {
    const el = box.current!;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => {
      ro.disconnect();
      source.dispose();
    };
  }, [source]);

  const hold = (at: number) => {
    const el = box.current!;
    const y = el.scrollTop + at;
    const i = indexAt(y);
    anchor.current = { page: i, frac: (y - L.current.tops[i]) / Math.max(1, L.current.heightOf(i)), at };
  };

  useLayoutEffect(() => {
    if (!width) return;
    const a = anchor.current;
    box.current!.scrollTop = tops[a.page] + a.frac * heightOf(a.page) - a.at;
    onScroll();
  }, [width, tops]);

  const onScroll = () => {
    const el = box.current!;
    const { h } = L.current.size ?? { h: el.clientHeight };
    const from = indexAt(el.scrollTop);
    const to = indexAt(el.scrollTop + h);
    setRange((r) => (r[0] === from && r[1] === to ? r : [from, to]));
    const atEnd = el.scrollTop + h >= el.scrollHeight - 4;
    page.current = atEnd ? comic.pageCount - 1 : indexAt(el.scrollTop + h / 2);
    hold(h / 2);
    L.current.onPages([page.current]);
  };

  useEffect(() => {
    const [a, b] = range;
    const list: number[] = [];
    for (let i = a; i <= b; i++) list.push(i);
    source.keep([...list, b + 1, b + 2, a - 1, b + 3]);
  }, [range, source]);

  const zoomTo = (s: number, at: number) => {
    const next = Math.min(L.current.S.maxZoom, Math.max(0.5, s));
    if (next === L.current.scale) return;
    hold(at);
    setScale(next);
    L.current.onZoom(next);
  };

  const scrollBy = (dir: 1 | -1) => {
    const el = box.current!;
    if (dir > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 4) return L.current.onEnd();
    el.scrollBy({ top: dir * el.clientHeight * 0.85, behavior: L.current.S.animations ? 'smooth' : 'instant' });
  };

  useImperativeHandle(api, () => ({
    next: () => scrollBy(1),
    prev: () => scrollBy(-1),
    goto: (p) => box.current!.scrollTo({ top: L.current.tops[Math.min(comic.pageCount - 1, Math.max(0, p))] }),
    zoom: (f) => zoomTo(L.current.scale * f, (L.current.size?.h ?? 0) / 2),
    resetZoom: () => zoomTo(1, (L.current.size?.h ?? 0) / 2),
  }));

  useEffect(() => {
    const el = box.current!;
    let pinch: { d: number; s: number } | null = null;
    let tapTimer = 0;
    const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const mid = (t: TouchList) => (t[0].clientY + t[1].clientY) / 2 - el.getBoundingClientRect().top;
    const start = (e: TouchEvent) => {
      if (e.touches.length === 2 && L.current.S.pinch) {
        e.preventDefault();
        pinch = { d: dist(e.touches), s: L.current.scale };
      }
    };
    const move = (e: TouchEvent) => {
      if (!pinch || e.touches.length < 2) return;
      e.preventDefault();
      zoomTo((pinch.s * dist(e.touches)) / pinch.d, mid(e.touches));
    };
    const end = () => (pinch = null);
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      zoomTo(L.current.scale * Math.exp(-e.deltaY * 0.01), e.clientY - el.getBoundingClientRect().top);
    };
    const click = (e: MouseEvent) => {
      const r = el.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width;
      if (L.current.S.navigation !== 'swipe' && L.current.scale <= 1 && (x < 0.2 || x > 0.8)) return scrollBy(x > 0.5 ? 1 : -1);
      if (!L.current.S.doubleTap) return L.current.onTap();
      if (tapTimer) {
        clearTimeout(tapTimer);
        tapTimer = 0;
        zoomTo(L.current.scale > 1.01 ? 1 : L.current.S.doubleTapZoom, e.clientY - r.top);
      } else
        tapTimer = window.setTimeout(() => {
          tapTimer = 0;
          L.current.onTap();
        }, 230);
    };
    el.addEventListener('touchstart', start, { passive: false });
    el.addEventListener('touchmove', move, { passive: false });
    el.addEventListener('touchend', end);
    el.addEventListener('touchcancel', end);
    el.addEventListener('wheel', wheel, { passive: false });
    el.addEventListener('click', click);
    return () => {
      clearTimeout(tapTimer);
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
      el.removeEventListener('touchend', end);
      el.removeEventListener('touchcancel', end);
      el.removeEventListener('wheel', wheel);
      el.removeEventListener('click', click);
    };
  }, []);

  const shown: number[] = [];
  for (let i = Math.max(0, range[0] - 1); i <= Math.min(comic.pageCount - 1, range[1] + 2); i++) shown.push(i);

  return (
    <div
      ref={box}
      onScroll={onScroll}
      tabIndex={-1}
      data-testid="scroll"
      className="absolute inset-0 overflow-auto overscroll-contain outline-none [touch-action:pan-x_pan-y]"
    >
      <div className="relative mx-auto" style={{ width, height: total }}>
        {shown.map((i) => (
          <Item key={i} source={source} page={i} top={tops[i]} height={heightOf(i)} />
        ))}
      </div>
    </div>
  );
}

function Item({ source, page, top, height }: { source: PageSource; page: number; top: number; height: number }) {
  const { url, failed } = usePage(source, page);
  return (
    <div className="absolute inset-x-0 grid place-items-center bg-panel text-dim" style={{ top, height }}>
      {url ? (
        <img src={url} alt={`Página ${page + 1}`} draggable={false} className="h-full w-full" />
      ) : failed ? (
        <span className="text-center">
          <ImageOff className="mx-auto mb-2" />
          Não consegui abrir a página {page + 1}
        </span>
      ) : (
        <span className="font-display text-3xl">{page + 1}</span>
      )}
    </div>
  );
}

import type { PageDim } from '../lib/db';
import type { Fit } from '../lib/settings';

export interface Spread {
  pages: number[];
  /** Página dupla desenhada em uma imagem só: ocupa as duas folhas. */
  wide: boolean;
}

const isWide = (d: PageDim) => d.w > d.h * 1.1;

export function buildSpreads(dims: PageDim[], double: boolean, coverAlone: boolean): Spread[] {
  if (!double) return dims.map((_, i) => ({ pages: [i], wide: false }));
  const out: Spread[] = [];
  for (let i = 0; i < dims.length; ) {
    const lone = (i === 0 && coverAlone) || isWide(dims[i]) || i + 1 >= dims.length || isWide(dims[i + 1]);
    out.push({ pages: lone ? [i] : [i, i + 1], wide: isWide(dims[i]) });
    i += lone ? 1 : 2;
  }
  return out;
}

export interface Part {
  page: number;
  x: number;
  w: number;
  h: number;
  side: 'left' | 'right' | 'wide' | 'single';
}

export interface Placement {
  w: number;
  h: number;
  /** Distância da borda esquerda até a lombada. */
  spine: number;
  parts: Part[];
  /** Posição de repouso no palco. */
  x: number;
  y: number;
}

export interface Size {
  w: number;
  h: number;
}

export function place(s: Spread, dims: PageDim[], stage: Size, fit: Fit, double: boolean): Placement {
  const a = s.pages.map((p) => dims[p].w / dims[p].h);
  const lone = double && !s.wide && s.pages.length === 1;
  const ratio = lone ? a[0] * 2 : a.reduce((x, y) => x + y, 0);
  const byWidth = stage.w / ratio;
  const h = Math.round(fit === 'width' ? byWidth : fit === 'height' ? stage.h : Math.min(stage.h, byWidth));
  const widths = a.map((r) => Math.round(h * r));
  const w = widths.reduce((x, y) => x + y, 0);

  let spine = 0;
  let parts: Part[];
  if (!double) parts = [{ page: s.pages[0], x: 0, w, h, side: 'single' }];
  else if (s.wide) {
    spine = w / 2;
    parts = [{ page: s.pages[0], x: 0, w, h, side: 'wide' }];
  } else if (lone) {
    const right = s.pages[0] === 0;
    spine = right ? 0 : w;
    parts = [{ page: s.pages[0], x: 0, w, h, side: right ? 'right' : 'left' }];
  } else {
    spine = widths[0];
    parts = [
      { page: s.pages[0], x: 0, w: widths[0], h, side: 'left' },
      { page: s.pages[1], x: widths[0], w: widths[1], h, side: 'right' },
    ];
  }
  return {
    w,
    h,
    spine,
    parts,
    x: w <= stage.w ? Math.round((stage.w - w) / 2) : 0,
    y: h <= stage.h ? Math.round((stage.h - h) / 2) : 0,
  };
}

import { useEffect, useState } from 'react';
import { db } from '../lib/db';
import { shrink } from '../lib/images';

interface Entry {
  url?: string;
  img?: HTMLImageElement;
  blob?: Blob;
  failed?: boolean;
  dead?: boolean;
}

/**
 * Mantém na memória só as páginas perto da atual. As demais ficam no IndexedDB
 * e são carregadas sob demanda.
 */
export class PageSource {
  private entries = new Map<number, Entry>();
  private listeners = new Set<() => void>();

  constructor(
    readonly comicId: string,
    readonly count: number,
  ) {}

  /** Carrega as páginas pedidas (em ordem de prioridade) e libera todas as outras. */
  keep(pages: number[]) {
    const want = pages.filter((p) => p >= 0 && p < this.count);
    const set = new Set(want);
    for (const [p, e] of this.entries)
      if (!set.has(p)) {
        this.release(e);
        this.entries.delete(p);
      }
    for (const p of want) if (!this.entries.has(p)) void this.load(p);
  }

  private async load(p: number) {
    const e: Entry = {};
    this.entries.set(p, e);
    try {
      const blob = await (await db()).get('pages', [this.comicId, p]);
      if (e.dead) return;
      if (!blob) throw new Error('página ausente');
      const url = URL.createObjectURL(blob);
      e.url = url;
      e.blob = blob;
      const img = new Image();
      img.src = url;
      await img.decode();
      if (e.dead) return;
      e.img = img;
    } catch {
      if (e.dead) return;
      e.failed = true;
    }
    this.listeners.forEach((l) => l());
  }

  private release(e: Entry) {
    e.dead = true;
    if (e.url) URL.revokeObjectURL(e.url);
    e.img = undefined;
  }

  image = (p: number) => this.entries.get(p)?.img;
  url = (p: number) => (this.entries.get(p)?.img ? this.entries.get(p)!.url : undefined);
  blob = (p: number) => (this.entries.get(p)?.img ? this.entries.get(p)!.blob : undefined);
  failed = (p: number) => !!this.entries.get(p)?.failed;
  get loadedCount() {
    return this.entries.size;
  }

  subscribe(l: () => void) {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  }

  dispose() {
    for (const e of this.entries.values()) this.release(e);
    this.entries.clear();
  }
}

export function usePage(source: PageSource, page: number) {
  const [, tick] = useState(0);
  useEffect(() => source.subscribe(() => tick((n) => n + 1)), [source]);
  return { url: source.url(page), failed: source.failed(page) };
}

/* ---------- Miniaturas: criadas uma por vez e guardadas ---------- */

let queue: (() => Promise<void>)[] = [];
let busy = false;
async function drain() {
  if (busy) return;
  busy = true;
  for (let job; (job = queue.pop()); ) await job();
  busy = false;
}

export function useThumb(comicId: string, page: number, visible: boolean) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!visible) return;
    let on = true;
    let made: string | undefined;
    const job = async () => {
      if (!on) return;
      try {
        const d = await db();
        let blob = await d.get('thumbs', [comicId, page]);
        if (!blob) {
          const full = await d.get('pages', [comicId, page]);
          if (!full) return;
          blob = await shrink(full, { width: 200, quality: 0.7 });
          await d.put('thumbs', blob, [comicId, page]).catch(() => {});
        }
        if (on) setUrl((made = URL.createObjectURL(blob)));
      } catch {
        /* página ilegível: a miniatura fica só com o número */
      }
    };
    queue.push(job);
    void drain();
    return () => {
      on = false;
      queue = queue.filter((j) => j !== job);
      if (made) URL.revokeObjectURL(made);
      setUrl(null);
    };
  }, [comicId, page, visible]);
  return url;
}

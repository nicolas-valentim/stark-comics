import { createExtractorFromData } from 'node-unrar-js/esm';
import wasmUrl from 'node-unrar-js/esm/js/unrar.wasm?url';
import { BlobReader, Uint8ArrayWriter, ZipReader, configure, type FileEntry } from '@zip.js/zip.js';
import { db, deleteComicData, dropPages, uid, type Comic, type PageDim } from './db';
import type { ComicMeta } from '../../shared/stats.js';
import { isPageName, orderPages, readDims, shrink, sniffMime } from './images';

configure({ useWebWorkers: false });

export type ImportErrorCode =
  | 'vazio'
  | 'incompativel'
  | '7z'
  | 'pdf'
  | 'senha'
  | 'corrompido'
  | 'sem-imagens'
  | 'volume'
  | 'espaco'
  | 'memoria'
  | 'duplicado'
  | 'desconhecido';

export type WorkerReply =
  | { type: 'progress'; phase: 'lendo' | 'extraindo' | 'capa'; done: number; total: number }
  | { type: 'done'; comic: Comic; skipped: number; damaged: boolean }
  | { type: 'error'; code: ImportErrorCode; detail?: string };

class ImportError extends Error {
  constructor(public code: ImportErrorCode) {
    super(code);
  }
}

const reply = (m: WorkerReply) => postMessage(m);

interface Source {
  names: string[];
  /** Ficha ComicInfo.xml, quando o arquivo traz uma. */
  info(): Promise<string | null>;
  /** Entrega cada imagem uma vez, na ordem que for mais barata para o formato. */
  read(emit: (name: string, data: Uint8Array) => Promise<void>): Promise<void>;
  close(): Promise<void>;
}

async function openZip(file: File): Promise<Source> {
  const reader = new ZipReader(new BlobReader(file));
  let entries;
  try {
    entries = await reader.getEntries();
  } catch {
    throw new ImportError('corrompido');
  }
  const pages = entries.filter((e): e is FileEntry => !e.directory && isPageName(e.filename));
  if (pages.some((e) => e.encrypted)) throw new ImportError('senha');
  return {
    names: pages.map((e) => e.filename),
    async info() {
      const e = entries.find((x): x is FileEntry => !x.directory && INFO.test(x.filename));
      if (!e || e.encrypted || e.uncompressedSize > 500_000) return null;
      return new TextDecoder().decode(await e.getData(new Uint8ArrayWriter()));
    },
    async read(emit) {
      for (const e of pages) {
        let data: Uint8Array;
        try {
          data = await e.getData(new Uint8ArrayWriter(), { checkSignature: true });
        } catch {
          continue; // página danificada: as outras ainda podem ser salvas
        }
        await emit(e.filename, data);
      }
    },
    close: () => reader.close(),
  };
}

async function openRar(file: File): Promise<Source> {
  const reason = (e: unknown) => (e as { reason?: string })?.reason ?? '';
  let extractor;
  try {
    const [wasmBinary, data] = await Promise.all([
      fetch(wasmUrl).then((r) => r.arrayBuffer()),
      file.arrayBuffer(),
    ]);
    extractor = await createExtractorFromData({ wasmBinary, data });
  } catch (e) {
    if (e instanceof RangeError || (e as Error)?.name === 'NotReadableError') throw new ImportError('memoria');
    throw e;
  }
  const names: string[] = [];
  let infoName: string | undefined;
  try {
    const { arcHeader, fileHeaders } = extractor.getFileList();
    if (arcHeader.flags.headerEncrypted) throw new ImportError('senha');
    for (const h of fileHeaders) {
      if (INFO.test(h.name) && h.unpSize < 500_000 && !h.flags.encrypted) infoName = h.name;
      if (h.flags.directory || !isPageName(h.name)) continue;
      if (h.flags.encrypted) throw new ImportError('senha');
      names.push(h.name);
    }
    if (arcHeader.flags.volume && !names.length) throw new ImportError('volume');
  } catch (e) {
    if (e instanceof ImportError) throw e;
    if (/PASSWORD/.test(reason(e))) throw new ImportError('senha');
    if (!names.length) throw new ImportError('corrompido');
    // Lista truncada: segue com as páginas encontradas.
  }
  return {
    names,
    async info() {
      if (!infoName) return null;
      for (const f of extractor.extract({ files: [infoName] }).files)
        if (f.extraction) return new TextDecoder().decode(f.extraction);
      return null;
    },
    async read(emit) {
      const wanted = new Set(names);
      try {
        for (const f of extractor.extract({ files: (h) => wanted.has(h.name) }).files) {
          if (f.extraction) await emit(f.fileHeader.name, f.extraction);
        }
      } catch (e) {
        if (/NO_MEMORY/.test(reason(e)) || e instanceof RangeError) throw new ImportError('memoria');
        if ((e as Error)?.name === 'QuotaExceededError') throw e;
        // Erro de leitura no meio do arquivo: mantém o que já foi recuperado.
      }
    },
    async close() {},
  };
}

function detect(head: Uint8Array): 'zip' | 'rar' {
  const s = String.fromCharCode(...head.subarray(0, 6));
  if (s.startsWith('PK')) return 'zip';
  if (s === 'Rar!\x1a\x07') return 'rar';
  if (s.startsWith('7z\xbc\xaf')) throw new ImportError('7z');
  if (s.startsWith('%PDF')) throw new ImportError('pdf');
  throw new ImportError('incompativel');
}

const INFO = /(^|[\\/])ComicInfo\.xml$/i;

function parseInfo(xml: string): ComicMeta | undefined {
  const entity: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  const one = (tag: string) => {
    const v = xml
      .match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`))?.[1]
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
      .replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e: string) =>
        e[0] === '#' ? String.fromCodePoint(Number(e[1].toLowerCase() === 'x' ? `0${e.slice(1)}` : e.slice(1)) || 32) : (entity[e] ?? m),
      )
      .trim();
    return v || undefined;
  };
  const many = (...tags: string[]) => {
    const all = tags.flatMap((t) => one(t)?.split(/\s*[,;]\s*/) ?? []).filter(Boolean);
    return all.length ? [...new Set(all)].slice(0, 60) : undefined;
  };
  const meta: ComicMeta = {
    publisher: one('Publisher'),
    series: one('Series'),
    number: one('Number'),
    year: one('Year'),
    writers: many('Writer'),
    artists: many('Penciller', 'Inker', 'Colorist', 'CoverArtist'),
    editors: many('Editor'),
    characters: many('Characters'),
    summary: one('Summary')?.slice(0, 1500),
    source: 'arquivo',
  };
  return Object.entries(meta).some(([k, v]) => k !== 'source' && v) ? meta : undefined;
}

async function fingerprint(file: File) {
  const parts = await new Blob([
    file.slice(0, 65536),
    file.slice(Math.max(0, file.size - 65536)),
    String(file.size),
  ]).arrayBuffer();
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', parts));
  return Array.from(hash.subarray(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
}

const cleanTitle = (name: string) =>
  name
    .replace(/\.(cbr|cbz|zip|rar)$/i, '')
    .replace(/_/g, ' ')
    // Tira assinaturas de scan do fim, como "(GRUPO)" ou "[HQ]", e preserva o ano.
    .replace(/(\s*[([][^)\]\d]*[)\]])+\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim() || 'Sem título';

export interface ImportRequest {
  file: File;
  allowDuplicate: boolean;
  /** Conta que recebe a HQ; o original fica guardado até ser enviado. */
  owner?: string;
  /** Conta aberta agora, para reconhecer HQs que já estão na nuvem dela. */
  viewer?: string;
  /** Baixando da nuvem: as páginas entram neste registro, que já existe. */
  into?: string;
}

async function run({ file, allowDuplicate, owner, viewer, into }: ImportRequest) {
  if (!file.size) throw new ImportError('vazio');
  reply({ type: 'progress', phase: 'lendo', done: 0, total: 1 });
  const kind = detect(new Uint8Array(await file.slice(0, 8).arrayBuffer()));
  const d = await db();
  const fp = await fingerprint(file);
  const twin = into
    ? await d.get('comics', into)
    : (await d.getAll('comics')).find((c) => c.fingerprint === fp && (!c.owner || c.owner === viewer));
  // Está na conta, mas não neste aparelho: o arquivo completa o registro que já existe.
  const target = twin && (into || twin.local === false) ? twin : undefined;
  if (into && !target) throw new ImportError('desconhecido');
  if (!target && !allowDuplicate && twin) throw new ImportError('duplicado');

  const est = await navigator.storage?.estimate?.().catch(() => undefined);
  if (est?.quota && est.quota - (est.usage ?? 0) < file.size * 1.1) throw new ImportError('espaco');

  const source = kind === 'zip' ? await openZip(file) : await openRar(file);
  const ordered = orderPages(source.names);
  if (!ordered.length) throw new ImportError('sem-imagens');

  const info = await source.info().then((x) => (x ? parseInfo(x) : undefined)).catch(() => undefined);
  const id = target?.id ?? uid();
  const position = new Map(ordered.map((n, i) => [n, i]));
  const dims: (PageDim | undefined)[] = new Array(ordered.length);
  let size = 0;
  let done = 0;
  try {
    await source.read(async (name, data) => {
      reply({ type: 'progress', phase: 'extraindo', done: ++done, total: ordered.length });
      const mime = sniffMime(data);
      if (!mime) return;
      const blob = new Blob([data as BlobPart], { type: mime });
      let dim = readDims(data);
      if (!dim?.w || !dim.h) {
        try {
          const bmp = await createImageBitmap(blob);
          dim = { w: bmp.width, h: bmp.height };
          bmp.close();
        } catch {
          return;
        }
      }
      const i = position.get(name)!;
      await d.put('pages', blob, [id, i]);
      dims[i] = dim;
      size += blob.size;
    });
    await source.close();

    // Páginas ilegíveis deixam buracos: fecha a numeração.
    const good = ordered.map((_, i) => i).filter((i) => dims[i]);
    if (!good.length) throw new ImportError('corrompido');
    if (good.length < ordered.length) {
      const tx = d.transaction('pages', 'readwrite');
      for (let to = 0; to < good.length; to++) {
        const from = good[to];
        if (from === to) continue;
        const blob = await tx.store.get([id, from]);
        await tx.store.put(blob!, [id, to]);
        await tx.store.delete([id, from]);
      }
      await tx.done;
    }

    reply({ type: 'progress', phase: 'capa', done: 1, total: 1 });
    let cover: Blob | undefined;
    for (let i = 0; i < Math.min(good.length, 3) && !cover; i++) {
      try {
        cover = await shrink((await d.get('pages', [id, i]))!, { width: 520 });
      } catch {
        /* capa ilegível: tenta a página seguinte */
      }
    }

    const past = await d.get('ledger', fp);
    const comic: Comic = target
      ? { ...(await d.get('comics', id))!, local: true, pageCount: good.length, dims: good.map((i) => dims[i]!), sizeBytes: size }
      : {
      id,
      title: past?.title ?? cleanTitle(file.name),
      fileName: file.name,
      format: kind === 'rar' ? 'cbr' : /\.cbz$/i.test(file.name) ? 'cbz' : 'zip',
      fingerprint: fp,
      pageCount: good.length,
      dims: good.map((i) => dims[i]!),
      sizeBytes: size,
      importedAt: Date.now(),
      lastPage: Math.min(past?.lastPage ?? 0, good.length - 1),
      readPages: past?.readPages ?? [],
      finishedAt: past?.finishedAt,
      lastReadAt: past?.lastReadAt,
      favorite: past?.favorite ?? false,
      meta: info,
      metaAt: info ? 1 : undefined,
      owner,
      dirty: owner ? Date.now() : undefined,
    };
    const tx = d.transaction(['comics', 'covers', 'ledger', 'files'], 'readwrite');
    if (owner && !target) tx.objectStore('files').put(new Blob([file]), id);
    if (cover) tx.objectStore('covers').put(cover, id);
    tx.objectStore('comics').put(comic);
    tx.objectStore('ledger').delete(fp);
    await tx.done;
    const skipped = ordered.length - good.length;
    reply({ type: 'done', comic, skipped, damaged: skipped > 0 });
  } catch (e) {
    await (target ? dropPages(id) : deleteComicData(id)).catch(() => {});
    throw e;
  }
}

addEventListener('message', async (e: MessageEvent<ImportRequest>) => {
  try {
    await run(e.data);
  } catch (err) {
    const name = (err as Error)?.name;
    const code: ImportErrorCode =
      err instanceof ImportError
        ? err.code
        : name === 'QuotaExceededError'
          ? 'espaco'
          : name === 'NotReadableError' || err instanceof RangeError
            ? 'memoria'
            : 'desconhecido';
    reply({ type: 'error', code, detail: String((err as Error)?.message ?? err) });
  }
});

/** Envio e download dos arquivos das HQs, em partes que podem ser retomadas. */
import { BlobReader, BlobWriter, ZipWriter, configure } from '@zip.js/zip.js';
import { PART } from '../../shared/social.js';
import { db, type Comic } from '../lib/db';
import ImportWorker from '../lib/importer.worker?worker';
import type { ImportRequest, WorkerReply } from '../lib/importer.worker';
import { findComic, library, patchComic } from '../lib/library';
import { storageInfo } from '../lib/storage';
import { createStore } from '../lib/store';
import { toast } from '../lib/ui-store';
import { account, api, ApiFailure } from './account';

configure({ useWebWorkers: false });

export interface Transfer {
  kind: 'envio' | 'download';
  fraction: number;
}
export const transfers = createStore<{ list: Record<string, Transfer> }>({ list: {} });
const running = new Map<string, AbortController>();

const show = (id: string, t?: Transfer) =>
  transfers.set((s) => {
    const list = { ...s.list };
    if (t) list[id] = t;
    else delete list[id];
    return { list };
  });

export const cancelTransfer = (id: string) => running.get(id)?.abort();

const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');
const hashOf = async (b: Blob) => hex(await crypto.subtle.digest('SHA-256', await b.arrayBuffer()));
const cloudId = (c: Comic) => c.cloudId ?? c.id;

/** O original, se ainda está guardado; senão, um CBZ montado com as páginas daqui. */
async function fileOf(c: Comic): Promise<{ blob: Blob; format: Comic['format'] }> {
  const d = await db();
  const kept = await d.get('files', c.id);
  if (kept) {
    const head = new Uint8Array(await kept.slice(0, 2).arrayBuffer());
    return { blob: kept, format: head[0] === 0x50 ? (c.format === 'zip' ? 'zip' : 'cbz') : 'cbr' };
  }
  const zip = new ZipWriter(new BlobWriter('application/zip'), { level: 0 });
  const when = new Date(2000, 0, 1); // data fixa: o mesmo conteúdo gera sempre o mesmo hash
  for (let i = 0; i < c.pageCount; i++) {
    const page = await d.get('pages', [c.id, i]);
    if (!page) throw new Error(`Falta a página ${i + 1} neste aparelho.`);
    await zip.add(`${String(i + 1).padStart(4, '0')}.${page.type.split('/')[1]?.replace('jpeg', 'jpg') || 'jpg'}`, new BlobReader(page), { lastModDate: when, extendedTimestamp: false });
  }
  const blob = await zip.close();
  // Guardado até o fim do envio, para retomar sem montar de novo.
  await d.put('files', blob, c.id).catch(() => {});
  return { blob, format: 'cbz' };
}

let pumping = false;

/** Envia uma HQ por vez. Falhas de rede ficam pendentes; as outras esperam o usuário. */
export async function pumpUploads() {
  const me = account.get().me;
  if (pumping || !me) return;
  pumping = true;
  try {
    for (;;) {
      const next = library.get().comics.find((c) => c.owner === me.id && c.local !== false && !c.cloudFile && !c.uploadError && !c.dirty);
      if (!next || account.get().me?.id !== me.id) break;
      if (!(await upload(next))) break;
    }
  } finally {
    pumping = false;
  }
}

async function upload(c: Comic): Promise<boolean> {
  const stop = new AbortController();
  running.set(c.id, stop);
  show(c.id, { kind: 'envio', fraction: 0 });
  const { signal } = stop;
  try {
    const { blob, format } = await fileOf(c);
    const count = Math.ceil(blob.size / PART);
    const slice = (n: number) => blob.slice((n - 1) * PART, n * PART);
    const hashes: string[] = [];
    for (let n = 1; n <= count; n++) hashes.push(await hashOf(slice(n)));
    const hash = await hashOf(new Blob([hashes.join('')]));

    for (let attempt = 0; ; attempt++) {
      const begin = await api<{ done?: boolean; uploadId?: string; received?: number[]; direct?: boolean }>('POST', `hqs/${cloudId(c)}/envio`, { hash, bytes: blob.size, format }, { signal });
      if (begin.done) break;
      const got = new Set(begin.received);
      try {
        for (let n = 1; n <= count; n++) {
          if (!got.has(n)) await sendPart(begin.uploadId!, n, slice(n), hashes[n - 1], !!begin.direct, signal, (f) => show(c.id, { kind: 'envio', fraction: ((n - 1) * PART + f * slice(n).size) / blob.size }));
          show(c.id, { kind: 'envio', fraction: Math.min(1, (n * PART) / blob.size) });
        }
        await api('POST', `envios/${begin.uploadId}/concluir`, { comicId: cloudId(c), hashes: begin.direct ? hashes : undefined }, { signal });
        break;
      } catch (e) {
        // O servidor perdeu ou recusou uma parte: reabre o envio e manda só o que falta.
        if (attempt < 3 && e instanceof ApiFailure && (e.code === 'parte' || e.code === 'envio')) continue;
        throw e;
      }
    }
    const d = await db();
    const cover = await d.get('covers', c.id);
    if (cover && !c.hasCover) await api('PUT', `hqs/${cloudId(c)}/capa`, undefined, { raw: cover, signal }).catch(() => {});
    await patchComic(c.id, { cloudFile: { hash, bytes: blob.size, format }, hasCover: !!cover, uploadError: undefined }, true);
    await d.delete('files', c.id);
    return true;
  } catch (e) {
    if (signal.aborted) {
      await patchComic(c.id, { uploadError: 'Envio pausado por você.' }, true);
      return true;
    }
    const offline = e instanceof ApiFailure && (e.offline || e.status === 401 || e.status === 429 || e.status >= 500);
    if (!offline) {
      await patchComic(c.id, { uploadError: (e as Error).message || 'Não consegui enviar o arquivo.' }, true);
      return true;
    }
    return false; // tenta de novo na próxima sincronização, de onde parou
  } finally {
    running.delete(c.id);
    show(c.id);
  }
}

/** XMLHttpRequest porque o fetch não informa o progresso do envio. */
async function sendPart(id: string, n: number, data: Blob, hash: string, direct: boolean, signal: AbortSignal, onProgress: (f: number) => void) {
  // Direto: a parte vai para o armazenamento por um endereço que vence em minutos.
  const target = direct ? (await api<{ url: string }>('POST', `envios/${id}/${n}/link`, {}, { signal })).url : `./api/envios/${id}/${n}`;
  return new Promise<void>((resolve, reject) => {
    const x = new XMLHttpRequest();
    const abort = () => x.abort();
    signal.addEventListener('abort', abort, { once: true });
    x.open('PUT', target);
    if (!direct) x.setRequestHeader('x-part-hash', hash);
    x.setRequestHeader('content-type', 'application/octet-stream');
    x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    x.onload = () => {
      signal.removeEventListener('abort', abort);
      if (x.status === 200) return resolve();
      if (direct) return reject(new ApiFailure(x.status === 404 ? 404 : 503, 'O armazenamento recusou uma parte do arquivo.', undefined, x.status === 404 ? 'envio' : undefined));
      let data: { error?: string; code?: string } = {};
      try {
        data = JSON.parse(x.responseText);
      } catch {
        /* resposta sem corpo */
      }
      reject(new ApiFailure(x.status, data.error ?? 'O servidor recusou uma parte do arquivo.', undefined, data.code));
    };
    x.onerror = () => reject(new ApiFailure(0, 'A conexão caiu durante o envio.'));
    x.onabort = () => reject(new DOMException('cancelado', 'AbortError'));
    x.send(data);
  });
}

export async function retryUpload(id: string) {
  await patchComic(id, { uploadError: undefined }, true);
  void pumpUploads();
}

/** Baixa da conta e extrai as páginas neste aparelho, para ler offline. */
export async function download(id: string): Promise<boolean> {
  const c = findComic(id);
  if (!c?.cloudFile || running.has(id)) return false;
  const info = await storageInfo();
  if (info?.quota && info.quota - info.usage < c.cloudFile.bytes * 2.1) {
    toast('Não há espaço neste aparelho para baixar esta HQ.', 'erro');
    return false;
  }
  const stop = new AbortController();
  running.set(id, stop);
  show(id, { kind: 'download', fraction: 0 });
  try {
    const { bytes, hash, format } = c.cloudFile;
    const count = Math.ceil(bytes / PART);
    // Os endereços assinados vencem: a cada nova tentativa, pede outro.
    let link = (await api<{ url: string | null }>('GET', `hqs/${cloudId(c)}/link`, undefined, { signal: stop.signal })).url;
    const parts: Blob[] = [];
    const hashes: string[] = [];
    for (let n = 1; n <= count; n++) {
      for (let attempt = 0; ; attempt++) {
        try {
          if (attempt && link) link = (await api<{ url: string | null }>('GET', `hqs/${cloudId(c)}/link`, undefined, { signal: stop.signal })).url;
          const range = `bytes=${(n - 1) * PART}-${Math.min(bytes, n * PART) - 1}`;
          const r = link
            ? await fetch(link, { headers: { range }, signal: stop.signal, credentials: 'omit' })
            : await fetch(`./api/hqs/${cloudId(c)}/arquivo?parte=${n}`, { signal: stop.signal });
          if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? 'O servidor não entregou o arquivo.');
          const b = await r.blob();
          hashes.push(await hashOf(b));
          parts.push(b);
          break;
        } catch (e) {
          if (stop.signal.aborted || attempt >= 3) throw e;
          await new Promise((ok) => setTimeout(ok, 800 * 2 ** attempt));
        }
      }
      show(id, { kind: 'download', fraction: (n / count) * 0.8 });
    }
    if ((await hashOf(new Blob([hashes.join('')]))) !== hash) throw new Error('O arquivo baixado não confere com o da nuvem. Tente de novo.');
    await extract(id, new File(parts, `${c.title}.${format}`), (f) => show(id, { kind: 'download', fraction: 0.8 + f * 0.2 }));
    return true;
  } catch (e) {
    if (!stop.signal.aborted) toast(e instanceof TypeError ? 'A conexão caiu durante o download. Tente de novo.' : (e as Error).message, 'erro');
    return false;
  } finally {
    running.delete(id);
    show(id);
  }
}

function extract(id: string, file: File, onProgress: (f: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const w = new ImportWorker();
    const end = (f: () => void) => (w.terminate(), f());
    w.onmessage = async (e: MessageEvent<WorkerReply>) => {
      const m = e.data;
      if (m.type === 'progress') onProgress(m.total ? m.done / m.total : 0);
      else if (m.type === 'done') {
        await patchComic(id, { local: true, dims: m.comic.dims, pageCount: m.comic.pageCount, sizeBytes: m.comic.sizeBytes }, true);
        end(resolve);
      } else end(() => reject(new Error(m.code === 'espaco' ? 'Não há espaço neste aparelho.' : 'Não consegui abrir o arquivo baixado.')));
    };
    w.onerror = () => end(() => reject(new Error('Não consegui abrir o arquivo baixado.')));
    w.postMessage({ file, allowDuplicate: true, into: id } satisfies ImportRequest);
  });
}

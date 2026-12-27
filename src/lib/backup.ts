import {
  BlobReader,
  BlobWriter,
  TextReader,
  TextWriter,
  ZipReader,
  ZipWriter,
  configure,
  type FileEntry,
} from '@zip.js/zip.js';
import { db, deleteComicData, uid, type Comic, type Conversation, type Ledger, type Session } from './db';
import { library, loadLibrary } from './library';
import { defaults, settings, type Settings } from './settings';
import { storageInfo } from './storage';
import { sniffMime } from './images';
import { platform } from './platform';

configure({ useWebWorkers: false });

const FORMAT = 'stark-comics-backup';

interface Manifest {
  format: typeof FORMAT;
  version: 1;
  createdAt: number;
  withFiles: boolean;
  comics: Comic[];
  sessions: Session[];
  conversations: Conversation[];
  ledger: Ledger[];
  settings: Partial<Settings>;
}

const detach = <T extends object>(x: T): T => {
  const { owner, cloudId, dirty, cloudFile, hasCover, uploadError, local, ...rest } = x as Record<string, unknown>;
  void [owner, cloudId, dirty, cloudFile, hasCover, uploadError, local];
  return rest as T;
};

type Progress = (fraction: number) => void;

export async function exportBackup(withFiles: boolean, onProgress: Progress): Promise<'salvo' | 'cancelado'> {
  const name = `stark-comics-${withFiles ? 'completo' : 'dados'}-${new Date().toLocaleDateString('sv')}.zip`;

  // Onde o navegador permite, grava direto no disco, sem montar o arquivo na memória.
  let sink: WritableStream | undefined;
  const picker = (window as { showSaveFilePicker?: (o: object) => Promise<FileSystemFileHandle> }).showSaveFilePicker;
  if (picker && !platform.artifact) {
    try {
      sink = await (await picker({ suggestedName: name })).createWritable();
    } catch (e) {
      if ((e as Error).name === 'AbortError') return 'cancelado';
    }
  }

  const d = await db();
  // Só o que a conta aberta vê; os dados de sincronização não viajam no backup.
  const comics = library.get().comics.map(detach);
  const sessions = library.get().sessions.map(detach);
  const [conversations, ledger] = await Promise.all([
    d.getAll('conversations'),
    d.getAll('ledger'),
  ]);
  const { accessCode: _secret, ...safeSettings } = settings.get();
  const manifest: Manifest = {
    format: FORMAT,
    version: 1,
    createdAt: Date.now(),
    withFiles,
    comics,
    sessions,
    conversations,
    ledger,
    settings: safeSettings,
  };

  const writer = new ZipWriter<Blob>((sink ?? new BlobWriter('application/zip')) as BlobWriter, { level: 0, zip64: withFiles });
  await writer.add('backup.json', new TextReader(JSON.stringify(manifest)), { level: 6 });
  if (withFiles) {
    const total = comics.reduce((n, c) => n + c.pageCount, 0) || 1;
    let done = 0;
    for (const c of comics) {
      const cover = await d.get('covers', c.id);
      if (cover) await writer.add(`capas/${c.id}`, new BlobReader(cover));
      for (let i = 0; i < c.pageCount; i++) {
        const page = await d.get('pages', [c.id, i]);
        if (page) await writer.add(`paginas/${c.id}/${i}`, new BlobReader(page));
        onProgress(++done / total);
      }
    }
  }
  const out = await writer.close();
  if (!sink) return platform.saveFile(name, out);
  return 'salvo';
}

export interface RestoreResult {
  added: number;
  updated: number;
  waiting: number;
}

/** Soma o backup ao que já existe no aparelho. Nunca apaga nada. */
export async function restoreBackup(file: File, onProgress: Progress): Promise<RestoreResult> {
  const reader = new ZipReader(new BlobReader(file));
  let entries: Map<string, FileEntry>;
  let m: Manifest;
  try {
    entries = new Map((await reader.getEntries()).filter((e): e is FileEntry => !e.directory).map((e) => [e.filename, e]));
    m = JSON.parse(await entries.get('backup.json')!.getData(new TextWriter()));
    if (m.format !== FORMAT || !Array.isArray(m.comics)) throw new Error();
  } catch {
    throw new Error('Este arquivo não é um backup do STARK COMICS.');
  }

  const d = await db();
  const existing = new Map(library.get().comics.map((c) => [c.fingerprint, c]));
  const incoming = m.comics.filter((c) => !existing.has(c.fingerprint) && entries.has(`paginas/${c.id}/0`));
  const need = incoming.reduce((n, c) => n + c.sizeBytes, 0);
  const info = await storageInfo();
  if (info?.quota && info.quota - info.usage < need * 1.05)
    throw new Error('Não há espaço livre suficiente para restaurar este backup.');

  const result: RestoreResult = { added: 0, updated: 0, waiting: 0 };
  const total = incoming.reduce((n, c) => n + c.pageCount, 0) || 1;
  let done = 0;
  const idMap = new Map<string, string>();

  for (const c of m.comics) {
    const mine = existing.get(c.fingerprint);
    if (mine) {
      idMap.set(c.id, mine.id);
      const newer = (c.lastReadAt ?? 0) > (mine.lastReadAt ?? 0);
      await d.put('comics', {
        ...mine,
        favorite: mine.favorite || c.favorite,
        readPages: [...new Set([...mine.readPages, ...c.readPages])].sort((a, b) => a - b),
        ...(newer ? { title: c.title, lastPage: c.lastPage, lastReadAt: c.lastReadAt } : {}),
        finishedAt: mine.finishedAt ?? c.finishedAt,
        dirty: mine.owner ? Date.now() : undefined,
      });
      result.updated++;
      continue;
    }
    if (!entries.has(`paginas/${c.id}/0`)) {
      await d.put('ledger', {
        fingerprint: c.fingerprint,
        title: c.title,
        lastPage: c.lastPage,
        readPages: c.readPages,
        finishedAt: c.finishedAt,
        favorite: c.favorite,
        lastReadAt: c.lastReadAt,
      });
      result.waiting++;
      continue;
    }
    const id = (await d.get('comics', c.id)) ? uid() : c.id;
    idMap.set(c.id, id);
    try {
      for (let i = 0; i < c.pageCount; i++) {
        const entry = entries.get(`paginas/${c.id}/${i}`);
        if (!entry) throw new Error(`O backup está incompleto: falta a página ${i + 1} de "${c.title}".`);
        const raw = await entry.getData(new BlobWriter());
        const mime = sniffMime(new Uint8Array(await raw.slice(0, 16).arrayBuffer())) ?? 'image/jpeg';
        await d.put('pages', raw.slice(0, raw.size, mime), [id, i]);
        onProgress(++done / total);
      }
      const cover = await entries.get(`capas/${c.id}`)?.getData(new BlobWriter('image/webp'));
      if (cover) await d.put('covers', cover, id);
      await d.put('comics', { ...detach(c), id });
      result.added++;
    } catch (e) {
      await deleteComicData(id);
      throw e;
    }
  }

  for (const l of m.ledger ?? []) if (!existing.has(l.fingerprint)) await d.put('ledger', l);
  for (const s of m.sessions ?? []) if (!(await d.get('sessions', s.id))) await d.put('sessions', { ...detach(s), comicId: idMap.get(s.comicId) ?? s.comicId });
  for (const c of m.conversations ?? []) {
    const mine = await d.get('conversations', c.id);
    if (!mine || mine.updatedAt < c.updatedAt) await d.put('conversations', c);
  }
  const known = Object.fromEntries(
    Object.entries(m.settings ?? {}).filter(
      ([k, v]) => k in defaults && k !== 'accessCode' && k !== 'imageConsent' && typeof v === typeof defaults[k as keyof Settings],
    ),
  );
  settings.set(known);
  await reader.close();
  await loadLibrary();
  return result;
}

export const libraryBytes = () => library.get().comics.reduce((n, c) => n + c.sizeBytes, 0);

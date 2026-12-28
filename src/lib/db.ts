import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { Insight } from '../../shared/insights.js';
import type { ComicMeta } from '../../shared/stats.js';

export interface PageDim {
  w: number;
  h: number;
}

export interface Comic {
  id: string;
  title: string;
  fileName: string;
  format: 'cbz' | 'cbr' | 'zip';
  /** Identidade do arquivo de origem: detecta duplicatas e casa progresso de backups. */
  fingerprint: string;
  pageCount: number;
  dims: PageDim[];
  sizeBytes: number;
  importedAt: number;
  lastReadAt?: number;
  /** Última página vista, começando em 0. */
  lastPage: number;
  readPages: number[];
  finishedAt?: number;
  favorite: boolean;
  /** Ficha do arquivo (ComicInfo.xml) ou identificação confirmada. */
  meta?: ComicMeta;

  /* Conta e nuvem. Ausentes em quem usa só este aparelho. */
  /** Conta dona desta HQ. Sem dono, ela existe só neste aparelho. */
  owner?: string;
  /** Identidade na nuvem, quando difere do id local. */
  cloudId?: string;
  /** Marca da última mudança ainda não enviada. */
  dirty?: number;
  titleAt?: number;
  favoriteAt?: number;
  metaAt?: number;
  epoch?: number;
  /** false: está na conta, mas as páginas não foram baixadas aqui. */
  local?: boolean;
  cloudFile?: { hash: string; bytes: number; format: 'cbz' | 'cbr' | 'zip' };
  hasCover?: boolean;
  /** Erro que só o usuário resolve (falta de espaço na conta, por exemplo). */
  uploadError?: string;
}

export interface Session {
  id: string;
  comicId: string;
  title: string;
  startedAt: number;
  endedAt: number;
  fromPage: number;
  toPage: number;
  pagesRead: number;
  /** Tempo com a tela visível e sinais de leitura. */
  activeMs?: number;
  /** A HQ foi concluída nesta sessão. */
  finished?: boolean;
  owner?: string;
  dirty?: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  at: number;
  source?: 'local' | 'ia' | 'erro';
  actions?: { label: string; command: string }[];
  links?: { title: string; url: string }[];
}

export interface Conversation {
  id: string;
  title: string;
  updatedAt: number;
  messages: ChatMessage[];
}

/** Descrição de uma página lida pela IA, criada só com autorização do usuário. */
export interface PageNote {
  comicId: string;
  page: number;
  text: string;
}

/** Progresso restaurado de um backup sem o arquivo da HQ; aplicado quando ela for importada. */
export type Ledger = Pick<
  Comic,
  'fingerprint' | 'title' | 'lastPage' | 'readPages' | 'finishedAt' | 'favorite' | 'lastReadAt'
>;

interface Schema extends DBSchema {
  comics: { key: string; value: Comic };
  covers: { key: string; value: Blob };
  pages: { key: [string, number]; value: Blob };
  thumbs: { key: [string, number]; value: Blob };
  notes: { key: [string, number]; value: PageNote };
  sessions: { key: string; value: Session; indexes: { startedAt: number } };
  conversations: { key: string; value: Conversation };
  ledger: { key: string; value: Ledger };
  /** Arquivo original aguardando envio para a nuvem. */
  files: { key: string; value: Blob };
  insights: { key: [string, string]; value: { comicId: string; key: string; at: number; items: Insight[] } };
  kv: { key: string; value: unknown };
}

let handle: Promise<IDBPDatabase<Schema>> | undefined;

export function db() {
  handle ??= openDB<Schema>('stark-comics', 2, {
    upgrade(d, from) {
      if (from < 1) {
      d.createObjectStore('comics', { keyPath: 'id' });
      d.createObjectStore('covers');
      d.createObjectStore('pages');
      d.createObjectStore('thumbs');
      d.createObjectStore('notes', { keyPath: ['comicId', 'page'] });
      d.createObjectStore('sessions', { keyPath: 'id' }).createIndex('startedAt', 'startedAt');
      d.createObjectStore('conversations', { keyPath: 'id' });
      d.createObjectStore('ledger', { keyPath: 'fingerprint' });
      }
      if (from < 2) {
        d.createObjectStore('files');
        d.createObjectStore('insights', { keyPath: ['comicId', 'key'] });
        d.createObjectStore('kv');
      }
    },
    blocking(_a, _b, e) {
      // Outra aba abriu uma versão nova do app: libera o banco para ela atualizar.
      (e.target as IDBDatabase).close();
      handle = undefined;
    },
    terminated() {
      handle = undefined;
    },
  });
  return handle;
}

export const comicRange = (id: string) => IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);

export async function deleteComicData(id: string) {
  const d = await db();
  const tx = d.transaction(['comics', 'covers', 'pages', 'thumbs', 'notes', 'files', 'insights'], 'readwrite');
  await Promise.all([
    tx.objectStore('comics').delete(id),
    tx.objectStore('covers').delete(id),
    tx.objectStore('pages').delete(comicRange(id)),
    tx.objectStore('thumbs').delete(comicRange(id)),
    tx.objectStore('notes').delete(comicRange(id)),
    tx.objectStore('files').delete(id),
    tx.objectStore('insights').delete(IDBKeyRange.bound([id, ''], [id, '\uffff'])),
    tx.done,
  ]);
}

/** Libera o espaço de uma HQ que continua guardada na conta. */
export async function dropPages(id: string) {
  const d = await db();
  const tx = d.transaction(['pages', 'thumbs', 'files'], 'readwrite');
  await Promise.all([
    tx.objectStore('pages').delete(comicRange(id)),
    tx.objectStore('thumbs').delete(comicRange(id)),
    tx.objectStore('files').delete(id),
    tx.done,
  ]);
}

export async function readKV<T>(key: string): Promise<T | undefined> {
  return (await (await db()).get('kv', key)) as T | undefined;
}
export const writeKV = async (key: string, value: unknown) => void (await (await db()).put('kv', value, key));

/** Remove páginas de importações interrompidas (aba fechada no meio, por exemplo). */
export async function removeOrphans() {
  const d = await db();
  const known = new Set(await d.getAllKeys('comics'));
  let cursor = await d.transaction('pages').store.openKeyCursor();
  const orphans: string[] = [];
  while (cursor) {
    const id: string = cursor.key[0];
    if (!known.has(id)) orphans.push(id);
    cursor = await cursor.continue([id, Number.MAX_SAFE_INTEGER]);
  }
  for (const id of orphans) await deleteComicData(id);
}

export const uid = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => (b % 36).toString(36)).join('');

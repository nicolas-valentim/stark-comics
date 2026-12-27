/**
 * Sincronização entre este aparelho e a conta.
 *
 * O aparelho continua sendo a fonte offline: toda mudança é gravada aqui primeiro, marcada
 * como pendente, e enviada quando houver conexão. As versões são combinadas dos dois lados
 * com a mesma função (mergeComic), então a ordem de chegada não importa.
 */
import { mergeComic, type CloudComic, type CloudSession, type SyncRequest, type SyncResponse } from '../../shared/social.js';
import { db, deleteComicData, readKV, uid, writeKV, type Comic, type Session } from '../lib/db';
import { library, patchComic } from '../lib/library';
import { defaults, settings, type Settings } from '../lib/settings';
import { createStore } from '../lib/store';
import { toast } from '../lib/ui-store';
import { account, api, ApiFailure } from './account';
import { pumpUploads, transfers } from './transfer';

export const sync = createStore<{ state: 'parado' | 'sincronizando' | 'erro' | 'offline'; at?: number; message?: string }>({ state: 'parado' });

interface Cursor {
  rev: number;
  settingsAt: number;
  historyClearedAt: number;
}

/* ---------- Conversão ---------- */

export const cloudIdOf = (c: Pick<Comic, 'id' | 'cloudId'>) => c.cloudId ?? c.id;

const toCloud = (c: Comic): CloudComic => ({
  id: cloudIdOf(c),
  fingerprint: c.fingerprint,
  title: c.title,
  titleAt: c.titleAt ?? 1,
  fileName: c.fileName,
  format: c.format,
  pageCount: c.pageCount,
  dims: c.dims,
  sizeBytes: c.sizeBytes,
  importedAt: c.importedAt,
  favorite: c.favorite,
  favoriteAt: c.favoriteAt ?? (c.favorite ? 1 : 0),
  epoch: c.epoch ?? 0,
  lastReadAt: c.lastReadAt,
  lastPage: c.lastPage,
  readPages: c.readPages,
  finishedAt: c.finishedAt,
  meta: c.meta,
  metaAt: c.metaAt ?? 0,
});

const fields = (r: CloudComic): Partial<Comic> => ({
  title: r.title,
  titleAt: r.titleAt,
  importedAt: r.importedAt,
  favorite: r.favorite,
  favoriteAt: r.favoriteAt,
  epoch: r.epoch,
  lastReadAt: r.lastReadAt,
  lastPage: r.lastPage,
  readPages: r.readPages,
  finishedAt: r.finishedAt,
  meta: r.meta,
  metaAt: r.metaAt,
  cloudFile: r.file,
  hasCover: r.hasCover,
});

const PRIVATE: (keyof Settings)[] = ['accessCode', 'imageConsent'];
const portable = (s: Settings) => Object.fromEntries(Object.entries(s).filter(([k]) => !PRIVATE.includes(k as keyof Settings)));

/* ---------- Situação de cada HQ ---------- */

export type SyncStatus = 'local' | 'nuvem' | 'sincronizado' | 'sincronizando' | 'pendente' | 'erro';
export const STATUS_LABEL: Record<SyncStatus, string> = {
  local: 'Só neste aparelho',
  nuvem: 'Na nuvem',
  sincronizado: 'Sincronizado',
  sincronizando: 'Sincronizando',
  pendente: 'Pendente',
  erro: 'Erro de sincronização',
};

export function statusFor(c: Comic, live: boolean): SyncStatus {
  if (!c.owner) return 'local';
  if (live) return 'sincronizando';
  if (c.uploadError) return 'erro';
  if (c.local === false) return 'nuvem';
  return c.dirty || !c.cloudFile ? 'pendente' : 'sincronizado';
}

export function useSyncStatus(c: Comic): SyncStatus {
  const live = transfers.use((t) => !!t.list[c.id]);
  return statusFor(c, live);
}

/* ---------- Ajustes ---------- */

let applying = false;
settings.subscribe(() => {
  const { me } = account.get();
  if (applying || !me) return;
  void writeKV(`ajustes-${me.id}`, Date.now()).then(syncSoon);
});

/* ---------- Ciclo ---------- */

let timer = 0;
let running: Promise<void> | null = null;
let again = false;

export function syncSoon(delay = 2500) {
  if (!account.get().me) return;
  clearTimeout(timer);
  timer = window.setTimeout(() => void syncNow(), typeof delay === 'number' ? delay : 2500);
}

export function syncNow(): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = cycle()
    .catch((e) => {
      const offline = e instanceof ApiFailure && e.offline;
      sync.set({ state: offline ? 'offline' : 'erro', message: (e as Error).message });
    })
    .finally(() => {
      running = null;
      if (again) {
        again = false;
        syncSoon(400);
      }
    });
  return running;
}

async function cycle() {
  const me = account.get().me;
  if (!me) return;
  sync.set({ state: 'sincronizando', message: undefined });
  const d = await db();
  const key = `sync-${me.id}`;
  const cursor: Cursor = { rev: 0, settingsAt: 0, historyClearedAt: 0, ...(await readKV<Cursor>(key)) };

  // As leituras feitas em lotes; o último pedido, mesmo vazio, busca as novidades.
  for (let more = true; more; ) {
    if (account.get().me?.id !== me.id) return;
    const removed = (await readKV<Comic[]>(`excluir-${me.id}`)) ?? [];
    const dirty = library.get().comics.filter((c) => c.owner === me.id && c.dirty);
    const pending = library.get().sessions.filter((s) => s.owner === me.id && s.dirty);
    const comics = dirty.slice(0, 150);
    const sessions = pending.slice(0, 800);
    more = dirty.length > comics.length || pending.length > sessions.length;
    const byId = new Map(library.get().comics.map((c) => [c.id, c]));
    const settingsAt = (await readKV<number>(`ajustes-${me.id}`)) ?? 0;
    const clearHistoryAt = await readKV<number>(`limpar-historico-${me.id}`);
    const request: SyncRequest = {
      since: cursor.rev,
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
      comics: [...removed.slice(0, 100).map((c) => ({ ...toCloud(c), deleted: true })), ...comics.map(toCloud)],
      sessions: sessions.map((s) => {
        const c = byId.get(s.comicId);
        return { id: s.id, comicId: c ? cloudIdOf(c) : s.comicId, title: s.title, startedAt: s.startedAt, endedAt: s.endedAt, activeMs: s.activeMs, pagesRead: s.pagesRead, fromPage: s.fromPage, toPage: s.toPage, finished: s.finished };
      }),
      ...(settingsAt > cursor.settingsAt ? { settings: portable(settings.get()), settingsAt } : {}),
      clearHistoryAt,
    };
    const r = await api<SyncResponse>('POST', 'sync', request);
    if (account.get().me?.id !== me.id) return;

    // O que foi enviado e não mudou nesse meio-tempo deixa de estar pendente.
    for (const sent of comics) {
      const now = library.get().comics.find((c) => c.id === sent.id);
      if (now?.dirty === sent.dirty) await patchComic(sent.id, { dirty: undefined }, true);
    }
    if (sessions.length) {
      const sentAt = new Map(sessions.map((s) => [s.id, s.dirty]));
      const clean: Session[] = [];
      library.set((s) => ({
        sessions: s.sessions.map((x) => {
          if (!sentAt.has(x.id) || x.dirty !== sentAt.get(x.id)) return x;
          const y = { ...x, dirty: undefined };
          clean.push(y);
          return y;
        }),
      }));
      for (const s of clean) await d.put('sessions', s);
    }
    if (removed.length) {
      const left = ((await readKV<Comic[]>(`excluir-${me.id}`)) ?? []).filter((c) => !removed.slice(0, 100).some((x) => x.id === c.id));
      await writeKV(`excluir-${me.id}`, left);
      if (left.length) more = true;
    }
    if (clearHistoryAt) await d.delete('kv', `limpar-historico-${me.id}`);

    await receive(me.id, r, cursor);
    cursor.rev = r.rev;
    cursor.settingsAt = Math.max(r.settingsAt, cursor.settingsAt);
    cursor.historyClearedAt = r.historyClearedAt;
    await writeKV(key, cursor);
    account.set((a) => ({ me: a.me && { ...a.me, usage: r.usage, unread: r.unread } }));
  }
  sync.set({ state: 'parado', at: Date.now() });
  void pumpUploads();
}

async function receive(owner: string, r: SyncResponse, cursor: Cursor) {
  const d = await db();
  for (const remote of r.comics) {
    const all = library.get().comics;
    const found =
      all.find((c) => c.owner === owner && cloudIdOf(c) === remote.id) ??
      // O mesmo arquivo, importado aqui antes de entrar na conta: vira a mesma HQ.
      (remote.deleted ? undefined : all.find((c) => !c.owner && c.fingerprint === remote.fingerprint));

    if (remote.deleted) {
      if (!found) continue;
      if (found.local === false) {
        await deleteComicData(found.id);
        library.set((s) => ({ comics: s.comics.filter((c) => c.id !== found.id) }));
      } else {
        // Nunca apaga arquivos daqui por uma exclusão feita em outro aparelho.
        await patchComic(found.id, { owner: undefined, cloudId: undefined, cloudFile: undefined, dirty: undefined, hasCover: undefined, uploadError: undefined }, true);
        toast(`"${found.title}" foi excluída da sua conta em outro aparelho. A cópia daqui foi mantida.`);
      }
      continue;
    }
    if (found) {
      const merged = { ...mergeComic(toCloud(found), remote), file: remote.file, hasCover: remote.hasCover };
      // Se havia algo só daqui, continua pendente e segue no próximo ciclo.
      const extra = !found.owner && (!!found.lastReadAt || found.favorite);
      await patchComic(found.id, { ...fields(merged), owner, cloudId: remote.id === found.id ? undefined : remote.id, dirty: extra ? Date.now() : found.dirty, uploadError: remote.file ? undefined : found.uploadError }, true);
      if (extra) again = true;
      continue;
    }
    const clash = await d.get('comics', remote.id);
    const c: Comic = {
      id: clash ? uid() : remote.id,
      cloudId: clash ? remote.id : undefined,
      owner,
      local: false,
      fileName: remote.fileName,
      format: remote.format,
      fingerprint: remote.fingerprint,
      pageCount: remote.pageCount,
      dims: remote.dims,
      sizeBytes: remote.sizeBytes,
      ...(fields(remote) as Pick<Comic, 'title' | 'importedAt' | 'favorite' | 'lastPage' | 'readPages'>),
    };
    await d.put('comics', c);
    library.set((s) => ({ comics: [...s.comics, c] }));
  }

  if (r.historyClearedAt > cursor.historyClearedAt) {
    const gone = library.get().sessions.filter((s) => s.owner === owner && s.endedAt <= r.historyClearedAt);
    for (const s of gone) await d.delete('sessions', s.id);
    library.set((s) => ({ sessions: s.sessions.filter((x) => !gone.includes(x)) }));
  }
  if (r.sessions.length) {
    const local = new Map(library.get().comics.map((c) => [cloudIdOf(c), c.id]));
    const have = new Map(library.get().sessions.map((s) => [s.id, s]));
    const fresh: Session[] = [];
    for (const s of r.sessions as CloudSession[]) {
      if (have.get(s.id)) continue; // as daqui são as mais novas
      fresh.push({ ...s, comicId: local.get(s.comicId) ?? s.comicId, owner });
    }
    for (const s of fresh) await d.put('sessions', s);
    if (fresh.length) library.set((s) => ({ sessions: [...s.sessions, ...fresh].sort((a, b) => b.startedAt - a.startedAt) }));
  }
  // Conta nova: os ajustes deste aparelho viram os da conta.
  if (!r.settings && !(await readKV(`ajustes-${owner}`))) {
    await writeKV(`ajustes-${owner}`, Date.now());
    again = true;
  }
  if (r.settings && r.settingsAt > cursor.settingsAt && r.settingsAt > ((await readKV<number>(`ajustes-${owner}`)) ?? 0)) {
    applying = true;
    settings.set(
      Object.fromEntries(
        Object.entries(r.settings).filter(([k, v]) => k in defaults && !PRIVATE.includes(k as keyof Settings) && typeof v === typeof defaults[k as keyof Settings]),
      ),
    );
    applying = false;
  }
}

/* ---------- Migração e entrada na conta ---------- */

/** HQs e sessões deste aparelho que ainda não pertencem a nenhuma conta. */
export const unclaimed = () => ({
  comics: library.get().comics.filter((c) => !c.owner),
  sessions: library.get().sessions.filter((s) => !s.owner),
});

/** Vincula à conta, com autorização. Os arquivos locais ficam onde estão. */
export async function claim(ids: string[], withHistory: boolean) {
  const me = account.get().me;
  if (!me) return;
  for (const id of ids) await patchComic(id, { owner: me.id, uploadError: undefined });
  if (withHistory) {
    const d = await db();
    const moved = library.get().sessions.filter((s) => !s.owner).map((s) => ({ ...s, owner: me.id, dirty: Date.now() }));
    for (const s of moved) await d.put('sessions', s);
    const by = new Map(moved.map((s) => [s.id, s]));
    library.set((s) => ({ sessions: s.sessions.map((x) => by.get(x.id) ?? x) }));
  }
  await syncNow();
}

export function startSync() {
  addEventListener('online', () => syncSoon(500));
  document.addEventListener('visibilitychange', () => syncSoon(document.visibilityState === 'hidden' ? 0 : 800));
  setInterval(() => document.visibilityState === 'visible' && syncSoon(0), 30_000);
}

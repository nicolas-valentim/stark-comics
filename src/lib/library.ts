import { useEffect, useState } from 'react';
import { comicRange, db, deleteComicData, dropPages, readKV, removeOrphans, writeKV, uid, type Comic, type Session } from './db';
import { createStore } from './store';
import { naturalCompare } from './images';
import { fold, parseSeries } from '../../shared/series.js';
import { choose, confirmAction, promptText, toast } from './ui-store';

interface LibraryState {
  ready: boolean;
  error?: string;
  comics: Comic[];
  sessions: Session[];
}

export const library = createStore<LibraryState>({ ready: false, comics: [], sessions: [] });

/** Conta aberta neste aparelho. HQs de outra conta ficam guardadas, mas invisíveis. */
let viewer: string | undefined;
let onChange: () => void = () => {};
export function setViewer(id: string | undefined, changed: () => void) {
  viewer = id;
  onChange = changed;
}
const mine = (x: { owner?: string }) => !x.owner || x.owner === viewer;

export async function loadLibrary() {
  try {
    const d = await db();
    const [comics, sessions] = await Promise.all([d.getAll('comics'), d.getAllFromIndex('sessions', 'startedAt')]);
    library.set({ ready: true, comics: comics.filter(mine), sessions: sessions.filter(mine).reverse() });
    void removeOrphans();
  } catch (e) {
    library.set({ ready: true, error: String((e as Error)?.message ?? e) });
  }
}

export const findComic = (id?: string) => library.get().comics.find((c) => c.id === id);

/** Muda uma HQ. Mudanças do usuário entram na fila de sincronização; as da nuvem, não. */
export async function patchComic(id: string, patch: Partial<Comic>, fromCloud = false) {
  const current = findComic(id);
  if (!current) return;
  const next = { ...current, ...patch };
  if (!fromCloud && next.owner) next.dirty = Date.now();
  library.set((s) => ({ comics: s.comics.map((c) => (c.id === id ? next : c)) }));
  await (await db()).put('comics', next);
  if (!fromCloud && next.owner) onChange();
}

export function addComic(c: Comic) {
  library.set((s) => ({ comics: [...s.comics.filter((x) => x.id !== c.id), c] }));
}

/* ---------- Progresso ---------- */

export const progressOf = (c: Comic) =>
  c.finishedAt ? 1 : Math.min(0.99, c.readPages.length / c.pageCount);

export const statusOf = (c: Comic): 'nova' | 'lendo' | 'concluida' =>
  c.finishedAt ? 'concluida' : c.lastReadAt ? 'lendo' : 'nova';

export const lastRead = () =>
  library
    .get()
    .comics.filter((c) => c.lastReadAt)
    .sort((a, b) => b.lastReadAt! - a.lastReadAt!)[0];

/** Registra as páginas visíveis. `last` é a última página à mostra. */
export function markRead(id: string, visible: number[]) {
  const c = findComic(id);
  if (!c || !visible.length) return;
  const last = Math.max(...visible);
  const fresh = visible.filter((p) => !c.readPages.includes(p));
  if (!fresh.length && c.lastPage === last && c.lastReadAt) return;
  const readPages = fresh.length ? [...c.readPages, ...fresh].sort((a, b) => a - b) : c.readPages;
  // Só espiar a última página não conclui a HQ: é preciso ter lido pelo menos metade.
  const done = last >= c.pageCount - 1 && readPages.length >= c.pageCount / 2;
  void patchComic(id, {
    lastPage: last,
    lastReadAt: Date.now(),
    readPages,
    finishedAt: c.finishedAt ?? (done ? Date.now() : undefined),
  }).catch(() => toast('Não consegui salvar o progresso: o armazenamento está cheio.', 'erro'));
  return fresh.length;
}

export async function saveSession(s: Session) {
  library.set((st) => ({ sessions: [s, ...st.sessions.filter((x) => x.id !== s.id)] }));
  await (await db()).put('sessions', s);
  if (s.dirty) onChange();
}

export async function clearHistory() {
  const d = await db();
  for (const s of library.get().sessions) await d.delete('sessions', s.id);
  library.set({ sessions: [] });
  if (viewer) {
    await writeKV(`limpar-historico-${viewer}`, Date.now());
    onChange();
  }
}

/* ---------- Ações do usuário ---------- */

export const toggleFavorite = (id: string) => patchComic(id, { favorite: !findComic(id)?.favorite, favoriteAt: Date.now() });
export const setFavorite = (id: string, favorite: boolean) => patchComic(id, { favorite, favoriteAt: Date.now() });
export const renameComic = (id: string, title: string) => patchComic(id, { title, titleAt: Date.now() });

export async function askRename(id: string) {
  const c = findComic(id);
  if (!c) return;
  const v = (
    await promptText({ title: 'Renomear quadrinho', confirm: 'Salvar nome', input: { label: 'Nome', value: c.title } })
  )?.trim();
  if (v && v !== c.title) {
    await renameComic(id, v);
    toast('Nome salvo.', 'ok');
  }
}

export async function askRestart(id: string) {
  const c = findComic(id);
  if (!c) return false;
  const ok = await confirmAction({
    title: 'Reiniciar leitura?',
    body: `"${c.title}" volta para a página 1 e as páginas lidas são zeradas. O arquivo continua na biblioteca.`,
    confirm: 'Reiniciar leitura',
  });
  if (ok) {
    await patchComic(id, { lastPage: 0, readPages: [], finishedAt: undefined, lastReadAt: undefined, epoch: Date.now() });
    toast('Leitura reiniciada.', 'ok');
  }
  return ok;
}

export async function askDelete(ids: string[]) {
  const items = ids.map(findComic).filter((c): c is Comic => !!c);
  if (!items.length) return false;
  const size = items.reduce((n, c) => n + (c.local === false ? 0 : c.sizeBytes), 0);
  const one = items.length === 1;
  const cloud = items.filter((c) => c.owner);
  // Só dá para tirar deste aparelho sem perder nada o que já está inteiro na nuvem.
  const safe = cloud.length === items.length && items.every((c) => c.cloudFile) && size > 0;
  const answer = await choose({
    title: one ? 'Excluir quadrinho?' : `Excluir ${items.length} quadrinhos?`,
    body: cloud.length
      ? `${one ? `"${items[0].title}" sai` : 'Eles saem'} da sua conta e de todos os seus aparelhos, junto com o progresso. Não dá para desfazer.${
          safe ? ` Se quer só espaço, remova deste aparelho (${formatBytes(size)}): continua na nuvem para baixar depois.` : ''
        }`
      : `${one ? `"${items[0].title}" sai` : 'Eles saem'} deste aparelho junto com o progresso e as notas, liberando ${formatBytes(size)}. Não dá para desfazer. O arquivo original que você importou não é alterado.`,
    confirm: cloud.length ? 'Excluir da conta' : 'Excluir',
    alternative: safe ? 'Remover deste aparelho' : undefined,
    danger: true,
  });
  if (!answer) return false;
  if (answer === 'alternativa') {
    for (const c of items) await removeFromDevice(c.id);
    toast('Espaço liberado. A HQ continua na sua conta.', 'ok');
    return true;
  }
  for (const c of cloud) await queueRemoval(c);
  for (const c of items) await deleteComicData(c.id);
  library.set((s) => ({ comics: s.comics.filter((c) => !ids.includes(c.id)) }));
  if (cloud.length) onChange();
  toast(one ? 'Quadrinho excluído.' : `${items.length} quadrinhos excluídos.`, 'ok');
  return true;
}

export async function removeFromDevice(id: string) {
  await dropPages(id);
  await patchComic(id, { local: false }, true);
}

/** Conta excluída: o que está baixado volta a ser só deste aparelho. */
export async function releaseAccount(owner: string) {
  const d = await db();
  for (const c of library.get().comics.filter((x) => x.owner === owner)) {
    if (c.local === false) {
      await deleteComicData(c.id);
      continue;
    }
    await d.put('comics', { ...c, owner: undefined, cloudId: undefined, cloudFile: undefined, dirty: undefined, hasCover: undefined, uploadError: undefined });
  }
  for (const s of library.get().sessions.filter((x) => x.owner === owner)) await d.put('sessions', { ...s, owner: undefined, dirty: undefined });
}

/** Exclusões feitas offline esperam na fila até a próxima sincronização. */
async function queueRemoval(c: Comic) {
  const key = `excluir-${c.owner}`;
  await writeKV(key, [...((await readKV<Comic[]>(key)) ?? []), c]);
}

/* ---------- Ordenação e séries ---------- */

export type SortKey = 'recentes' | 'nome' | 'lidos' | 'progresso' | 'tamanho';
export const SORTS: Record<SortKey, string> = {
  recentes: 'Importação recente',
  nome: 'Nome',
  lidos: 'Última leitura',
  progresso: 'Progresso',
  tamanho: 'Tamanho',
};

export function sortComics(list: Comic[], key: SortKey) {
  const by: Record<SortKey, (a: Comic, b: Comic) => number> = {
    recentes: (a, b) => b.importedAt - a.importedAt,
    nome: (a, b) => naturalCompare(a.title, b.title),
    lidos: (a, b) => (b.lastReadAt ?? 0) - (a.lastReadAt ?? 0),
    progresso: (a, b) => progressOf(b) - progressOf(a),
    tamanho: (a, b) => b.sizeBytes - a.sizeBytes,
  };
  return [...list].sort(by[key]);
}

/** Próxima edição da mesma série, se estiver na biblioteca. */
export function nextIssue(c: Comic) {
  const me = parseSeries(c.title);
  if (me.issue === null) return undefined;
  return library
    .get()
    .comics.map((x) => ({ x, p: parseSeries(x.title) }))
    .filter(({ x, p }) => x.id !== c.id && p.issue !== null && p.issue > me.issue! && fold(p.series) === fold(me.series))
    .sort((a, b) => a.p.issue! - b.p.issue!)[0]?.x;
}

/* ---------- Capas e miniaturas ---------- */

const coverUrls = new Map<string, Promise<string | null>>();
export function coverUrl(id: string) {
  let p = coverUrls.get(id);
  if (!p) {
    p = db()
      .then(async (d) => {
        const local = await d.get('covers', id);
        const c = findComic(id);
        if (local || !c?.owner || !c.hasCover) return local;
        const r = await fetch(`./api/hqs/${c.cloudId ?? c.id}/capa`);
        if (!r.ok) return undefined;
        const blob = await r.blob();
        await d.put('covers', blob, id);
        return blob;
      })
      .then((b) => {
        if (b) return URL.createObjectURL(b);
        coverUrls.delete(id); // tenta de novo na próxima vez
        return null;
      })
      .catch(() => null);
    coverUrls.set(id, p);
  }
  return p;
}

export function useCover(id?: string) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let on = true;
    setUrl(null);
    if (id) void coverUrl(id).then((u) => on && setUrl(u));
    return () => {
      on = false;
    };
  }, [id]);
  return url;
}

export async function clearThumbs() {
  await (await db()).clear('thumbs');
}

export async function clearNotes(comicId?: string) {
  const d = await db();
  if (comicId) await d.delete('notes', comicRange(comicId));
  else await d.clear('notes');
}

/* ---------- Formatação ---------- */

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  const u = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do {
    n /= 1024;
    i++;
  } while (n >= 1024 && i < u.length - 1);
  return `${n.toLocaleString('pt-BR', { maximumFractionDigits: n < 10 ? 1 : 0 })} ${u[i]}`;
}

export function formatWhen(t: number) {
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((day(new Date()) - day(new Date(t))) / 864e5);
  const hour = new Date(t).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  if (diff === 0) return `hoje, ${hour}`;
  if (diff === 1) return `ontem, ${hour}`;
  if (diff < 7) return `há ${diff} dias`;
  return new Date(t).toLocaleDateString('pt-BR');
}

export const plural = (n: number, one: string, many: string) => `${n.toLocaleString('pt-BR')} ${n === 1 ? one : many}`;
export { fold, parseSeries, uid };

/** Capa em resolução original, para o destaque da tela inicial. */
export function useCoverArt(id: string, active: boolean) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!active) return;
    let made: string | undefined;
    let on = true;
    void db()
      .then(async (d) => (await d.get('pages', [id, 0])) ?? d.get('covers', id))
      .then((b) => {
        if (b && on) setUrl((made = URL.createObjectURL(b)));
      })
      .catch(() => {});
    return () => {
      on = false;
      if (made) URL.revokeObjectURL(made);
      setUrl(null);
    };
  }, [id, active]);
  return url;
}

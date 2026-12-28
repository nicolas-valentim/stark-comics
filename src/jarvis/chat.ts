import type { JarvisContext, Turn } from '../../shared/protocol.js';
import { comicRange, db, uid, type ChatMessage, type Comic, type Conversation, type PageNote } from '../lib/db';
import { findComic, fold, lastRead, library, plural, statusOf } from '../lib/library';
import { shrink } from '../lib/images';
import { currentPage, reading } from '../lib/reading';
import { settings } from '../lib/settings';
import { createStore } from '../lib/store';
import { addDays, formatDuration, lifetime } from '../../shared/stats.js';
import { calendar, thisWeek } from '../lib/reading-stats';
import { buildRecap } from '../recap/data';
import { confirmAction } from '../lib/ui-store';
import { ai, AIError, askAI, checkAI, describePages, type ShippedImage } from './remote';
import { runCommand, type Reply } from './commands';
import { answerFromWiki, canSearch, parseQuestion, researchFor, wouldSpoil } from './knowledge';
import { fixTypos, remember, runSkill } from './skills';
import { speak } from './voice';
import { polish, sir } from './manner';

interface Chat {
  open: boolean;
  conversations: Conversation[];
  currentId?: string;
  /** Texto do indicador de processamento; vazio quando está parado. */
  busy?: string;
  attachPage: boolean;
}

export const chat = createStore<Chat>({ open: false, conversations: [], attachPage: false });

const BATCH = 4;
const MAX_PAGES = 60;
let abort: AbortController | null = null;

export async function loadConversations() {
  try {
    const list = await (await db()).getAll('conversations');
    chat.set({ conversations: list.sort((a, b) => b.updatedAt - a.updatedAt) });
  } catch {
    /* sem histórico: a conversa funciona só nesta sessão */
  }
}

export const currentConversation = (s: Chat) => s.conversations.find((c) => c.id === s.currentId);

export const newConversation = () => chat.set({ currentId: undefined });
export const openConversation = (id: string) => chat.set({ currentId: id });

export async function deleteConversation(id: string) {
  chat.set((s) => ({
    conversations: s.conversations.filter((c) => c.id !== id),
    currentId: s.currentId === id ? undefined : s.currentId,
  }));
  await (await db()).delete('conversations', id);
}

export async function clearConversations() {
  chat.set({ conversations: [], currentId: undefined });
  await (await db()).clear('conversations');
}

function push(m: Omit<ChatMessage, 'id' | 'at'>) {
  const s = chat.get();
  const now = Date.now();
  const existing = currentConversation(s);
  const base: Conversation = existing ?? { id: uid(), title: m.text.slice(0, 60), updatedAt: now, messages: [] };
  const next = { ...base, updatedAt: now, messages: [...base.messages, { ...m, id: uid(), at: now }] };
  chat.set({ currentId: next.id, conversations: [next, ...s.conversations.filter((c) => c.id !== next.id)] });
  void db()
    .then((d) => d.put('conversations', next))
    .catch(() => {});
}

/** Resposta final: guarda na conversa e, se a voz estiver ligada, fala. */
function reply(m: Omit<ChatMessage, 'id' | 'at' | 'role'>) {
  if (m.source === 'local' && !m.links?.length) m = { ...m, text: polish(m.text) };
  push({ role: 'assistant', ...m });
  speak(m.text);
}

export const stop = () => abort?.abort();

/* ---------- Contexto de leitura ---------- */

const ranges = (pages: number[]) => {
  const out: string[] = [];
  for (let i = 0; i < pages.length; ) {
    let j = i;
    while (pages[j + 1] === pages[j] + 1) j++;
    out.push(i === j ? `${pages[i] + 1}` : `${pages[i] + 1}-${pages[j] + 1}`);
    i = j + 1;
  }
  return out.join(', ');
};

/** A história perguntada é a da HQ aberta ou, no resumo, a da última lida. */
const STORY =
  /resum|acontec|ate aqui|ate agora|o que houve|nest[ae]|ness[ae]|dest[ae]|dess[ae]|aquel[ae]|historia|cena|quadro|pagina|hq|quem (e|sao|era) (ess|est|aquel)|quem apareceu|personagens/;

async function notesOf(comicId: string, limit: number): Promise<PageNote[]> {
  return (await (await db()).getAll('notes', comicRange(comicId))).filter((n) => n.page <= limit);
}

export async function pageImage(comicId: string, page: number): Promise<ShippedImage | null> {
  const blob = await (await db()).get('pages', [comicId, page]);
  if (!blob) return null;
  return { page: page + 1, blob: await shrink(blob, { longest: 1400, type: 'image/jpeg', quality: 0.72 }) };
}

/** Pede (ou confere) a autorização para enviar páginas à IA. */
export const authorizePages = (comic: Comic, pages: number[]) => consent(comic, pages);
export const notesUpTo = (comicId: string, limit: number) => notesOf(comicId, limit);

async function consent(comic: Comic, pages: number[]): Promise<boolean> {
  const mode = settings.get().imageConsent;
  if (mode === 'always') return true;
  if (mode === 'never') return false;
  const { provider, note } = ai.get();
  return confirmAction({
    title: pages.length === 1 ? `Enviar a página ${pages[0] + 1} para a IA?` : `Enviar ${pages.length} páginas para a IA?`,
    body: `Para falar sobre a história, preciso ver as páginas. Serão enviadas cópias reduzidas de ${
      pages.length === 1 ? `1 página` : `páginas entre a ${pages[0] + 1} e a ${pages.at(-1)! + 1}`
    } de "${comic.title}" para ${provider ?? 'o provedor de IA'}. Nada depois da página atual é enviado. As anotações ficam guardadas só neste aparelho.${note ? ` ${note}` : ''}`,
    confirm: 'Autorizar envio',
    cancel: 'Não enviar',
  });
}

/** Lê com a IA as páginas já vistas que ainda não têm anotação. Devolve false se não houve autorização. */
async function readPages(comic: Comic, limit: number, signal: AbortSignal): Promise<'ok' | 'recusado' | 'nada'> {
  const have = new Set((await notesOf(comic.id, limit)).map((n) => n.page));
  const missing = [...new Set([...comic.readPages, limit])].filter((p) => p <= limit && !have.has(p)).sort((a, b) => a - b);
  if (!missing.length) return 'nada';
  const todo = missing.slice(-MAX_PAGES);
  if (!(await consent(comic, todo))) return 'recusado';

  const d = await db();
  for (let i = 0; i < todo.length; i += BATCH) {
    chat.set({ busy: `Lendo páginas: ${Math.min(i + BATCH, todo.length)} de ${todo.length}` });
    const batch = todo.slice(i, i + BATCH);
    const images = (await Promise.all(batch.map((p) => pageImage(comic.id, p).catch(() => null)))).filter((x): x is ShippedImage => !!x);
    if (!images.length) continue;
    const previous = (await notesOf(comic.id, batch[0] - 1))
      .slice(-3)
      .map((n) => `p.${n.page + 1}: ${n.text}`)
      .join('\n');
    for (let attempt = 0; ; attempt++) {
      try {
        const notes = await describePages(comic.title, previous, images, signal);
        for (const n of notes) await d.put('notes', { comicId: comic.id, page: n.page - 1, text: n.text });
        break;
      } catch (e) {
        const wait = e instanceof AIError && e.code === 'limite' ? (e.retryAfter ?? 20) : 0;
        if (!wait || wait > 65 || attempt > 1) throw e;
        chat.set({ busy: `Limite de pedidos. Retomo em ${wait} s` });
        await new Promise<void>((ok, no) => {
          const t = setTimeout(ok, wait * 1000);
          signal.addEventListener('abort', () => (clearTimeout(t), no(new AIError('cancelado', 'Cancelado.'))), { once: true });
        });
      }
    }
  }
  return 'ok';
}

function context(comic: Comic | undefined, limit: number, notes: PageNote[]): JarvisContext {
  const s = settings.get();
  return {
    userName: s.userName || undefined,
    reading: comic && {
      title: comic.title,
      page: limit + 1,
      totalPages: comic.pageCount,
      readPages: ranges(comic.readPages.filter((p) => p <= limit)),
      notes: notes.map((n) => ({ page: n.page + 1, text: n.text })),
    },
    stats: s.shareLibrary ? statsLine() : undefined,
    memory: s.jarvisMemory.length ? s.jarvisMemory : undefined,
    now: new Date().toLocaleString('pt-BR', { dateStyle: 'full', timeStyle: 'short' }),
    canSearch: canSearch(),
    address: sir(),
    library: s.shareLibrary
      ? library.get().comics.slice(0, 400).map((c) => ({
          title: c.title,
          status: { nova: 'não lida', lendo: 'lendo', concluida: 'concluída' }[statusOf(c)],
          page: c.lastReadAt ? c.lastPage + 1 : 0,
          totalPages: c.pageCount,
          favorite: c.favorite,
        }))
      : undefined,
  };
}

/** Números já calculados, para a IA não precisar fazer contas. */
function statsLine() {
  const say = (r: ReturnType<typeof buildRecap>) =>
    `${formatDuration(r.now.activeMs)}, ${r.now.pages} páginas, ${r.now.sessions} sessões, ${r.now.finished.length} concluídas${r.now.top ? `, mais lida: ${r.now.top.title}` : ''}`;
  const w = thisWeek();
  const all = lifetime(library.get().sessions, library.get().comics, calendar, Date.now());
  return `Esta semana: ${say(buildRecap(w))}. Semana passada: ${say(buildRecap(addDays(w, -7)))}. Desde o início: ${formatDuration(all.activeMs)}, ${all.pages} páginas, ${all.finished} concluídas, ${all.streak} dias seguidos.`;
}

function limited(story: boolean): string {
  const why = ai.get().reason ?? 'A IA não está disponível.';
  return `Receio estar em modo limitado, ${sir()}: ${why.charAt(0).toLowerCase()}${why.slice(1).replace(/\.$/, '')}. ${
    story ? 'Sem ela não consigo ver nem resumir as páginas, e prefiro não inventar.' : 'Essa pergunta precisa dela, e prefiro não inventar uma resposta.'
  }\n\nSem ela eu ainda explico personagens, autores e equipes, recomendo o que ler e controlo o leitor.`;
}

const ERRORS: Partial<Record<AIError['code'], string>> = {
  offline: 'Receio ter perdido a conexão com o servidor. Os comandos locais continuam funcionando.',
  codigo: 'O acesso à IA foi recusado. Confira o código em Ajustes > J.A.R.V.I.S.',
  credencial: 'O provedor recusou a chave de API do servidor. Confira AI_API_KEY no arquivo .env.',
  tempo: 'A IA demorou demais para responder. Tente de novo em instantes.',
  grande: 'O conteúdo enviado é grande demais. Tente sem anexar a página.',
  cancelado: 'Interrompido.',
};

/** Responde sem IA: habilidades, comandos e, por último, a mesma frase sem erros de digitação. */
async function solve(text: string, withAI: boolean): Promise<Reply | null> {
  const direct = (await runSkill(text, withAI)) ?? (await runCommand(text));
  if (direct && !/^Não encontrei/.test(direct.text)) return direct;
  const fixed = fixTypos(text);
  return fixed ? ((await runSkill(fixed, withAI)) ?? (await runCommand(fixed))) : direct;
}

const EXPLICIT = /^(?:pesquis\w*|(?:busqu?\w*|procur\w*) (?:na )?(?:web|internet|wikipedia))\b/;

/** Pesquisa na Wikipédia. Falhas de rede viram null: outra resposta assume. */
async function wiki(text: string, signal: AbortSignal): Promise<Reply | null> {
  if (!canSearch()) return null;
  const spoiler = text.match(/^pesquisar com spoiler (.+)$/i);
  const q = spoiler ? { topic: spoiler[1], facet: 'geral' as const } : parseQuestion(text);
  if (!q) return null;
  chat.set({ busy: `Pesquisando ${q.topic}` });
  try {
    return await answerFromWiki(q, signal, !!spoiler);
  } catch {
    if (signal.aborted) throw new AIError('cancelado', 'Cancelado.');
    return null;
  }
}

const MARK = /\[\[\s*(comando|pesquisar|lembrar|sugest[aã]o)\s*:\s*([^\]]+)\]\]/gi;
const marks = (s: string, kind: RegExp) => [...s.matchAll(MARK)].filter((m) => kind.test(m[1])).map((m) => m[2].trim());
/** Só guarda uma lembrança se a própria pessoa falou de si ou pediu. */
const ABOUT_ME = /lembr|guard|anot|nao esque|prefiro|gosto|adoro|amo|odeio|detesto|favorit|\bmeu\b|\bminha\b|\bsou\b/;

export async function send(text: string, opts: { readOnly?: boolean } = {}) {
  text = text.trim();
  if (!text || chat.get().busy) return;
  push({ role: 'user', text });
  chat.set({ busy: 'Processando' });
  abort = new AbortController();
  const { signal } = abort;
  try {
    if (!opts.readOnly) {
      // Pedido explícito de pesquisa vem antes: "pesquise" não é procurar na biblioteca.
      const asked = fold(text);
      if (EXPLICIT.test(asked)) {
        const found = /\b(na|minha) (minha )?biblioteca\b/.test(asked) ? null : await wiki(text, signal);
        if (found) return reply({ source: 'local', ...found });
      }
      const withAI = ai.get().state === 'pronta';
      const local = await solve(text, withAI);
      if (local) return reply({ source: 'local', ...local });
      if (!withAI) {
        const found = await wiki(text, signal);
        if (found) return reply({ source: 'local', ...found });
      }
    }

    const open = findComic(reading.get().comicId);
    const story = opts.readOnly || (STORY.test(fold(text)) && (!!open || /resum|parei|ate aqui|ate agora/.test(fold(text))));
    const comic = open ?? (story ? lastRead() : undefined);
    const limit = open ? currentPage() : (comic?.lastPage ?? 0);

    if (ai.get().state !== 'pronta') await checkAI();
    if (ai.get().state !== 'pronta') return reply({ source: 'local', text: limited(!!story) });

    const images: ShippedImage[] = [];
    let refused = false;
    if (comic && story) {
      const r = await readPages(comic, limit, signal);
      refused = r === 'recusado';
      if (opts.readOnly) {
        const n = (await notesOf(comic.id, limit)).length;
        return push({
          role: 'assistant',
          source: 'local',
          text: refused
            ? 'Certo, nenhuma página foi enviada.'
            : `Li ${plural(n, 'página', 'páginas')} de **${comic.title}**, até a ${limit + 1}. Pode perguntar sobre a história.`,
        });
      }
    }
    if (open && chat.get().attachPage && !refused) {
      const pages = reading.get().pages.slice(0, BATCH);
      if (await consent(open, pages)) for (const p of pages) images.push((await pageImage(open.id, p))!);
      else refused = true;
    }
    const notes = comic ? await notesOf(comic.id, limit) : [];
    if (refused && !notes.length)
      return push({
        role: 'assistant',
        source: 'local',
        text:
          settings.get().imageConsent === 'never'
            ? 'O envio de páginas está bloqueado em Ajustes > Privacidade, então não vi esta história. Descreva a cena e eu comento a partir dela.'
            : 'Sem ver as páginas, não sei o que aconteceu nelas. Se quiser, descreva a cena e eu comento a partir dela.',
      });

    chat.set({ busy: 'Pensando' });
    const turns: Turn[] = (currentConversation(chat.get())?.messages ?? [])
      .filter((m) => m.source !== 'erro')
      .slice(-16)
      .map((m) => ({ role: m.role, text: m.text }));
    const links: NonNullable<ChatMessage['links']> = [];
    const ctx = context(comic, limit, notes);
    let answer = await askAI(turns, ctx, images, signal);
    // A IA pode pedir pesquisas; o que foi achado volta para ela concluir.
    for (let step = 0; step < 2; step++) {
      const topics = marks(answer, /pesquisar/i).slice(0, 2);
      if (!topics.length || !canSearch()) break;
      const parts: string[] = [];
      for (const topic of topics) {
        chat.set({ busy: `Pesquisando ${topic}` });
        if (comic && wouldSpoil(topic)) {
          parts.push(`${topic}: o resumo não foi aberto, porque o usuário ainda está lendo essa história.`);
          continue;
        }
        const r = await researchFor(topic, signal).catch(() => null);
        if (signal.aborted) throw new AIError('cancelado', 'Cancelado.');
        if (r) links.push({ title: `Wikipédia: ${r.article.title}`, url: r.article.url });
        parts.push(r ? `${r.article.title}:\n${r.text.slice(0, topics.length > 1 ? 2400 : 3600)}` : `${topic}: nada encontrado.`);
      }
      chat.set({ busy: 'Pensando' });
      turns.push({ role: 'assistant', text: answer }, { role: 'user', text: `<resultados>\n${parts.join('\n\n').replaceAll('<', '‹')}\n</resultados>\nAgora responda à minha pergunta anterior.` });
      answer = await askAI(turns, { ...ctx, canSearch: step < 1 }, images, signal);
    }

    // Comandos pedidos pela IA passam pelo mesmo interpretador local, sem os que alteram dados.
    const results: string[] = [];
    for (const c of marks(answer, /comando/i).slice(0, 2)) {
      const r = await runCommand(c, true);
      if (r) results.push(r.text);
    }
    const saved = ABOUT_ME.test(fold(text)) ? marks(answer, /lembrar/i).slice(0, 1).map(remember).filter(Boolean) : [];
    const clean = answer.replace(MARK, '').replace(/\n{3,}/g, '\n\n').trim();
    reply({
      source: 'ia',
      text: `${clean || results.join('\n') || (saved.length ? '' : 'Feito.')}${saved.length ? `\n\nGuardado: ${saved[0]}.` : ''}`.trim(),
      actions: marks(answer, /sugest/i).slice(0, 2).map((x) => ({ label: x.slice(0, 80), command: x.slice(0, 200) })),
      links: [...new Map(links.map((l) => [l.url, l])).values()],
    });
  } catch (e) {
    // IA fora do ar ou sem cota: ainda dá para responder com o que há aqui.
    if (!opts.readOnly && !(e instanceof AIError && e.code === 'cancelado')) {
      const plan = await solve(text, false).then((r) => r ?? wiki(text, signal)).catch(() => null);
      if (plan) return reply({ source: 'local', ...plan });
    }
    const code = e instanceof AIError ? e.code : undefined;
    const wait = e instanceof AIError ? e.retryAfter : undefined;
    push({
      role: 'assistant',
      source: 'erro',
      text:
        code === 'limite'
          ? `${(e as Error).message} Tente de novo ${wait ? `em ${wait > 90 ? 'algum tempo' : `${wait} segundos`}` : 'daqui a pouco'}.`
          : ((code && ERRORS[code]) ?? 'Algo falhou ao processar o pedido. Tente de novo.'),
    });
    if (code === 'offline' || code === 'codigo') void checkAI();
  } finally {
    abort = null;
    chat.set({ busy: undefined });
  }
}

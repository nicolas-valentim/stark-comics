import { createHash, timingSafeEqual } from 'node:crypto';
import {
  LIMITS,
  type JarvisContext,
  type JarvisErrorCode,
  type JarvisRequest,
  type JarvisStatus,
  type PageImage,
  type Turn,
} from '../shared/protocol.js';
import { INSIGHT_KINDS, type InsightKind } from '../shared/insights.js';
import type { ComicMeta } from '../shared/stats.js';
import { analyzeSystemPrompt, analyzeUserPrompt, chatSystemPrompt, insightsSystemPrompt, insightsUserPrompt } from '../shared/prompt.js';
import { createProvider, ProviderError, type Env } from './providers.js';

const MAX_BODY = 6_000_000;

class HttpError extends Error {
  constructor(
    public status: number,
    public code: JarvisErrorCode,
    message: string,
    public retryAfter?: number,
  ) {
    super(message);
  }
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...headers,
    },
  });

const sameSecret = (a: string, b: string) => {
  const h = (s: string) => createHash('sha256').update(s).digest();
  return timingSafeEqual(h(a), h(b));
};

/* ---------- Validação: nada do cliente segue para o provedor sem passar por aqui ---------- */

const bad = (m = 'Pedido inválido.') => new HttpError(400, 'invalido', m);
const str = (v: unknown, max: number) => {
  if (typeof v !== 'string') throw bad();
  return v.slice(0, max);
};
const int = (v: unknown) => {
  if (!Number.isInteger(v) || (v as number) < 0 || (v as number) > 100_000) throw bad();
  return v as number;
};
const arr = (v: unknown, max: number): Record<string, unknown>[] => {
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw bad();
  if (v.some((x) => !x || typeof x !== 'object')) throw bad();
  return v.slice(0, max);
};

function images(v: unknown): PageImage[] {
  if (Array.isArray(v) && v.length > LIMITS.images) throw bad('Imagens demais em um só pedido.');
  return arr(v, LIMITS.images).map((i) => {
    if (i.mediaType !== 'image/jpeg' || typeof i.data !== 'string' || !/^[A-Za-z0-9+/]+=*$/.test(i.data)) throw bad();
    if (i.data.length > LIMITS.imageBase64) throw new HttpError(413, 'grande', 'Uma das imagens é grande demais.');
    return { page: int(i.page), mediaType: 'image/jpeg', data: i.data };
  });
}

function parse(raw: unknown): JarvisRequest {
  if (!raw || typeof raw !== 'object') throw bad();
  const r = raw as Record<string, unknown>;
  if (r.kind === 'analyze') {
    const pics = images(r.images);
    if (!pics.length) throw bad();
    return { kind: 'analyze', title: str(r.title, 200), previous: str(r.previous ?? '', 4000), images: pics };
  }
  if (r.kind === 'insights') {
    const x = (r.request ?? {}) as Record<string, unknown>;
    if (!INSIGHT_KINDS.includes(x.topic as InsightKind)) throw bad();
    const page = int(x.page);
    const m = (x.meta ?? {}) as Record<string, unknown>;
    const one = (v: unknown) => (typeof v === 'string' ? v.slice(0, 120) : undefined);
    const many = (v: unknown) => (Array.isArray(v) ? v.filter((y): y is string => typeof y === 'string').slice(0, 40).map((y) => y.slice(0, 80)) : undefined);
    const meta: ComicMeta = { publisher: one(m.publisher), series: one(m.series), number: one(m.number), year: one(m.year), writers: many(m.writers), artists: many(m.artists), editors: many(m.editors), characters: many(m.characters), source: m.source === 'confirmada' ? 'confirmada' : 'arquivo' };
    return {
      kind: 'insights',
      request: {
        topic: x.topic as InsightKind,
        title: str(x.title, 200),
        meta,
        page,
        totalPages: int(x.totalPages),
        notes: arr(x.notes, 5000).map((n) => ({ page: int(n.page), text: str(n.text, LIMITS.noteChars) })).filter((n) => n.page <= page).slice(-60),
        avoid: many(x.avoid) ?? [],
      },
      images: images(r.images).filter((i) => i.page <= page),
    };
  }
  if (r.kind !== 'chat') throw bad();
  const turns = arr(r.turns, 1000)
    .slice(-LIMITS.turns)
    .map<Turn>((t) => ({ role: t.role === 'assistant' ? 'assistant' : 'user', text: str(t.text, LIMITS.turnChars) }));
  while (turns[0]?.role === 'assistant') turns.shift();
  if (turns.at(-1)?.role !== 'user') throw bad();

  const c = (r.context ?? {}) as Record<string, unknown>;
  const context: JarvisContext = {};
  if (c.userName) context.userName = str(c.userName, 60);
  if (c.stats) context.stats = str(c.stats, 2000);
  if (c.now) context.now = str(c.now, 80);
  if (Array.isArray(c.memory)) context.memory = c.memory.filter((x): x is string => typeof x === 'string').slice(0, 40).map((x) => x.slice(0, 160));
  if (c.address) context.address = str(c.address, 40).replace(/[^\p{L}\p{N} .'-]/gu, '');
  context.canSearch = c.canSearch === true;
  if (c.library)
    context.library = arr(c.library, LIMITS.library).map((x) => ({
      title: str(x.title, 160),
      status: str(x.status, 20),
      page: int(x.page),
      totalPages: int(x.totalPages),
      favorite: !!x.favorite,
    }));
  let pics = images(r.images);
  if (c.reading) {
    const x = c.reading as Record<string, unknown>;
    const page = int(x.page);
    context.reading = {
      title: str(x.title, 200),
      page,
      totalPages: int(x.totalPages),
      readPages: str(x.readPages ?? '', 1000),
      // Trava antispoiler também no servidor: nada depois da página atual chega ao modelo.
      notes: arr(x.notes, 5000)
        .map((n) => ({ page: int(n.page), text: str(n.text, LIMITS.noteChars) }))
        .filter((n) => n.page <= page)
        .slice(-LIMITS.notes),
    };
    pics = pics.filter((i) => i.page <= page);
  }
  return { kind: 'chat', turns, context, images: pics };
}

/* ---------- Limite de requisições ---------- */

function limiter(perMinute: number, perDay: number) {
  const hits = new Map<string, number[]>();
  return (key: string) => {
    const now = Date.now();
    const list = (hits.get(key) ?? []).filter((t) => now - t < 864e5);
    const minute = list.filter((t) => now - t < 6e4);
    if (minute.length >= perMinute)
      throw new HttpError(429, 'limite', 'Muitos pedidos em sequência.', Math.ceil((6e4 - (now - minute[0])) / 1000));
    if (list.length >= perDay) throw new HttpError(429, 'limite', 'O limite diário de pedidos foi atingido.', 3600);
    list.push(now);
    hits.set(key, list);
    if (hits.size > 5000) hits.delete(hits.keys().next().value!);
  };
}

export function createJarvis(env: Env) {
  const provider = createProvider(env);
  const code = env.JARVIS_ACCESS_CODE || '';
  const limit = limiter(Number(env.RATE_LIMIT_PER_MINUTE) || 20, Number(env.RATE_LIMIT_PER_DAY) || 500);
  const adultsOnly = env.AI_ADULTS_ONLY === '1' || /googleapis\.com/.test(env.AI_BASE_URL ?? '');
  const guess = limiter(10, 100);
  // Quem entrou em uma conta usa a IA sem código, com cota própria para não gastar a de todos.
  const members = env.AI_FOR_ACCOUNTS !== '0';
  const share = limiter(Number(env.RATE_LIMIT_PER_MINUTE) || 20, Number(env.AI_DAILY_PER_ACCOUNT) || 60);
  const timeout = Number(env.AI_TIMEOUT_MS) || 60_000;

  const allowed = (req: Request) => !code || sameSecret(req.headers.get('x-jarvis-code') ?? '', code);

  return async function handle(req: Request, ip: string, whoami?: () => Promise<string | null>): Promise<Response> {
    try {
      if (req.method === 'GET') {
        const sent = req.headers.get('x-jarvis-code');
        if (code && sent) guess(ip);
        const ok = allowed(req) || (members && !!(await whoami?.()));
        const status: JarvisStatus = {
          configured: !!provider,
          provider: ok ? provider?.name : undefined,
          model: ok ? provider?.model : undefined,
          note: ok && provider ? env.AI_PRIVACY_NOTE?.slice(0, 300) : undefined,
          needsCode: !!code,
          codeOk: ok,
          adultsOnly,
        };
        return json(status);
      }
      if (req.method !== 'POST') return json({ error: 'invalido', message: 'Método não aceito.' }, 405);

      // Só aceita chamadas da própria página.
      const origin = req.headers.get('origin');
      const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host');
      if (origin && new URL(origin).host !== host && origin !== env.ALLOWED_ORIGIN)
        throw new HttpError(403, 'invalido', 'Origem não autorizada.');
      if (!provider) throw new HttpError(503, 'nao-configurado', 'Nenhuma IA configurada no servidor.');
      const owner = allowed(req);
      const member = owner || !members ? null : await whoami?.();
      if (!owner && !member) {
        guess(ip);
        throw new HttpError(401, 'codigo', 'Entre na sua conta para usar a IA.');
      }
      if (Number(req.headers.get('content-length')) > MAX_BODY)
        throw new HttpError(413, 'grande', 'O pedido é grande demais.');
      if (member) share(member);
      else limit(ip);

      const text = await req.text();
      if (text.length > MAX_BODY) throw new HttpError(413, 'grande', 'O pedido é grande demais.');
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        throw bad();
      }
      const body = parse(raw);
      const signal = AbortSignal.timeout(timeout);
      const answer =
        body.kind === 'chat'
          ? await provider.complete(
              { system: chatSystemPrompt(body.context), turns: body.turns, images: body.images, maxTokens: 1500 },
              signal,
            )
          : body.kind === 'insights'
            ? await provider.complete(
                { system: insightsSystemPrompt(body.request), turns: [{ role: 'user', text: insightsUserPrompt(body.request) }], images: body.images, maxTokens: 4000, search: true },
                signal,
              )
            : await provider.complete(
              {
                system: analyzeSystemPrompt,
                turns: [
                  { role: 'user', text: analyzeUserPrompt(body.title, body.images.map((i) => i.page), body.previous) },
                ],
                images: body.images,
                maxTokens: 2500,
              },
              signal,
            );
      if (!answer.text.trim()) throw new HttpError(502, 'provedor', 'A IA devolveu uma resposta vazia.');
      return json({ text: answer.text, sources: answer.sources });
    } catch (e) {
      if (e instanceof HttpError)
        return json({ error: e.code, message: e.message, retryAfter: e.retryAfter }, e.status);
      if (e instanceof ProviderError) {
        console.error(`Provedor respondeu ${e.status}: ${e.message}`);
        if (e.status === 401 || e.status === 403)
          return json({ error: 'credencial', message: 'O provedor recusou a chave de API do servidor.' }, 502);
        if (e.status === 429)
          return json({ error: 'limite', message: 'O provedor de IA atingiu o limite.', retryAfter: e.retryAfter }, 429);
        return json({ error: 'provedor', message: 'O provedor de IA não conseguiu responder.' }, 502);
      }
      if ((e as Error)?.name === 'TimeoutError')
        return json({ error: 'tempo', message: 'A IA demorou demais para responder.' }, 504);
      console.error(e);
      return json({ error: 'provedor', message: 'Falha ao falar com o provedor de IA.' }, 502);
    }
  };
}

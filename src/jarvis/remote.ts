import type { InsightRequest, WebSource, JarvisContext, JarvisErrorCode, JarvisResponse, JarvisStatus, PageImage, Turn } from '../../shared/protocol.js';
import { analyzeSystemPrompt, analyzeUserPrompt, chatSystemPrompt, insightsSystemPrompt, insightsUserPrompt, parseInsights, parseNotes } from '../../shared/prompt.js';
import { account } from '../cloud/account';
import { platform } from '../lib/platform';
import { settings } from '../lib/settings';
import { createStore } from '../lib/store';

export class AIError extends Error {
  constructor(
    public code: JarvisErrorCode | 'offline' | 'cancelado',
    message: string,
    public retryAfter?: number,
  ) {
    super(message);
  }
}

export interface ShippedImage {
  page: number;
  blob: Blob;
}

interface Transport {
  chat(turns: Turn[], ctx: JarvisContext, images: ShippedImage[], signal: AbortSignal): Promise<string>;
  analyze(title: string, previous: string, images: ShippedImage[], signal: AbortSignal): Promise<string>;
  insights(r: InsightRequest, images: ShippedImage[], signal: AbortSignal): Promise<{ text: string; sources: WebSource[] }>;
}

export const ai = createStore<{
  state: 'verificando' | 'pronta' | 'limitada';
  provider?: string;
  model?: string;
  /** Aviso de privacidade do provedor. */
  note?: string;
  /** Por que está limitada, em uma frase para o usuário. */
  reason?: string;
  needsCode: boolean;
  /** Falta a confirmação de idade e privacidade. */
  needsConsent?: boolean;
}>({ state: 'verificando', needsCode: false });

/* ---------- Backend próprio ---------- */

const toBase64 = async (b: Blob) => {
  const bytes = new Uint8Array(await b.arrayBuffer());
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

const encode = (images: ShippedImage[]): Promise<PageImage[]> =>
  Promise.all(images.map(async (i) => ({ page: i.page, mediaType: 'image/jpeg' as const, data: await toBase64(i.blob) })));

const headers = (): Record<string, string> => {
  const code = settings.get().accessCode;
  // Cabeçalhos HTTP só aceitam ASCII; um código com acento nunca seria válido.
  return code && /^[\x21-\x7e]+$/.test(code) ? { 'x-jarvis-code': code } : {};
};

async function call(body: unknown, signal: AbortSignal): Promise<{ text: string; sources: WebSource[] }> {
  let res: Response;
  try {
    res = await fetch('./api/jarvis', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers() },
      body: JSON.stringify(body),
      signal,
    });
  } catch (e) {
    if (signal.aborted) throw new AIError('cancelado', 'Cancelado.');
    throw new AIError('offline', navigator.onLine ? 'O servidor não respondeu.' : 'Você está sem internet.');
  }
  const data = (await res.json().catch(() => null)) as JarvisResponse | null;
  if (data && 'text' in data) return { text: data.text, sources: data.sources ?? [] };
  if (data && 'error' in data) throw new AIError(data.error, data.message, data.retryAfter);
  throw new AIError('provedor', 'O servidor devolveu uma resposta inesperada.');
}

const http: Transport = {
  chat: async (turns, context, images, signal) =>
    (await call({ kind: 'chat', turns, context, images: await encode(images) }, signal)).text,
  analyze: async (title, previous, images, signal) =>
    (await call({ kind: 'analyze', title, previous, images: await encode(images) }, signal)).text,
  insights: async (request, images, signal) => call({ kind: 'insights', request, images: await encode(images) }, signal),
};

/* ---------- Página publicada no Claude ---------- */

interface Sample {
  (
    input: string | { role: 'user' | 'assistant'; content: string }[],
    opts?: { signal?: AbortSignal; images?: Blob[]; modelTier?: string; cache?: boolean; webSearch?: boolean },
  ): Promise<{ text: string; sources?: WebSource[] }>;
  limits(): Promise<{ images?: unknown; webSearch?: unknown }>;
}

function hosted(sample: Sample): Transport {
  const ask = async (system: string, turns: Turn[], images: ShippedImage[], signal: AbortSignal, webSearch = false) => {
    const input = turns.map((t, i) => ({
      role: t.role,
      content: i === turns.length - 1 ? `<instrucoes>\n${system}\n</instrucoes>\n\n${t.text}` : t.text,
    }));
    try {
      const opts = { signal, cache: false, modelTier: 'default', ...(images.length ? { images: images.map((i) => i.blob) } : {}), ...(webSearch ? { webSearch } : {}) };
      const r = await sample(input, opts);
      return { text: r.text, sources: r.sources ?? [] };
    } catch (e) {
      const code = (e as { code?: string })?.code;
      if (signal.aborted) throw new AIError('cancelado', 'Cancelado.');
      if (code === 'rate_limited') throw new AIError('limite', 'O limite de uso foi atingido.', 60);
      if (code === 'not_granted') throw new AIError('codigo', 'A autorização para usar a IA não foi concedida.');
      throw new AIError('provedor', 'A IA não conseguiu responder.');
    }
  };
  return {
    chat: async (turns, ctx, images, signal) => (await ask(chatSystemPrompt(ctx), turns, images, signal)).text,
    insights: async (r, images, signal) => {
      const web = !!(await sample.limits().catch(() => null))?.webSearch;
      return ask(insightsSystemPrompt(r), [{ role: 'user', text: insightsUserPrompt(r) }], images, signal, web);
    },
    analyze: async (title, previous, images, signal) =>
      (await ask(analyzeSystemPrompt, [{ role: 'user', text: analyzeUserPrompt(title, images.map((i) => i.page), previous) }], images, signal)).text,
  };
}

let transport: Transport = http;

export async function checkAI() {
  ai.set({ state: 'verificando', reason: undefined, needsConsent: false });
  if (platform.artifact) {
    const sample = await platform.capability<Sample>('sample');
    if (!sample) return ai.set({ state: 'limitada', reason: 'A IA não está disponível nesta página.' });
    transport = hosted(sample);
    return ai.set({ state: 'pronta', provider: 'Claude, pela sua conta', needsCode: false });
  }
  try {
    const res = await fetch('./api/jarvis', { headers: headers(), signal: AbortSignal.timeout(90_000) });
    const s = (await res.json()) as JarvisStatus;
    if (typeof s.configured !== 'boolean') throw new Error();
    if (!s.configured) ai.set({ state: 'limitada', needsCode: false, reason: 'Nenhuma IA foi configurada no servidor.' });
    else if (!s.codeOk) ai.set({ state: 'limitada', needsCode: true, reason: account.get().config ? 'Entre na sua conta para usar a IA.' : 'Informe o código de acesso em Ajustes > J.A.R.V.I.S.' });
    else if (s.adultsOnly && !settings.get().aiConsent)
      ai.set({ state: 'limitada', needsConsent: true, needsCode: false, provider: s.provider, note: s.note, reason: 'Falta a sua confirmação para usar a IA.' });
    else ai.set({ state: 'pronta', provider: s.provider, model: s.model, note: s.note, needsCode: s.needsCode });
  } catch {
    ai.set({
      state: 'limitada',
      needsCode: false,
      reason: navigator.onLine ? 'O servidor da IA não foi encontrado.' : 'Você está sem internet.',
    });
  }
}
export function acceptAI() {
  settings.set({ aiConsent: true });
  void checkAI();
}
addEventListener('online', () => void checkAI());
// Entrar ou sair da conta muda o acesso à IA.
let who = account.get().me?.id;
account.subscribe(() => {
  const id = account.get().me?.id;
  if (id === who) return;
  who = id;
  void checkAI();
});

export const askAI = (turns: Turn[], ctx: JarvisContext, images: ShippedImage[], signal: AbortSignal) =>
  transport.chat(turns, ctx, images, signal);

export async function describePages(title: string, previous: string, images: ShippedImage[], signal: AbortSignal) {
  const text = await transport.analyze(title, previous, images, signal);
  return parseNotes(text, images.map((i) => i.page));
}

export async function askInsights(r: InsightRequest, images: ShippedImage[], signal: AbortSignal) {
  const { text, sources } = await transport.insights(r, images, signal);
  return parseInsights(text, r.topic, sources, r.page);
}

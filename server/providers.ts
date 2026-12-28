import type { PageImage, Turn, WebSource } from '../shared/protocol.js';

export interface Prompt {
  system: string;
  turns: Turn[];
  /** Imagens anexadas à última mensagem do usuário. */
  images?: PageImage[];
  maxTokens: number;
  /** Permite buscar na web, se o provedor oferecer. */
  search?: boolean;
}

export interface Completion {
  text: string;
  sources: WebSource[];
}

export interface Provider {
  name: string;
  model: string;
  complete(p: Prompt, signal: AbortSignal): Promise<Completion>;
}

export class ProviderError extends Error {
  constructor(
    public status: number,
    message: string,
    public retryAfter?: number,
  ) {
    super(message);
  }
}

async function post(url: string, headers: Record<string, string>, body: unknown, signal: AbortSignal) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    const detail = (await res.text()).slice(0, 400);
    throw new ProviderError(res.status, detail, Number(res.headers.get('retry-after')) || undefined);
  }
  return res.json();
}

interface Block {
  type: string;
  text?: string;
  content?: { title?: string; url?: string }[];
}

function anthropic(env: Env): Provider {
  const model = env.AI_MODEL || 'claude-sonnet-5-6';
  return {
    name: 'Anthropic',
    model,
    async complete({ system, turns, images, maxTokens, search }, signal) {
      const messages: { role: string; content: unknown }[] = turns.map((t, i) => ({
        role: t.role,
        content:
          i === turns.length - 1 && images?.length
            ? [
                ...images.map((m) => ({
                  type: 'image',
                  source: { type: 'base64', media_type: m.mediaType, data: m.data },
                })),
                { type: 'text', text: t.text },
              ]
            : t.text,
      }));
      const tools = search && env.AI_WEB_SEARCH !== '0' ? [{ type: 'web_search_20250305', name: 'web_search', max_uses: 4 }] : undefined;
      const ask = (withTools: boolean) =>
        post(
          `${env.AI_BASE_URL || 'https://api.anthropic.com'}/v1/messages`,
          { 'x-api-key': env.AI_API_KEY!, 'anthropic-version': '2023-06-01' },
          { model, max_tokens: maxTokens, system, messages, ...(withTools ? { tools } : {}) },
          signal,
        );
      let r;
      try {
        r = await ask(!!tools);
      } catch (e) {
        // Busca não habilitada na conta do provedor: responde sem ela, e sem fontes.
        if (!tools || !(e instanceof ProviderError) || (e.status !== 400 && e.status !== 403)) throw e;
        r = await ask(false);
      }
      const blocks: Block[] = [...(r.content ?? [])];
      // Buscas longas pausam o turno: devolve o que já veio para o modelo concluir.
      for (let i = 0; r.stop_reason === 'pause_turn' && i < 2; i++) {
        messages.push({ role: 'assistant', content: r.content });
        r = await ask(true);
        blocks.push(...(r.content ?? []));
      }
      const sources = blocks
        .filter((b) => b.type === 'web_search_tool_result' && Array.isArray(b.content))
        .flatMap((b) => b.content!.map((x) => ({ title: String(x.title ?? '').slice(0, 160), url: String(x.url ?? '') })));
      return { text: blocks.filter((b) => b.type === 'text').map((b) => b.text).join(''), sources };
    },
  };
}

/** OpenAI e qualquer serviço com a mesma API: OpenRouter, Groq, Gemini (endpoint compatível), Ollama... */
function openaiCompatible(env: Env): Provider {
  const model = env.AI_MODEL!;
  const base = (env.AI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
  return {
    name: env.AI_PROVIDER_LABEL || new URL(base).hostname,
    model,
    async complete({ system, turns, images }, signal) {
      const messages = [
        { role: 'system', content: system },
        ...turns.map((t, i) => ({
          role: t.role,
          content:
            i === turns.length - 1 && images?.length
              ? [
                  ...images.map((m) => ({
                    type: 'image_url',
                    image_url: { url: `data:${m.mediaType};base64,${m.data}` },
                  })),
                  { type: 'text', text: t.text },
                ]
              : t.text,
        })),
      ];
      // Cada modelo tem a própria cota grátis: esgotou ou saiu do ar, tenta o próximo da lista.
      const models = [model, ...(env.AI_FALLBACK_MODELS ?? '').split(',').map((m) => m.trim()).filter(Boolean)];
      let r;
      for (let i = 0; ; i++) {
        try {
          r = await post(`${base}/chat/completions`, { authorization: `Bearer ${env.AI_API_KEY}` }, { model: models[i], messages }, signal);
          break;
        } catch (e) {
          if (!(e instanceof ProviderError) || ![404, 429, 500, 502, 503].includes(e.status) || i === models.length - 1) throw e;
        }
      }
      return { text: r.choices?.[0]?.message?.content ?? '', sources: [] };
    },
  };
}

export type Env = Record<string, string | undefined>;

/** Para trocar de provedor, mude AI_PROVIDER. Para criar outro, registre aqui. */
const registry: Record<string, (env: Env) => Provider> = {
  anthropic,
  openai: openaiCompatible,
};

export function createProvider(env: Env): Provider | null {
  if (!env.AI_API_KEY) return null;
  const kind = env.AI_PROVIDER || 'anthropic';
  if (!registry[kind]) {
    console.error(`AI_PROVIDER desconhecido: "${kind}". Use: ${Object.keys(registry).join(', ')}.`);
    return null;
  }
  if (kind === 'openai' && !env.AI_MODEL) {
    console.error('AI_PROVIDER=openai exige AI_MODEL.');
    return null;
  }
  return registry[kind](env);
}

import type { Me, ServerConfig } from '../../shared/social.js';
import { platform } from '../lib/platform';
import { createStore } from '../lib/store';

/** Conta aberta. O servidor manda; a cópia local só permite abrir a biblioteca offline. */
export const account = createStore<{
  ready: boolean;
  /** null: este endereço não tem servidor de contas. */
  config?: ServerConfig | null;
  me?: Me;
  /** HQs importadas com a conta aberta vão para ela. A tela de importação avisa e permite desligar. */
  autoUpload: boolean;
}>({ ready: false, autoUpload: false });

export class ApiFailure extends Error {
  constructor(
    public status: number,
    message: string,
    public field?: string,
    public code?: string,
    public retryAfter?: number,
  ) {
    super(message);
  }
  get offline() {
    return this.status === 0;
  }
}

export async function api<T = { ok: true }>(
  method: string,
  path: string,
  body?: unknown,
  init: { raw?: Blob; headers?: Record<string, string>; signal?: AbortSignal } = {},
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`./api/${path}`, {
      method,
      credentials: 'same-origin',
      headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...init.headers },
      body: init.raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
      signal: init.signal,
    });
  } catch (e) {
    if (init.signal?.aborted) throw e;
    throw new ApiFailure(0, navigator.onLine ? 'O servidor não respondeu.' : 'Você está sem internet.');
  }
  const data = await res.json().catch(() => null);
  if (res.ok && data) return data as T;
  if (res.status === 401 && path !== 'auth/entrar' && account.get().me) sessionEnded();
  throw new ApiFailure(res.status, data?.error ?? 'O servidor devolveu uma resposta inesperada.', data?.field, data?.code, data?.retryAfter);
}

const CACHE = 'stark-conta';
const remember = (me?: Me) => {
  try {
    if (me) localStorage.setItem(CACHE, JSON.stringify(me));
    else localStorage.removeItem(CACHE);
  } catch {
    /* sem armazenamento: só não abre offline */
  }
};

let whenChanged: (me?: Me) => void = () => {};
export const onAccountChange = (f: typeof whenChanged) => void (whenChanged = f);

export function setMe(me?: Me) {
  const before = account.get().me?.id;
  account.set({ me, autoUpload: me ? readAuto(me.id) : false });
  remember(me);
  if (before !== me?.id) whenChanged(me);
}

function sessionEnded() {
  setMe(undefined);
}

const readAuto = (id: string) => {
  try {
    return localStorage.getItem(`stark-auto-${id}`) !== '0';
  } catch {
    return true;
  }
};
export function setAutoUpload(on: boolean) {
  const { me } = account.get();
  if (!me) return;
  try {
    localStorage.setItem(`stark-auto-${me.id}`, on ? '1' : '0');
  } catch {
    /* vale até fechar */
  }
  account.set({ autoUpload: on });
}

/** Conta que recebe uma HQ importada agora, se o envio automático está ligado. */
export const importOwner = () => (account.get().autoUpload ? account.get().me?.id : undefined);

export async function openAccount() {
  if (platform.artifact) return account.set({ ready: true, config: null });
  try {
    const cached = localStorage.getItem(CACHE);
    if (cached) setMe(JSON.parse(cached));
  } catch {
    /* sem conta guardada */
  }
  await refreshAccount();
  account.set({ ready: true });
}

export async function refreshAccount() {
  try {
    const config = await api<ServerConfig>('GET', 'config');
    account.set({ config: config.accounts ? config : null });
    if (!config.accounts) return;
    setMe((await api<{ me: Me }>('GET', 'eu')).me);
  } catch (e) {
    if (e instanceof ApiFailure && e.status === 401) setMe(undefined);
    // Servidor sem API de contas (hospedagem só de arquivos) responde HTML ou 404.
    else if (e instanceof ApiFailure && !e.offline && account.get().config === undefined) account.set({ config: null });
  }
}

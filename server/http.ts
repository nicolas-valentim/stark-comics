/** Peças comuns da API de contas: erros, respostas, limites, validação. */
import { createHash, randomBytes } from 'node:crypto';
import type { DB } from './db.js';
import type { Mailer } from './mail.js';
import type { Env } from './providers.js';
import type { Storage } from './storage.js';

export interface User {
  id: string;
  username: string;
  display_name: string;
  email: string;
  password_hash: string;
  bio: string;
  avatar: string;
  created_at: number;
  tz: string;
  privacy: Record<string, unknown>;
  settings: Record<string, unknown> | null;
  settings_at: number;
  history_cleared_at: number;
  quota_bytes: number | null;
  rev: number;
}

export interface Services {
  db: DB;
  storage: Storage;
  mail: Mailer | null;
  env: Env;
  quota: number;
  /** Limite somado de todas as contas; 0 = sem limite. */
  total: number;
  maxFile: number;
}

export interface Ctx extends Services {
  req: Request;
  url: URL;
  ip: string;
  params: string[];
  /** Presente em toda rota que exige conta. */
  user: User;
  sessionId: string;
  body(): Promise<Record<string, unknown>>;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...headers,
    },
  });

export const ok = () => json({ ok: true });
export const newId = () => randomBytes(12).toString('base64url');
export const secret = () => randomBytes(32).toString('base64url');
export const sha256 = (d: string | Uint8Array) => createHash('sha256').update(d).digest('hex');

export function text(v: unknown, field: string, min: number, max: number): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (s.length < min || s.length > max)
    throw new ApiError(400, min ? `${field}: use de ${min} a ${max} caracteres.` : `${field}: no máximo ${max} caracteres.`, { field });
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '');
}

const buckets = new Map<string, number[]>();

/** Janela deslizante em memória. Lança 429 ao passar do limite. */
export function limit(key: string, max: number, windowMs: number) {
  const now = Date.now();
  const list = (buckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (list.length >= max) {
    const wait = Math.ceil((windowMs - (now - list[0])) / 1000);
    throw new ApiError(429, `Muitas tentativas. Aguarde ${wait > 90 ? `${Math.ceil(wait / 60)} minutos` : `${wait} segundos`}.`, { retryAfter: wait });
  }
  list.push(now);
  buckets.set(key, list);
  if (buckets.size > 20_000) for (const [k, v] of buckets) if (now - v[v.length - 1] > 864e5) buckets.delete(k);
}

/** Pedidos que alteram dados só valem vindos da própria página (proteção contra CSRF). */
export function sameOrigin(req: Request, env: Env) {
  if (req.method === 'GET' || req.method === 'HEAD') return true;
  const origin = req.headers.get('origin');
  if (!origin) return true;
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host');
  try {
    return new URL(origin).host === host || origin === env.ALLOWED_ORIGIN;
  } catch {
    return false;
  }
}

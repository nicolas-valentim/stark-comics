import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { DEFAULT_PRIVACY, USERNAME, usernameHint, type Me, type Privacy } from '../shared/social.js';
import { ApiError, json, limit, newId, ok, secret, sha256, text, type Ctx, type Services, type User } from './http.js';
import { usage } from './library.js';

const DAY = 864e5;
const SESSION_DAYS = 60;
const COOKIE = 'stark_session';

/* ---------- Senhas (scrypt, com sal por usuário) ---------- */

const N = 1 << 15;
const derive = (password: string, salt: Buffer, n: number) =>
  new Promise<Buffer>((res, rej) =>
    scrypt(password.normalize('NFKC'), salt, 32, { N: n, r: 8, p: 1, maxmem: 256 * n * 8 }, (e, k) => (e ? rej(e) : res(k))),
  );

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `scrypt$${N}$${salt.toString('base64')}$${(await derive(password, salt, N)).toString('base64')}`;
}

async function checkPassword(password: string, stored: string) {
  const [, n, salt, key] = stored.split('$');
  const want = Buffer.from(key, 'base64');
  return timingSafeEqual(want, await derive(password, Buffer.from(salt, 'base64'), Number(n)));
}

// Conta inexistente custa o mesmo tempo que senha errada.
const decoy = hashPassword(secret());

function password(v: unknown) {
  if (typeof v !== 'string' || v.length < 8 || v.length > 200) throw new ApiError(400, 'A senha precisa ter pelo menos 8 caracteres.', { field: 'password' });
  return v;
}

function email(v: unknown) {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
  if (s.length > 254 || !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(s)) throw new ApiError(400, 'Informe um e-mail válido.', { field: 'email' });
  return s;
}

const RESERVED = new Set(['admin', 'administrador', 'suporte', 'jarvis', 'stark', 'starkcomics', 'sistema', 'moderador', 'api']);
function username(v: unknown) {
  const s = typeof v === 'string' ? v.trim().replace(/^@/, '').toLowerCase() : '';
  if (!USERNAME.test(s)) throw new ApiError(400, usernameHint, { field: 'username' });
  if (RESERVED.has(s)) throw new ApiError(400, 'Este nome de usuário é reservado.', { field: 'username' });
  return s;
}

/* ---------- Sessões ---------- */

function cookie(ctx: Pick<Ctx, 'req' | 'env'>, value: string, maxAge: number) {
  const https = ctx.req.headers.get('x-forwarded-proto')?.split(',')[0].trim() === 'https' || ctx.env.COOKIE_SECURE === '1';
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${https ? '; Secure' : ''}`;
}

function device(req: Request) {
  const ua = req.headers.get('user-agent') ?? '';
  const os = /iPad/.test(ua) ? 'iPad' : /iPhone/.test(ua) ? 'iPhone' : /Android/.test(ua) ? (/Mobile/.test(ua) ? 'Celular Android' : 'Tablet Android') : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Aparelho';
  const app = /Edg\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Firefox/.test(ua) ? 'Firefox' : /Chrome/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : 'navegador';
  return `${os}, ${app}`;
}

async function startSession(ctx: Ctx, user: User) {
  const token = secret();
  const now = Date.now();
  await ctx.db.query('delete from auth_sessions where expires_at < $1', [now]);
  await ctx.db.query('insert into auth_sessions values ($1,$2,$3,$4,$5,$5,$6)', [sha256(token), newId(), user.id, device(ctx.req), now, now + SESSION_DAYS * DAY]);
  return json({ me: await toMe(ctx, user) }, 200, { 'set-cookie': cookie(ctx, token, SESSION_DAYS * 86400) });
}

export async function authenticate(s: Services, req: Request): Promise<{ user: User; sessionId: string; renew?: string } | null> {
  const token = req.headers.get('cookie')?.match(new RegExp(`(?:^|; )${COOKIE}=([\\w-]{20,})`))?.[1];
  if (!token) return null;
  const now = Date.now();
  const [row] = await s.db.query(
    'select u.*, s.id as session_id, s.seen_at from auth_sessions s join users u on u.id = s.user_id where s.token_hash = $1 and s.expires_at > $2',
    [sha256(token), now],
  );
  if (!row) return null;
  const { session_id, seen_at, ...user } = row;
  // Uso contínuo renova a sessão, no máximo uma vez por hora.
  if (now - seen_at > 36e5) {
    await s.db.query('update auth_sessions set seen_at = $1, expires_at = $2 where id = $3', [now, now + SESSION_DAYS * DAY, session_id]);
    return { user, sessionId: session_id, renew: cookie({ req, env: s.env }, token, SESSION_DAYS * 86400) };
  }
  return { user, sessionId: session_id };
}

export const privacyOf = (u: Pick<User, 'privacy'>): Privacy => ({ ...DEFAULT_PRIVACY, ...u.privacy });

export async function toMe(s: Services, u: User): Promise<Me> {
  const [{ n }] = await s.db.query('select count(*)::int as n from notifications where user_id = $1 and read_at is null', [u.id]);
  return {
    id: u.id,
    username: u.username,
    displayName: u.display_name,
    avatar: u.avatar,
    email: u.email,
    bio: u.bio,
    createdAt: u.created_at,
    privacy: privacyOf(u),
    usage: await usage(s, u),
    unread: n,
  };
}

const reload = async (ctx: Ctx) => (await ctx.db.query<User>('select * from users where id = $1', [ctx.user.id]))[0];

/* ---------- Rotas ---------- */

export async function register(ctx: Ctx) {
  limit(`reg:${ctx.ip}`, 10, 36e5);
  const b = await ctx.body();
  if (ctx.env.SIGNUP_CODE && sha256(String(b.code ?? '').trim()) !== sha256(ctx.env.SIGNUP_CODE)) throw new ApiError(403, 'Código de convite incorreto.', { field: 'code' });
  const u = username(b.username);
  const mail = email(b.email);
  const name = text(b.displayName, 'Nome', 2, 40);
  const hash = await hashPassword(password(b.password));
  const taken = await ctx.db.query('select username, email from users where username = $1 or email = $2', [u, mail]);
  if (taken.some((t) => t.username === u)) throw new ApiError(409, 'Este nome de usuário já existe.', { field: 'username' });
  if (taken.length) throw new ApiError(409, 'Já existe uma conta com este e-mail.', { field: 'email' });
  const id = newId();
  try {
    await ctx.db.query('insert into users (id, username, display_name, email, password_hash, created_at, avatar, tz) values ($1,$2,$3,$4,$5,$6,$7,$8)', [id, u, name, mail, hash, Date.now(), `p${Math.floor(Math.random() * 8)}`, String(b.tz ?? 'America/Sao_Paulo').slice(0, 60)]);
  } catch {
    throw new ApiError(409, 'Este nome de usuário ou e-mail acabou de ser usado.');
  }
  const [user] = await ctx.db.query<User>('select * from users where id = $1', [id]);
  return startSession(ctx, user);
}

export async function login(ctx: Ctx) {
  const b = await ctx.body();
  const who = String(b.login ?? '').trim().toLowerCase().replace(/^@/, '').slice(0, 254);
  limit(`login:${ctx.ip}`, 30, 15 * 6e4);
  limit(`login:${who}`, 8, 15 * 6e4);
  const [user] = await ctx.db.query<User>(`select * from users where ${who.includes('@') ? 'email' : 'username'} = $1`, [who]);
  const good = await checkPassword(String(b.password ?? '').slice(0, 200), user?.password_hash ?? (await decoy));
  if (!user || !good) throw new ApiError(401, 'Usuário ou senha incorretos.');
  return startSession(ctx, user);
}

export async function logout(ctx: Ctx) {
  await ctx.db.query('delete from auth_sessions where id = $1 and user_id = $2', [ctx.sessionId, ctx.user.id]);
  return json({ ok: true }, 200, { 'set-cookie': cookie(ctx, '', 0) });
}

export async function createResetLink(s: Services, userId: string, base: string) {
  const token = secret();
  await s.db.query('delete from reset_tokens where user_id = $1 or expires_at < $2', [userId, Date.now()]);
  await s.db.query('insert into reset_tokens values ($1,$2,$3)', [sha256(token), userId, Date.now() + 36e5]);
  return `${base.replace(/\/$/, '')}/#senha-${token}`;
}

export async function forgot(ctx: Ctx) {
  limit(`forgot:${ctx.ip}`, 8, 36e5);
  if (!ctx.mail) throw new ApiError(503, 'Este servidor ainda não envia e-mails. Peça ao administrador um link de recuperação.');
  const mail = email((await ctx.body()).email);
  limit(`forgot:${mail}`, 3, 36e5);
  const [user] = await ctx.db.query<User>('select * from users where email = $1', [mail]);
  if (user) {
    // O endereço do link vem da configuração, nunca do cabeçalho do pedido.
    const link = await createResetLink(ctx, user.id, ctx.env.PUBLIC_URL || ctx.env.RENDER_EXTERNAL_URL || 'http://localhost:8787');
    void ctx.mail
      .send(user.email, 'Nova senha no STARK COMICS', `Olá, ${user.display_name}.\n\nPara criar uma nova senha, abra este link em até 1 hora:\n${link}\n\nSe não foi você, ignore este e-mail. Sua senha continua a mesma.`)
      .catch((e) => console.error('E-mail não enviado:', e.message));
  }
  return ok(); // mesma resposta exista ou não a conta
}

export async function reset(ctx: Ctx) {
  limit(`reset:${ctx.ip}`, 10, 36e5);
  const b = await ctx.body();
  const pass = password(b.password);
  const [t] = await ctx.db.query('delete from reset_tokens where token_hash = $1 and expires_at > $2 returning user_id', [sha256(String(b.token ?? '')), Date.now()]);
  if (!t) throw new ApiError(400, 'Este link expirou ou já foi usado. Peça outro.');
  await ctx.db.query('update users set password_hash = $1 where id = $2', [await hashPassword(pass), t.user_id]);
  await ctx.db.query('delete from auth_sessions where user_id = $1', [t.user_id]);
  const [user] = await ctx.db.query<User>('select * from users where id = $1', [t.user_id]);
  return startSession(ctx, user);
}

export const me = async (ctx: Ctx) => json({ me: await toMe(ctx, ctx.user) });

async function confirmPassword(ctx: Ctx, v: unknown) {
  limit(`confirm:${ctx.user.id}`, 8, 15 * 6e4);
  if (!(await checkPassword(String(v ?? '').slice(0, 200), ctx.user.password_hash))) throw new ApiError(403, 'Senha atual incorreta.', { field: 'current' });
}

export async function updateMe(ctx: Ctx) {
  const b = await ctx.body();
  const set: Record<string, unknown> = {};
  if (b.displayName !== undefined) set.display_name = text(b.displayName, 'Nome', 2, 40);
  if (b.bio !== undefined) set.bio = text(b.bio, 'Biografia', 0, 240);
  if (b.username !== undefined) set.username = username(b.username);
  if (typeof b.avatar === 'string') {
    if (!/^p[0-7]$/.test(b.avatar)) throw new ApiError(400, 'Avatar inválido.');
    set.avatar = b.avatar;
    await ctx.db.query('delete from avatars where user_id = $1', [ctx.user.id]);
  }
  if (b.email !== undefined && email(b.email) !== ctx.user.email) {
    await confirmPassword(ctx, b.current);
    set.email = email(b.email);
  }
  if (b.privacy && typeof b.privacy === 'object') {
    const p = privacyOf(ctx.user);
    const v = b.privacy as Record<string, unknown>;
    for (const k of ['searchable', 'stats', 'achievements', 'finished', 'milestones', 'titles'] as const) if (typeof v[k] === 'boolean') p[k] = v[k];
    if (v.profile === 'ninguem' || v.profile === 'amigos') p.profile = v.profile;
    set.privacy = JSON.stringify(p);
  }
  const keys = Object.keys(set);
  if (keys.length)
    try {
      await ctx.db.query(`update users set ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} where id = $1`, [ctx.user.id, ...Object.values(set)]);
    } catch {
      throw new ApiError(409, set.email ? 'Este e-mail ou nome de usuário já está em uso.' : 'Este nome de usuário já existe.', { field: 'username' });
    }
  return json({ me: await toMe(ctx, await reload(ctx)) });
}

export async function changePassword(ctx: Ctx) {
  const b = await ctx.body();
  const pass = password(b.password);
  await confirmPassword(ctx, b.current);
  await ctx.db.query('update users set password_hash = $1 where id = $2', [await hashPassword(pass), ctx.user.id]);
  await ctx.db.query('delete from auth_sessions where user_id = $1 and id <> $2', [ctx.user.id, ctx.sessionId]);
  return ok();
}

const IMAGE: [string, (b: Uint8Array) => boolean][] = [
  ['image/jpeg', (b) => b[0] === 0xff && b[1] === 0xd8],
  ['image/png', (b) => b[0] === 0x89 && b[1] === 0x50],
  ['image/webp', (b) => String.fromCharCode(...b.subarray(8, 12)) === 'WEBP'],
];
export const sniffImage = (b: Uint8Array) => IMAGE.find(([, t]) => t(b))?.[0];

export async function putAvatar(ctx: Ctx) {
  limit(`avatar:${ctx.user.id}`, 20, 36e5);
  const data = new Uint8Array(await ctx.req.arrayBuffer());
  const mime = sniffImage(data);
  if (!mime || data.length > 300_000) throw new ApiError(400, 'Use uma imagem JPEG, PNG ou WebP de até 300 KB.');
  await ctx.db.query('insert into avatars values ($1,$2,$3) on conflict (user_id) do update set mime = $2, data = $3', [ctx.user.id, mime, data]);
  await ctx.db.query('update users set avatar = $1 where id = $2', [`f${sha256(data).slice(0, 12)}`, ctx.user.id]);
  return json({ me: await toMe(ctx, await reload(ctx)) });
}

export async function devices(ctx: Ctx) {
  const rows = await ctx.db.query('select id, device, created_at, seen_at from auth_sessions where user_id = $1 and expires_at > $2 order by seen_at desc', [ctx.user.id, Date.now()]);
  return json({ devices: rows.map((r) => ({ id: r.id, device: r.device, createdAt: r.created_at, seenAt: r.seen_at, current: r.id === ctx.sessionId })) });
}

export async function dropDevice(ctx: Ctx) {
  await ctx.db.query('delete from auth_sessions where id = $1 and user_id = $2', [ctx.params[0], ctx.user.id]);
  return ok();
}

export async function exportData(ctx: Ctx) {
  limit(`export:${ctx.user.id}`, 5, 36e5);
  const id = ctx.user.id;
  const all = async (sql: string) => ctx.db.query(sql, [id]);
  const { password_hash: _p, id: _i, rev: _r, ...profile } = ctx.user;
  const data = {
    gerado_em: new Date().toISOString(),
    perfil: profile,
    aparelhos: await all('select device, created_at, seen_at from auth_sessions where user_id = $1'),
    quadrinhos: (await all('select data, file_hash, file_bytes from comics where user_id = $1 and not deleted')).map((r) => ({ ...r.data, arquivo: r.file_hash && { hash: r.file_hash, bytes: r.file_bytes } })),
    sessoes: (await all('select data from reading_sessions where user_id = $1 order by started_at')).map((r) => r.data),
    conquistas: await all('select id, unlocked_at from achievements where user_id = $1'),
    retrospectivas_publicadas: await all('select week, fields, published_at from recaps where user_id = $1'),
    atividades: await all('select kind, ref, title, at from activities where user_id = $1'),
    amigos: await all('select u.username, f.accepted_at, f.created_at from friendships f join users u on u.id = case when f.a = $1 then f.b else f.a end where $1 in (f.a, f.b)'),
    bloqueados: await all('select u.username, b.created_at from blocks b join users u on u.id = b.blocked where b.blocker = $1'),
    denuncias_feitas: await all('select u.username, r.reason, r.details, r.created_at from reports r join users u on u.id = r.reported where r.reporter = $1'),
    notificacoes: await all('select kind, ref, at, read_at from notifications where user_id = $1'),
  };
  return json(data, 200, { 'content-disposition': 'attachment; filename="meus-dados-stark-comics.json"' });
}

export async function deleteMe(ctx: Ctx) {
  await confirmPassword(ctx, (await ctx.body()).current);
  const id = ctx.user.id;
  const files = await ctx.db.query('select distinct file_hash as h from comics where user_id = $1 and file_hash is not null', [id]);
  const covers = await ctx.db.query('select id from comics where user_id = $1 and has_cover', [id]);
  const pending = await ctx.db.query('select hash, storage_id from uploads where user_id = $1', [id]);
  // Primeiro os arquivos: se algo falhar, a conta continua e o pedido pode ser repetido.
  for (const f of files) await ctx.storage.remove(`u/${id}/hq/${f.h}`);
  for (const c of covers) await ctx.storage.remove(`u/${id}/capa/${c.id}`);
  for (const p of pending) await ctx.storage.abort(`u/${id}/hq/${p.hash}`, p.storage_id).catch(() => {});
  await ctx.db.query('delete from users where id = $1', [id]);
  return json({ ok: true }, 200, { 'set-cookie': cookie(ctx, '', 0) });
}

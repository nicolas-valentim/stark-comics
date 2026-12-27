/** Biblioteca em nuvem: sincronização de metadados e envio dos arquivos em partes. */
import { mergeComic, PART, type CloudComic, type CloudSession, type Me, type SyncResponse } from '../shared/social.js';
import type { ComicMeta } from '../shared/stats.js';
import type { Q } from './db.js';
import { ApiError, json, limit, newId, ok, sha256, type Ctx, type Services, type User } from './http.js';
import { sniffImage } from './auth.js';
import { afterReading } from './social.js';

const fileKey = (user: string, hash: string) => `u/${user}/hq/${hash}`;
const coverKey = (user: string, id: string) => `u/${user}/capa/${id}`;

export async function usage(s: Services, u: Pick<User, 'id' | 'quota_bytes'>): Promise<Me['usage']> {
  const [r] = await s.db.query('select coalesce(sum(b),0)::bigint as used from (select max(file_bytes) as b from comics where user_id = $1 and file_hash is not null group by file_hash) x', [u.id]);
  return { used: Number(r.used), quota: u.quota_bytes ?? s.quota, maxFile: s.maxFile };
}

/* ---------- Validação do que chega do aparelho ---------- */

const ID = /^[A-Za-z0-9_-]{4,40}$/;
const bad = (m = 'Dados de sincronização inválidos.') => new ApiError(400, m);
const num = (v: unknown, max = 4e12) => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > max) throw bad();
  return Math.floor(v);
};
const opt = (v: unknown) => (v === undefined || v === null ? undefined : num(v));
const str = (v: unknown, max: number) => {
  if (typeof v !== 'string') throw bad();
  return v.slice(0, max);
};
const id = (v: unknown) => {
  if (typeof v !== 'string' || !ID.test(v)) throw bad();
  return v;
};

function meta(v: unknown): ComicMeta | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const m = v as Record<string, unknown>;
  const s = (x: unknown, n = 120) => (typeof x === 'string' && x ? x.slice(0, n) : undefined);
  const l = (x: unknown) => (Array.isArray(x) ? x.filter((y) => typeof y === 'string').slice(0, 60).map((y) => y.slice(0, 80)) : undefined);
  return {
    publisher: s(m.publisher), series: s(m.series), number: s(m.number, 20), year: s(m.year, 10),
    writers: l(m.writers), artists: l(m.artists), editors: l(m.editors), characters: l(m.characters),
    summary: s(m.summary, 1500), source: m.source === 'confirmada' ? 'confirmada' : 'arquivo',
  };
}

function comic(v: unknown): CloudComic {
  if (!v || typeof v !== 'object') throw bad();
  const c = v as Record<string, unknown>;
  const pageCount = num(c.pageCount, 20_000);
  if (!pageCount || !Array.isArray(c.dims) || !Array.isArray(c.readPages)) throw bad();
  return {
    id: id(c.id),
    fingerprint: str(c.fingerprint, 64),
    title: str(c.title, 200) || 'Sem título',
    titleAt: num(c.titleAt),
    fileName: str(c.fileName, 260),
    format: c.format === 'cbr' ? 'cbr' : c.format === 'zip' ? 'zip' : 'cbz',
    pageCount,
    dims: c.dims.slice(0, pageCount).map((d) => ({ w: num(d?.w, 1e5) || 1, h: num(d?.h, 1e5) || 1 })),
    sizeBytes: num(c.sizeBytes, 1e12),
    importedAt: num(c.importedAt),
    favorite: !!c.favorite,
    favoriteAt: num(c.favoriteAt),
    epoch: num(c.epoch),
    lastReadAt: opt(c.lastReadAt),
    lastPage: Math.min(num(c.lastPage), pageCount - 1),
    readPages: [...new Set((c.readPages as unknown[]).map((p) => num(p, pageCount - 1)))].sort((a, b) => a - b),
    finishedAt: opt(c.finishedAt),
    meta: meta(c.meta),
    metaAt: num(c.metaAt ?? 0),
    deleted: !!c.deleted,
  };
}

function session(v: unknown): CloudSession {
  if (!v || typeof v !== 'object') throw bad();
  const s = v as Record<string, unknown>;
  const startedAt = num(s.startedAt);
  // Relógio adiantado ou tempo impossível não infla estatísticas.
  const endedAt = Math.min(Math.max(startedAt, num(s.endedAt)), Date.now() + 6e5);
  const span = Math.max(0, endedAt - startedAt);
  return {
    id: id(s.id),
    comicId: id(s.comicId),
    title: str(s.title, 200),
    startedAt,
    endedAt,
    activeMs: s.activeMs === undefined || s.activeMs === null ? undefined : Math.min(num(s.activeMs), span, 864e5),
    pagesRead: num(s.pagesRead, 20_000),
    fromPage: num(s.fromPage, 20_000),
    toPage: num(s.toPage, 20_000),
    finished: !!s.finished,
  };
}

/* ---------- Sincronização ---------- */

const row = (r: { data: CloudComic; deleted: boolean; file_hash: string | null; file_bytes: number; file_format: 'cbz'; has_cover: boolean }): CloudComic => ({
  ...r.data,
  deleted: r.deleted,
  file: r.file_hash ? { hash: r.file_hash, bytes: Number(r.file_bytes), format: r.file_format } : undefined,
  hasCover: r.has_cover,
});

const bump = async (q: Q, user: string): Promise<number> => (await q.query('update users set rev = rev + 1 where id = $1 returning rev', [user]))[0].rev;

/** Apaga o arquivo quando nenhuma HQ da conta o usa mais. */
async function dropFile(ctx: Services, user: string, hash: string) {
  const [used] = await ctx.db.query('select 1 from comics where user_id = $1 and file_hash = $2 limit 1', [user, hash]);
  if (!used) await ctx.storage.remove(fileKey(user, hash));
}

export async function sync(ctx: Ctx) {
  limit(`sync:${ctx.user.id}`, 120, 6e4);
  const b = await ctx.body();
  const since = num(b.since ?? 0);
  if (!Array.isArray(b.comics) || !Array.isArray(b.sessions) || b.comics.length > 300 || b.sessions.length > 2000) throw bad();
  const comics = b.comics.map(comic);
  const sessions = b.sessions.map(session);
  const uid = ctx.user.id;
  const orphans: string[] = [];
  const covers: string[] = [];

  await ctx.db.tx(async (q) => {
    // Trava a linha do usuário: dois aparelhos sincronizando juntos não se atropelam.
    const rev = await bump(q, uid);
    for (const c of comics) {
      const [old] = await q.query('select data, deleted, file_hash, has_cover from comics where user_id = $1 and id = $2', [uid, c.id]);
      if (old?.deleted) continue; // exclusão é definitiva
      const { file: _f, hasCover: _h, deleted, ...data } = old ? mergeComic(old.data, c) : c;
      if (deleted) {
        if (old?.file_hash) orphans.push(old.file_hash);
        if (old?.has_cover) covers.push(c.id);
        // Fica só a marca de exclusão, para os outros aparelhos saberem.
        const stub = { ...data, title: '', fileName: '', readPages: [], dims: [], meta: undefined };
        await q.query('insert into comics (user_id, id, data, deleted, rev) values ($1,$2,$3,true,$4) on conflict (user_id, id) do update set data = $3, deleted = true, file_hash = null, file_bytes = null, has_cover = false, rev = $4', [uid, c.id, JSON.stringify(stub), rev]);
      } else
        await q.query('insert into comics (user_id, id, data, rev) values ($1,$2,$3,$4) on conflict (user_id, id) do update set data = $3, rev = $4', [uid, c.id, JSON.stringify(data), rev]);
    }
    const clear = opt(b.clearHistoryAt);
    if (clear && clear > ctx.user.history_cleared_at) {
      const until = Math.min(clear, Date.now());
      await q.query('update users set history_cleared_at = $1 where id = $2', [until, uid]);
      await q.query('delete from reading_sessions where user_id = $1 and ended_at <= $2', [uid, until]);
      ctx.user.history_cleared_at = until;
    }
    for (const s of sessions) {
      if (s.endedAt <= ctx.user.history_cleared_at) continue;
      await q.query(
        `insert into reading_sessions values ($1,$2,$3,$4,$5,$6,$7) on conflict (user_id, id) do update set ended_at = $5, data = $6, rev = $7
         where reading_sessions.ended_at < $5 or (reading_sessions.data->>'pagesRead')::int < $8`,
        [uid, s.id, s.comicId, s.startedAt, s.endedAt, JSON.stringify(s), rev, s.pagesRead],
      );
    }
    const at = opt(b.settingsAt) ?? 0;
    if (b.settings && typeof b.settings === 'object' && at > ctx.user.settings_at) {
      const settings = JSON.stringify(b.settings);
      if (settings.length > 8000) throw bad();
      await q.query('update users set settings = $1, settings_at = $2 where id = $3', [settings, at, uid]);
    }
    if (typeof b.tz === 'string' && b.tz !== ctx.user.tz) await q.query('update users set tz = $1 where id = $2', [b.tz.slice(0, 60), uid]);
  });

  for (const h of new Set(orphans)) await dropFile(ctx, uid, h);
  for (const c of covers) await ctx.storage.remove(coverKey(uid, c));
  const [user] = await ctx.db.query<User>('select * from users where id = $1', [uid]);
  if (comics.length || sessions.length) await afterReading(ctx, user);

  const [{ n }] = await ctx.db.query('select count(*)::int as n from notifications where user_id = $1 and read_at is null', [uid]);
  const out: SyncResponse = {
    rev: user.rev,
    comics: (await ctx.db.query('select * from comics where user_id = $1 and rev > $2', [uid, since])).map(row),
    sessions: (await ctx.db.query('select data from reading_sessions where user_id = $1 and rev > $2', [uid, since])).map((r) => r.data),
    settings: user.settings ?? undefined,
    settingsAt: user.settings_at,
    historyClearedAt: user.history_cleared_at,
    usage: await usage(ctx, user),
    unread: n,
  };
  return json(out);
}

/* ---------- Envio ---------- */

async function own(ctx: Ctx, comicId: string) {
  const [c] = await ctx.db.query('select * from comics where user_id = $1 and id = $2 and not deleted', [ctx.user.id, id(comicId)]);
  if (!c) throw new ApiError(404, 'Quadrinho não encontrado na sua conta.');
  return c;
}

const link = async (q: Q, user: string, comicId: string, u: { hash: string; bytes: number; format: string }) => {
  const rev = await bump(q, user);
  await q.query('update comics set file_hash = $1, file_bytes = $2, file_format = $3, rev = $4 where user_id = $5 and id = $6', [u.hash, u.bytes, u.format, rev, user, comicId]);
};

const partSize = (bytes: number, n: number) => Math.min(PART, bytes - PART * (n - 1));

/** Abre ou retoma um envio. O `hash` é o SHA-256 da lista de hashes das partes. */
export async function beginUpload(ctx: Ctx) {
  const c = await own(ctx, ctx.params[0]);
  const b = await ctx.body();
  const hash = String(b.hash);
  const bytes = num(b.bytes, 1e12);
  const format = b.format === 'cbr' ? 'cbr' : b.format === 'zip' ? 'zip' : 'cbz';
  if (!/^[a-f0-9]{64}$/.test(hash) || !bytes) throw bad();
  if (c.file_hash === hash) return json({ done: true });

  // O mesmo arquivo já está nesta conta: aproveita, sem reenviar. A busca nunca olha outras contas.
  const [same] = await ctx.db.query('select file_bytes, file_format from comics where user_id = $1 and file_hash = $2 limit 1', [ctx.user.id, hash]);
  if (same) {
    await ctx.db.tx((q) => link(q, ctx.user.id, c.id, { hash, bytes: same.file_bytes, format: same.file_format }));
    return json({ done: true, duplicate: true });
  }
  const [open] = await ctx.db.query('select * from uploads where user_id = $1 and hash = $2', [ctx.user.id, hash]);
  if (open) {
    if (ctx.storage.direct) {
      const got = await ctx.storage.direct.listParts(fileKey(ctx.user.id, hash), open.storage_id).catch(() => null);
      if (got) return json({ uploadId: open.id, direct: true, received: got.filter((p) => p.size === partSize(Number(open.bytes), p.n)).map((p) => p.n) });
      // O armazenamento descartou o envio parado: começa outro.
      await ctx.db.query('delete from uploads where id = $1', [open.id]);
    } else {
      const parts = await ctx.db.query('select n from upload_parts where upload_id = $1 order by n', [open.id]);
      return json({ uploadId: open.id, received: parts.map((p) => p.n) });
    }
  }
  if (bytes > ctx.maxFile) throw new ApiError(413, `O arquivo passa do limite de ${Math.round(ctx.maxFile / 1048576)} MB por quadrinho.`, { code: 'arquivo' });
  const u = await usage(ctx, ctx.user);
  const [p] = await ctx.db.query('select coalesce(sum(bytes),0)::bigint as b from uploads where user_id = $1', [ctx.user.id]);
  if (u.used + Number(p.b) + bytes > u.quota) throw new ApiError(413, 'Não cabe no espaço da sua conta.', { code: 'cota' });
  if (ctx.total) {
    const [t] = await ctx.db.query(
      'select (select coalesce(sum(b),0) from (select max(file_bytes) as b from comics where file_hash is not null group by user_id, file_hash) x)::bigint + (select coalesce(sum(bytes),0) from uploads)::bigint as b',
    );
    if (Number(t.b) + bytes > ctx.total) throw new ApiError(413, 'O armazenamento deste servidor está cheio. Exclua alguma HQ da nuvem para liberar espaço.', { code: 'cota' });
  }
  const key = fileKey(ctx.user.id, hash);
  const up = { id: newId(), storage: await ctx.storage.begin(key) };
  await ctx.db.query('insert into uploads values ($1,$2,$3,$4,$5,$6,$7)', [up.id, ctx.user.id, hash, bytes, format, up.storage, Date.now()]);
  return json({ uploadId: up.id, direct: !!ctx.storage.direct, received: [] });
}

async function upload(ctx: Ctx) {
  const [u] = await ctx.db.query('select * from uploads where id = $1 and user_id = $2', [ctx.params[0], ctx.user.id]);
  if (!u) throw new ApiError(404, 'Envio não encontrado. Ele será recomeçado.', { code: 'envio' });
  return { ...u, bytes: Number(u.bytes), parts: Math.ceil(Number(u.bytes) / PART) };
}

const isComic = (d: Uint8Array) => {
  const head = String.fromCharCode(...d.subarray(0, 6));
  return head.startsWith('PK') || head === 'Rar!\x1a\x07';
};
const notComic = () => new ApiError(415, 'Só arquivos CBR, CBZ e ZIP podem ser enviados.', { code: 'formato' });

export async function putPart(ctx: Ctx) {
  const u = await upload(ctx);
  const n = Number(ctx.params[1]);
  if (!Number.isInteger(n) || n < 1 || n > u.parts) throw bad();
  const data = new Uint8Array(await ctx.req.arrayBuffer());
  const want = n === u.parts ? u.bytes - PART * (u.parts - 1) : PART;
  const hash = sha256(data);
  if (data.length !== want || hash !== ctx.req.headers.get('x-part-hash')) throw new ApiError(422, 'Uma parte chegou danificada. Ela será reenviada.', { code: 'parte' });
  if (n === 1) {
    if (!isComic(data)) throw notComic();
  }
  const etag = await ctx.storage.part(fileKey(ctx.user.id, u.hash), u.storage_id, n, data);
  await ctx.db.query('insert into upload_parts values ($1,$2,$3,$4) on conflict (upload_id, n) do update set hash = $3, etag = $4', [u.id, n, hash, etag]);
  return ok();
}

/** Endereço assinado para o navegador enviar uma parte direto ao armazenamento. */
export async function partLink(ctx: Ctx) {
  const u = await upload(ctx);
  const n = Number(ctx.params[1]);
  if (!ctx.storage.direct || n < 1 || n > u.parts) throw bad();
  return json({ url: await ctx.storage.direct.signPart(fileKey(ctx.user.id, u.hash), u.storage_id, n) });
}

/** Conclui um envio direto: confere tamanhos no armazenamento e o tipo do arquivo antes de aceitá-lo. */
async function finishDirect(ctx: Ctx, u: Awaited<ReturnType<typeof upload>>, hashes: unknown[]) {
  const key = fileKey(ctx.user.id, u.hash);
  const drop = async (e: ApiError) => {
    await ctx.storage.abort(key, u.storage_id).catch(() => {});
    await ctx.db.query('delete from uploads where id = $1', [u.id]);
    return e;
  };
  if (hashes.length !== u.parts || sha256(hashes.join('')) !== u.hash) throw await drop(new ApiError(422, 'O arquivo enviado não confere com o original.', { code: 'envio' }));
  const got = await ctx.storage.direct!.listParts(key, u.storage_id);
  if (got.some((p) => p.n > u.parts || p.size > partSize(u.bytes, p.n))) throw await drop(new ApiError(422, 'O arquivo enviado não confere com o original.', { code: 'envio' }));
  if (got.filter((p) => p.size === partSize(u.bytes, p.n)).length !== u.parts) throw new ApiError(409, 'Ainda faltam partes.', { code: 'parte' });
  await ctx.storage.finish(key, u.storage_id, got.sort((a, b) => a.n - b.n));
  const head = new Uint8Array(await new Response(await ctx.storage.read(key, 0, Math.min(5, u.bytes - 1))).arrayBuffer());
  if (!isComic(head)) {
    await ctx.storage.remove(key);
    await ctx.db.query('delete from uploads where id = $1', [u.id]);
    throw notComic();
  }
}

export async function finishUpload(ctx: Ctx) {
  const u = await upload(ctx);
  const b = await ctx.body();
  const c = await own(ctx, String(b.comicId));
  if (ctx.storage.direct && Array.isArray(b.hashes)) {
    await finishDirect(ctx, u, b.hashes);
    await ctx.db.tx(async (q) => {
      await link(q, ctx.user.id, c.id, u);
      await q.query('delete from uploads where id = $1', [u.id]);
    });
    return json({ done: true });
  }
  const parts = await ctx.db.query<{ n: number; hash: string; etag: string }>('select n, hash, etag from upload_parts where upload_id = $1 order by n', [u.id]);
  if (parts.length !== u.parts) throw new ApiError(409, 'Ainda faltam partes.', { code: 'parte' });
  const key = fileKey(ctx.user.id, u.hash);
  if (sha256(parts.map((p) => p.hash).join('')) !== u.hash) {
    await ctx.storage.abort(key, u.storage_id).catch(() => {});
    await ctx.db.query('delete from uploads where id = $1', [u.id]);
    throw new ApiError(422, 'O arquivo enviado não confere com o original.', { code: 'envio' });
  }
  await ctx.storage.finish(key, u.storage_id, parts);
  await ctx.db.tx(async (q) => {
    await link(q, ctx.user.id, c.id, u);
    await q.query('delete from uploads where id = $1', [u.id]);
  });
  return json({ done: true });
}

export async function cancelUpload(ctx: Ctx) {
  const u = await upload(ctx);
  await ctx.storage.abort(fileKey(ctx.user.id, u.hash), u.storage_id).catch(() => {});
  await ctx.db.query('delete from uploads where id = $1', [u.id]);
  return ok();
}

/** Envios parados há uma semana liberam o espaço reservado. */
export async function cleanUploads(s: Services) {
  for (const u of await s.db.query('select * from uploads where created_at < $1', [Date.now() - 7 * 864e5])) {
    await s.storage.abort(fileKey(u.user_id, u.hash), u.storage_id).catch(() => {});
    await s.db.query('delete from uploads where id = $1', [u.id]);
  }
}

/* ---------- Leitura: sempre restrita ao dono ---------- */

/** Endereço assinado para baixar direto do armazenamento. Vazio: baixe pelo servidor. */
export async function fileLink(ctx: Ctx) {
  const c = await own(ctx, ctx.params[0]);
  if (!c.file_hash) throw new ApiError(404, 'Este arquivo ainda não foi enviado para a nuvem.');
  return json({ url: ctx.storage.direct ? await ctx.storage.direct.signRead(fileKey(ctx.user.id, c.file_hash)) : null });
}

export async function getFile(ctx: Ctx) {
  const c = await own(ctx, ctx.params[0]);
  if (!c.file_hash) throw new ApiError(404, 'Este arquivo ainda não foi enviado para a nuvem.');
  const n = Number(ctx.url.searchParams.get('parte') ?? 1);
  const start = (n - 1) * PART;
  if (!Number.isInteger(n) || n < 1 || start >= c.file_bytes) throw bad();
  const end = Math.min(Number(c.file_bytes), start + PART) - 1;
  return new Response(await ctx.storage.read(fileKey(ctx.user.id, c.file_hash), start, end), {
    headers: { 'content-type': 'application/octet-stream', 'content-length': String(end - start + 1), 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' },
  });
}

export async function putCover(ctx: Ctx) {
  const c = await own(ctx, ctx.params[0]);
  const data = new Uint8Array(await ctx.req.arrayBuffer());
  const mime = sniffImage(data);
  if (!mime || data.length > 1_500_000) throw new ApiError(400, 'Capa inválida.');
  await ctx.storage.put(coverKey(ctx.user.id, c.id), data, mime);
  await ctx.db.tx(async (q) => q.query('update comics set has_cover = true, rev = $1 where user_id = $2 and id = $3', [await bump(q, ctx.user.id), ctx.user.id, c.id]));
  return ok();
}

export async function getCover(ctx: Ctx) {
  const c = await own(ctx, ctx.params[0]);
  const data = c.has_cover ? await ctx.storage.get(coverKey(ctx.user.id, c.id)) : null;
  if (!data) throw new ApiError(404, 'Sem capa.');
  return new Response(data as BodyInit, { headers: { 'content-type': sniffImage(data) ?? 'application/octet-stream', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } });
}

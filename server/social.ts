/** Amigos, perfis, feed, notificações, conquistas e retrospectivas compartilhadas. */
import { evaluateAchievements } from '../shared/achievements.js';
import {
  PAGE_MARKS,
  REACTIONS,
  RECAP_FIELDS,
  REPORT_REASONS,
  type Activity,
  type FriendsList,
  type Notification,
  type Profile,
  type PublishedRecap,
  type Reaction,
  type RecapField,
  type Relation,
  type UserCard,
} from '../shared/social.js';
import {
  counts,
  formatDuration,
  isWeek,
  lifetime,
  readerTitles,
  safeCalendar,
  summarize,
  summarizeWeek,
  weekDays,
  type StatComic,
  type StatSession,
} from '../shared/stats.js';
import { privacyOf } from './auth.js';
import { ApiError, json, limit, newId, ok, text, type Ctx, type Services, type User } from './http.js';

const card = (u: Pick<User, 'username' | 'display_name' | 'avatar'>): UserCard => ({ username: u.username, displayName: u.display_name, avatar: u.avatar });
const pair = (x: string, y: string) => (x < y ? [x, y] : [y, x]);

/* ---------- Dados de leitura no servidor ---------- */

async function reading(s: Services, userId: string) {
  const sessions = (await s.db.query('select data from reading_sessions where user_id = $1', [userId])).map((r) => r.data as StatSession);
  const comics = (await s.db.query('select data from comics where user_id = $1 and not deleted', [userId])).map((r) => r.data as StatComic);
  return { sessions, comics };
}

/** Depois de cada sincronização: confere conquistas e cria atividades autorizadas. */
export async function afterReading(s: Services, u: User) {
  const { sessions, comics } = await reading(s, u.id);
  const cal = safeCalendar(u.tz);
  const p = privacyOf(u);
  // Progresso antigo (migração, por exemplo) não vira novidade para os amigos.
  const fresh = (t: number) => t > Date.now() - 2 * 864e5 && t < Date.now() + 6e5;

  for (const a of evaluateAchievements(sessions, comics, cal)) {
    if (!a.unlockedAt) continue;
    const [added] = await s.db.query('insert into achievements values ($1,$2,$3) on conflict do nothing returning id', [u.id, a.id, a.unlockedAt]);
    if (added && fresh(a.unlockedAt) && p.milestones && (await publish(s, u, 'conquista', a.id, null, a.unlockedAt))) await tellFriends(s, u, a.id);
  }
  if (p.milestones) {
    let pages = 0;
    for (const x of sessions.filter(counts).sort((a, b) => a.startedAt - b.startedAt)) {
      const before = pages;
      pages += x.pagesRead;
      for (const mark of PAGE_MARKS)
        if (before < mark && pages >= mark && fresh(x.endedAt) && (await publish(s, u, 'marca', String(mark), null, x.endedAt))) await tellFriends(s, u, `paginas:${mark}`);
    }
  }
  if (p.finished)
    for (const c of comics) if (c.finishedAt && fresh(c.finishedAt)) await publish(s, u, 'concluiu', c.id, c.title, c.finishedAt);
}

async function publish(s: Services, u: User, kind: string, ref: string, title: string | null, at: number) {
  const r = await s.db.query('insert into activities values ($1,$2,$3,$4,$5,$6) on conflict do nothing returning id', [newId(), u.id, kind, ref, title, at]);
  return r.length > 0;
}

async function friendIds(s: Services, id: string): Promise<string[]> {
  return (await s.db.query('select case when a = $1 then b else a end as f from friendships where $1 in (a, b) and accepted_at is not null', [id])).map((r) => r.f);
}

const notify = (s: Services, to: string, actor: string, kind: string, ref = '') =>
  s.db.query('insert into notifications (id, user_id, actor_id, kind, ref, at) values ($1,$2,$3,$4,$5,$6)', [newId(), to, actor, kind, ref, Date.now()]);

async function tellFriends(s: Services, u: User, ref: string) {
  for (const f of await friendIds(s, u.id)) await notify(s, f, u.id, 'marco', ref);
}

/* ---------- Encontrar pessoas ---------- */

/** Bloqueio, nos dois sentidos, equivale a não existir. */
async function person(ctx: Ctx, name: string): Promise<User> {
  const [u] = await ctx.db.query<User>(
    `select u.* from users u where u.username = $1
     and not exists (select 1 from blocks where (blocker = u.id and blocked = $2) or (blocker = $2 and blocked = u.id))`,
    [name.toLowerCase().replace(/^@/, ''), ctx.user.id],
  );
  if (!u) throw new ApiError(404, 'Nenhum leitor com esse @username.');
  return u;
}

async function relation(ctx: Ctx, other: string): Promise<Relation> {
  if (other === ctx.user.id) return 'eu';
  const [f] = await ctx.db.query('select requested_by, accepted_at from friendships where a = $1 and b = $2', pair(ctx.user.id, other));
  return !f ? 'nenhuma' : f.accepted_at ? 'amigos' : f.requested_by === ctx.user.id ? 'enviada' : 'recebida';
}

/** Só o @ exato: ninguém consegue listar os usuários. */
export async function find(ctx: Ctx) {
  limit(`find:${ctx.user.id}`, 40, 6e4);
  const u = await person(ctx, String(ctx.url.searchParams.get('u') ?? ''));
  const rel = await relation(ctx, u.id);
  if (!privacyOf(u).searchable && (rel === 'nenhuma' || rel === 'enviada')) throw new ApiError(404, 'Nenhum leitor com esse @username.');
  return json({ user: card(u), relation: rel });
}

export async function profile(ctx: Ctx) {
  const u = await person(ctx, ctx.params[0]);
  const rel = await relation(ctx, u.id);
  const p = privacyOf(u);
  if (!p.searchable && (rel === 'nenhuma' || rel === 'enviada')) throw new ApiError(404, 'Nenhum leitor com esse @username.');
  const mine = rel === 'eu';
  const allowed = mine || (rel === 'amigos' && p.profile === 'amigos');
  const out: Profile = { ...card(u), relation: rel, limited: !allowed };
  if (!allowed) return json({ profile: out });
  out.bio = u.bio;
  out.createdAt = u.created_at;
  const cal = safeCalendar(u.tz);
  if (mine || p.stats || p.achievements) {
    const { sessions, comics } = await reading(ctx, u.id);
    if (mine || p.stats) {
      out.stats = lifetime(sessions, comics, cal, Date.now());
      const all = summarize(sessions, comics, cal, '2000-01-01', cal.day(Date.now()));
      // Os motivos podem citar séries: vão embora se os títulos não são compartilhados.
      out.titles = readerTitles(sessions, comics, cal, all, 2).map((t) => (mine || p.titles || t.id !== 'sagas' ? t : { ...t, reason: '' }));
    }
    if (mine || p.achievements) out.achievements = evaluateAchievements(sessions, comics, cal);
  }
  out.recaps = await Promise.all((await ctx.db.query('select * from recaps where user_id = $1 order by week desc limit 12', [u.id])).map((r) => fillRecap(ctx, u, r)));
  return json({ profile: out });
}

export async function avatar(ctx: Ctx) {
  const u = await person(ctx, ctx.params[0]);
  const [a] = await ctx.db.query('select mime, data from avatars where user_id = $1', [u.id]);
  if (!a) throw new ApiError(404, 'Sem foto.');
  return new Response(new Uint8Array(a.data), { headers: { 'content-type': a.mime, 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' } });
}

/* ---------- Amizades ---------- */

export async function friends(ctx: Ctx) {
  const rows = await ctx.db.query(
    `select u.username, u.display_name, u.avatar, f.* from friendships f join users u on u.id = case when f.a = $1 then f.b else f.a end
     where $1 in (f.a, f.b) order by u.display_name`,
    [ctx.user.id],
  );
  const out: FriendsList = { friends: [], incoming: [], outgoing: [] };
  for (const r of rows)
    if (r.accepted_at) out.friends.push({ ...card(r), since: r.accepted_at });
    else if (r.requested_by === ctx.user.id) out.outgoing.push({ ...card(r), at: r.created_at });
    else out.incoming.push({ ...card(r), at: r.created_at });
  return json(out);
}

export async function befriend(ctx: Ctx) {
  limit(`befriend:${ctx.user.id}`, 40, 864e5);
  const u = await person(ctx, String((await ctx.body()).username ?? ''));
  if (u.id === ctx.user.id) throw new ApiError(400, 'Este é você. Já é um ótimo amigo, mas não conta.');
  const rel = await relation(ctx, u.id);
  if (rel === 'recebida') return acceptFrom(ctx, u);
  if (rel === 'nenhuma') {
    if (!privacyOf(u).searchable) throw new ApiError(404, 'Nenhum leitor com esse @username.');
    const [a, b] = pair(ctx.user.id, u.id);
    const added = await ctx.db.query('insert into friendships (a, b, requested_by, created_at) values ($1,$2,$3,$4) on conflict do nothing returning a', [a, b, ctx.user.id, Date.now()]);
    if (added.length) await notify(ctx, u.id, ctx.user.id, 'pedido');
  }
  return json({ relation: await relation(ctx, u.id) });
}

async function acceptFrom(ctx: Ctx, u: User) {
  const [a, b] = pair(ctx.user.id, u.id);
  const done = await ctx.db.query('update friendships set accepted_at = $1 where a = $2 and b = $3 and accepted_at is null and requested_by = $4 returning a', [Date.now(), a, b, u.id]);
  if (!done.length) throw new ApiError(404, 'Esta solicitação não existe mais.');
  await ctx.db.query(`delete from notifications where user_id = $1 and actor_id = $2 and kind = 'pedido'`, [ctx.user.id, u.id]);
  await notify(ctx, u.id, ctx.user.id, 'aceito');
  await notify(ctx, ctx.user.id, u.id, 'amigo');
  return json({ relation: 'amigos' });
}

export const accept = async (ctx: Ctx) => acceptFrom(ctx, await person(ctx, ctx.params[0]));

/** Recusar, cancelar ou desfazer: o outro lado não é avisado. */
export async function unfriend(ctx: Ctx) {
  const u = await person(ctx, ctx.params[0]);
  await ctx.db.query('delete from friendships where a = $1 and b = $2', pair(ctx.user.id, u.id));
  await ctx.db.query(`delete from notifications where kind = 'pedido' and ((user_id = $1 and actor_id = $2) or (user_id = $2 and actor_id = $1))`, [ctx.user.id, u.id]);
  return json({ relation: 'nenhuma' });
}

export async function blocks(ctx: Ctx) {
  const rows = await ctx.db.query('select u.username, u.display_name, u.avatar from blocks b join users u on u.id = b.blocked where b.blocker = $1 order by b.created_at desc', [ctx.user.id]);
  return json({ blocked: rows.map(card) });
}

export async function block(ctx: Ctx) {
  const u = await person(ctx, ctx.params[0]);
  if (u.id === ctx.user.id) throw new ApiError(400, 'Não dá para bloquear a si mesmo.');
  await ctx.db.tx(async (q) => {
    await q.query('insert into blocks values ($1,$2,$3) on conflict do nothing', [ctx.user.id, u.id, Date.now()]);
    await q.query('delete from friendships where a = $1 and b = $2', pair(ctx.user.id, u.id));
    await q.query('delete from notifications where (user_id = $1 and actor_id = $2) or (user_id = $2 and actor_id = $1)', [ctx.user.id, u.id]);
    await q.query('delete from reactions r using activities a where r.activity_id = a.id and ((a.user_id = $1 and r.user_id = $2) or (a.user_id = $2 and r.user_id = $1))', [ctx.user.id, u.id]);
  });
  return ok();
}

export async function unblock(ctx: Ctx) {
  await ctx.db.query('delete from blocks where blocker = $1 and blocked = (select id from users where username = $2)', [ctx.user.id, ctx.params[0].toLowerCase()]);
  return ok();
}

export async function report(ctx: Ctx) {
  limit(`report:${ctx.user.id}`, 10, 864e5);
  const b = await ctx.body();
  const u = await person(ctx, String(b.username ?? ''));
  if (!REPORT_REASONS.includes(String(b.reason))) throw new ApiError(400, 'Escolha um motivo.');
  await ctx.db.query('insert into reports values ($1,$2,$3,$4,$5,$6)', [newId(), ctx.user.id, u.id, b.reason, text(b.details ?? '', 'Detalhes', 0, 1000), Date.now()]);
  return ok();
}

/* ---------- Retrospectivas compartilhadas ---------- */

async function fillRecap(ctx: Services, u: User, r: { week: string; fields: RecapField['id'][]; published_at: number }): Promise<PublishedRecap> {
  const { sessions, comics } = await reading(ctx, u.id);
  const cal = safeCalendar(u.tz);
  const s = summarizeWeek(sessions, comics, cal, r.week);
  const titles = privacyOf(u).titles;
  const style = readerTitles(sessions, comics, cal, s)[0];
  const value: Record<RecapField['id'], string | undefined> = {
    tempo: formatDuration(s.activeMs),
    paginas: s.pages.toLocaleString('pt-BR'),
    sessoes: String(s.sessions),
    explorados: String(s.explored),
    concluidos: String(s.finished.length),
    titulo: titles ? s.top?.title : undefined,
    dia: s.bestDay && weekDays[(new Date(`${s.bestDay.day}T00:00:00Z`).getUTCDay() + 6) % 7],
    sequencia: `${s.streak} ${s.streak === 1 ? 'dia' : 'dias'}`,
    estilo: style?.name,
  };
  return {
    week: r.week,
    publishedAt: r.published_at,
    values: RECAP_FIELDS.filter((f) => r.fields.includes(f.id) && value[f.id]).map((f) => ({ ...f, value: value[f.id]! })),
  };
}

export async function publishRecap(ctx: Ctx) {
  const week = ctx.params[0];
  const cal = safeCalendar(ctx.user.tz);
  if (!isWeek(week) || week > cal.day(Date.now())) throw new ApiError(400, 'Semana inválida.');
  const wanted = (await ctx.body()).fields;
  const fields = RECAP_FIELDS.map((f) => f.id).filter((f) => Array.isArray(wanted) && wanted.includes(f));
  if (!fields.length) throw new ApiError(400, 'Escolha pelo menos uma estatística.');
  const { sessions, comics } = await reading(ctx, ctx.user.id);
  if (!summarizeWeek(sessions, comics, cal, week).sessions) throw new ApiError(400, 'Não há leitura sincronizada nesta semana.');
  const now = Date.now();
  await ctx.db.query('insert into recaps values ($1,$2,$3,$4) on conflict (user_id, week) do update set fields = $3', [ctx.user.id, week, JSON.stringify(fields), now]);
  await publish(ctx, ctx.user, 'recap', week, null, now);
  return ok();
}

export async function unpublishRecap(ctx: Ctx) {
  await ctx.db.query('delete from recaps where user_id = $1 and week = $2', [ctx.user.id, ctx.params[0]]);
  await ctx.db.query(`delete from activities where user_id = $1 and kind = 'recap' and ref = $2`, [ctx.user.id, ctx.params[0]]);
  return ok();
}

export async function myRecaps(ctx: Ctx) {
  const rows = await ctx.db.query('select week, fields from recaps where user_id = $1 order by week desc', [ctx.user.id]);
  return json({ recaps: rows });
}

/* ---------- Feed ---------- */

/** Atividades visíveis para quem pede: as próprias e as de amigos que ainda as autorizam. */
async function visible(ctx: Ctx, where: string, params: unknown[]) {
  const people = [ctx.user.id, ...(await friendIds(ctx, ctx.user.id))];
  const rows = await ctx.db.query(
    `select a.*, u.username, u.display_name, u.avatar, u.privacy, u.tz from activities a join users u on u.id = a.user_id
     where a.user_id = any($1::text[]) and ${where} order by a.at desc limit 40`,
    [people, ...params],
  );
  return rows.filter((r) => {
    const p = privacyOf(r);
    // Publicar uma retrospectiva já é a autorização dela.
    return r.user_id === ctx.user.id || (r.kind === 'recap' ? true : r.kind === 'concluiu' ? p.finished : p.milestones);
  });
}

export async function feed(ctx: Ctx) {
  const rows = await visible(ctx, 'a.at < $2', [Number(ctx.url.searchParams.get('antes')) || Date.now() + 6e5]);
  const ids = rows.map((r) => r.id);
  const reactions = await ctx.db.query('select activity_id, user_id, kind from reactions where activity_id = any($1::text[])', [ids]);
  const out: Activity[] = [];
  for (const r of rows) {
    const mine = r.user_id === ctx.user.id;
    const list = reactions.filter((x) => x.activity_id === r.id);
    const count: Activity['reactions'] = {};
    for (const x of list) count[x.kind as Reaction] = (count[x.kind as Reaction] ?? 0) + 1;
    const recap = r.kind === 'recap' ? (await ctx.db.query('select * from recaps where user_id = $1 and week = $2', [r.user_id, r.ref]))[0] : undefined;
    out.push({
      id: r.id,
      kind: r.kind,
      at: r.at,
      user: card(r),
      mine,
      title: r.kind === 'concluiu' && (mine || privacyOf(r).titles) ? r.title : undefined,
      achievement: r.kind === 'conquista' ? r.ref : undefined,
      pages: r.kind === 'marca' ? Number(r.ref) : undefined,
      recap: recap && (await fillRecap(ctx, { ...r, id: r.user_id } as User, recap)),
      reactions: count,
      myReaction: list.find((x) => x.user_id === ctx.user.id)?.kind,
    });
  }
  return json({ activities: out });
}

export async function react(ctx: Ctx) {
  limit(`react:${ctx.user.id}`, 60, 6e4);
  const [a] = await visible(ctx, 'a.id = $2', [ctx.params[0]]);
  if (!a) throw new ApiError(404, 'Esta atividade não está mais disponível.');
  const kind = (await ctx.body()).kind;
  if (kind === null) await ctx.db.query('delete from reactions where activity_id = $1 and user_id = $2', [a.id, ctx.user.id]);
  else {
    if (!REACTIONS.includes(kind as Reaction)) throw new ApiError(400, 'Reação inválida.');
    const [had] = await ctx.db.query('select 1 from reactions where activity_id = $1 and user_id = $2', [a.id, ctx.user.id]);
    await ctx.db.query('insert into reactions values ($1,$2,$3) on conflict (activity_id, user_id) do update set kind = $3', [a.id, ctx.user.id, kind]);
    if (!had && a.user_id !== ctx.user.id) await notify(ctx, a.user_id, ctx.user.id, 'reacao', String(kind));
  }
  return ok();
}

export async function removeActivity(ctx: Ctx) {
  const [a] = await ctx.db.query('delete from activities where id = $1 and user_id = $2 returning kind, ref', [ctx.params[0], ctx.user.id]);
  if (a?.kind === 'recap') await ctx.db.query('delete from recaps where user_id = $1 and week = $2', [ctx.user.id, a.ref]);
  return ok();
}

/* ---------- Notificações ---------- */

export async function notifications(ctx: Ctx) {
  const rows = await ctx.db.query(
    'select n.*, u.username, u.display_name, u.avatar from notifications n left join users u on u.id = n.actor_id where n.user_id = $1 order by n.at desc limit 60',
    [ctx.user.id],
  );
  const list: Notification[] = rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    at: r.at,
    read: !!r.read_at,
    actor: r.username ? card(r) : undefined,
    pages: r.kind === 'marco' && r.ref.startsWith('paginas:') ? Number(r.ref.slice(8)) : undefined,
    achievement: r.kind === 'marco' && !r.ref.startsWith('paginas:') ? r.ref : undefined,
  }));
  return json({ notifications: list });
}

export async function readNotifications(ctx: Ctx) {
  await ctx.db.query('update notifications set read_at = $1 where user_id = $2 and read_at is null', [Date.now(), ctx.user.id]);
  await ctx.db.query('delete from notifications where user_id = $1 and at < $2', [ctx.user.id, Date.now() - 90 * 864e5]);
  return ok();
}


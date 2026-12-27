import { useEffect, useState, type ReactNode } from 'react';
import { BookCheck, Check, Flame, Laugh, Search, Sparkles, ThumbsUp, Trash2, Trophy, UserPlus, X, Zap } from 'lucide-react';
import { ACHIEVEMENTS } from '../../shared/achievements.js';
import { REACTIONS, type Activity, type FriendsList, type Notification, type Reaction, type Relation, type UserCard } from '../../shared/social.js';
import { account, api } from '../cloud/account';
import { Button, Empty, IconButton, Sheet } from '../components/ui';
import { formatWhen } from '../lib/library';
import { go } from '../lib/router';
import { createStore } from '../lib/store';
import { toast } from '../lib/ui-store';
import { Avatar, Medal, NeedsAccount } from './bits';
import { RecapCard } from './Profile';

export const social = createStore<{ tab: 'feed' | 'amigos' | 'pedidos' | 'encontrar' | 'bloqueados'; list?: FriendsList; bell: boolean }>({ tab: 'feed', bell: false });
export const loadFriends = async () => {
  const list = await api<FriendsList>('GET', 'amigos');
  social.set({ list });
  return list;
};

const failed = (e: unknown) => toast((e as Error).message, 'erro');

export function FriendButton({ user, relation, onChange }: { user: UserCard; relation: Relation; onChange(): void }) {
  const act = (method: string, path: string, body?: object, done?: string) => () =>
    api(method, path, body).then(() => {
      if (done) toast(done, 'ok');
      void loadFriends().catch(() => {});
      onChange();
    }, failed);
  if (relation === 'nenhuma')
    return (
      <Button variant="primary" onClick={act('POST', 'amigos', { username: user.username }, 'Solicitação enviada.')}>
        <UserPlus size={19} /> Adicionar
      </Button>
    );
  if (relation === 'enviada') return <Button onClick={act('DELETE', `amigos/${user.username}`)}>Cancelar solicitação</Button>;
  if (relation === 'recebida')
    return (
      <>
        <Button variant="primary" onClick={act('POST', `amigos/${user.username}/aceitar`, undefined, `Você e ${user.displayName} agora são amigos.`)}>
          <Check size={19} /> Aceitar
        </Button>
        <Button onClick={act('DELETE', `amigos/${user.username}`)}>Recusar</Button>
      </>
    );
  return null;
}

function Person({ user, note, children }: { user: UserCard; note?: string; children?: ReactNode }) {
  return (
    <li className="flex flex-wrap items-center gap-4 py-3">
      <button type="button" onClick={() => go('leitor', user.username)} className="flex min-w-0 flex-1 basis-56 items-center gap-4 text-left">
        <Avatar user={user} size={54} />
        <span className="min-w-0">
          <span className="block truncate text-lg">{user.displayName}</span>
          <span className="block truncate text-sm text-dim">@{user.username}{note && `, ${note}`}</span>
        </span>
      </button>
      <span className="flex gap-2">{children}</span>
    </li>
  );
}

export function Social() {
  const tab = social.use((s) => s.tab);
  const list = social.use((s) => s.list);
  const me = account.use((a) => a.me?.id);
  useEffect(() => {
    if (me) void loadFriends().catch(() => {});
  }, [me]);
  const tabs = [
    ['feed', 'Feed'],
    ['amigos', `Amigos${list?.friends.length ? ` ${list.friends.length}` : ''}`],
    ['pedidos', `Solicitações${list?.incoming.length ? ` ${list.incoming.length}` : ''}`],
    ['encontrar', 'Encontrar'],
    ['bloqueados', 'Bloqueados'],
  ] as const;
  return (
    <div className="mx-auto max-w-4xl px-5 pt-6 pb-32 md:px-9 md:pb-24">
      <h1 className="text-4xl md:text-5xl">Social</h1>
      <NeedsAccount what="A rede de leitores">
        <div role="tablist" className="no-bar -mx-5 mt-5 flex gap-2 overflow-x-auto px-5 py-1 md:mx-0 md:px-0">
          {tabs.map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => social.set({ tab: id })} className={`min-h-12 shrink-0 rounded-lg px-4 ${tab === id ? 'bg-blue font-semibold text-bg shadow-[0_0_18px_var(--glow)]' : 'bg-panel text-dim ring-1 ring-line'}`}>
              {label}
            </button>
          ))}
        </div>
        <div className="mt-6">
          {tab === 'feed' && <Feed />}
          {tab === 'encontrar' && <Find />}
          {tab === 'bloqueados' && <Blocked />}
          {tab === 'amigos' && list && (list.friends.length ? <ul className="divide-y divide-line">{list.friends.map((f) => <Person key={f.username} user={f} note={`amigos desde ${new Date(f.since).toLocaleDateString('pt-BR')}`} />)}</ul> : <Empty title="Sua equipe está vazia" action={<Button variant="primary" onClick={() => social.set({ tab: 'encontrar' })}>Encontrar amigos</Button>}>Procure alguém pelo @username e envie uma solicitação.</Empty>)}
          {tab === 'pedidos' && list && (
            <>
              <h2 className="text-2xl">Recebidas</h2>
              {list.incoming.length ? <ul className="divide-y divide-line">{list.incoming.map((f) => <Person key={f.username} user={f} note={formatWhen(f.at)}><FriendButton user={f} relation="recebida" onChange={() => {}} /></Person>)}</ul> : <p className="mt-2 text-dim">Nenhuma solicitação esperando você.</p>}
              <h2 className="mt-8 text-2xl">Enviadas</h2>
              {list.outgoing.length ? <ul className="divide-y divide-line">{list.outgoing.map((f) => <Person key={f.username} user={f} note={formatWhen(f.at)}><FriendButton user={f} relation="enviada" onChange={() => {}} /></Person>)}</ul> : <p className="mt-2 text-dim">Nenhuma solicitação em aberto.</p>}
            </>
          )}
        </div>
      </NeedsAccount>
    </div>
  );
}

function Find() {
  const [q, setQ] = useState('');
  const [hit, setHit] = useState<{ user: UserCard; relation: Relation } | null>(null);
  const [msg, setMsg] = useState('');
  const search = async () => {
    const u = q.trim().replace(/^@/, '').toLowerCase();
    if (!u) return;
    setMsg('');
    try {
      setHit(await api('GET', `leitores?u=${encodeURIComponent(u)}`));
    } catch (e) {
      setHit(null);
      setMsg((e as Error).message);
    }
  };
  return (
    <>
      <form onSubmit={(e) => (e.preventDefault(), void search())} className="flex gap-3">
        <label className="relative flex-1">
          <Search size={20} className="absolute top-1/2 left-4 -translate-y-1/2 text-dim" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="@username exato" aria-label="Nome de usuário" autoCapitalize="none" spellCheck={false} className="h-13 w-full rounded-lg bg-panel pl-12 ring-1 ring-line outline-none placeholder:text-dim focus:ring-2 focus:ring-blue" />
        </label>
        <Button type="submit" variant="primary">Procurar</Button>
      </form>
      <p className="mt-2 text-sm text-dim">Por privacidade, a busca só encontra o @ completo.</p>
      {msg && <p role="status" className="mt-6">{msg}</p>}
      {hit && (
        <ul className="mt-4 rounded-xl bg-panel px-5 ring-1 ring-line">
          <Person user={hit.user} note={hit.relation === 'eu' ? 'é você' : hit.relation === 'amigos' ? 'já são amigos' : undefined}>
            {hit.relation !== 'eu' && <FriendButton user={hit.user} relation={hit.relation} onChange={() => void search()} />}
          </Person>
        </ul>
      )}
    </>
  );
}

function Blocked() {
  const [list, setList] = useState<UserCard[] | null>(null);
  const load = () => api<{ blocked: UserCard[] }>('GET', 'bloqueios').then((r) => setList(r.blocked), failed);
  useEffect(() => void load(), []);
  if (!list) return null;
  if (!list.length) return <p className="text-dim">Você não bloqueou ninguém.</p>;
  return (
    <ul className="divide-y divide-line">
      {list.map((u) => (
        <li key={u.username} className="flex items-center gap-4 py-3">
          <Avatar user={u} />
          <span className="flex-1">{u.displayName} <span className="text-dim">@{u.username}</span></span>
          <Button onClick={() => api('DELETE', `bloqueios/${u.username}`).then(load, failed)}>Desbloquear</Button>
        </li>
      ))}
    </ul>
  );
}

/* ---------- Feed ---------- */

const REACT: Record<Reaction, { Icon: typeof Zap; label: string }> = {
  curtir: { Icon: ThumbsUp, label: 'Curtir' },
  uau: { Icon: Zap, label: 'Uau' },
  fogo: { Icon: Flame, label: 'Fogo' },
  rir: { Icon: Laugh, label: 'Rir' },
};

function describe(a: Activity): ReactNode {
  switch (a.kind) {
    case 'concluiu':
      return a.title ? <>concluiu <strong>{a.title}</strong></> : 'concluiu uma HQ';
    case 'conquista':
      return <>desbloqueou <strong>{ACHIEVEMENTS.find((x) => x.id === a.achievement)?.name}</strong></>;
    case 'marca':
      return <>chegou a <strong>{a.pages?.toLocaleString('pt-BR')} páginas</strong> lidas</>;
    case 'recap':
      return 'compartilhou a retrospectiva da semana';
  }
}

function Feed() {
  const [list, setList] = useState<Activity[] | null>(null);
  const [end, setEnd] = useState(false);
  const [error, setError] = useState('');
  const load = async (before?: number) => {
    try {
      const { activities } = await api<{ activities: Activity[] }>('GET', `feed${before ? `?antes=${before}` : ''}`);
      setList((l) => (before ? [...(l ?? []), ...activities] : activities));
      setEnd(!activities.length || activities.length < 20);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  useEffect(() => void load(), []);
  const react = async (a: Activity, kind: Reaction) => {
    const next = a.myReaction === kind ? null : kind;
    setList((l) => l!.map((x) => {
      if (x.id !== a.id) return x;
      const r = { ...x.reactions };
      if (x.myReaction) r[x.myReaction] = r[x.myReaction]! - 1;
      if (next) r[next] = (r[next] ?? 0) + 1;
      return { ...x, reactions: r, myReaction: next ?? undefined };
    }));
    await api('PUT', `feed/${a.id}/reacao`, { kind: next }).catch((e) => (failed(e), void load()));
  };
  if (error && !list) return <Empty title="Feed indisponível" action={<Button onClick={() => (setError(''), void load())}>Tentar de novo</Button>}>{error}</Empty>;
  if (!list) return null;
  if (!list.length)
    return (
      <Empty title="Nada por aqui ainda" action={<Button onClick={() => go('ajustes')}>Escolher o que compartilho</Button>}>
        O feed mostra o que você e seus amigos autorizam: HQs concluídas, conquistas, marcos e retrospectivas.
      </Empty>
    );
  return (
    <>
      <ol className="space-y-4">
        {list.map((a) => (
          <li key={a.id} className="rounded-xl bg-panel p-5 ring-1 ring-line">
            <div className="flex items-center gap-4">
              <button type="button" onClick={() => (a.mine ? go('perfil') : go('leitor', a.user.username))} aria-label={`Perfil de ${a.user.displayName}`}><Avatar user={a.user} size={52} /></button>
              <p className="min-w-0 flex-1 text-[17px]">
                <strong>{a.mine ? 'Você' : a.user.displayName}</strong> {describe(a)}
                <span className="block text-sm text-dim">{formatWhen(a.at)}</span>
              </p>
              {a.kind === 'conquista' && a.achievement ? <Medal id={a.achievement} on size={58} /> : a.kind === 'concluiu' ? <BookCheck size={34} className="text-gold" /> : a.kind === 'marca' ? <Trophy size={34} className="text-gold" /> : null}
              {a.mine && (
                <IconButton label="Remover do feed" onClick={() => api('DELETE', `feed/${a.id}`).then(() => setList((l) => l!.filter((x) => x.id !== a.id)), failed)}>
                  <Trash2 size={19} />
                </IconButton>
              )}
            </div>
            {a.recap && <div className="mt-4"><RecapCard week={a.recap.week} values={a.recap.values} /></div>}
            <div className="mt-4 flex flex-wrap gap-2">
              {REACTIONS.map((k) => {
                const { Icon, label } = REACT[k];
                const n = a.reactions[k] ?? 0;
                return (
                  <button key={k} type="button" aria-label={`${label}${n ? `, ${n}` : ''}`} aria-pressed={a.myReaction === k} onClick={() => react(a, k)} className={`flex min-h-11 items-center gap-2 rounded-lg px-3.5 transition-transform active:scale-90 ${a.myReaction === k ? 'bg-blue/20 text-blue ring-1 ring-blue' : 'bg-raised text-dim'}`}>
                    <Icon size={18} /> {n > 0 && <span className="tabular-nums">{n}</span>}
                  </button>
                );
              })}
            </div>
          </li>
        ))}
      </ol>
      {!end && <Button className="mx-auto mt-6 flex" onClick={() => void load(list.at(-1)!.at)}>Mostrar mais</Button>}
    </>
  );
}

/* ---------- Notificações ---------- */

export function NotificationSheet() {
  const open = social.use((s) => s.bell);
  const [list, setList] = useState<Notification[] | null>(null);
  useEffect(() => {
    if (!open) return;
    void api<{ notifications: Notification[] }>('GET', 'notificacoes').then(async (r) => {
      setList(r.notifications);
      await api('POST', 'notificacoes/lidas');
      account.set((a) => ({ me: a.me && { ...a.me, unread: 0 } }));
    }, failed);
  }, [open]);
  const close = () => social.set({ bell: false });
  const text = (n: Notification) => {
    const who = <strong>{n.actor?.displayName ?? 'Alguém'}</strong>;
    switch (n.kind) {
      case 'pedido': return <>{who} quer ser seu amigo</>;
      case 'aceito': return <>{who} aceitou sua solicitação</>;
      case 'amigo': return <>Você e {who} agora são amigos</>;
      case 'reacao': return <>{who} reagiu à sua atividade</>;
      case 'marco': return n.pages ? <>{who} chegou a {n.pages.toLocaleString('pt-BR')} páginas lidas</> : <>{who} desbloqueou {ACHIEVEMENTS.find((a) => a.id === n.achievement)?.name}</>;
    }
  };
  const icon = { pedido: UserPlus, aceito: Check, amigo: Sparkles, reacao: Zap, marco: Trophy };
  return (
    <Sheet open={open} onClose={close} title="Notificações" side>
      {list && !list.length && <p className="text-dim">Nada novo por aqui.</p>}
      <ul className="divide-y divide-line">
        {list?.map((n) => {
          const Icon = icon[n.kind];
          return (
            <li key={n.id}>
              <button
                type="button"
                onClick={() => {
                  close();
                  if (n.kind === 'pedido') { social.set({ tab: 'pedidos' }); go('social'); }
                  else if (n.kind === 'reacao') { social.set({ tab: 'feed' }); go('social'); }
                  else if (n.actor) go('leitor', n.actor.username);
                }}
                className="flex w-full items-center gap-4 py-3.5 text-left"
              >
                {n.actor ? <Avatar user={n.actor} size={46} /> : <X />}
                <span className="min-w-0 flex-1">{text(n)}<span className="block text-sm text-dim">{formatWhen(n.at)}</span></span>
                <Icon size={20} className={n.read ? 'text-dim' : 'text-blue'} />
              </button>
            </li>
          );
        })}
      </ul>
    </Sheet>
  );
}


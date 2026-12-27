import { useEffect, useRef, useState } from 'react';
import { Camera, Flag, Lock, Pencil, ShieldBan, UserMinus } from 'lucide-react';
import { AVATARS, AchievementGrid, Avatar, NeedsAccount } from './bits';
import { Field, useForm } from './Auth';
import { FriendButton } from './Friends';
import { ReportSheet } from './Report';
import { REPORT_REASONS, type Me, type Privacy, type Profile as P, type UserCard } from '../../shared/social.js';
import { formatDuration, formatWeek, type Lifetime, type ReaderTitle } from '../../shared/stats.js';
import type { AchievementState } from '../../shared/achievements.js';
import { account, api, setMe } from '../cloud/account';
import { Button, Empty, Sheet, Toggle } from '../components/ui';
import { shrink } from '../lib/images';
import { useReading } from '../lib/reading-stats';
import { back, go } from '../lib/router';
import { settings } from '../lib/settings';
import { confirmAction, toast } from '../lib/ui-store';

export function Stat({ value, label, tone = '' }: { value: string; label: string; tone?: string }) {
  return (
    <div className={`flex flex-col justify-end py-5 pr-3 pl-6 ${tone}`}>
      <p className="font-sfx text-4xl leading-none tabular-nums md:text-5xl">{value}</p>
      <p className="mt-2 leading-tight font-semibold">{label}</p>
    </div>
  );
}

export function LifetimePanel({ s }: { s: Lifetime }) {
  const n = (x: number) => x.toLocaleString('pt-BR');
  const h = s.activeMs / 3_600_000;
  return (
    <div className="strip grid grid-cols-2 gap-2.5 md:grid-cols-[1.4fr_1.4fr_1fr_1fr_1fr]">
      <Stat value={n(s.pages)} label="páginas lidas" tone="bg-blue text-[#03131c]" />
      <Stat value={h >= 1 ? `${h.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} h` : formatDuration(s.activeMs)} label="de leitura ativa" tone="bg-red text-white" />
      <Stat value={n(s.finished)} label={s.finished === 1 ? 'HQ concluída' : 'HQs concluídas'} tone="bg-gold text-[#10131a]" />
      <Stat value={n(s.sessions)} label={s.sessions === 1 ? 'sessão' : 'sessões'} tone="bg-raised" />
      <Stat value={n(s.streak)} label={`${s.streak === 1 ? 'dia seguido' : 'dias seguidos'} (recorde: ${s.bestStreak})`} tone="bg-raised max-md:col-span-2" />
    </div>
  );
}

function Head({ user, bio, since, titles, action }: { user: UserCard | null; bio?: string; since?: number; titles?: ReaderTitle[]; action?: React.ReactNode }) {
  return (
    <header className="relative overflow-hidden border-b border-line bg-panel">
      <div className="halftone absolute inset-0 opacity-50 [mask-image:linear-gradient(100deg,transparent_30%,black)]" aria-hidden="true" />
      <div className="absolute -top-24 right-10 size-80 rounded-full bg-blue/25 blur-3xl" aria-hidden="true" />
      <div className="relative mx-auto flex max-w-6xl flex-wrap items-center gap-7 px-5 py-9 md:px-9">
        {user && <Avatar user={user} size={132} className="shadow-[0_0_34px_var(--glow)] ring-3 ring-blue" />}
        <div className="min-w-0 flex-1 basis-72">
          <h1 className="text-5xl break-words md:text-6xl">{user?.displayName ?? (settings.get().userName || 'Seu perfil')}</h1>
          {user && <p className="mt-1 text-lg text-blue">@{user.username}</p>}
          {bio && <p className="mt-3 max-w-prose whitespace-pre-wrap">{bio}</p>}
          {since && <p className="mt-2 text-sm text-dim">No STARK COMICS desde {new Date(since).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })}</p>}
          {!!titles?.length && <p className="caption mt-4 text-lg">{titles[0].name}</p>}
        </div>
        {action && <div className="flex flex-wrap gap-3">{action}</div>}
      </div>
    </header>
  );
}

function Identity({ titles }: { titles: ReaderTitle[] }) {
  return (
    <section>
      <h2 className="mb-4 text-3xl">Identidade do leitor</h2>
      {titles.length ? (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {titles.map((t, i) => (
            <li key={t.id} className={`p-5 ${i === 0 ? 'bg-gold text-[#10131a]' : 'bg-raised'}`}>
              <h3 className="text-2xl">{t.name}</h3>
              {t.reason && <p className={i === 0 ? '' : 'text-dim'}>{t.reason}</p>}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-dim">Os títulos aparecem conforme você lê. Cada um mostra o número que o justifica.</p>
      )}
    </section>
  );
}

export function MyProfile() {
  const me = account.use((a) => a.me);
  const r = useReading();
  const [edit, setEdit] = useState(false);
  const unlocked = r.achievements.filter((a) => a.unlockedAt).length;
  return (
    <div className="pb-32 md:pb-24">
      <Head
        user={me ?? null}
        bio={me?.bio}
        since={me?.createdAt}
        titles={r.titles}
        action={
          me ? (
            <Button onClick={() => setEdit(true)}>
              <Pencil size={18} /> Editar perfil
            </Button>
          ) : (
            account.get().config && (
              <Button variant="primary" onClick={() => go('entrar')}>
                Criar conta
              </Button>
            )
          )
        }
      />
      <div className="mx-auto max-w-6xl space-y-12 px-5 pt-9 md:px-9">
        <LifetimePanel s={r.total} />
        <Identity titles={r.titles} />
        <section>
          <h2 className="mb-1 text-3xl">Conquistas</h2>
          <p className="mb-4 text-dim">{unlocked} de {r.achievements.length} desbloqueadas</p>
          <AchievementGrid list={r.achievements} />
        </section>
        <section className="flex flex-wrap items-center gap-5 bg-raised p-6">
          <div className="min-w-0 flex-1 basis-64">
            <h2 className="text-3xl">Stark Recap</h2>
            <p className="text-dim">{r.weeks.length === 1 ? '1 semana com retrospectiva' : `${r.weeks.length} semanas com retrospectiva`}</p>
          </div>
          <Button variant="primary" onClick={() => go('recap')}>
            Ver retrospectivas
          </Button>
        </section>
      </div>
      {me && <EditProfile open={edit} onClose={() => setEdit(false)} me={me} />}
    </div>
  );
}

function EditProfile({ open, onClose, me }: { open: boolean; onClose(): void; me: Me }) {
  const [v, setV] = useState({ displayName: '', username: '', bio: '' });
  const file = useRef<HTMLInputElement>(null);
  const f = useForm();
  useEffect(() => {
    if (open) setV({ displayName: me.displayName, username: me.username, bio: me.bio });
  }, [open]);
  const save = (body: object) => f.run(async () => setMe((await api<{ me: Me }>('PATCH', 'eu', body)).me));
  const photo = (blob: Blob) =>
    f.run(async () => {
      const bmp = await createImageBitmap(blob);
      const side = Math.min(bmp.width, bmp.height);
      const c = new OffscreenCanvas(256, 256);
      c.getContext('2d')!.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, 256, 256);
      // Redesenhar também descarta os metadados da foto, como a localização.
      const small = await shrink(await c.convertToBlob(), { width: 256, type: 'image/webp', quality: 0.86 });
      setMe((await api<{ me: Me }>('PUT', 'eu/avatar', undefined, { raw: small })).me);
    });
  return (
    <Sheet open={open} onClose={onClose} title="Editar perfil">
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          await f.run(async () => {
            setMe((await api<{ me: Me }>('PATCH', 'eu', v)).me);
            toast('Perfil salvo.', 'ok');
            onClose();
          });
        }}
      >
        <div>
          <p className="mb-2">Avatar</p>
          <div className="flex flex-wrap gap-2.5">
            <button type="button" onClick={() => file.current?.click()} className="grid size-14 place-items-center rounded-2xl bg-raised ring-1 ring-line" aria-label="Usar uma foto">
              <Camera />
            </button>
            {AVATARS.map((a, i) => (
              <button key={a} type="button" aria-label={`Avatar ${i + 1}`} aria-pressed={me.avatar === a} onClick={() => void save({ avatar: a })} className={`rounded-2xl ${me.avatar === a ? 'ring-3 ring-white' : ''}`}>
                <Avatar user={{ ...me, avatar: a }} size={56} />
              </button>
            ))}
          </div>
          <input ref={file} type="file" accept="image/*" hidden onChange={(e) => { const x = e.target.files?.[0]; e.target.value = ''; if (x) void photo(x); }} />
        </div>
        <Field label="Nome" maxLength={40} required value={v.displayName} error={f.of('Nome')} onChange={(e) => setV({ ...v, displayName: e.target.value })} />
        <Field label="Nome de usuário" maxLength={20} required autoCapitalize="none" value={v.username} error={f.of('username')} onChange={(e) => setV({ ...v, username: e.target.value })} />
        <label className="block">
          Biografia
          <textarea maxLength={240} rows={3} value={v.bio} onChange={(e) => setV({ ...v, bio: e.target.value })} className="mt-1.5 w-full rounded-lg bg-bg p-4 ring-1 ring-line outline-none focus:ring-2 focus:ring-blue" />
        </label>
        {f.general && <p role="alert" className="text-red-ink">{f.general}</p>}
        <Button type="submit" variant="primary" disabled={f.busy} className="ml-1">
          Salvar perfil
        </Button>
      </form>
    </Sheet>
  );
}

/* ---------- Privacidade ---------- */

export function PrivacyControls({ me }: { me: Me }) {
  const p = me.privacy;
  const set = async (patch: Partial<Privacy>) => {
    setMe({ ...me, privacy: { ...p, ...patch } });
    try {
      setMe((await api<{ me: Me }>('PATCH', 'eu', { privacy: patch })).me);
    } catch (e) {
      setMe(me);
      toast((e as Error).message, 'erro');
    }
  };
  const open = p.profile === 'amigos';
  return (
    <div>
      <Toggle label="Amigos podem abrir meu perfil" hint="Desligado, todos veem só seu nome, @ e avatar." value={open} onChange={(x) => set({ profile: x ? 'amigos' : 'ninguem' })} />
      <Toggle label="Mostrar minhas estatísticas no perfil" value={p.stats} onChange={(stats) => set({ stats })} />
      <Toggle label="Mostrar minhas conquistas no perfil" value={p.achievements} onChange={(achievements) => set({ achievements })} />
      <Toggle label="Avisar no feed quando eu concluir uma HQ" value={p.finished} onChange={(finished) => set({ finished })} />
      <Toggle label="Avisar no feed marcos e conquistas" hint="Seus amigos também recebem uma notificação." value={p.milestones} onChange={(milestones) => set({ milestones })} />
      <Toggle label="Mostrar o nome das HQs" hint="Sem isto, amigos veem “concluiu uma HQ”, sem título." value={p.titles} onChange={(titles) => set({ titles })} />
      <Toggle label="Permitir que me encontrem pelo @" hint="Só quem digita o @ exato encontra você." value={p.searchable} onChange={(searchable) => set({ searchable })} />
    </div>
  );
}

/* ---------- Perfil de outra pessoa ---------- */

export function ReaderProfile({ username }: { username: string }) {
  return (
    <NeedsAccount what="Ver perfis">
      <Other key={username} username={username} />
    </NeedsAccount>
  );
}

function Other({ username }: { username: string }) {
  const [p, setP] = useState<P | null>(null);
  const [error, setError] = useState('');
  const [report, setReport] = useState(false);
  const load = () =>
    api<{ profile: P }>('GET', `leitores/${username}`).then((r) => setP(r.profile), (e) => setError(e.message));
  useEffect(() => void load(), []);
  if (error) return <Empty title="Perfil indisponível" action={<Button onClick={back}>Voltar</Button>}>{error}</Empty>;
  if (!p) return null;
  const block = async () => {
    if (!(await confirmAction({ title: `Bloquear @${p.username}?`, body: 'Vocês deixam de ser amigos e nenhum dos dois encontra o outro. A pessoa não é avisada.', confirm: 'Bloquear', danger: true }))) return;
    await api('PUT', `bloqueios/${p.username}`);
    toast('Pessoa bloqueada.', 'ok');
    back();
  };
  return (
    <div className="pb-32 md:pb-24">
      <Head user={p} bio={p.bio} since={p.createdAt} titles={p.titles} action={p.relation !== 'eu' && <FriendButton user={p} relation={p.relation} onChange={load} />} />
      <div className="mx-auto max-w-6xl space-y-12 px-5 pt-9 md:px-9">
        {p.limited && (
          <p className="flex items-center gap-4 rounded-xl bg-panel p-6 text-dim ring-1 ring-line">
            <Lock className="shrink-0" />
            {p.relation === 'amigos' ? 'Este leitor prefere manter o perfil privado.' : 'Este perfil é privado. Só amigos podem ver mais, se o leitor permitir.'}
          </p>
        )}
        {p.stats && <LifetimePanel s={p.stats} />}
        {!!p.titles?.length && <Identity titles={p.titles} />}
        {p.achievements && <Unlocked list={p.achievements} />}
        {!!p.recaps?.length && (
          <section>
            <h2 className="mb-4 text-3xl">Retrospectivas</h2>
            <ul className="grid gap-3 md:grid-cols-2">
              {p.recaps.map((r) => (
                <li key={r.week}><RecapCard week={r.week} values={r.values} /></li>
              ))}
            </ul>
          </section>
        )}
        {p.relation !== 'eu' && (
          <div className="flex flex-wrap gap-3 border-t border-line pt-6">
            {p.relation === 'amigos' && (
              <Button
                onClick={async () => {
                  if (!(await confirmAction({ title: `Remover ${p.displayName} dos amigos?`, body: 'A pessoa não é avisada.', confirm: 'Remover' }))) return;
                  await api('DELETE', `amigos/${p.username}`);
                  void load();
                }}
              >
                <UserMinus size={18} /> Remover amigo
              </Button>
            )}
            <Button onClick={block}><ShieldBan size={18} /> Bloquear</Button>
            <Button onClick={() => setReport(true)}><Flag size={18} /> Denunciar</Button>
          </div>
        )}
      </div>
      <ReportSheet open={report} onClose={() => setReport(false)} username={p.username} reasons={REPORT_REASONS} />
    </div>
  );
}

function Unlocked({ list }: { list: AchievementState[] }) {
  const on = list.filter((a) => a.unlockedAt);
  return (
    <section>
      <h2 className="mb-4 text-3xl">Conquistas</h2>
      {on.length ? <AchievementGrid list={on} /> : <p className="text-dim">Nenhuma conquista ainda.</p>}
    </section>
  );
}

export function RecapCard({ week, values }: { week: string; values: { id: string; label: string; value: string }[] }) {
  return (
    <div className="relative overflow-hidden bg-[linear-gradient(120deg,#4a00c8,#b4007a_60%,#f0142f)] p-5 text-white">
      <div className="halftone absolute inset-0 opacity-25 [--dot:#fff] [mask-image:linear-gradient(120deg,transparent_40%,black)]" aria-hidden="true" />
      <p className="relative font-semibold">Stark Recap, {formatWeek(week)}</p>
      <dl className="relative mt-3 grid grid-cols-2 gap-x-5 gap-y-3">
        {values.map((v) => (
          <div key={v.id} className={v.id === 'titulo' || v.id === 'estilo' ? 'col-span-2' : ''}>
            <dd className="font-sfx text-3xl leading-tight">{v.value}</dd>
            <dt className="text-sm">{v.label}</dt>
          </div>
        ))}
      </dl>
    </div>
  );
}

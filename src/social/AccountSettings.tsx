import { useEffect, useState } from 'react';
import { CloudUpload, Download, LogOut, RefreshCw, Trash2 } from 'lucide-react';
import type { Me } from '../../shared/social.js';
import { account, api, setAutoUpload, setMe } from '../cloud/account';
import { sync, syncNow, unclaimed } from '../cloud/sync';
import { Button, ProgressBar, Sheet, Toggle } from '../components/ui';
import { formatBytes, formatWhen, library, plural, releaseAccount, removeFromDevice } from '../lib/library';
import { platform } from '../lib/platform';
import { go } from '../lib/router';
import { choose, toast } from '../lib/ui-store';
import { Field, useForm } from './Auth';
import { Avatar } from './bits';
import { openMigration } from './Migration';
import { PrivacyControls } from './Profile';

type Device = { id: string; device: string; seenAt: number; current: boolean };

export async function signOut() {
  const me = account.get().me;
  if (!me) return;
  const here = library.get().comics.filter((c) => c.owner === me.id && c.local !== false);
  const pending = here.filter((c) => c.dirty || !c.cloudFile);
  const a = await choose({
    title: 'Sair da conta?',
    body: `${here.length ? 'As HQs da conta ficam guardadas neste aparelho, mas só aparecem quando você entrar de novo.' : 'Você pode voltar quando quiser.'}${pending.length ? ` ${plural(pending.length, 'HQ ainda não terminou', 'HQs ainda não terminaram')} de sincronizar.` : ''}`,
    confirm: 'Sair',
    // Só oferece apagar daqui o que já está garantido na nuvem.
    alternative: here.length && !pending.length ? 'Sair e liberar espaço' : undefined,
  });
  if (!a) return;
  if (a === 'alternativa') for (const c of here) await removeFromDevice(c.id);
  await api('POST', 'auth/sair').catch(() => {});
  setMe(undefined);
  toast('Você saiu da conta.', 'ok');
  go('inicio');
}

export function AccountSettings() {
  const { me, config, autoUpload } = account.use((a) => a);
  const s = sync.use((x) => x);
  const comics = library.use((l) => l.comics);
  const [sheet, setSheet] = useState<'senha' | 'email' | 'excluir' | 'aparelhos' | null>(null);
  if (platform.artifact || config === null) return <p className="text-dim">Contas, nuvem e amigos precisam do servidor do STARK COMICS, que este endereço não tem.</p>;
  if (!me)
    return (
      <>
        <p>Com uma conta, sua biblioteca aparece em todos os aparelhos e você encontra amigos. Sem ela, tudo continua funcionando só aqui.</p>
        <Button variant="primary" className="ml-1" onClick={() => go('entrar')}>Entrar ou criar conta</Button>
      </>
    );
  const mine = comics.filter((c) => c.owner);
  const waiting = unclaimed().comics.length;
  const { used, quota, maxFile } = me.usage;
  return (
    <>
      <div className="flex flex-wrap items-center gap-4 rounded-xl bg-panel p-4 ring-1 ring-line">
        <Avatar user={me} size={58} />
        <div className="min-w-0 flex-1 basis-48">
          <p className="truncate text-lg">{me.displayName} <span className="text-blue">@{me.username}</span></p>
          <p className="truncate text-sm text-dim">{me.email}</p>
        </div>
        <Button onClick={signOut}><LogOut size={18} /> Sair</Button>
      </div>

      <div className="rounded-xl bg-panel p-4 ring-1 ring-line">
        <div className="flex flex-wrap items-center gap-4">
          <div className="min-w-0 flex-1">
            <p>{{ parado: 'Tudo em dia', sincronizando: 'Sincronizando', erro: 'Erro de sincronização', offline: 'Sem conexão com o servidor' }[s.state]}</p>
            <p className="text-sm text-dim">{s.message ?? (s.at ? `Última vez: ${formatWhen(s.at)}` : 'Ainda não sincronizou nesta sessão')}</p>
          </div>
          <Button onClick={() => void syncNow()} disabled={s.state === 'sincronizando'}><RefreshCw size={18} /> Sincronizar</Button>
        </div>
        <p className="mt-4 mb-2 text-sm">{formatBytes(used)} de {formatBytes(quota)} na nuvem, {plural(mine.filter((c) => c.cloudFile).length, 'arquivo', 'arquivos')}. Limite de {formatBytes(maxFile)} por HQ.</p>
        <ProgressBar value={Math.min(1, used / quota)} tone={used / quota > 0.9 ? 'gold' : 'blue'} />
      </div>
      {waiting > 0 && <Button onClick={openMigration}><CloudUpload size={19} /> Levar {plural(waiting, 'HQ', 'HQs')} para a conta</Button>}
      <Toggle label="Guardar na conta o que eu importar" hint="Aparece nos seus outros aparelhos. Desligado, HQs novas ficam só neste." value={autoUpload} onChange={setAutoUpload} />

      <div className="pt-2">
        <h3 className="mb-1 text-xl">Quem vê o quê</h3>
        <PrivacyControls me={me} />
      </div>

      <div className="flex flex-wrap gap-3 pt-2">
        <Button onClick={() => setSheet('aparelhos')}>Aparelhos conectados</Button>
        <Button onClick={() => setSheet('senha')}>Mudar senha</Button>
        <Button onClick={() => setSheet('email')}>Mudar e-mail</Button>
        <Button
          onClick={async () => {
            try {
              const data = await api<object>('GET', 'eu/dados');
              if ((await platform.saveFile('meus-dados-stark-comics.json', new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }))) === 'salvo') toast('Seus dados foram exportados.', 'ok');
            } catch (e) {
              toast((e as Error).message, 'erro');
            }
          }}
        >
          <Download size={18} /> Exportar meus dados
        </Button>
        <Button variant="danger" onClick={() => setSheet('excluir')}><Trash2 size={18} /> Excluir conta</Button>
      </div>
      <details className="rounded-xl bg-panel p-4 ring-1 ring-line">
        <summary className="min-h-8 cursor-pointer">O que fica guardado na nuvem</summary>
        <ul className="mt-3 list-disc space-y-1.5 pl-5 text-dim">
          <li>Seus arquivos e capas, em um espaço que só a sua conta abre. O app não tem compartilhamento de HQs.</li>
          <li>Títulos, progresso, favoritos, histórico e ajustes, para aparecerem nos seus aparelhos.</li>
          <li>Sua senha é guardada só como um código que não pode ser revertido.</li>
          <li>Conversas com o J.A.R.V.I.S., anotações de páginas e curiosidades ficam só neste aparelho.</li>
          <li>Ao excluir uma HQ ou a conta, os arquivos são apagados do armazenamento na hora. Cópias de segurança do servidor seguem o prazo de quem o administra.</li>
        </ul>
      </details>

      <Sheet open={sheet === 'aparelhos'} onClose={() => setSheet(null)} title="Aparelhos conectados"><Devices /></Sheet>
      <Sheet open={sheet === 'senha'} onClose={() => setSheet(null)} title="Mudar senha"><PasswordForm done={() => setSheet(null)} /></Sheet>
      <Sheet open={sheet === 'email'} onClose={() => setSheet(null)} title="Mudar e-mail"><EmailForm done={() => setSheet(null)} /></Sheet>
      <Sheet open={sheet === 'excluir'} onClose={() => setSheet(null)} title="Excluir conta"><DeleteForm done={() => setSheet(null)} /></Sheet>
    </>
  );
}

function Devices() {
  const [list, setList] = useState<Device[]>([]);
  const load = () => api<{ devices: Device[] }>('GET', 'eu/aparelhos').then((r) => setList(r.devices), (e) => toast(e.message, 'erro'));
  useEffect(() => void load(), []);
  return (
    <ul className="divide-y divide-line">
      {list.map((d) => (
        <li key={d.id} className="flex items-center gap-4 py-3">
          <span className="flex-1">{d.device}<span className="block text-sm text-dim">{d.current ? 'Este aparelho' : `Usado ${formatWhen(d.seenAt)}`}</span></span>
          {!d.current && <Button onClick={() => api('DELETE', `eu/aparelhos/${d.id}`).then(load, (e) => toast(e.message, 'erro'))}>Desconectar</Button>}
        </li>
      ))}
    </ul>
  );
}

function PasswordForm({ done }: { done(): void }) {
  const [v, setV] = useState({ current: '', password: '' });
  const f = useForm();
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void f.run(async () => { await api('POST', 'eu/senha', v); toast('Senha alterada. Os outros aparelhos precisam entrar de novo.', 'ok'); done(); }); }}>
      <Field label="Senha atual" type="password" autoComplete="current-password" required value={v.current} error={f.of('current')} onChange={(e) => setV({ ...v, current: e.target.value })} />
      <Field label="Nova senha" type="password" autoComplete="new-password" minLength={8} required value={v.password} error={f.of('password')} onChange={(e) => setV({ ...v, password: e.target.value })} />
      {f.general && <p role="alert" className="text-red-ink">{f.general}</p>}
      <Button type="submit" variant="primary" className="ml-1" disabled={f.busy}>Salvar senha</Button>
    </form>
  );
}

function EmailForm({ done }: { done(): void }) {
  const [v, setV] = useState({ current: '', email: '' });
  const f = useForm();
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void f.run(async () => { setMe((await api<{ me: Me }>('PATCH', 'eu', v)).me); toast('E-mail alterado.', 'ok'); done(); }); }}>
      <Field label="Novo e-mail" type="email" required value={v.email} error={f.of('email')} onChange={(e) => setV({ ...v, email: e.target.value })} />
      <Field label="Senha atual" type="password" autoComplete="current-password" required value={v.current} error={f.of('current')} onChange={(e) => setV({ ...v, current: e.target.value })} />
      {f.general && <p role="alert" className="text-red-ink">{f.general}</p>}
      <Button type="submit" variant="primary" className="ml-1" disabled={f.busy}>Salvar e-mail</Button>
    </form>
  );
}

function DeleteForm({ done }: { done(): void }) {
  const [current, setCurrent] = useState('');
  const f = useForm();
  const onlyCloud = library.get().comics.filter((c) => c.local === false).length;
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        void f.run(async () => {
          const id = account.get().me!.id;
          await api('DELETE', 'eu', { current });
          await releaseAccount(id);
          setMe(undefined);
          done();
          toast('Conta excluída.', 'ok');
          go('inicio');
        });
      }}
    >
      <p>Seu perfil, amigos, arquivos na nuvem e histórico da conta são apagados agora e não voltam.</p>
      <p>As HQs que estão neste aparelho continuam aqui.{onlyCloud > 0 && <strong> {plural(onlyCloud, 'HQ que está só na nuvem será perdida', 'HQs que estão só na nuvem serão perdidas')}: baixe antes, se quiser guardar.</strong>}</p>
      <Field label="Digite sua senha para confirmar" type="password" autoComplete="current-password" required value={current} error={f.of('current')} onChange={(e) => setCurrent(e.target.value)} />
      {f.general && <p role="alert" className="text-red-ink">{f.general}</p>}
      <Button type="submit" variant="danger" disabled={f.busy}>Excluir minha conta</Button>
    </form>
  );
}

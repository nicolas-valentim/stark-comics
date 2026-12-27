import { useEffect, useState, type FormEvent } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { usernameHint, type Me } from '../../shared/social.js';
import { account, api, ApiFailure, setMe } from '../cloud/account';
import { unclaimed } from '../cloud/sync';
import { Button, Logo } from '../components/ui';
import { back, go, router } from '../lib/router';
import { toast } from '../lib/ui-store';
import { NeedsAccount } from './bits';
import { openMigration } from './Migration';

type Mode = 'entrar' | 'criar' | 'esqueci' | 'nova';

export function Field({
  label, error, hint, type = 'text', ...p
}: { label: string; error?: string; hint?: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  const [show, setShow] = useState(false);
  const secret = type === 'password';
  return (
    <label className="block">
      <span className="mb-1.5 block">{label}</span>
      <span className="relative block">
        <input
          {...p}
          type={secret && show ? 'text' : type}
          aria-invalid={!!error}
          className={`h-13 w-full rounded-lg bg-bg px-4 text-[17px] ring-1 outline-none placeholder:text-dim focus:ring-2 focus:ring-blue ${secret ? 'pr-14' : ''} ${error ? 'ring-red-ink' : 'ring-line'}`}
        />
        {secret && (
          <button type="button" onClick={() => setShow(!show)} aria-label={show ? 'Esconder senha' : 'Mostrar senha'} className="absolute top-0 right-0 grid size-13 place-items-center text-dim">
            {show ? <EyeOff size={20} /> : <Eye size={20} />}
          </button>
        )}
      </span>
      {(error || hint) && <span className={`mt-1 block text-sm ${error ? 'text-red-ink' : 'text-dim'}`}>{error ?? hint}</span>}
    </label>
  );
}

export function useForm() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);
  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await f();
    } catch (e) {
      setError({ message: (e as Error).message, field: e instanceof ApiFailure ? e.field : undefined });
    }
    setBusy(false);
  };
  const of = (field: string) => (error?.field === field ? error.message : undefined);
  return { busy, run, of, general: error && !error.field ? error.message : undefined };
}

export function Auth() {
  const token = router.use((r) => r.resetToken);
  const config = account.use((a) => a.config);
  const me = account.use((a) => a.me);
  const [mode, setMode] = useState<Mode>(token ? 'nova' : 'criar');
  const [v, setV] = useState({ login: '', email: '', username: '', displayName: '', password: '', code: '' });
  const [sent, setSent] = useState(false);
  const f = useForm();
  const [entered] = useState(!!me);
  useEffect(() => {
    // Quem já está na conta e abre este endereço vai para o perfil.
    if (entered && !token) go('perfil');
  }, []);
  const bind = (k: keyof typeof v) => ({ value: v[k], onChange: (e: React.ChangeEvent<HTMLInputElement>) => setV({ ...v, [k]: e.target.value }), error: f.of(k) });

  const enter = async (path: string, body: object) => {
    const { me } = await api<{ me: Me }>('POST', path, body);
    const waiting = unclaimed().comics.length;
    setMe(me);
    toast(`Bem-vindo, ${me.displayName}.`, 'ok');
    if (token) location.replace('#inicio');
    else back();
    if (waiting) setTimeout(openMigration, 500);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void f.run(async () => {
      if (mode === 'entrar') await enter('auth/entrar', { login: v.login, password: v.password });
      if (mode === 'criar') await enter('auth/cadastro', { ...v, tz: Intl.DateTimeFormat().resolvedOptions().timeZone });
      if (mode === 'nova') await enter('auth/nova-senha', { token, password: v.password });
      if (mode === 'esqueci') {
        await api('POST', 'auth/esqueci', { email: v.email });
        setSent(true);
      }
    });
  };
  const title = { entrar: 'Entre na sua conta', criar: 'Crie sua conta', esqueci: 'Recupere sua senha', nova: 'Escolha uma nova senha' }[mode];

  if (me && !token) return null;
  if (config === null) return <NeedsAccount what="Criar uma conta">{null}</NeedsAccount>;
  return (
    <section className="relative overflow-hidden px-5 py-10 md:px-9 md:py-14">
      <div className="halftone absolute inset-0 opacity-40 [mask-image:linear-gradient(65deg,black,transparent_55%)]" aria-hidden="true" />
      <div className="relative mx-auto grid max-w-5xl gap-10 md:grid-cols-[1fr_26rem] md:items-center">
        <div className="max-md:hidden">
          <p className="caption text-lg">Todo herói precisa de uma identidade...</p>
          <Logo className="mt-8 w-full max-w-md" />
          <ul className="mt-9 space-y-3 text-lg">
            <li>Sua biblioteca em todos os aparelhos.</li>
            <li>Amigos, conquistas e retrospectivas toda semana.</li>
            <li className="text-dim">Tudo começa privado. Você escolhe o que mostrar.</li>
          </ul>
        </div>
        <form onSubmit={submit} className="rounded-2xl bg-panel p-6 shadow-[0_0_50px_rgb(0_200_255/0.12)] ring-1 ring-line md:p-8">
          <h1 className="text-4xl">{title}</h1>
          {sent ? (
            <p className="mt-5">Se existe uma conta com este e-mail, o link chega em instantes e vale por 1 hora. Confira também a caixa de spam.</p>
          ) : (
            <div className="mt-6 space-y-4">
              {mode === 'criar' && (
                <>
                  <Field label="Nome" autoComplete="name" required maxLength={40} {...bind('displayName')} />
                  <Field label="Nome de usuário" autoComplete="username" autoCapitalize="none" spellCheck={false} required maxLength={21} placeholder="@seu.nome" hint={usernameHint} {...bind('username')} />
                </>
              )}
              {mode === 'entrar' && <Field label="E-mail ou @usuário" autoComplete="username" autoCapitalize="none" spellCheck={false} required {...bind('login')} />}
              {(mode === 'criar' || mode === 'esqueci') && <Field label="E-mail" type="email" autoComplete="email" required {...bind('email')} />}
              {mode !== 'esqueci' && (
                <Field label="Senha" type="password" autoComplete={mode === 'entrar' ? 'current-password' : 'new-password'} required minLength={mode === 'entrar' ? 1 : 8} hint={mode === 'entrar' ? undefined : 'Pelo menos 8 caracteres.'} {...bind('password')} />
              )}
              {mode === 'criar' && config?.signupCode && <Field label="Código de convite" required {...bind('code')} />}
              {mode === 'esqueci' && config && !config.email && (
                <p className="text-gold">Este servidor ainda não envia e-mails. O administrador pode gerar um link de nova senha para você.</p>
              )}
              {mode === 'criar' && <p className="text-sm text-dim">Os quadrinhos que você importar com a conta aberta ficam guardados nela, só para você, e aparecem nos seus outros aparelhos. Dá para desligar.</p>}
              {f.general && (
                <p role="alert" className="text-red-ink">
                  {f.general}
                </p>
              )}
              <Button type="submit" variant="primary" disabled={f.busy} className="mt-2 ml-1 min-h-14 w-[calc(100%-0.5rem)] text-xl">
                {{ entrar: 'Entrar', criar: 'Criar conta', esqueci: 'Enviar link', nova: 'Salvar e entrar' }[mode]}
              </Button>
            </div>
          )}
          <div className="mt-5 flex flex-wrap justify-between gap-x-4 text-[15px]">
            {mode !== 'entrar' && (
              <button type="button" onClick={() => (setMode('entrar'), setSent(false))} className="min-h-12 text-blue">
                {mode === 'criar' ? 'Já tenho conta' : 'Voltar para entrar'}
              </button>
            )}
            {mode === 'entrar' && (
              <>
                <button type="button" onClick={() => setMode('criar')} className="min-h-12 text-blue">
                  Criar conta
                </button>
                <button type="button" onClick={() => setMode('esqueci')} className="min-h-12 text-dim">
                  Esqueci a senha
                </button>
              </>
            )}
          </div>
        </form>
      </div>
    </section>
  );
}

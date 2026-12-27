import { MotionConfig } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { Bell, House, LibraryBig, Plus, Search, Settings as Gear, Sparkles, UserRound, Users } from 'lucide-react';
import { account } from './cloud/account';
import { ComicMenu } from './components/ComicCard';
import { ImportSheet } from './components/ImportSheet';
import { AskDialog, Button, Empty, IconButton, Logo, Toasts } from './components/ui';
import { chat } from './jarvis/chat';
import { JarvisButton, JarvisPanel, Pulse } from './jarvis/Panel';
import { collectShared, importFiles } from './lib/importer';
import { lastRead, library } from './lib/library';
import { pwa } from './lib/pwa';
import { go, router, type View } from './lib/router';
import { settings } from './lib/settings';
import { ui } from './lib/ui-store';
import { RecapHub } from './recap/Hub';
import { RecapPlayer } from './recap/Player';
import { ShareSheet } from './recap/Share';
import { Auth } from './social/Auth';
import { Avatar } from './social/bits';
import { NotificationSheet, social, Social } from './social/Friends';
import { MigrationSheet } from './social/Migration';
import { MyProfile, ReaderProfile } from './social/Profile';
import { UnlockPop } from './social/Unlock';
import { ReaderRoute } from './reader/Reader';
import { History } from './views/History';
import { Home } from './views/Home';
import { Library } from './views/Library';
import { Settings } from './views/Settings';

const NAV: { view: View; label: string; Icon: typeof House }[] = [
  { view: 'inicio', label: 'Início', Icon: House },
  { view: 'biblioteca', label: 'Biblioteca', Icon: LibraryBig },
  { view: 'recap', label: 'Recap', Icon: Sparkles },
  { view: 'social', label: 'Social', Icon: Users },
  { view: 'ajustes', label: 'Ajustes', Icon: Gear },
];

export function App() {
  const { view, comicId, username } = router.use((r) => r);
  const { ready, error } = library.use((s) => s);
  const animations = settings.use((s) => s.animations);
  const update = pwa.use((s) => s.update);
  const main = useRef<HTMLElement>(null);

  useEffect(() => {
    main.current?.scrollTo(0, 0);
  }, [view]);

  // Atalho "Continuar lendo" da tela inicial e arquivos vindos do menu Compartilhar.
  const booted = useRef(false);
  useEffect(() => {
    if (!ready || booted.current) return;
    booted.current = true;
    const hash = location.hash.slice(1);
    if (hash === 'recebidos') location.replace('#inicio');
    if (hash === 'continuar') {
      const c = lastRead();
      location.replace('#inicio');
      if (c) setTimeout(() => go('ler', c.id));
    }
    void collectShared();
  }, [ready]);

  return (
    <MotionConfig reducedMotion={animations ? 'user' : 'always'}>
      {view === 'ler' && ready ? (
        <ReaderRoute id={comicId} />
      ) : (
        <div className="flex h-full flex-col">
          <main ref={main} className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain">
            <TopBar />
            <TopNav view={view} />
            <div key={view} className="view-in">
            {!ready ? null : error ? (
              <Empty title="Não consegui abrir o armazenamento" action={<Button onClick={() => location.reload()}>Tentar de novo</Button>}>
                O navegador bloqueou o banco de dados local. Se estiver em aba anônima, abra em uma aba comum.
              </Empty>
            ) : view === 'biblioteca' ? (
              <Library />
            ) : view === 'historico' ? (
              <History />
            ) : view === 'recap' ? (
              <RecapHub />
            ) : view === 'social' ? (
              <Social />
            ) : view === 'perfil' ? (
              <MyProfile />
            ) : view === 'leitor' ? (
              <ReaderProfile username={username!} />
            ) : view === 'entrar' ? (
              <Auth />
            ) : view === 'ajustes' ? (
              <Settings />
            ) : (
              <Home />
            )}
            </div>
          </main>
          <nav aria-label="Principal" className="glass z-20 flex shrink-0 justify-around border-t border-line pb-[env(safe-area-inset-bottom)] md:hidden">
            {NAV.map(({ view: v, label, Icon }) => (
              <button
                key={v}
                type="button"
                aria-current={view === v ? 'page' : undefined}
                onClick={() => go(v)}
                className={`relative flex min-h-16 flex-1 flex-col items-center justify-center gap-1 text-[13px] ${view === v ? 'text-blue' : 'text-dim'}`}
              >
                <Icon size={24} />
                {label}
                {view === v && <span className="tube absolute top-0 h-[3px] w-10" />}
              </button>
            ))}
          </nav>
          {/* No início em telas largas, o menu fixo e o balão já dão acesso ao assistente. */}
          <div className={view === 'inicio' ? 'md:hidden' : ''}>
            <JarvisButton />
          </div>
        </div>
      )}
      <RecapPlayer />
      <ShareSheet />
      <MigrationSheet />
      <NotificationSheet />
      <UnlockPop />
      <JarvisPanel />
      <ComicMenu />
      <ImportSheet />
      <AskDialog />
      <Toasts />
      <DropZone />
      {update && view !== 'ler' && (
        <div className="fixed inset-x-4 top-4 z-[70] mx-auto flex max-w-md items-center gap-4 rounded-xl bg-raised p-3 pl-5 shadow-2xl ring-1 ring-line">
          <span className="flex-1">Nova versão disponível</span>
          <Button onClick={update}>Atualizar</Button>
        </div>
      )}
    </MotionConfig>
  );
}

function TopBar() {
  const me = account.use((a) => a.me);
  return (
    <header className="relative overflow-hidden pt-[env(safe-area-inset-top)]">
      <div className="halftone absolute inset-0 opacity-25 [mask-image:radial-gradient(ellipse_at_center,transparent_25%,black_100%)]" aria-hidden="true" />
      <div className="relative grid grid-cols-[1fr_auto_1fr] items-center gap-3 px-4 py-3 md:px-9">
        <div className="flex">
          <IconButton
            label="Buscar na biblioteca"
            onClick={() => {
              go('biblioteca');
              setTimeout(() => document.querySelector<HTMLInputElement>('input[type=search]')?.focus(), 120);
            }}
          >
            <Search size={26} />
          </IconButton>
          {me && (
            <IconButton label={me.unread ? `Notificações, ${me.unread} novas` : 'Notificações'} className="relative" onClick={() => social.set({ bell: true })}>
              <Bell size={25} />
              {me.unread > 0 && <span className="absolute top-1.5 right-1.5 grid h-5 min-w-5 place-items-center rounded-md bg-red px-1 text-xs font-semibold text-white">{me.unread > 9 ? '9+' : me.unread}</span>}
            </IconButton>
          )}
        </div>
        <button type="button" aria-label="STARK COMICS, início" onClick={() => go('inicio')}>
          <Logo className="h-12 sm:h-16 md:h-24" />
        </button>
        <div className="flex items-center justify-end gap-4">
          <Button variant="primary" aria-label="Importar" className="max-lg:!px-4" onClick={() => ui.set({ importOpen: true })}>
            <Plus size={21} /> <span className="max-lg:hidden">Importar</span>
          </Button>
          <button type="button" aria-label={me ? `Perfil de ${me.displayName}` : 'Perfil'} onClick={() => go('perfil')} className="grid size-12 shrink-0 place-items-center">
            {me ? <Avatar user={me} size={44} /> : <span className="grid size-11 place-items-center rounded-xl bg-raised ring-1 ring-line"><UserRound size={23} /></span>}
          </button>
        </div>
      </div>
    </header>
  );
}

function TopNav({ view }: { view: View }) {
  const jarvis = settings.use((s) => s.jarvisEnabled);
  const link = 'relative min-h-13 px-4 lg:px-6 font-display text-lg font-bold uppercase [font-stretch:80%] hover:text-blue';
  return (
    <nav aria-label="Principal" className="glass sticky top-0 z-20 hidden justify-center border-y border-line md:flex">
      {NAV.map(({ view: v, label }) => (
        <button
          key={v}
          type="button"
          aria-current={view === v ? 'page' : undefined}
          onClick={() => go(v)}
          className={`${link} ${view === v ? 'text-blue [text-shadow:0_0_16px_var(--glow)]' : ''}`}
        >
          {label}
          {view === v && <span className="tube absolute inset-x-3 lg:inset-x-5 -bottom-[2px] h-[3px] -skew-x-[30deg]" />}
        </button>
      ))}
      {jarvis && (
        <button type="button" onClick={() => chat.set({ open: true })} className={`${link} flex items-center gap-3`}>
          <span className="text-blue">
            <Pulse className="h-4" />
          </span>
          J.A.R.V.I.S.
        </button>
      )}
    </nav>
  );
}

function DropZone() {
  const [over, setOver] = useState(false);
  useEffect(() => {
    let depth = 0;
    const files = (e: DragEvent) => e.dataTransfer?.types.includes('Files');
    const enter = (e: DragEvent) => files(e) && (depth++, setOver(true));
    const leave = (e: DragEvent) => files(e) && --depth <= 0 && ((depth = 0), setOver(false));
    const stay = (e: DragEvent) => files(e) && e.preventDefault();
    const drop = (e: DragEvent) => {
      if (!files(e)) return;
      e.preventDefault();
      depth = 0;
      setOver(false);
      importFiles(e.dataTransfer!.files);
    };
    addEventListener('dragenter', enter);
    addEventListener('dragleave', leave);
    addEventListener('dragover', stay);
    addEventListener('drop', drop);
    return () => {
      removeEventListener('dragenter', enter);
      removeEventListener('dragleave', leave);
      removeEventListener('dragover', stay);
      removeEventListener('drop', drop);
    };
  }, []);
  if (!over) return null;
  return (
    <div className="pointer-events-none fixed inset-0 z-[95] grid place-items-center bg-bg/85">
      <div className="halftone absolute inset-0 opacity-40" />
      <p className="burst relative grid h-80 w-[34rem] max-w-full -rotate-3 place-items-center bg-gold text-6xl text-[#10131a]">Solte aqui!</p>
    </div>
  );
}

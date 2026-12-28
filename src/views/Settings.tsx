import { useRef, useState, type ReactNode } from 'react';
import { Download, FolderInput, HardDrive, LoaderCircle, RefreshCw, Smartphone, Upload } from 'lucide-react';
import { Button, ProgressBar, Range, Segmented, Toggle } from '../components/ui';
import { clearConversations } from '../jarvis/chat';
import { ai, checkAI } from '../jarvis/remote';
import { exportBackup, restoreBackup } from '../lib/backup';
import { clearNotes, clearThumbs, formatBytes, library, plural } from '../lib/library';
import { platform } from '../lib/platform';
import { install, pwa } from '../lib/pwa';
import { go } from '../lib/router';
import { defaults, settings, type Settings as S } from '../lib/settings';
import { isLow, requestPersistence, useStorageInfo } from '../lib/storage';
import { confirmAction, toast } from '../lib/ui-store';
import { AccountSettings } from '../social/AccountSettings';
import { libraryView } from './library-view';

const THEMES: { id: S['theme']; name: string; colors: [string, string, string] }[] = [
  { id: 'grafite', name: 'Neon', colors: ['#05070d', '#142033', '#00c8ff'] },
  { id: 'oled', name: 'Preto OLED', colors: ['#000000', '#14181f', '#00c8ff'] },
  { id: 'blindagem', name: 'Blindagem', colors: ['#120809', '#45262a', '#e3202e'] },
];

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid gap-x-10 gap-y-3 border-t border-line py-7 md:grid-cols-[11rem_1fr]">
      <h2 className="text-2xl">{title}</h2>
      <div className="min-w-0 space-y-4">{children}</div>
    </section>
  );
}

function Choice({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <p className="mb-2">{label}</p>
      {children}
    </div>
  );
}

export function Settings() {
  const s = settings.use((x) => x);
  const set = settings.set;
  return (
    <div className="mx-auto max-w-4xl px-5 pt-6 pb-32 md:px-9 md:pb-20">
      <h1 className="mb-6 text-4xl md:text-5xl">Ajustes</h1>

      <Section title="Conta e nuvem">
        <AccountSettings />
      </Section>

      <Section title="Aparência">
        <label className="block">
          Como devo chamar você
          <input
            value={s.userName}
            maxLength={40}
            placeholder="Seu nome"
            onChange={(e) => set({ userName: e.target.value })}
            className="mt-2 h-12 w-full rounded-lg bg-panel px-4 ring-1 ring-line outline-none placeholder:text-dim focus:ring-2 focus:ring-blue"
          />
        </label>
        <Choice label="Tema">
          <div role="radiogroup" aria-label="Tema" className="grid grid-cols-3 gap-3">
            {THEMES.map((t) => (
              <button
                key={t.id}
                type="button"
                role="radio"
                aria-checked={s.theme === t.id}
                onClick={() => set({ theme: t.id })}
                className={`rounded-xl p-3 text-left ring-1 ${s.theme === t.id ? 'ring-2 ring-blue shadow-[0_0_18px_var(--glow)]' : 'ring-line'}`}
              >
                <span className="flex h-14 overflow-hidden rounded-md ring-1 ring-white/10">
                  <span className="flex-[4]" style={{ background: t.colors[0] }} />
                  <span className="flex-[2]" style={{ background: t.colors[1] }} />
                  <span className="flex-1" style={{ background: t.colors[2] }} />
                </span>
                <span className="mt-2 block text-[15px]">{t.name}</span>
              </button>
            ))}
          </div>
        </Choice>
        <Toggle
          label="Animações"
          hint="Desligar também troca o Page Flip pela mudança instantânea."
          value={s.animations}
          onChange={(animations) => set({ animations })}
        />
      </Section>

      <Section title="Leitura">
        <Choice label="Modo de leitura padrão">
          <Segmented
            label="Modo de leitura padrão"
            value={s.reading}
            onChange={(reading) => set({ reading })}
            options={[
              { value: 'auto', label: 'Automático' },
              { value: 'single', label: 'Uma página' },
              { value: 'double', label: 'Duas páginas' },
              { value: 'scroll', label: 'Rolagem' },
            ]}
          />
          {s.reading === 'auto' && <p className="mt-2 text-sm text-dim">Uma página com o tablet em pé, duas com ele deitado.</p>}
        </Choice>
        <Choice label="Virada de página">
          <Segmented
            label="Virada de página"
            value={s.transition}
            onChange={(transition) => set({ transition })}
            options={[
              { value: 'flip', label: 'Page Flip 3D' },
              { value: 'slide', label: 'Slide' },
              { value: 'instant', label: 'Instantâneo' },
            ]}
          />
        </Choice>
        <Range
          label="Velocidade da virada"
          min={0.5}
          max={2}
          step={0.25}
          value={s.flipSpeed}
          format={(v) => `${v.toLocaleString('pt-BR')}x`}
          onChange={(flipSpeed) => set({ flipSpeed })}
        />
        <Toggle label="Capa sozinha" hint="Em duas páginas, a capa abre antes do primeiro par, como na revista." value={s.coverAlone} onChange={(coverAlone) => set({ coverAlone })} />
        <Toggle label="Leitura sem distrações" hint="Esconde o número da página e o fio de progresso." value={s.focusMode} onChange={(focusMode) => set({ focusMode })} />
        <Range
          label="Esconder controles após"
          min={0}
          max={10}
          value={s.hideAfter}
          format={(v) => (v ? `${v} s` : 'Só com toque')}
          onChange={(hideAfter) => set({ hideAfter })}
        />
      </Section>

      <Section title="Zoom">
        <Choice label="Enquadramento padrão">
          <Segmented
            label="Enquadramento padrão"
            value={s.fit}
            onChange={(fit) => set({ fit })}
            options={[
              { value: 'screen', label: 'À tela' },
              { value: 'width', label: 'À largura' },
              { value: 'height', label: 'À altura' },
            ]}
          />
        </Choice>
        <Range label="Zoom do toque duplo" min={1.5} max={4} step={0.1} value={s.doubleTapZoom} format={(v) => `${Math.round(v * 100)}%`} onChange={(doubleTapZoom) => set({ doubleTapZoom, maxZoom: Math.max(s.maxZoom, doubleTapZoom) })} />
        <Range label="Zoom máximo" min={2} max={8} step={0.5} value={s.maxZoom} format={(v) => `${Math.round(v * 100)}%`} onChange={(maxZoom) => set({ maxZoom, doubleTapZoom: Math.min(s.doubleTapZoom, maxZoom) })} />
        <Toggle label="Manter zoom ao mudar de página" hint="Vale para o botão, o teclado e a troca instantânea." value={s.keepZoom} onChange={(keepZoom) => set({ keepZoom })} />
      </Section>

      <Section title="Gestos e tela">
        <Choice label="Navegação">
          <Segmented
            label="Navegação"
            value={s.navigation}
            onChange={(navigation) => set({ navigation })}
            options={[
              { value: 'both', label: 'Toque e deslize' },
              { value: 'tap', label: 'Só toque' },
              { value: 'swipe', label: 'Só deslize' },
            ]}
          />
        </Choice>
        <Toggle label="Pinça para zoom" value={s.pinch} onChange={(pinch) => set({ pinch })} />
        <Toggle label="Toque duplo para zoom" hint="Sem ele, o toque central responde na hora." value={s.doubleTap} onChange={(doubleTap) => set({ doubleTap })} />
        <Toggle label="Abrir em tela cheia" value={s.autoFullscreen} onChange={(autoFullscreen) => set({ autoFullscreen })} />
        <Toggle label="Manter a tela acesa durante a leitura" value={s.keepAwake} onChange={(keepAwake) => set({ keepAwake })} />
      </Section>

      <JarvisSettings s={s} />
      <Privacy s={s} />
      <Storage />
      <Backup />
      <AppSection />
    </div>
  );
}

function JarvisSettings({ s }: { s: S }) {
  const state = ai.use((x) => x);
  const [code, setCode] = useState(s.accessCode);
  return (
    <Section title="J.A.R.V.I.S.">
      <div className="flex flex-wrap items-center gap-4 rounded-xl bg-panel p-4 ring-1 ring-line">
        <span className={`size-3 rounded-[3px] ${state.state === 'pronta' ? 'bg-blue' : 'bg-line'}`} />
        <div className="min-w-0 flex-1">
          <p>{state.state === 'pronta' ? 'IA conectada' : state.state === 'verificando' ? 'Verificando' : 'Modo limitado'}</p>
          <p className="text-sm text-dim">
            {state.state === 'pronta' ? [state.provider, state.model].filter(Boolean).join(', ') : (state.reason ?? 'Aguarde')}
          </p>
          {state.state === 'pronta' && state.note && <p className="mt-1 text-sm text-dim">{state.note}</p>}
        </div>
        <Button onClick={() => void checkAI()}>
          <RefreshCw size={18} /> Testar
        </Button>
      </div>
      {!platform.artifact && (state.needsCode && (state.state !== 'pronta' || !!s.accessCode)) && (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            settings.set({ accessCode: code.trim() });
            void checkAI().then(() => {
              const now = ai.get();
              toast(now.needsCode && now.state !== 'pronta' ? 'Código incorreto.' : 'Código salvo neste aparelho.', now.needsCode && now.state !== 'pronta' ? 'erro' : 'ok');
            });
          }}
        >
          <label className="min-w-52 flex-1">
            Código de acesso (só para quem não tem conta)
            <input
              type="password"
              autoComplete="off"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="O mesmo de JARVIS_ACCESS_CODE no servidor"
              className="mt-2 h-12 w-full rounded-lg bg-panel px-4 ring-1 ring-line outline-none placeholder:text-dim focus:ring-2 focus:ring-blue"
            />
          </label>
          <Button type="submit">Salvar código</Button>
        </form>
      )}
      {(state.needsConsent || s.aiConsent) && (
        <Toggle
          label="Usar a IA"
          hint={`Só para maiores de 18 anos. Suas mensagens e a lista da sua biblioteca vão para ${state.provider ?? 'o provedor de IA'}.`}
          value={s.aiConsent}
          onChange={(aiConsent) => {
            settings.set({ aiConsent });
            void checkAI();
          }}
        />
      )}
      <Toggle label="Assistente ativado" value={s.jarvisEnabled} onChange={(jarvisEnabled) => settings.set({ jarvisEnabled })} />
      <Choice label="Como ele chama você">
        <Segmented
          label="Como ele chama você"
          value={s.jarvisAddress}
          onChange={(jarvisAddress) => settings.set({ jarvisAddress })}
          options={[
            { value: 'senhor', label: 'Senhor' },
            { value: 'senhora', label: 'Senhora' },
            { value: 'nome', label: 'Pelo nome' },
          ]}
        />
      </Choice>
      <Toggle label="Falar as respostas" hint="Usa a voz do próprio aparelho." value={s.jarvisVoice} onChange={(jarvisVoice) => settings.set({ jarvisVoice })} />
      <Toggle
        label="Pesquisar na Wikipédia"
        hint="Para explicar personagens, equipes e autores. Só o termo pesquisado sai do aparelho."
        value={s.webKnowledge}
        onChange={(webKnowledge) => settings.set({ webKnowledge })}
      />
      <div>
        <p>O que ele lembra de você</p>
        {s.jarvisMemory.length ? (
          <ul className="mt-2">
            {s.jarvisMemory.map((x) => (
              <li key={x} className="flex items-center gap-3 border-b border-line py-1">
                <span className="min-w-0 flex-1 break-words">{x}</span>
                <Button onClick={() => settings.set({ jarvisMemory: s.jarvisMemory.filter((y) => y !== x) })}>Esquecer</Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-sm text-dim">Nada ainda. Diga a ele, por exemplo: "lembre que eu gosto do Thor".</p>
        )}
      </div>
      <Toggle label="Botão flutuante" value={s.jarvisButton} onChange={(jarvisButton) => settings.set({ jarvisButton })} />
      <Toggle label="Animação de inicialização" value={s.jarvisIntro} onChange={(jarvisIntro) => settings.set({ jarvisIntro })} />
    </Section>
  );
}

function Privacy({ s }: { s: S }) {
  return (
    <Section title="Privacidade">
      <p className="text-dim">Sem conta, quadrinhos e progresso ficam só neste aparelho. O J.A.R.V.I.S. e o Stark Insights usam a internet quando você pede algo que exige IA ou pesquisa.</p>
      <Choice label="Enviar páginas para a IA">
        <Segmented
          label="Enviar páginas para a IA"
          value={s.imageConsent}
          onChange={(imageConsent) => settings.set({ imageConsent })}
          options={[
            { value: 'never', label: 'Nunca' },
            { value: 'ask', label: 'Perguntar sempre' },
            { value: 'always', label: 'Autorizado' },
          ]}
        />
        <p className="mt-2 text-sm text-dim">Vale para resumos e para perguntas sobre a cena. Páginas além da atual nunca são enviadas.</p>
      </Choice>
      <Toggle
        label="Informar biblioteca e estatísticas à IA"
        hint="Permite recomendações e respostas sobre sua leitura. Envia nomes, progresso, favoritos e totais."
        value={s.shareLibrary}
        onChange={(shareLibrary) => settings.set({ shareLibrary })}
      />
      <div className="flex flex-wrap gap-3">
        <Button
          onClick={async () => {
            if (await confirmAction({ title: 'Apagar conversas?', body: 'Todo o histórico com o J.A.R.V.I.S. é removido deste aparelho.', confirm: 'Apagar conversas', danger: true })) {
              await clearConversations();
              toast('Conversas apagadas.', 'ok');
            }
          }}
        >
          Apagar conversas
        </Button>
        <Button
          onClick={async () => {
            if (await confirmAction({ title: 'Apagar anotações das páginas?', body: 'São as descrições que a IA fez das páginas já lidas. Para um novo resumo, as páginas precisarão ser enviadas de novo.', confirm: 'Apagar anotações', danger: true })) {
              await clearNotes();
              toast('Anotações apagadas.', 'ok');
            }
          }}
        >
          Apagar anotações das páginas
        </Button>
      </div>
    </Section>
  );
}

function Storage() {
  const comics = library.use((x) => x.comics);
  const [info, refresh] = useStorageInfo();
  const mine = comics.reduce((n, c) => n + c.sizeBytes, 0);
  return (
    <Section title="Armazenamento">
      {info && info.quota > 0 ? (
        <div>
          <p className="mb-3">
            <span className="font-display text-2xl font-semibold">{formatBytes(info.usage)}</span>
            <span className="text-dim"> usados de {formatBytes(info.quota)} disponíveis para o app</span>
          </p>
          <ProgressBar value={Math.min(1, Math.max(0.004, info.usage / info.quota))} tone={isLow(info) ? 'gold' : 'blue'} />
          {isLow(info) && <p className="mt-3 text-gold">O espaço está acabando. Exclua o que você já leu ou faça um backup completo antes.</p>}
          <p className="mt-3 text-sm text-dim">
            {plural(comics.length, 'quadrinho ocupa', 'quadrinhos ocupam')} {formatBytes(mine)}.{' '}
            {info.persisted
              ? 'O navegador garantiu que não vai apagar estes dados sozinho.'
              : 'O navegador pode apagar estes dados se o aparelho ficar sem espaço.'}
          </p>
        </div>
      ) : (
        <p className="text-dim">Seus quadrinhos ocupam {formatBytes(mine)}. Este navegador não informa o espaço livre.</p>
      )}
      <div className="flex flex-wrap gap-3">
        <Button onClick={() => (libraryView.set({ sort: 'tamanho', filter: 'todas', query: '' }), go('biblioteca'))}>
          <HardDrive size={19} /> Ver maiores arquivos
        </Button>
        {info && !info.persisted && (
          <Button
            onClick={async () => {
              const ok = await requestPersistence();
              refresh();
              toast(ok ? 'Seus dados estão protegidos.' : 'O navegador não concedeu a proteção. Instalar o app costuma resolver.', ok ? 'ok' : 'info');
            }}
          >
            Proteger dados
          </Button>
        )}
        <Button
          onClick={async () => {
            await clearThumbs();
            refresh();
            toast('Miniaturas removidas. Elas são recriadas quando você precisar.', 'ok');
          }}
        >
          Limpar miniaturas
        </Button>
      </div>
    </Section>
  );
}

function Backup() {
  const comics = library.use((x) => x.comics);
  const [work, setWork] = useState<{ label: string; fraction: number } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const size = comics.reduce((n, c) => n + c.sizeBytes, 0);

  const save = async (withFiles: boolean) => {
    const label = 'Gerando backup';
    setWork({ label, fraction: 0 });
    try {
      const r = await exportBackup(withFiles, (fraction) => setWork({ label, fraction }));
      toast(r === 'salvo' ? 'Backup salvo.' : 'Backup cancelado.', r === 'salvo' ? 'ok' : 'info');
    } catch (e) {
      toast(`Não consegui gerar o backup. ${(e as Error).message ?? ''}`, 'erro');
    }
    setWork(null);
  };
  const restore = async (file: File) => {
    const label = 'Restaurando backup';
    setWork({ label, fraction: 0 });
    try {
      const r = await restoreBackup(file, (fraction) => setWork({ label, fraction }));
      const parts = [
        r.added && plural(r.added, 'quadrinho restaurado', 'quadrinhos restaurados'),
        r.updated && plural(r.updated, 'progresso atualizado', 'progressos atualizados'),
        r.waiting && `${plural(r.waiting, 'progresso aguarda', 'progressos aguardam')} você importar o arquivo`,
      ].filter(Boolean);
      toast(parts.length ? `${parts.join(', ')}.` : 'Backup restaurado.', 'ok');
    } catch (e) {
      toast((e as Error).message, 'erro');
    }
    setWork(null);
  };

  return (
    <Section title="Backup">
      {work ? (
        <div role="status">
          <p className="mb-3 flex items-center gap-3">
            <LoaderCircle className="animate-spin text-dim" /> {work.label} {Math.round(work.fraction * 100)}%
          </p>
          <ProgressBar value={work.fraction} />
          <p className="mt-3 text-sm text-dim">Mantenha o app aberto até terminar.</p>
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <Button className="h-auto justify-start py-4 text-left" disabled={!comics.length} onClick={() => save(true)}>
            <Download className="shrink-0" />
            <span>
              Backup completo
              <span className="block text-sm text-dim">Com os quadrinhos, cerca de {formatBytes(size)}</span>
            </span>
          </Button>
          <Button className="h-auto justify-start py-4 text-left" onClick={() => save(false)}>
            <Upload className="shrink-0" />
            <span>
              Só dados
              <span className="block text-sm text-dim">Progresso, favoritos, histórico e ajustes</span>
            </span>
          </Button>
          <Button className="h-auto justify-start py-4 text-left sm:col-span-2" onClick={() => input.current?.click()}>
            <FolderInput className="shrink-0" />
            <span>
              Restaurar backup
              <span className="block text-sm text-dim">Soma ao que já está no aparelho. Nada é apagado.</span>
            </span>
          </Button>
          <input
            ref={input}
            type="file"
            hidden
            data-testid="restore"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void restore(f);
            }}
          />
        </div>
      )}
    </Section>
  );
}

function AppSection() {
  const p = pwa.use((x) => x);
  return (
    <Section title="Aplicativo">
      {platform.artifact ? (
        <p className="text-dim">
          Esta é a versão em página do Claude. Ela guarda a biblioteca neste navegador, mas não pode ser instalada nem abrir offline. Para isso, publique o projeto em um endereço próprio.
        </p>
      ) : (
        <>
          <p className="text-dim">
            {p.installed
              ? 'O STARK COMICS está instalado.'
              : p.prompt
                ? 'Instale para abrir em tela cheia, direto da tela inicial.'
                : 'Para instalar no Android, abra o menu do Chrome e toque em Instalar app.'}{' '}
            {p.offlineReady ? 'Pronto para uso sem internet.' : 'O modo offline ainda não está ativo neste navegador.'}
          </p>
          {p.prompt && (
            <Button variant="primary" onClick={() => void install()}>
              <Smartphone size={20} /> Instalar
            </Button>
          )}
        </>
      )}
      <Button
        onClick={async () => {
          if (await confirmAction({ title: 'Restaurar ajustes padrão?', body: 'Aparência, leitura, gestos e privacidade voltam ao início. Sua biblioteca não muda.', confirm: 'Restaurar ajustes' })) {
            const { userName, accessCode } = settings.get();
            settings.set({ ...defaults, userName, accessCode });
            toast('Ajustes restaurados.', 'ok');
          }
        }}
      >
        Restaurar ajustes padrão
      </Button>
    </Section>
  );
}

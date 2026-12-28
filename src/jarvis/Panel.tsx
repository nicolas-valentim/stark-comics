import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUp, ExternalLink, History, Image, Mic, ScanEye, Square, SquarePen, Trash2, Volume2, VolumeX, X } from 'lucide-react';
import { IconButton } from '../components/ui';
import { formatWhen } from '../lib/library';
import { reading } from '../lib/reading';
import { router } from '../lib/router';
import { settings } from '../lib/settings';
import { chat, currentConversation, deleteConversation, newConversation, openConversation, send, stop } from './chat';
import { suggestions } from './commands';
import { sir } from './manner';
import { acceptAI, ai, checkAI } from './remote';
import { canListen, canSpeak, cancelListening, hush, listen, stopListening, voice } from './voice';
import { toast } from '../lib/ui-store';

const HEIGHTS = [0.4, 0.75, 1, 0.6, 0.3];

/** Presença do J.A.R.V.I.S.: uma linha de voz que se move enquanto ele trabalha. */
export function Pulse({ active = false, className = 'h-5' }: { active?: boolean; className?: string }) {
  return (
    <span className={`pulse flex items-center gap-[3px] ${className}`} data-active={active} aria-hidden="true">
      {HEIGHTS.map((h, i) => (
        <i key={i} style={{ ['--h' as string]: h, ['--i' as string]: i }} />
      ))}
    </span>
  );
}

export function JarvisButton({ inline }: { inline?: boolean }) {
  const enabled = settings.use((s) => s.jarvisEnabled);
  const floating = settings.use((s) => s.jarvisButton);
  const open = chat.use((s) => s.open);
  const busy = chat.use((s) => !!s.busy);
  if (!enabled || (!inline && (!floating || open))) return null;
  return (
    <button
      type="button"
      aria-label="Abrir J.A.R.V.I.S."
      onClick={() => chat.set({ open: true })}
      className={`grid place-items-center text-blue transition-transform active:scale-90 ${
        inline
          ? 'ml-1 size-12 rounded-lg bg-blue/15'
          : 'glass fixed right-5 bottom-24 z-30 size-16 rounded-2xl shadow-[0_8px_30px_rgb(0_0_0/0.5),0_0_28px_rgb(0_200_255/0.4)] ring-2 ring-blue/70 md:right-8 md:bottom-8'
      }`}
    >
      <Pulse active={busy} className={inline ? 'h-5' : 'h-7'} />
    </button>
  );
}

export function JarvisPanel() {
  const open = chat.use((s) => s.open);
  return <AnimatePresence>{open && <Panel key="p" />}</AnimatePresence>;
}

let introduced = false;

function Panel() {
  const conversation = chat.use(currentConversation);
  const conversations = chat.use((s) => s.conversations);
  const busy = chat.use((s) => s.busy);
  const attach = chat.use((s) => s.attachPage);
  const state = ai.use((s) => s);
  const comicId = reading.use((s) => s.comicId);
  router.use((s) => s.view);
  const [listing, setListing] = useState(false);
  const [intro, setIntro] = useState(() => !introduced && settings.get().jarvisIntro && settings.get().animations);
  const [text, setText] = useState('');
  const end = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLElement>(null);
  const close = () => chat.set({ open: false });
  const ready = state.state === 'pronta';
  const { listening, heard, speaking } = voice.use((s) => s);
  const aloud = settings.use((s) => s.jarvisVoice);

  useEffect(() => {
    introduced = true;
    const t = setTimeout(() => setIntro(false), 1500);
    if (ai.get().state !== 'pronta') void checkAI();
    root.current?.focus();
    return () => {
      clearTimeout(t);
      cancelListening();
      hush();
    };
  }, []);
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [conversation?.messages.length, busy, listing]);

  const submit = (t: string) => {
    if (!t.trim() || busy) return;
    hush();
    setText('');
    setListing(false);
    void send(t);
  };

  return (
    <motion.aside
      ref={root}
      tabIndex={-1}
      role="dialog"
      aria-label="J.A.R.V.I.S."
      initial={{ opacity: 0, x: 40 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: 40 }}
      transition={{ duration: 0.24, ease: [0.2, 0.8, 0.3, 1] }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') close();
      }}
      className="fixed inset-0 z-40 flex flex-col bg-panel pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] shadow-[-20px_0_60px_rgb(0_0_0/0.55)] outline-none sm:left-auto sm:w-[27rem] sm:border-l sm:border-line"
    >
      <header className="flex items-center gap-3 border-b border-line py-2 pr-2 pl-5">
        <span className="text-blue">
          <Pulse active={!!busy || intro || listening || speaking} className="h-7" />
        </span>
        <div className="min-w-0 flex-1 pl-1">
          <h2 className="text-2xl">J.A.R.V.I.S.</h2>
          <p className="truncate text-sm text-dim">
            {ready ? `IA conectada: ${state.model ?? state.provider}` : state.state === 'verificando' ? 'Verificando conexão' : 'Sem IA ligada'}
          </p>
        </div>
        {canSpeak && (
          <IconButton
            label={aloud ? 'Parar de falar as respostas' : 'Falar as respostas'}
            active={aloud}
            onClick={() => {
              if (aloud) hush();
              settings.set({ jarvisVoice: !aloud });
            }}
          >
            {aloud ? <Volume2 size={21} /> : <VolumeX size={21} />}
          </IconButton>
        )}
        <IconButton label="Nova conversa" onClick={() => (newConversation(), setListing(false))}>
          <SquarePen size={21} />
        </IconButton>
        <IconButton label="Conversas anteriores" active={listing} onClick={() => setListing(!listing)}>
          <History size={21} />
        </IconButton>
        <IconButton label="Fechar" onClick={close}>
          <X />
        </IconButton>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-5">
        {intro ? (
          <Boot ready={ready} />
        ) : listing ? (
          <ul>
            {!conversations.length && <li className="text-dim">Nenhuma conversa guardada.</li>}
            {conversations.map((c) => (
              <li key={c.id} className="flex items-center border-b border-line">
                <button type="button" onClick={() => (openConversation(c.id), setListing(false))} className="min-w-0 flex-1 py-3.5 text-left">
                  <span className="block truncate">{c.title}</span>
                  <span className="text-sm text-dim">{formatWhen(c.updatedAt)}</span>
                </button>
                <IconButton label={`Apagar conversa ${c.title}`} onClick={() => deleteConversation(c.id)}>
                  <Trash2 size={19} className="text-dim" />
                </IconButton>
              </li>
            ))}
          </ul>
        ) : (
          <>
            {state.needsConsent && (
              <section aria-label="Ligar a IA" className="mb-6 rounded-xl bg-blue/10 p-4 ring-1 ring-blue/50">
                <p>Posso conversar sobre qualquer assunto com a ajuda do {state.provider ?? 'provedor de IA'}.</p>
                <p className="mt-2 text-sm text-dim">
                  Suas mensagens, os nomes das suas HQs e o seu progresso são enviados a ele. {state.note} O serviço é só para maiores de 18 anos.
                </p>
                <button type="button" onClick={acceptAI} className="mt-3 min-h-12 rounded-lg bg-blue px-4 text-bg">
                  Tenho 18 anos ou mais e aceito
                </button>
              </section>
            )}
            {!conversation && (
              <div>
                <p className="text-xl">Às suas ordens, {sir()}.</p>
                {ready && state.note && <p className="mt-3 text-sm text-dim">O que você escreve aqui vai para {state.provider ?? 'o provedor de IA'}. {state.note}</p>}
                {!ready && !state.needsConsent && state.state !== 'verificando' && (
                  <p className="mt-3 text-[15px] text-dim">
                    Explico personagens, recomendo leituras e cuido da sua biblioteca. Para conversa livre e resumos das páginas, {state.needsCode ? 'entre na sua conta.' : 'falta ligar a IA.'}
                  </p>
                )}
                <div className="mt-6 flex flex-col items-start gap-2">
                  {suggestions(ready).map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => submit(s)}
                      className="min-h-12 rounded-lg bg-raised px-4 py-2 text-left text-[15px] ring-1 ring-line hover:ring-blue active:ring-blue"
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <ol className="space-y-5" aria-live="polite">
              {conversation?.messages.map((m) => (
                <li key={m.id} className={m.role === 'user' ? 'flex justify-end' : ''}>
                  {m.role === 'user' ? (
                    <p className="max-w-[85%] rounded-xl rounded-br-sm bg-raised px-4 py-2.5 whitespace-pre-wrap">{m.text}</p>
                  ) : (
                    <div className={m.source === 'erro' ? 'text-red-ink' : ''}>
                      <Rich text={m.text} />
                      {!!m.links?.length && (
                        <p className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-sm">
                          {m.links.filter((l) => l.url.startsWith('https://')).map((l) => (
                            <a key={l.url} href={l.url} target="_blank" rel="noreferrer" className="inline-flex min-h-8 items-center gap-1.5 text-dim underline decoration-line underline-offset-4 hover:text-blue">
                              {l.title} <ExternalLink size={14} />
                            </a>
                          ))}
                        </p>
                      )}
                      {!!m.actions?.length && (
                        <div className="mt-3 flex flex-wrap gap-2">
                          {m.actions.map((a) => (
                            <button
                              key={a.command}
                              type="button"
                              onClick={() => submit(a.command)}
                              className="min-h-11 max-w-full truncate rounded-lg bg-blue/15 px-4 text-[15px] text-blue hover:bg-blue/25"
                            >
                              {a.label}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ol>
            {busy && (
              <p role="status" className="mt-5 flex items-center gap-3 text-blue">
                <Pulse active className="h-4" /> <span className="tabular-nums">{busy}</span>
              </p>
            )}
          </>
        )}
        <div ref={end} />
      </div>

      <footer className="border-t border-line px-4 pt-3 pb-4">
        {comicId && ready && (
          <div className="mb-2.5 flex gap-2">
            <button
              type="button"
              aria-pressed={attach}
              onClick={() => chat.set({ attachPage: !attach })}
              className={`flex min-h-11 items-center gap-2 rounded-lg px-3.5 text-sm ring-1 ${attach ? 'bg-blue/20 text-blue ring-blue' : 'text-dim ring-line'}`}
            >
              <Image size={17} /> Anexar página atual
            </button>
            <button
              type="button"
              disabled={!!busy}
              onClick={() => void send('Leia as páginas que já vi', { readOnly: true })}
              className="flex min-h-11 items-center gap-2 rounded-lg px-3.5 text-sm text-dim ring-1 ring-line disabled:opacity-40"
            >
              <ScanEye size={17} /> Ler páginas
            </button>
          </div>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit(text);
          }}
          className="flex items-end gap-2 rounded-xl bg-bg p-1.5 pl-4 ring-1 ring-line focus-within:ring-2 focus-within:ring-blue"
        >
          <textarea
            value={listening ? heard : text}
            readOnly={listening}
            rows={1}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit(text);
              }
            }}
            placeholder={listening ? 'Ouvindo...' : 'Peça ou pergunte algo'}
            aria-label="Mensagem para o J.A.R.V.I.S."
            maxLength={4000}
            className="field-sizing-content max-h-36 min-h-12 flex-1 resize-none bg-transparent py-3 outline-none placeholder:text-dim"
          />
          {canListen && !busy && (!text.trim() || listening) && (
            <button
              type="button"
              aria-label={listening ? 'Terminar de falar' : 'Falar com o J.A.R.V.I.S.'}
              aria-pressed={listening}
              onClick={() => (listening ? stopListening() : listen(submit, (m) => toast(m, 'erro')))}
              className={`grid size-12 place-items-center rounded-lg ${listening ? 'bg-red text-white' : 'text-blue hover:bg-blue/15'}`}
            >
              <Mic size={21} />
            </button>
          )}
          {busy ? (
            <button type="button" onClick={stop} aria-label="Interromper" className="grid size-12 place-items-center rounded-lg bg-raised">
              <Square size={18} className="fill-current" />
            </button>
          ) : (
            <button
              type="submit"
              aria-label="Enviar"
              disabled={!text.trim()}
              className="grid size-12 place-items-center rounded-lg bg-blue text-bg transition-opacity disabled:opacity-35"
            >
              <ArrowUp />
            </button>
          )}
        </form>
      </footer>
    </motion.aside>
  );
}

function Boot({ ready }: { ready: boolean }) {
  const lines = ['Biblioteca local carregada', 'Controles do leitor vinculados', ready ? 'IA conectada' : 'IA em modo limitado'];
  return (
    <div className="grid h-full place-content-center justify-items-center text-blue" role="status">
      <Pulse active className="h-16 [&_i]:!w-1.5" />
      <ul className="mt-8 space-y-1.5 text-center text-[15px] text-dim">
        {lines.map((l, i) => (
          <motion.li key={l} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.15 + i * 0.32 }}>
            {l}
          </motion.li>
        ))}
      </ul>
    </div>
  );
}

/** Formatação mínima e segura: parágrafos, listas com "- " e negrito. Nunca vira HTML. */
function Rich({ text }: { text: string }) {
  const inline = (s: string): ReactNode[] =>
    s.split(/(\*\*[^*]+\*\*|`[^`]+`)/).map((p, i) =>
      p.startsWith('**') ? <strong key={i}>{p.slice(2, -2)}</strong> : p.startsWith('`') && p.length > 2 ? <code key={i}>{p.slice(1, -1)}</code> : p,
    );
  const blocks: ReactNode[] = [];
  let items: string[] = [];
  const flush = () => {
    if (items.length)
      blocks.push(
        <ul key={blocks.length} className="list-disc space-y-1 pl-5 marker:text-blue">
          {items.map((t, i) => (
            <li key={i}>{inline(t)}</li>
          ))}
        </ul>,
      );
    items = [];
  };
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*[-*•]\s+(.*)/);
    if (m) items.push(m[1]);
    else {
      flush();
      if (line.trim()) blocks.push(<p key={blocks.length}>{inline(line.replace(/^#+\s*/, ''))}</p>);
    }
  }
  flush();
  return <div className="space-y-2.5">{blocks}</div>;
}

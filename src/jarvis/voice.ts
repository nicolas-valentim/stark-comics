import { createStore } from '../lib/store';
import { settings } from '../lib/settings';

/** Voz do próprio navegador: ouvir (reconhecimento de fala) e responder (síntese). */

interface Recognition extends EventTarget {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onend: (() => void) | null;
  onerror: ((e: { error: string }) => void) | null;
}
const w = window as unknown as Record<string, new () => Recognition>;
const Engine = w.SpeechRecognition ?? w.webkitSpeechRecognition;

export const voice = createStore<{ listening: boolean; heard: string; speaking: boolean }>({ listening: false, heard: '', speaking: false });
export const canListen = !!Engine;
export const canSpeak = 'speechSynthesis' in window;

let current: Recognition | null = null;

export function listen(done: (text: string) => void, failed: (message: string) => void) {
  if (!Engine) return;
  hush();
  const r = new Engine();
  current = r;
  r.lang = 'pt-BR';
  r.interimResults = true;
  r.continuous = false;
  let final = '';
  r.onresult = (e) => {
    let text = '';
    for (let i = 0; i < e.results.length; i++) {
      text += e.results[i][0].transcript;
      if (e.results[i].isFinal) final = text;
    }
    voice.set({ heard: text });
  };
  r.onerror = (e) => {
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') failed('O microfone está bloqueado. Libere nas permissões do site.');
    else if (e.error === 'network') failed('O reconhecimento de voz precisa de internet.');
    else if (e.error === 'no-speech') failed('Não ouvi nada. Tente de novo.');
  };
  r.onend = () => {
    if (current !== r) return;
    current = null;
    const text = (final || voice.get().heard).trim();
    voice.set({ listening: false, heard: '' });
    if (text) done(text);
  };
  voice.set({ listening: true, heard: '' });
  try {
    r.start();
  } catch {
    current = null;
    voice.set({ listening: false });
  }
}
export const stopListening = () => current?.stop();
export function cancelListening() {
  const r = current;
  current = null;
  r?.abort();
  voice.set({ listening: false, heard: '' });
}

const best = () => {
  const all = speechSynthesis.getVoices().filter((v) => /^pt/i.test(v.lang));
  const rank = (v: SpeechSynthesisVoice) => (/br/i.test(v.lang) ? 4 : 0) + (/antonio|daniel|felipe|ricardo|male|masc/i.test(v.name) ? 2 : 0) + (/natural|neural|online|google/i.test(v.name) ? 1 : 0);
  return all.sort((a, b) => rank(b) - rank(a))[0];
};

export function speak(text: string) {
  if (!canSpeak || !settings.get().jarvisVoice) return;
  speechSynthesis.cancel();
  const plain = text
    .replace(/\*\*|`/g, '')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/J\.A\.R\.V\.I\.S\./g, 'Járvis')
    .replace(/\bHQs\b/g, 'agá quês')
    .replace(/\bHQ\b/g, 'agá quê')
    .slice(0, 900);
  // O Chrome corta falas longas: uma frase por vez.
  const parts = plain.match(/[^.!?\n]+[.!?]*/g)?.map((s) => s.trim()).filter(Boolean) ?? [];
  const v = best();
  parts.forEach((p, i) => {
    const u = new SpeechSynthesisUtterance(p);
    u.lang = v?.lang ?? 'pt-BR';
    if (v) u.voice = v;
    // Calma e um pouco grave, como convém a um mordomo.
    u.rate = 0.98;
    u.pitch = 0.8;
    if (!i) u.onstart = () => voice.set({ speaking: true });
    if (i === parts.length - 1) u.onend = u.onerror = () => voice.set({ speaking: false });
    speechSynthesis.speak(u);
  });
}
export function hush() {
  if (canSpeak) speechSynthesis.cancel();
  voice.set({ speaking: false });
}

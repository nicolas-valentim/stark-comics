import { createStore } from './store';

export type ReadingMode = 'auto' | 'single' | 'double' | 'scroll';
export type Transition = 'flip' | 'slide' | 'instant';
export type Fit = 'screen' | 'width' | 'height';

export interface Settings {
  userName: string;
  theme: 'grafite' | 'oled' | 'blindagem';
  reading: ReadingMode;
  transition: Transition;
  animations: boolean;
  flipSpeed: number;
  navigation: 'both' | 'tap' | 'swipe';
  fit: Fit;
  doubleTapZoom: number;
  maxZoom: number;
  keepZoom: boolean;
  pinch: boolean;
  doubleTap: boolean;
  coverAlone: boolean;
  autoFullscreen: boolean;
  keepAwake: boolean;
  focusMode: boolean;
  hideAfter: number;
  jarvisButton: boolean;
  jarvisIntro: boolean;
  jarvisEnabled: boolean;
  accessCode: string;
  /** Respostas lidas em voz alta. */
  jarvisVoice: boolean;
  /** Confirmou ter 18 anos ou mais e aceitou enviar as mensagens ao provedor de IA. */
  aiConsent: boolean;
  /** Pode pesquisar na Wikipédia. */
  webKnowledge: boolean;
  /** O que a pessoa pediu para ele lembrar. */
  jarvisMemory: string[];
  /** Como ele se dirige à pessoa. */
  jarvisAddress: 'senhor' | 'senhora' | 'nome';
  shareLibrary: boolean;
  imageConsent: 'never' | 'ask' | 'always';
}

export const defaults: Settings = {
  userName: '',
  theme: 'grafite',
  reading: 'auto',
  transition: 'flip',
  animations: !matchMedia('(prefers-reduced-motion: reduce)').matches,
  flipSpeed: 1,
  navigation: 'both',
  fit: 'screen',
  doubleTapZoom: 2.2,
  maxZoom: 5,
  keepZoom: false,
  pinch: true,
  doubleTap: true,
  coverAlone: true,
  autoFullscreen: false,
  keepAwake: true,
  focusMode: false,
  hideAfter: 4,
  jarvisButton: true,
  jarvisIntro: true,
  jarvisEnabled: true,
  accessCode: '',
  jarvisVoice: false,
  aiConsent: false,
  webKnowledge: true,
  jarvisMemory: [],
  jarvisAddress: 'senhor',
  shareLibrary: true,
  imageConsent: 'ask',
};

const KEY = 'stark-settings';

function load(): Settings {
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
  } catch {
    return { ...defaults };
  }
}

export const settings = createStore<Settings>(load());

const COLORS = { grafite: '#05070d', oled: '#000000', blindagem: '#120809' };

function apply() {
  const s = settings.get();
  document.documentElement.dataset.theme = s.theme;
  document.documentElement.classList.toggle('no-anim', !s.animations);
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', COLORS[s.theme]);
}
apply();
settings.subscribe(() => {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings.get()));
  } catch {
    /* armazenamento bloqueado: os ajustes valem até fechar */
  }
  apply();
});

export const effectiveTransition = (s: Settings): Transition => (s.animations ? s.transition : 'instant');

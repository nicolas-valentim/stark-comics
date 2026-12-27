import { createStore } from './store';
import { platform } from './platform';

interface InstallPrompt extends Event {
  prompt(): Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export const pwa = createStore<{
  prompt?: InstallPrompt;
  installed: boolean;
  offlineReady: boolean;
  update?: () => void;
  online: boolean;
}>({
  installed: matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches,
  offlineReady: false,
  online: navigator.onLine,
});

addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  pwa.set({ prompt: e as InstallPrompt });
});
addEventListener('appinstalled', () => pwa.set({ installed: true, prompt: undefined }));
addEventListener('online', () => pwa.set({ online: true }));
addEventListener('offline', () => pwa.set({ online: false }));

export async function install() {
  const p = pwa.get().prompt;
  if (!p) return;
  await p.prompt();
  pwa.set({ prompt: undefined });
}

export async function registerServiceWorker() {
  if (platform.artifact || !import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.register('./sw.js');
    void navigator.serviceWorker.ready.then(() => pwa.set({ offlineReady: true }));
    const offer = (w: ServiceWorker | null) => {
      if (w && navigator.serviceWorker.controller)
        pwa.set({
          update: () => {
            navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
            w.postMessage('atualizar');
          },
        });
    };
    offer(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => w.state === 'installed' && offer(w));
    });
  } catch {
    /* sem HTTPS: o app funciona, mas não offline */
  }
}

/* ---------- Tela cheia e tela acesa ---------- */

export const isFullscreen = () => !!document.fullscreenElement;
export async function setFullscreen(on: boolean) {
  try {
    if (on && !isFullscreen()) await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
    if (!on && isFullscreen()) await document.exitFullscreen();
    return true;
  } catch {
    return false;
  }
}

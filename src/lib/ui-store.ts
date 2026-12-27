import type { ReactNode } from 'react';
import { createStore } from './store';

export interface Toast {
  id: number;
  text: string;
  tone: 'info' | 'ok' | 'erro';
}

export interface AskOptions {
  title: string;
  body?: ReactNode;
  confirm: string;
  cancel?: string;
  danger?: boolean;
  /** Segunda ação possível, mais branda que a principal. */
  alternative?: string;
  /** Quando presente, mostra um campo de texto e devolve o valor digitado. */
  input?: { label: string; value: string };
}

interface UI {
  toasts: Toast[];
  ask?: AskOptions & { resolve(v: string | boolean): void };
  /** HQ cujo menu de ações está aberto. */
  menuFor?: string;
  importOpen: boolean;
}

export const ui = createStore<UI>({ toasts: [], importOpen: false });

let n = 0;
export function toast(text: string, tone: Toast['tone'] = 'info') {
  const id = ++n;
  ui.set((s) => ({ toasts: [...s.toasts.slice(-2), { id, text, tone }] }));
  setTimeout(() => ui.set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), tone === 'erro' ? 7000 : 3800);
}

function open(o: AskOptions): Promise<string | boolean> {
  ui.get().ask?.resolve(false);
  return new Promise((resolve) =>
    ui.set({
      ask: {
        ...o,
        resolve(v) {
          ui.set({ ask: undefined });
          resolve(v);
        },
      },
    }),
  );
}

/** false: cancelou. true: confirmou. 'alternativa': escolheu a segunda ação. */
export const choose = async (o: Omit<AskOptions, 'input'>) => (await open(o)) as boolean | 'alternativa';

export const confirmAction = async (o: Omit<AskOptions, 'input'>) => (await open(o)) !== false;

export async function promptText(o: AskOptions & { input: { label: string; value: string } }) {
  const v = await open(o);
  return typeof v === 'string' ? v : null;
}

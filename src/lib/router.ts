import { createStore } from './store';

export type View = 'inicio' | 'biblioteca' | 'historico' | 'ajustes' | 'ler' | 'recap' | 'social' | 'perfil' | 'leitor' | 'entrar';
interface Route {
  view: View;
  comicId?: string;
  /** @username do perfil aberto. */
  username?: string;
  /** Link de nova senha recebido por e-mail. */
  resetToken?: string;
}

const VIEWS: View[] = ['inicio', 'biblioteca', 'historico', 'ajustes', 'recap', 'social', 'perfil', 'entrar'];

function parse(): Route {
  const h = decodeURIComponent(location.hash.slice(1));
  if (h.startsWith('ler-')) return { view: 'ler', comicId: h.slice(4) };
  if (h.startsWith('leitor-')) return { view: 'leitor', username: h.slice(7) };
  if (h.startsWith('senha-')) return { view: 'entrar', resetToken: h.slice(6) };
  return { view: VIEWS.includes(h as View) ? (h as View) : 'inicio' };
}

export const router = createStore<Route>(parse());
addEventListener('hashchange', () => router.set({ comicId: undefined, username: undefined, resetToken: undefined, ...parse() }));

export function go(view: View, id?: string) {
  const hash = view === 'ler' || view === 'leitor' ? `${view}-${id}` : view;
  if (location.hash.slice(1) === hash) return;
  const depth = (history.state?.depth ?? 0) + 1;
  location.hash = hash;
  history.replaceState({ depth }, '');
}

/** Fecha a tela atual usando o histórico, para o gesto "voltar" do Android funcionar igual. */
export function back() {
  if (history.state?.depth > 0) history.back();
  else location.replace('#inicio');
}

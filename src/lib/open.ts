import { setFullscreen } from './pwa';
import { go } from './router';
import { settings } from './settings';

/** Abre no leitor. A tela cheia precisa ser pedida aqui, dentro do toque do usuário. */
export function openComic(id: string) {
  if (settings.get().autoFullscreen) void setFullscreen(true);
  go('ler', id);
}

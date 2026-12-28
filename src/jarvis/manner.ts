import { account } from '../cloud/account';
import { settings } from '../lib/settings';

/** Trato de mordomo: formal, seco e discreto. */

/** Como ele se dirige à pessoa. */
export function sir(): string {
  const { jarvisAddress, userName } = settings.get();
  if (jarvisAddress !== 'nome') return jarvisAddress;
  return userName || account.get().me?.displayName.split(' ')[0] || 'senhor';
}

let turn = 0;

/** Confirmações curtas ganham o tratamento, em duas de cada três, para não cansar. */
export function polish(text: string): string {
  if (text.length > 90 || /[:"]/.test(text) || text.includes('\n') || /\bsenhora?\b/i.test(text) || !text.endsWith('.')) return text;
  if (turn++ % 3 === 2) return text;
  return text.replace(/\.(?=\s|$)/, `, ${sir()}.`);
}

import {
  BookCheck, CalendarCheck, Cloud, CloudAlert, CloudCheck, Clock, Crown, Database, Files, Flame, Hourglass,
  Infinity as Loop, Layers, LibraryBig, LoaderCircle, Lock, MoonStar, Orbit, PackageOpen, Smartphone, Trophy,
  type LucideIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { ACHIEVEMENTS, type AchievementState } from '../../shared/achievements.js';
import type { UserCard } from '../../shared/social.js';
import { account } from '../cloud/account';
import { STATUS_LABEL, useSyncStatus, type SyncStatus } from '../cloud/sync';
import { cancelTransfer, transfers } from '../cloud/transfer';
import { Button, Empty } from '../components/ui';
import type { Comic } from '../lib/db';
import { platform } from '../lib/platform';
import { go } from '../lib/router';

/* ---------- Avatar ---------- */

const PLATES = [
  ['#00c8ff', '#0057ff'], ['#f0142f', '#7a0018'], ['#ffd23f', '#ff7a00'], ['#b14bff', '#4a00c8'],
  ['#00e0a4', '#00695f'], ['#ff4fa3', '#9b0055'], ['#ff8a3d', '#b3220a'], ['#8fa8c8', '#2c3e5c'],
];
export const AVATARS = PLATES.map((_, i) => `p${i}`);

export function Avatar({ user, size = 48, className = '' }: { user: UserCard; size?: number; className?: string }) {
  const photo = user.avatar.startsWith('f');
  const [a, b] = PLATES[Number(user.avatar.slice(1)) % PLATES.length] ?? PLATES[0];
  return (
    <span
      className={`relative grid shrink-0 place-items-center overflow-hidden rounded-[28%] font-sfx text-white select-none ${className}`}
      style={{ width: size, height: size, fontSize: size * 0.52, background: photo ? 'var(--raised)' : `linear-gradient(135deg, ${a}, ${b})` }}
      aria-hidden="true"
    >
      {photo ? (
        <img src={`./api/leitores/${user.username}/avatar?v=${user.avatar}`} alt="" className="h-full w-full object-cover" />
      ) : (
        <>
          <span className="halftone absolute inset-0 opacity-30 [--dot:#fff] [mask-image:linear-gradient(135deg,transparent_45%,black)]" />
          <span className="relative">{[...user.displayName][0]?.toUpperCase()}</span>
        </>
      )}
    </span>
  );
}

/* ---------- Situação na nuvem ---------- */

const CLOUD: Record<SyncStatus, { Icon: LucideIcon; tone: string }> = {
  local: { Icon: Smartphone, tone: 'text-dim' },
  nuvem: { Icon: Cloud, tone: 'text-white' },
  sincronizado: { Icon: CloudCheck, tone: 'text-blue' },
  sincronizando: { Icon: LoaderCircle, tone: 'text-blue animate-spin' },
  pendente: { Icon: Clock, tone: 'text-gold' },
  erro: { Icon: CloudAlert, tone: 'text-red-ink' },
};

export function SyncBadge({ comic }: { comic: Comic }) {
  const status = useSyncStatus(comic);
  const me = account.use((a) => a.me);
  if (!me) return null;
  const { Icon, tone } = CLOUD[status];
  return (
    <span title={STATUS_LABEL[status]} className="grid size-8 place-items-center rounded-lg bg-black/70" data-sync={status}>
      <Icon size={17} className={tone} aria-label={STATUS_LABEL[status]} />
    </span>
  );
}

export function SyncLine({ comic }: { comic: Comic }) {
  const status = useSyncStatus(comic);
  const t = transfers.use((x) => x.list[comic.id]);
  const { Icon, tone } = CLOUD[status];
  return (
    <div>
      <p className="flex items-center gap-2">
        <Icon size={18} className={tone} /> {t ? `${t.kind === 'envio' ? 'Enviando' : 'Baixando'} ${Math.round(t.fraction * 100)}%` : STATUS_LABEL[status]}
      </p>
      {comic.uploadError && <p className="mt-1 text-sm text-red-ink">{comic.uploadError}</p>}
      {t && (
        <div className="mt-2 flex items-center gap-3">
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-line">
            <div className="tube h-full" style={{ width: `${t.fraction * 100}%` }} />
          </div>
          <Button variant="quiet" onClick={() => cancelTransfer(comic.id)}>
            {t.kind === 'envio' ? 'Pausar' : 'Cancelar'}
          </Button>
        </div>
      )}
    </div>
  );
}

/* ---------- Conquistas ---------- */

const ICONS: Record<string, LucideIcon> = {
  PackageOpen, BookCheck, Files, Hourglass, Flame, CalendarCheck, MoonStar, Orbit, Trophy, Layers, LibraryBig, Crown, Database, Infinity: Loop,
};
const TIER = { bronze: ['#ff9a4d', '#8a3d10'], prata: ['#7fe3ff', '#0b5f86'], ouro: ['#ffe071', '#b87900'] };

export function Medal({ id, on, size = 76 }: { id: string; on: boolean; size?: number }) {
  const def = ACHIEVEMENTS.find((a) => a.id === id);
  if (!def) return null;
  const Icon = ICONS[def.icon];
  const [a, b] = TIER[def.tier];
  return (
    <span
      className="grid shrink-0 place-items-center [clip-path:polygon(25%_4%,75%_4%,100%_50%,75%_96%,25%_96%,0_50%)]"
      style={{ width: size, height: size * 0.92, background: on ? `linear-gradient(150deg, ${a}, ${b})` : 'var(--raised)', color: on ? '#0b0f16' : 'var(--dim)' }}
    >
      {on ? <Icon size={size * 0.44} strokeWidth={2.2} /> : <Lock size={size * 0.3} />}
    </span>
  );
}

export function AchievementGrid({ list }: { list: AchievementState[] }) {
  const sorted = [...list].sort((a, b) => (b.unlockedAt ?? 0) - (a.unlockedAt ?? 0) || b.value / b.target - a.value / a.target);
  return (
    <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {sorted.map((s) => {
        const d = ACHIEVEMENTS.find((a) => a.id === s.id)!;
        const on = !!s.unlockedAt;
        const show = (n: number) => (d.unit === 'h' ? `${n.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} h` : Math.floor(n).toLocaleString('pt-BR'));
        return (
          <li key={s.id} className={`flex items-center gap-4 rounded-xl p-4 ${on ? 'bg-raised' : 'bg-panel ring-1 ring-line'}`}>
            <Medal id={s.id} on={on} />
            <div className="min-w-0 flex-1">
              <h3 className="text-xl">{d.name}</h3>
              <p className="text-sm text-dim">{on ? d.description : d.criterion}</p>
              {on ? (
                <p className="mt-1 text-sm">
                  {d.criterion}, {new Date(s.unlockedAt!).toLocaleDateString('pt-BR')}
                </p>
              ) : (
                d.target > 1 && (
                  <div className="mt-2 flex items-center gap-2 text-sm tabular-nums">
                    <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-line">
                      <span className="block h-full bg-blue" style={{ width: `${(s.value / s.target) * 100}%` }} />
                    </span>
                    {show(s.value)} de {show(d.target)}
                  </div>
                )
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/* ---------- Portas ---------- */

/** Endereço da versão com servidor, quando esta foi publicada só com arquivos. */
const FULL: string = import.meta.env.VITE_FULL_URL ?? '';

/** Mostra o conteúdo só com conta; senão explica o que falta. */
export function NeedsAccount({ what, children }: { what: string; children: ReactNode }) {
  const { ready, config, me } = account.use((a) => a);
  if (me) return children;
  if (!ready)
    return (
      <div className="animate-[aparecer_.4s_4s_both]">
        <Empty title="Conectando ao servidor">Depois de um tempo parado, ele leva até um minuto para acordar.</Empty>
      </div>
    );
  if (platform.artifact || config === null)
    return (
      <Empty
        title="Precisa do servidor"
        action={
          FULL && !platform.artifact ? (
            <Button variant="primary" onClick={() => location.assign(FULL)}>
              Abrir a versão completa
            </Button>
          ) : undefined
        }
      >
        {what} usa o servidor de contas do STARK COMICS. {platform.artifact ? 'Esta página do Claude não tem servidor: hospede o projeto para ativar.' : 'Este endereço foi publicado sem ele.'} Sua biblioteca, o Recap e as conquistas funcionam aqui normalmente.
      </Empty>
    );
  return (
    <Empty
      title="Entre para continuar"
      action={
        <Button variant="primary" onClick={() => go('entrar')}>
          Entrar ou criar conta
        </Button>
      }
    >
      {what} faz parte da sua conta STARK COMICS.
    </Empty>
  );
}


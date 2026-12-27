import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useState } from 'react';
import { ACHIEVEMENTS } from '../../shared/achievements.js';
import { Button } from '../components/ui';
import { readKV, writeKV } from '../lib/db';
import { library } from '../lib/library';
import { useReading } from '../lib/reading-stats';
import { router } from '../lib/router';
import { ui } from '../lib/ui-store';
import { chat } from '../jarvis/chat';
import { recapView } from '../recap/data';
import { Medal } from './bits';

/** Comemora conquistas novas. Espera a pessoa terminar o que está fazendo para não interromper. */
export function UnlockPop() {
  const { achievements } = useReading();
  const ready = library.use((s) => s.ready);
  const reader = router.use((r) => r.view === 'ler' || r.view === 'entrar');
  const sheet = ui.use((u) => u.importOpen || !!u.ask || !!u.menuFor);
  const jarvis = chat.use((c) => c.open);
  const recap = recapView.use((r) => !!r.playing);
  const busy = reader || sheet || jarvis || recap;
  const [seen, setSeen] = useState<string[] | null>(null);
  const [queue, setQueue] = useState<string[]>([]);

  useEffect(() => {
    if (!ready) return;
    void readKV<string[]>('conquistas-vistas')
      .then(async (v) => {
        if (v) return setSeen(v);
        // Primeira vez com conquistas: o que já veio do histórico antigo não vira uma fila de avisos.
        const old = achievements.filter((a) => a.unlockedAt).map((a) => a.id);
        await writeKV('conquistas-vistas', old);
        setSeen(old);
      })
      .catch(() => {});
  }, [ready]);

  useEffect(() => {
    if (!seen) return;
    const fresh = achievements.filter((a) => a.unlockedAt && !seen.includes(a.id)).map((a) => a.id);
    if (!fresh.length) return;
    const next = [...seen, ...fresh];
    setSeen(next);
    // Marcas antigas, vindas da conta ou de um backup, entram na lista sem festa.
    const recent = achievements.filter((a) => fresh.includes(a.id) && a.unlockedAt! > Date.now() - 15 * 60_000).map((a) => a.id);
    setQueue((q) => [...q, ...recent]);
    void writeKV('conquistas-vistas', next).catch(() => {});
  }, [achievements, seen]);

  const id = busy ? undefined : queue[0];
  const def = ACHIEVEMENTS.find((a) => a.id === id);
  return (
    <AnimatePresence>
      {def && (
        <motion.div key={def.id} role="dialog" aria-label={`Conquista: ${def.name}`} className="fixed inset-0 z-[85] grid place-items-center overflow-hidden bg-black/80 p-6" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
          <motion.div aria-hidden="true" className="absolute top-1/2 left-1/2 size-[180vmax] will-change-transform" style={{ x: '-50%', y: '-50%', background: 'repeating-conic-gradient(rgb(255 210 63 / 0.22) 0deg 8deg, transparent 8deg 20deg)', maskImage: 'radial-gradient(circle, black, transparent 55%)' }} animate={{ rotate: 360 }} transition={{ duration: 40, repeat: Infinity, ease: 'linear' }} />
          <div className="relative text-center">
            <motion.div initial={{ scale: 0, rotate: -200 }} animate={{ scale: 1, rotate: 0 }} transition={{ type: 'spring', duration: 1.1, bounce: 0.45 }} className="mx-auto w-fit drop-shadow-[0_0_40px_rgb(255_210_63/0.8)]">
              <Medal id={def.id} on size={190} />
            </motion.div>
            <motion.p initial={{ y: 30, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ delay: 0.5 }} className="caption mt-7 text-lg">
              Conquista desbloqueada!
            </motion.p>
            <motion.h2 initial={{ scale: 2, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ delay: 0.65, duration: 0.35 }} className="mt-4 text-5xl md:text-7xl">
              {def.name}
            </motion.h2>
            <p className="mt-3 text-lg">{def.description}</p>
            <Button variant="primary" autoFocus className="mt-7" onClick={() => setQueue((q) => q.slice(1))}>
              {queue.length > 1 ? 'Próxima conquista' : 'Continuar'}
            </Button>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

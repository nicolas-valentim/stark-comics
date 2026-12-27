import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { CircleAlert, CircleCheck, Info, X } from 'lucide-react';
import logo from '../assets/logo.png';
import { ui } from '../lib/ui-store';

type Variant = 'primary' | 'secondary' | 'quiet' | 'danger';
const VARIANTS: Record<Variant, string> = {
  primary: 'slant text-white text-[17px] !px-7',
  secondary: 'rounded-lg bg-raised text-ink ring-1 ring-line hover:bg-line',
  quiet: 'rounded-lg text-dim hover:bg-raised hover:text-ink',
  danger: 'rounded-lg bg-raised text-red-ink ring-1 ring-red/50 hover:bg-red hover:text-white',
};

export function Button({
  variant = 'secondary',
  className = '',
  ...p
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      type="button"
      {...p}
      className={`inline-flex min-h-12 items-center justify-center gap-2.5 px-5 text-[15px] transition-[background,filter,scale] duration-150 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-45 ${VARIANTS[variant]} ${className}`}
    />
  );
}

export function IconButton({
  label,
  active,
  className = '',
  ...p
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; active?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...p}
      className={`grid size-12 shrink-0 place-items-center rounded-lg transition-[background,scale,color] duration-150 active:scale-90 disabled:opacity-35 ${active ? 'bg-raised text-ink' : 'text-ink/85 hover:bg-raised hover:text-ink'} ${className}`}
    />
  );
}

export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string; icon?: ReactNode }[];
  onChange(v: T): void;
}) {
  const id = useId();
  return (
    <div role="radiogroup" aria-label={label} className="flex gap-1 rounded-xl bg-bg p-1 ring-1 ring-line">
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(o.value)}
            className={`relative flex min-h-12 min-w-0 flex-1 flex-col items-center justify-center gap-1 px-2 py-1.5 text-[14px] leading-tight ${on ? 'text-ink' : 'text-dim'}`}
          >
            {on && (
              <motion.span
                layoutId={id}
                transition={{ type: 'spring', duration: 0.35, bounce: 0.12 }}
                className="absolute inset-0 rounded-lg bg-raised shadow-[inset_0_-2px_0_var(--blue),0_0_16px_rgb(0_200_255/0.2)]"
              />
            )}
            {o.icon && <span className="relative">{o.icon}</span>}
            <span className="relative">{o.label}</span>
          </button>
        );
      })}
    </div>
  );
}

export function Toggle({
  label,
  hint,
  value,
  onChange,
}: {
  label: string;
  hint?: ReactNode;
  value: boolean;
  onChange(v: boolean): void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={value}
      onClick={() => onChange(!value)}
      className="flex min-h-14 w-full items-center gap-5 py-2 text-left"
    >
      <span className="min-w-0 flex-1">
        <span className="block">{label}</span>
        {hint && <span className="block text-sm text-dim">{hint}</span>}
      </span>
      <span className={`relative h-8 w-14 shrink-0 rounded-lg transition-colors ${value ? 'bg-blue shadow-[0_0_16px_var(--glow)]' : 'bg-line'}`}>
        <span
          className={`absolute top-1 left-1 size-6 rounded-[5px] bg-ink transition-transform duration-200 ${value ? 'translate-x-6' : ''}`}
        />
      </span>
    </button>
  );
}

export function Range({
  label,
  value,
  min,
  max,
  step = 1,
  format,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  format(v: number): string;
  onChange(v: number): void;
}) {
  return (
    <label className="block py-1">
      <span className="flex justify-between">
        <span>{label}</span>
        <span className="font-display text-dim tabular-nums">{format(value)}</span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        style={{ ['--fill' as string]: `${((value - min) / (max - min)) * 100}%` }}
      />
    </label>
  );
}

export function ProgressBar({ value, className = '', tone = 'blue' }: { value: number; className?: string; tone?: 'red' | 'gold' | 'blue' }) {
  const color = { red: 'bg-red', gold: 'bg-gold', blue: 'tube' }[tone];
  return (
    <div className={`h-1.5 overflow-hidden rounded-full bg-line ${className}`}>
      <div className={`h-full origin-left rounded-full transition-transform duration-500 ${color}`} style={{ transform: `scaleX(${value})` }} />
    </div>
  );
}

/** Janela sobre a tela. Embaixo no tablet em pé e no celular; ao centro ou à direita quando há largura. */
export function Sheet({
  open,
  onClose,
  title,
  side = false,
  wide = false,
  children,
  layer = 'z-50',
}: {
  open: boolean;
  onClose(): void;
  title: string;
  side?: boolean;
  wide?: boolean;
  children: ReactNode;
  layer?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    const before = document.activeElement as HTMLElement | null;
    if (!ref.current?.contains(document.activeElement)) ref.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close.current();
      }
      if (e.key !== 'Tab') return;
      const all = [...ref.current!.querySelectorAll<HTMLElement>('button,input,select,textarea,a[href]')].filter((x) => x.offsetParent);
      const [first, last] = [all[0], all[all.length - 1]];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === ref.current)) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first?.focus();
      }
    };
    const el = ref.current;
    el?.addEventListener('keydown', key);
    return () => {
      el?.removeEventListener('keydown', key);
      before?.focus?.({ preventScroll: true });
    };
  }, [open]);

  return (
    <AnimatePresence>
      {open && (
        <div className={`fixed inset-0 ${layer} flex ${side ? 'items-end justify-end lg:items-stretch' : 'items-end justify-center md:items-center md:p-6'}`}>
          <motion.div
            className="absolute inset-0 bg-black/60"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            onClick={onClose}
          />
          <motion.div
            ref={ref}
            role="dialog"
            aria-modal="true"
            aria-label={title}
            tabIndex={-1}
            initial={{ y: 40, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 30, opacity: 0 }}
            transition={{ duration: 0.24, ease: [0.2, 0.8, 0.3, 1] }}
            className={`relative flex max-h-[92dvh] w-full flex-col rounded-t-2xl bg-panel pb-[env(safe-area-inset-bottom)] shadow-2xl ring-1 ring-line outline-none ${
              side ? 'lg:max-h-none lg:max-w-md lg:rounded-none' : `md:rounded-2xl ${wide ? 'md:max-w-3xl' : 'md:max-w-lg'}`
            }`}
          >
            <header className="flex items-center gap-3 py-3 pr-3 pl-6">
              <h2 className="min-w-0 flex-1 text-2xl">{title}</h2>
              <IconButton label="Fechar" onClick={onClose}>
                <X />
              </IconButton>
            </header>
            <div className="min-h-0 overflow-y-auto overscroll-contain px-6 pb-6">{children}</div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}

export function AskDialog() {
  const ask = ui.use((s) => s.ask);
  const [value, setValue] = useState('');
  const shown = useRef(ask);
  if (ask) shown.current = ask;
  const a = shown.current;
  useEffect(() => setValue(ask?.input?.value ?? ''), [ask]);
  return (
    <Sheet open={!!ask} onClose={() => ask?.resolve(false)} title={a?.title ?? ''} layer="z-[80]">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          ask?.resolve(ask.input ? value : true);
        }}
      >
        {a?.body && <div className="text-dim">{a.body}</div>}
        {a?.input && (
          <label className="mt-1 block text-sm text-dim">
            {a.input.label}
            <input
              autoFocus
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onFocus={(e) => e.target.select()}
              inputMode={/^\d+$/.test(a.input.value) ? 'numeric' : undefined}
              className="mt-1.5 h-13 w-full rounded-lg bg-bg px-4 text-lg text-ink ring-1 ring-line outline-none focus:ring-2 focus:ring-blue"
            />
          </label>
        )}
        <div className="mt-6 flex flex-wrap justify-end gap-3">
          <Button variant="quiet" onClick={() => ask?.resolve(false)}>
            {a?.cancel ?? 'Cancelar'}
          </Button>
          {a?.alternative && <Button onClick={() => ask?.resolve('alternativa')}>{a.alternative}</Button>}
          <Button type="submit" variant={a?.danger ? 'danger' : 'primary'}>
            {a?.confirm}
          </Button>
        </div>
      </form>
    </Sheet>
  );
}

export function Toasts() {
  const list = ui.use((s) => s.toasts);
  const icon = {
    info: <Info className="text-dim" />,
    ok: <CircleCheck className="text-gold" />,
    erro: <CircleAlert className="text-red-ink" />,
  };
  return (
    <div role="status" className="pointer-events-none fixed inset-x-0 bottom-24 z-[90] flex flex-col items-center gap-2 px-4">
      <AnimatePresence>
        {list.map((t) => (
          <motion.div
            key={t.id}
            layout
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            className="flex max-w-lg items-center gap-3 rounded-xl bg-raised px-5 py-3 shadow-xl ring-1 ring-line"
          >
            {icon[t.tone]}
            <span>{t.text}</span>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}

/** Logotipo do STARK COMICS, com brilho de neon. */
export function Logo({ className = '' }: { className?: string }) {
  return <img src={logo} alt="STARK COMICS" draggable={false} className={`drop-shadow-[0_0_14px_var(--glow)] ${className}`} />;
}

export function Empty({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="mx-auto max-w-md py-16 text-center">
      <h2 className="text-4xl">{title}</h2>
      <p className="mt-2 text-dim">{children}</p>
      {action && <div className="mt-6">{action}</div>}
    </div>
  );
}

import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Send, Share2 } from 'lucide-react';
import logoUrl from '../assets/logo.png';
import { RECAP_FIELDS, type RecapField } from '../../shared/social.js';
import { account, api } from '../cloud/account';
import { syncNow } from '../cloud/sync';
import { Button, Segmented, Sheet } from '../components/ui';
import { platform } from '../lib/platform';
import { settings } from '../lib/settings';
import { toast } from '../lib/ui-store';
import { buildRecap, recapView, shareValues, type Recap } from './data';

type Format = 'vertical' | 'quadrado';
const SIZE: Record<Format, [number, number]> = { vertical: [1080, 1920], quadrado: [1080, 1080] };
const COLORS: [string, string][] = [['#00c8ff', '#03131c'], ['#f0142f', '#ffffff'], ['#ffd23f', '#10131a'], ['#7a0fb0', '#ffffff'], ['#ffffff', '#10131a'], ['#ff2d8a', '#ffffff']];

let logo: Promise<HTMLImageElement> | undefined;
const loadLogo = () =>
  (logo ??= (async () => {
    const i = new Image();
    i.src = logoUrl;
    await i.decode();
    return i;
  })());

/** Desenha o cartão. Entram só as estatísticas escolhidas e, se quiser, o nome. */
async function draw(c: HTMLCanvasElement, r: Recap, fields: RecapField['id'][], format: Format, name: string) {
  const [W, H] = SIZE[format];
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;
  const display = (px: number) => `800 ${px}px "Saira Variable", sans-serif`;
  const sfx = (px: number) => `${px}px Bangers, sans-serif`;
  await Promise.all([document.fonts.load(sfx(80), 'Aç'), document.fonts.load(display(60), 'Aç'), document.fonts.load('600 40px "Hanken Grotesk Variable"', 'Aç'), document.fonts.load('700 40px "Comic Neue"', 'Aç')]);
  const mark = await loadLogo();

  const bg = g.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#0b2a55');
  bg.addColorStop(0.45, '#12072e');
  bg.addColorStop(1, '#4a0630');
  g.fillStyle = bg;
  g.fillRect(0, 0, W, H);
  g.save();
  g.translate(W * 0.5, H * 0.2);
  g.fillStyle = 'rgba(0,200,255,0.10)';
  for (let a = 0; a < 20; a++) {
    g.rotate((Math.PI * 2) / 20);
    g.beginPath();
    g.moveTo(0, 0);
    g.lineTo(H * 1.4, -H * 0.11);
    g.lineTo(H * 1.4, H * 0.11);
    g.fill();
  }
  g.restore();
  g.fillStyle = 'rgba(255,45,138,0.55)';
  for (let y = 0; y < H; y += 26)
    for (let x = 0; x < W; x += 26) {
      const t = x / W + y / H - 1.25;
      if (t > 0) {
        g.beginPath();
        g.arc(x + ((y / 26) % 2) * 13, y, Math.min(9, t * 16), 0, 7);
        g.fill();
      }
    }

  const pad = 70;
  let y = format === 'vertical' ? 130 : 56;
  const lw = format === 'vertical' ? 620 : 420;
  const lh = (lw * mark.height) / mark.width;
  g.save();
  g.shadowColor = '#00c8ff';
  g.shadowBlur = 40;
  g.drawImage(mark, pad, y, lw, lh);
  g.restore();
  y += lh + (format === 'vertical' ? 90 : 34);

  g.fillStyle = '#fff';
  g.textBaseline = 'alphabetic';
  const fit = (text: string, font: (px: number) => string, px: number, max: number) => {
    for (g.font = font(px); px > 18 && g.measureText(text).width > max; px -= 2) g.font = font(px - 2);
    return px;
  };
  g.fontStretch = 'extra-condensed';
  const head = 'MINHA SEMANA EM QUADRINHOS';
  const hp = fit(head, display, format === 'vertical' ? 110 : 84, W - pad * 2);
  y += hp * 0.8;
  g.fillText(head, pad, y);
  g.fontStretch = 'normal';
  y += format === 'vertical' ? 42 : 24;

  g.font = `700 ${format === 'vertical' ? 40 : 32}px "Comic Neue", sans-serif`;
  const cap = `${name ? `${name}, ` : ''}${r.label}`;
  const cw = g.measureText(cap).width + 48;
  const ch = format === 'vertical' ? 72 : 56;
  g.fillStyle = '#ffd23f';
  g.fillRect(pad, y, cw, ch);
  g.strokeStyle = '#10131a';
  g.lineWidth = 4;
  g.strokeRect(pad, y, cw, ch);
  g.fillStyle = '#10131a';
  g.fillText(cap, pad + 24, y + ch * 0.68);
  y += ch + (format === 'vertical' ? 70 : 34);

  // Quadros: textos longos ocupam a linha inteira; os outros, dois por linha.
  const values = shareValues(r);
  const items = RECAP_FIELDS.filter((f) => fields.includes(f.id) && values[f.id]);
  const rows: (typeof items)[] = [];
  for (const f of items.filter((f) => f.id !== 'titulo' && f.id !== 'estilo')) {
    const last = rows.at(-1);
    if (last && last.length < 2) last.push(f);
    else rows.push([f]);
  }
  for (const f of items.filter((f) => f.id === 'titulo' || f.id === 'estilo')) rows.push([f]);
  const gap = 18;
  const foot = format === 'vertical' ? 130 : 60;
  const rh = Math.min(format === 'vertical' ? 300 : 210, (H - y - foot - gap * (rows.length - 1)) / Math.max(1, rows.length));
  let n = 0;
  for (const row of rows) {
    const cut = row.length === 2 ? 46 : 0;
    const w = (W - pad * 2 - gap) / 2;
    row.forEach((f, i) => {
      const [fill, ink] = COLORS[n++ % COLORS.length];
      const x0 = pad + (i ? w + gap : 0);
      const x1 = row.length === 1 ? W - pad : x0 + w;
      g.fillStyle = fill;
      g.beginPath();
      g.moveTo(x0 + (i ? cut / 2 : 0), y);
      g.lineTo(x1 + (i || !cut ? 0 : cut / 2), y);
      g.lineTo(x1 - (i || !cut ? 0 : cut / 2), y + rh);
      g.lineTo(x0 - (i ? cut / 2 : 0), y + rh);
      g.fill();
      g.fillStyle = ink;
      const max = x1 - x0 - 90;
      const label = Math.max(24, Math.min(38, rh * 0.17));
      const px = fit(values[f.id]!, sfx, Math.min(150, rh * 0.56), max);
      g.fillText(values[f.id]!, x0 + 36, y + rh - label * 1.9);
      void px;
      g.font = `600 ${label}px "Hanken Grotesk Variable", sans-serif`;
      g.fillText(f.label, x0 + 36, y + rh - label * 0.75);
    });
    y += rh + gap;
  }
}

export function ShareSheet() {
  const week = recapView.use((s) => s.sharing);
  return (
    <Sheet open={!!week} onClose={() => recapView.set({ sharing: undefined })} title="Compartilhar retrospectiva" wide layer="z-[75]">
      {week && <Composer key={week} week={week} />}
    </Sheet>
  );
}

function Composer({ week }: { week: string }) {
  const r = useMemo(() => buildRecap(week), [week]);
  const me = account.use((a) => a.me);
  const values = useMemo(() => shareValues(r), [r]);
  const [format, setFormat] = useState<Format>('vertical');
  // O título da HQ revela o que você lê: começa desmarcado.
  const [fields, setFields] = useState<RecapField['id'][]>(['tempo', 'paginas', 'concluidos', 'sequencia', 'dia', 'estilo'].filter((f) => values[f as RecapField['id']]) as RecapField['id'][]);
  const [signed, setSigned] = useState(false);
  const [published, setPublished] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const name = signed ? (me ? `@${me.username}` : settings.get().userName) : '';
  useEffect(() => {
    if (canvas.current) void draw(canvas.current, r, fields, format, name);
  }, [r, fields, format, name]);

  const file = async () => {
    const blob = await new Promise<Blob>((ok, no) => canvas.current!.toBlob((b) => (b ? ok(b) : no(new Error('Não consegui gerar a imagem.'))), 'image/png'));
    return new File([blob], `stark-recap-${week}-${format}.png`, { type: 'image/png' });
  };
  const canShare = !platform.artifact && !!navigator.canShare?.({ files: [new File([''], 'a.png', { type: 'image/png' })] });
  const run = (f: () => Promise<unknown>) => () => void f().catch((e) => e.name !== 'AbortError' && toast(e.message, 'erro'));

  return (
    <div className="grid gap-7 md:grid-cols-[1fr_1.1fr]">
      <canvas ref={canvas} aria-label="Prévia da imagem" className="mx-auto max-h-[58dvh] max-w-full rounded-lg shadow-2xl" />
      <div>
        <Segmented<Format> label="Formato" value={format} onChange={setFormat} options={[{ value: 'vertical', label: 'Vertical 9:16' }, { value: 'quadrado', label: 'Quadrado' }]} />
        <p className="mt-5 mb-1 font-semibold">O que mostrar</p>
        <div>
          {RECAP_FIELDS.filter((f) => values[f.id]).map((f) => (
            <label key={f.id} className="flex min-h-11 items-center gap-4">
              <input type="checkbox" checked={fields.includes(f.id)} onChange={() => setFields((l) => (l.includes(f.id) ? l.filter((x) => x !== f.id) : [...l, f.id]))} className="size-6 accent-[var(--blue)]" />
              <span className="flex-1">{f.label}</span>
              <span className="max-w-36 truncate text-dim">{values[f.id]}</span>
            </label>
          ))}
          {(me || settings.get().userName) && (
            <label className="flex min-h-11 items-center gap-4 border-t border-line">
              <input type="checkbox" checked={signed} onChange={() => setSigned(!signed)} className="size-6 accent-[var(--blue)]" /> Assinar com {me ? `@${me.username}` : settings.get().userName}
            </label>
          )}
        </div>
        <div className="mt-5 grid gap-3">
          {canShare && (
            <Button variant="primary" className="mx-1" disabled={!fields.length} onClick={run(async () => navigator.share({ files: [await file()] }))}>
              <Share2 size={19} /> Enviar para um app
            </Button>
          )}
          <Button variant={canShare ? 'secondary' : 'primary'} className={canShare ? '' : 'mx-1'} disabled={!fields.length} onClick={run(async () => { const f = await file(); if ((await platform.saveFile(f.name, f)) === 'salvo') toast('Imagem salva.', 'ok'); })}>
            <Download size={19} /> Salvar imagem
          </Button>
          {me && (
            <Button
              disabled={!fields.length || published}
              onClick={run(async () => {
                await syncNow();
                await api('PUT', `retrospectivas/${week}`, { fields });
                setPublished(true);
                toast('Seus amigos já podem ver.', 'ok');
              })}
            >
              <Send size={19} /> {published ? 'Publicada no feed' : 'Publicar para amigos'}
            </Button>
          )}
        </div>
        {me && <p className="mt-3 text-sm text-dim">No feed, os números são recalculados pelo servidor. {!me.privacy.titles && fields.includes('titulo') && 'O nome da HQ não aparece lá: sua privacidade está escondendo títulos.'}</p>}
      </div>
    </div>
  );
}

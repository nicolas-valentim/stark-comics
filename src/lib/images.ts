import type { PageDim } from './db';

const PAGE = /\.(jpe?g|jfif|png|webp|gif|bmp|avif)$/i;
const JUNK = /(^|\/)(__MACOSX|\.)|(^|\/)thumbs\.db$/i;

export const isPageName = (name: string) => {
  const n = name.replaceAll('\\', '/');
  return PAGE.test(n) && !JUNK.test(n);
};

const collator = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' });

export const naturalCompare = (a: string, b: string) => {
  const pa = a.replaceAll('\\', '/').split('/');
  const pb = b.replaceAll('\\', '/').split('/');
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if (pa[i] === undefined) return -1;
    if (pb[i] === undefined) return 1;
    const c = collator.compare(pa[i], pb[i]);
    if (c) return c;
  }
  return 0;
};

/** Ordena as páginas; um arquivo chamado "capa" ou "cover" vai para a frente. */
export function orderPages(names: string[]) {
  const sorted = [...names].sort(naturalCompare);
  const covers = sorted.filter((n) =>
    /^(front[ _-]?)?(capa|cover)([ _-]?\d*)?\.[a-z]+$/i.test(n.replaceAll('\\', '/').split('/').pop()!),
  );
  if (covers.length === 1) return [covers[0], ...sorted.filter((n) => n !== covers[0])];
  return sorted;
}

export function sniffMime(b: Uint8Array): string | null {
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e) return 'image/png';
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif';
  if (b[0] === 0x42 && b[1] === 0x4d) return 'image/bmp';
  const tag = (o: number) => String.fromCharCode(...b.subarray(o, o + 4));
  if (tag(0) === 'RIFF' && tag(8) === 'WEBP') return 'image/webp';
  if (tag(4) === 'ftyp' && /avi[fs]/.test(tag(8))) return 'image/avif';
  return null;
}

/** Lê largura e altura direto do cabeçalho, sem decodificar a imagem inteira. */
export function readDims(b: Uint8Array): PageDim | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  try {
    switch (sniffMime(b)) {
      case 'image/png':
        return { w: v.getUint32(16), h: v.getUint32(20) };
      case 'image/gif':
        return { w: v.getUint16(6, true), h: v.getUint16(8, true) };
      case 'image/jpeg': {
        let o = 2;
        let rotated = false;
        while (o < b.length - 9) {
          if (b[o] !== 0xff) {
            o++;
            continue;
          }
          const m = b[o + 1];
          if (m === 0xff || m === 0 || (m >= 0xd0 && m <= 0xd9)) {
            o += m === 0xff ? 1 : 2;
            continue;
          }
          const len = v.getUint16(o + 2);
          if (m === 0xe1 && String.fromCharCode(...b.subarray(o + 4, o + 8)) === 'Exif')
            rotated = exifRotated(v, o + 10);
          if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
            const h = v.getUint16(o + 5);
            const w = v.getUint16(o + 7);
            return rotated ? { w: h, h: w } : { w, h };
          }
          o += 2 + len;
        }
        return null;
      }
      case 'image/webp': {
        const kind = String.fromCharCode(...b.subarray(12, 16));
        if (kind === 'VP8X')
          return {
            w: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)),
            h: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)),
          };
        if (kind === 'VP8L') {
          const n = v.getUint32(21, true);
          return { w: 1 + (n & 0x3fff), h: 1 + ((n >> 14) & 0x3fff) };
        }
        return { w: v.getUint16(26, true) & 0x3fff, h: v.getUint16(28, true) & 0x3fff };
      }
    }
  } catch {
    /* cabeçalho truncado */
  }
  return null;
}

function exifRotated(v: DataView, base: number) {
  const le = v.getUint16(base) === 0x4949;
  const ifd = base + v.getUint32(base + 4, le);
  const n = v.getUint16(ifd, le);
  for (let i = 0; i < n; i++) {
    const e = ifd + 2 + i * 12;
    if (v.getUint16(e, le) === 0x0112) return v.getUint16(e + 8, le) >= 5;
  }
  return false;
}

/** Reduz uma imagem, limitando o maior lado (ou a largura) a um tamanho. */
export async function shrink(
  blob: Blob,
  opts: { width?: number; longest?: number; type?: string; quality?: number },
): Promise<Blob> {
  const bmp = await createImageBitmap(blob);
  const k = Math.min(
    1,
    opts.width ? opts.width / bmp.width : 1,
    opts.longest ? opts.longest / Math.max(bmp.width, bmp.height) : 1,
  );
  const c = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * k)), Math.max(1, Math.round(bmp.height * k)));
  const g = c.getContext('2d')!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  return c.convertToBlob({ type: opts.type ?? 'image/webp', quality: opts.quality ?? 0.82 });
}

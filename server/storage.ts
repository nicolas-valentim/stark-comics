/** Armazenamento de objetos: S3 (AWS, Cloudflare R2, Backblaze B2, MinIO...) ou uma pasta do servidor. */
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { AwsClient } from 'aws4fetch';
import { dataDir } from './db.js';
import type { Env } from './providers.js';

export interface Storage {
  kind: 's3' | 'pasta';
  put(key: string, data: Uint8Array, mime: string): Promise<void>;
  /** Devolve um trecho do objeto; `end` é inclusivo. */
  read(key: string, start: number, end: number): Promise<ReadableStream>;
  get(key: string): Promise<Uint8Array | null>;
  remove(key: string): Promise<void>;
  begin(key: string): Promise<string>;
  part(key: string, id: string, n: number, data: Uint8Array): Promise<string>;
  finish(key: string, id: string, parts: { n: number; etag: string }[]): Promise<void>;
  abort(key: string, id: string): Promise<void>;
  /** Presente quando o navegador pode falar direto com o armazenamento, sem gastar o tráfego do servidor. */
  direct?: Direct;
}

/** Endereços assinados: valem para um só objeto e vencem em minutos. As chaves nunca saem do servidor. */
export interface Direct {
  signPart(key: string, id: string, n: number): Promise<string>;
  signRead(key: string): Promise<string>;
  /** O que o armazenamento de fato recebeu: o servidor não confia no que o navegador diz. */
  listParts(key: string, id: string): Promise<{ n: number; size: number; etag: string }[]>;
}

const LINK_SECONDS = 900;

function folder(root: string): Storage {
  const objects = join(root, 'objetos');
  const pending = join(root, 'envios');
  const at = (key: string) => {
    if (!/^[\w./-]+$/.test(key) || key.includes('..')) throw new Error('chave inválida');
    return join(objects, key);
  };
  const dirOf = (id: string) => {
    if (!/^[\w-]+$/.test(id)) throw new Error('envio inválido');
    return join(pending, id);
  };
  return {
    kind: 'pasta',
    async put(key, data) {
      await mkdir(dirname(at(key)), { recursive: true });
      await writeFile(at(key), data);
    },
    async read(key, start, end) {
      await stat(at(key));
      return Readable.toWeb(createReadStream(at(key), { start, end })) as ReadableStream;
    },
    get: (key) => readFile(at(key)).catch(() => null),
    remove: (key) => rm(at(key), { force: true }),
    async begin() {
      const id = crypto.randomUUID();
      await mkdir(dirOf(id), { recursive: true });
      return id;
    },
    async part(_, id, n, data) {
      await mkdir(dirOf(id), { recursive: true });
      await writeFile(join(dirOf(id), String(n)), data);
      return String(n);
    },
    async finish(key, id, parts) {
      const whole = join(dirOf(id), 'inteiro');
      await rm(whole, { force: true });
      for (const p of parts) await appendFile(whole, await readFile(join(dirOf(id), String(p.n))));
      await mkdir(dirname(at(key)), { recursive: true });
      await rename(whole, at(key));
      await rm(dirOf(id), { recursive: true, force: true });
    },
    abort: (_, id) => rm(dirOf(id), { recursive: true, force: true }),
  };
}

async function s3(env: Env): Promise<Storage> {
  const region = env.S3_REGION || 'auto';
  const aws = new AwsClient({
    accessKeyId: env.S3_ACCESS_KEY_ID!,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY!,
    region,
    service: 's3',
    retries: 3,
  });
  const base = `${(env.S3_ENDPOINT || `https://s3.${region}.amazonaws.com`).replace(/\/$/, '')}/${env.S3_BUCKET}`;
  const call = async (method: string, path: string, init: { body?: BodyInit; headers?: Record<string, string> } = {}, ok = [200, 204]) => {
    const res = await aws.fetch(`${base}/${path}`, { method, ...init });
    if (!ok.includes(res.status)) throw new Error(`S3 ${method} respondeu ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return res;
  };
  const tag = (xml: string, name: string) => xml.match(new RegExp(`<${name}>([^<]+)</${name}>`))?.[1];
  const bytes = (d: Uint8Array) => d as Uint8Array<ArrayBuffer>;
  const signed = async (method: string, path: string) => {
    const url = new URL(`${base}/${path}`);
    url.searchParams.set('X-Amz-Expires', String(LINK_SECONDS));
    return (await aws.sign(url.toString(), { method, aws: { signQuery: true } })).url;
  };
  const direct: Direct = {
    signPart: (key, id, n) => signed('PUT', `${key}?partNumber=${n}&uploadId=${encodeURIComponent(id)}`),
    signRead: (key) => signed('GET', key),
    async listParts(key, id) {
      const out: { n: number; size: number; etag: string }[] = [];
      for (let after = ''; ; ) {
        const xml = await (await call('GET', `${key}?uploadId=${encodeURIComponent(id)}${after && `&part-number-marker=${after}`}`)).text();
        for (const [, p] of xml.matchAll(/<Part>([\s\S]*?)<\/Part>/g))
          out.push({ n: Number(tag(p, 'PartNumber')), size: Number(tag(p, 'Size')), etag: tag(p, 'ETag') ?? '' });
        const next = tag(xml, 'NextPartNumberMarker');
        if (tag(xml, 'IsTruncated') !== 'true' || !next || next === after) return out;
        after = next;
      }
    },
  };

  /** Autoriza este site no armazenamento e confere, como o navegador faria, se a autorização vale. */
  async function allowBrowser(): Promise<boolean> {
    const origin = env.PUBLIC_URL || env.RENDER_EXTERNAL_URL;
    if (env.S3_DIRECT === '0' || !origin) return false;
    const site = new URL(origin).origin;
    const probe = async () => {
      const r = await fetch(`${base}/u/teste`, {
        method: 'OPTIONS',
        headers: { origin: site, 'access-control-request-method': 'PUT', 'access-control-request-headers': 'content-type' },
        signal: AbortSignal.timeout(8000),
      });
      return r.ok && ['*', site].includes(r.headers.get('access-control-allow-origin') ?? '');
    };
    try {
      const body = `<CORSConfiguration><CORSRule><AllowedOrigin>${site}</AllowedOrigin><AllowedMethod>GET</AllowedMethod><AllowedMethod>PUT</AllowedMethod><AllowedHeader>*</AllowedHeader><MaxAgeSeconds>3600</MaxAgeSeconds></CORSRule></CORSConfiguration>`;
      await call('PUT', '?cors=', { body, headers: { 'content-md5': createHash('md5').update(body).digest('base64') } });
    } catch (e) {
      console.warn(`Armazenamento: não consegui configurar o CORS (${(e as Error).message}).`);
    }
    for (let i = 0; i < 3; i++) {
      if (await probe().catch(() => false)) return true;
      await new Promise((ok) => setTimeout(ok, 1500));
    }
    console.warn('Armazenamento: sem CORS para este endereço; os arquivos vão passar pelo servidor.');
    return false;
  }

  return {
    kind: 's3',
    direct: (await allowBrowser()) ? direct : undefined,
    put: async (key, data, mime) => void (await call('PUT', key, { body: bytes(data), headers: { 'content-type': mime } })),
    read: async (key, start, end) => (await call('GET', key, { headers: { range: `bytes=${start}-${end}` } }, [200, 206])).body!,
    async get(key) {
      const r = await call('GET', key, {}, [200, 404]);
      return r.status === 404 ? null : new Uint8Array(await r.arrayBuffer());
    },
    remove: async (key) => void (await call('DELETE', key, {}, [200, 204, 404])),
    async begin(key) {
      const id = tag(await (await call('POST', `${key}?uploads=`)).text(), 'UploadId');
      if (!id) throw new Error('O S3 não abriu o envio em partes.');
      return id;
    },
    async part(key, id, n, data) {
      const r = await call('PUT', `${key}?partNumber=${n}&uploadId=${encodeURIComponent(id)}`, { body: bytes(data) });
      return r.headers.get('etag') ?? '';
    },
    async finish(key, id, parts) {
      const body = `<CompleteMultipartUpload>${parts.map((p) => `<Part><PartNumber>${p.n}</PartNumber><ETag>${p.etag}</ETag></Part>`).join('')}</CompleteMultipartUpload>`;
      const text = await (await call('POST', `${key}?uploadId=${encodeURIComponent(id)}`, { body })).text();
      // O S3 pode responder 200 com um erro no corpo.
      if (text.includes('<Error>')) throw new Error(`S3 não concluiu o envio: ${text.slice(0, 200)}`);
    },
    abort: async (key, id) => void (await call('DELETE', `${key}?uploadId=${encodeURIComponent(id)}`, {}, [200, 204, 404])),
  };
}

export async function openStorage(env: Env): Promise<Storage> {
  if (!env.S3_BUCKET) return folder(dataDir(env));
  if (!env.S3_ACCESS_KEY_ID || !env.S3_SECRET_ACCESS_KEY) throw new Error('S3_BUCKET exige S3_ACCESS_KEY_ID e S3_SECRET_ACCESS_KEY.');
  return s3(env);
}

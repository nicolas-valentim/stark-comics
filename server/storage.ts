/** Armazenamento de objetos: S3 (AWS, Cloudflare R2, Backblaze B2, MinIO...) ou uma pasta do servidor. */
import { createReadStream } from 'node:fs';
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
}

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

function s3(env: Env): Storage {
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
  return {
    kind: 's3',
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

export function openStorage(env: Env): Storage {
  if (!env.S3_BUCKET) return folder(dataDir(env));
  if (!env.S3_ACCESS_KEY_ID || !env.S3_SECRET_ACCESS_KEY) throw new Error('S3_BUCKET exige S3_ACCESS_KEY_ID e S3_SECRET_ACCESS_KEY.');
  return s3(env);
}

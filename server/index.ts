/** Servidor de produção: entrega o app (pasta dist), a API do J.A.R.V.I.S. e a de contas. */
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { Readable } from 'node:stream';
import { createApp, openServices } from './app.js';
import { authenticate } from './auth.js';
import { createJarvis } from './core.js';

const PORT = Number(process.env.PORT) || 8787;
const ROOT = join(process.cwd(), 'dist');
const jarvis = createJarvis(process.env);

const services = process.env.ACCOUNTS === '0' ? null : await openServices(process.env);
const app = services && createApp(services);

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json',
};

// O navegador só pode falar com este servidor e, se houver, com o armazenamento dos quadrinhos.
const STORAGE = services?.storage.direct && process.env.S3_ENDPOINT ? ` ${new URL(process.env.S3_ENDPOINT).origin}` : '';

const SECURITY = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'content-security-policy':
    `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self' data:; connect-src 'self' blob: https://pt.wikipedia.org https://en.wikipedia.org${STORAGE}; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
};

const MAX_BODY = 9 * 1024 * 1024; // uma parte de envio (8 MiB) com folga

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname.startsWith('/api/')) {
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      for await (const c of req) {
        size += c.length;
        if (size > MAX_BODY) {
          res.writeHead(413, { connection: 'close' }).end();
          return;
        }
        chunks.push(c);
      }
    } catch {
      return; // conexão interrompida no meio do envio
    }
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
    // Atrás de um proxy (Render, Railway...), defina TRUST_PROXY=1 para limitar por visitante.
    const forwarded = process.env.TRUST_PROXY ? headers.get('x-forwarded-for')?.split(',').at(-1)?.trim() : '';
    if (!process.env.TRUST_PROXY) for (const h of ['x-forwarded-host', 'x-forwarded-proto']) headers.delete(h);
    const ip = forwarded || req.socket.remoteAddress || '?';
    const request = new Request(`http://localhost${url.pathname}${url.search}`, {
      method: req.method,
      headers,
      body: chunks.length && req.method !== 'GET' && req.method !== 'HEAD' ? Buffer.concat(chunks) : undefined,
    });
    const out =
      url.pathname === '/api/jarvis'
        ? await jarvis(request, ip, async () => (services ? ((await authenticate(services, request))?.user.id ?? null) : null))
        : app
          ? await app(request, ip)
          : Response.json({ accounts: false }, { status: url.pathname === '/api/config' ? 200 : 404 });
    res.writeHead(out.status, Object.fromEntries(out.headers));
    if (out.body) Readable.fromWeb(out.body as never).on('error', () => res.destroy()).pipe(res);
    else res.end();
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') return void res.writeHead(405).end();
  let path: string;
  try {
    path = normalize(join(ROOT, decodeURIComponent(url.pathname)));
  } catch {
    return void res.writeHead(400).end();
  }
  if (path !== ROOT && !path.startsWith(ROOT + sep)) return void res.writeHead(403).end();
  if (url.pathname.endsWith('/')) path = join(ROOT, 'index.html');
  try {
    const s = await stat(path);
    if (!s.isFile()) throw new Error();
    res.writeHead(200, {
      ...SECURITY,
      'content-type': TYPES[extname(path)] ?? 'application/octet-stream',
      'content-length': s.size,
      'cache-control': url.pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    if (req.method === 'HEAD') res.end();
    else createReadStream(path).pipe(res);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Não encontrado');
  }
});

server.listen(PORT, () => {
  console.log(`STARK COMICS em http://localhost:${PORT}`);
  console.log(
    services
      ? `Contas: banco ${services.db.kind === 'postgres' ? 'PostgreSQL' : 'embutido (pasta data)'}, arquivos em ${services.storage.kind === 's3' ? `S3${services.storage.direct ? ' (direto do navegador)' : ''}` : 'pasta data'}, e-mail ${services.mail ? 'ligado' : 'desligado (defina SMTP_URL ou BREVO_API_KEY para recuperar senhas)'}.`
      : 'Contas: desligadas.',
  );
  console.log(process.env.AI_API_KEY ? 'J.A.R.V.I.S.: IA configurada.' : 'J.A.R.V.I.S.: modo limitado (sem AI_API_KEY).');
  if (process.env.AI_API_KEY && !process.env.JARVIS_ACCESS_CODE)
    console.warn('Aviso: sem JARVIS_ACCESS_CODE, qualquer pessoa com o endereço pode usar a sua chave.');
});

for (const signal of ['SIGTERM', 'SIGINT'] as const)
  process.once(signal, () => {
    server.close();
    server.closeAllConnections();
    void Promise.resolve(services?.db.close()).finally(() => process.exit(0));
  });

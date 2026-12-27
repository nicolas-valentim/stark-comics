/** API de contas, nuvem e amigos. Toda rota exige sessão, menos as marcadas como públicas. */
import type { ServerConfig } from '../shared/social.js';
import * as auth from './auth.js';
import { openDB } from './db.js';
import { ApiError, json, limit, sameOrigin, type Ctx, type Services } from './http.js';
import * as library from './library.js';
import { openMailer } from './mail.js';
import type { Env } from './providers.js';
import * as social from './social.js';
import { openStorage } from './storage.js';

type Route = [method: string, path: RegExp, handler: (c: Ctx) => Promise<Response>, access?: 'publica'];
const NAME = '([A-Za-z0-9_.]{3,20})';
const ID = '([A-Za-z0-9_-]{4,40})';
const at = (p: string) => new RegExp(`^/api/${p}$`);

const ROUTES: Route[] = [
  ['POST', at('auth/cadastro'), auth.register, 'publica'],
  ['POST', at('auth/entrar'), auth.login, 'publica'],
  ['POST', at('auth/esqueci'), auth.forgot, 'publica'],
  ['POST', at('auth/nova-senha'), auth.reset, 'publica'],
  ['POST', at('auth/sair'), auth.logout],
  ['GET', at('eu'), auth.me],
  ['PATCH', at('eu'), auth.updateMe],
  ['DELETE', at('eu'), auth.deleteMe],
  ['PUT', at('eu/avatar'), auth.putAvatar],
  ['POST', at('eu/senha'), auth.changePassword],
  ['GET', at('eu/dados'), auth.exportData],
  ['GET', at('eu/aparelhos'), auth.devices],
  ['DELETE', at(`eu/aparelhos/${ID}`), auth.dropDevice],
  ['POST', at('sync'), library.sync],
  ['POST', at(`hqs/${ID}/envio`), library.beginUpload],
  ['PUT', at(`envios/${ID}/(\\d{1,5})`), library.putPart],
  ['POST', at(`envios/${ID}/(\\d{1,5})/link`), library.partLink],
  ['POST', at(`envios/${ID}/concluir`), library.finishUpload],
  ['DELETE', at(`envios/${ID}`), library.cancelUpload],
  ['GET', at(`hqs/${ID}/link`), library.fileLink],
  ['GET', at(`hqs/${ID}/arquivo`), library.getFile],
  ['GET', at(`hqs/${ID}/capa`), library.getCover],
  ['PUT', at(`hqs/${ID}/capa`), library.putCover],
  ['GET', at('leitores'), social.find],
  ['GET', at(`leitores/${NAME}`), social.profile],
  ['GET', at(`leitores/${NAME}/avatar`), social.avatar],
  ['GET', at('amigos'), social.friends],
  ['POST', at('amigos'), social.befriend],
  ['POST', at(`amigos/${NAME}/aceitar`), social.accept],
  ['DELETE', at(`amigos/${NAME}`), social.unfriend],
  ['GET', at('bloqueios'), social.blocks],
  ['PUT', at(`bloqueios/${NAME}`), social.block],
  ['DELETE', at(`bloqueios/${NAME}`), social.unblock],
  ['POST', at('denuncias'), social.report],
  ['GET', at('retrospectivas'), social.myRecaps],
  ['PUT', at('retrospectivas/(\\d{4}-\\d\\d-\\d\\d)'), social.publishRecap],
  ['DELETE', at('retrospectivas/(\\d{4}-\\d\\d-\\d\\d)'), social.unpublishRecap],
  ['GET', at('feed'), social.feed],
  ['DELETE', at(`feed/${ID}`), social.removeActivity],
  ['PUT', at(`feed/${ID}/reacao`), social.react],
  ['GET', at('notificacoes'), social.notifications],
  ['POST', at('notificacoes/lidas'), social.readNotifications],
];

export async function openServices(env: Env): Promise<Services> {
  // Hospedagem sem disco: melhor não subir do que aceitar contas que sumiriam no próximo reinício.
  if (env.REQUIRE_PERSISTENT === '1' && !(env.DATABASE_URL && env.S3_BUCKET))
    throw new Error('Defina DATABASE_URL e S3_BUCKET: esta hospedagem não tem disco permanente.');
  const mb = (v: string | undefined, d: number) => (Number(v) > 0 ? Number(v) : d) * 1024 * 1024;
  return {
    env,
    db: await openDB(env),
    storage: await openStorage(env),
    mail: await openMailer(env),
    quota: mb(env.STORAGE_QUOTA_MB, 5120),
    total: Number(env.STORAGE_TOTAL_MB) > 0 ? mb(env.STORAGE_TOTAL_MB, 0) : 0,
    maxFile: mb(env.MAX_FILE_MB, 1024),
  };
}

export function createApp(s: Services) {
  const config: ServerConfig = { accounts: true, email: !!s.mail, signupCode: !!s.env.SIGNUP_CODE, quota: s.quota, maxFile: s.maxFile };
  void library.cleanUploads(s).catch(() => {});
  setInterval(() => void library.cleanUploads(s).catch(() => {}), 864e5).unref();

  return async function handle(req: Request, ip: string): Promise<Response> {
    const url = new URL(req.url);
    try {
      if (url.pathname === '/api/config') return json(config);
      const found = ROUTES.map((r) => ({ r, m: url.pathname.match(r[1]) })).filter((x) => x.m);
      const hit = found.find((x) => x.r[0] === req.method);
      if (!hit) throw new ApiError(found.length ? 405 : 404, 'Endereço não encontrado.');
      if (!sameOrigin(req, s.env)) throw new ApiError(403, 'Origem não autorizada.');
      limit(`ip:${ip}`, 1200, 6e4);
      const session = await auth.authenticate(s, req);
      if (!session && hit.r[3] !== 'publica') throw new ApiError(401, 'Entre na sua conta para continuar.');
      const res = await hit.r[2]({
        ...s,
        req,
        url,
        ip,
        params: hit.m!.slice(1),
        user: session?.user as Ctx['user'],
        sessionId: session?.sessionId ?? '',
        async body() {
          try {
            const b = await req.json();
            if (b && typeof b === 'object' && !Array.isArray(b)) return b as Record<string, unknown>;
          } catch {
            /* abaixo */
          }
          throw new ApiError(400, 'Pedido inválido.');
        },
      });
      if (session?.renew && !res.headers.has('set-cookie')) res.headers.set('set-cookie', session.renew);
      return res;
    } catch (e) {
      if (e instanceof ApiError) return json({ error: e.message, ...e.extra }, e.status);
      console.error(`${req.method} ${url.pathname}:`, e);
      return json({ error: 'O servidor não conseguiu concluir o pedido.' }, 500);
    }
  };
}

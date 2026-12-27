/**
 * Tarefas do administrador, no servidor:
 *   npm run migrate                      aplica as migrações
 *   npm run reset-link -- email          cria um link de nova senha (vale 1 hora)
 *   npm run reports                      lista as denúncias
 * Com o banco embutido, pare o servidor antes: ele aceita um processo por vez.
 */
import { openServices } from './app.js';
import { createResetLink } from './auth.js';

const [task, arg] = process.argv.slice(2);
const s = await openServices(process.env);
if (task === 'migrate') console.log('Banco atualizado.');
else if (task === 'reset-link' && arg) {
  const [u] = await s.db.query('select id from users where email = $1 or username = $1', [arg.toLowerCase().replace(/^@/, '')]);
  console.log(u ? await createResetLink(s, u.id, process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || 'http://localhost:8787') : 'Conta não encontrada.');
} else if (task === 'reports') {
  const rows = await s.db.query('select r.created_at, a.username as quem, b.username as denunciado, r.reason, r.details from reports r left join users a on a.id = r.reporter left join users b on b.id = r.reported order by r.created_at desc limit 200');
  console.table(rows.map((r) => ({ ...r, created_at: new Date(r.created_at).toLocaleString('pt-BR') })));
} else console.log('Uso: migrate | reset-link <email ou @usuario> | reports');
await s.db.close();

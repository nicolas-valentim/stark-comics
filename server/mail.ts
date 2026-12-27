import type { Env } from './providers.js';

export interface Mailer {
  send(to: string, subject: string, text: string): Promise<void>;
}

/** SMTP comum (Gmail com senha de app, Resend, Brevo, SES...). Sem SMTP_URL, o servidor não envia e-mails. */
export async function openMailer(env: Env): Promise<Mailer | null> {
  // Algumas hospedagens grátis bloqueiam as portas de SMTP; o Brevo também aceita envio por HTTPS.
  if (env.BREVO_API_KEY && env.MAIL_FROM)
    return {
      async send(to, subject, text) {
        const r = await fetch('https://api.brevo.com/v3/smtp/email', {
          method: 'POST',
          headers: { 'api-key': env.BREVO_API_KEY!, 'content-type': 'application/json' },
          body: JSON.stringify({ sender: { name: 'STARK COMICS', email: env.MAIL_FROM }, to: [{ email: to }], subject, textContent: text }),
          signal: AbortSignal.timeout(15_000),
        });
        if (!r.ok) throw new Error(`Brevo respondeu ${r.status}`);
      },
    };
  if (!env.SMTP_URL) return null;
  const { createTransport } = await import('nodemailer');
  const t = createTransport(env.SMTP_URL);
  const from = env.MAIL_FROM || `STARK COMICS <${decodeURIComponent(new URL(env.SMTP_URL).username)}>`;
  return { send: async (to, subject, text) => void (await t.sendMail({ from, to, subject, text })) };
}

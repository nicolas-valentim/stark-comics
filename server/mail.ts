import type { Env } from './providers.js';

export interface Mailer {
  send(to: string, subject: string, text: string): Promise<void>;
}

/** SMTP comum (Gmail com senha de app, Resend, Brevo, SES...). Sem SMTP_URL, o servidor não envia e-mails. */
export async function openMailer(env: Env): Promise<Mailer | null> {
  if (!env.SMTP_URL) return null;
  const { createTransport } = await import('nodemailer');
  const t = createTransport(env.SMTP_URL);
  const from = env.MAIL_FROM || `STARK COMICS <${decodeURIComponent(new URL(env.SMTP_URL).username)}>`;
  return { send: async (to, subject, text) => void (await t.sendMail({ from, to, subject, text })) };
}

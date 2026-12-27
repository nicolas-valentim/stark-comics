/** A mesma API como função da Vercel. */
import { createJarvis } from '../server/core.js';

const jarvis = createJarvis(process.env);
const run = (req: Request) => jarvis(req, req.headers.get('x-real-ip') ?? '?');

export const GET = run;
export const POST = run;

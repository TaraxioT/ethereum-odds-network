// Lets a Node script import Worker modules that reference `cloudflare:workers` (only for its DurableObject base).
import { register } from 'node:module';
const stub = 'data:text/javascript,export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }; export const env = {}; export const exports = {};';
register(`data:text/javascript,${encodeURIComponent(`export async function resolve(s, c, n) { return s === 'cloudflare:workers' ? { url: ${JSON.stringify(stub)}, shortCircuit: true } : n(s, c); }`)}`);

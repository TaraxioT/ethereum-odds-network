// Check a deployed (or local) Worker's /api/health and exit non-zero if the
// shape is wrong or a dependency is down.
// Usage: node scripts/check-health.ts [baseUrl]   (default http://localhost:5173)

export {};

const base = process.argv[2] ?? 'http://localhost:5173';
const res = await fetch(new URL('/api/health', base));
const body = (await res.json()) as Record<string, unknown>;
console.log(JSON.stringify(body, null, 2));

const problems: string[] = [];
if (res.status !== 200) problems.push(`status ${res.status}`);
for (const key of ['ok', 'commit', 'data', 'network', 'chainId', 'contracts', 'ensParent', 'rpcBlock', 'hermes']) {
  if (!(key in body)) problems.push(`missing ${key}`);
}
if (typeof body.rpcBlock !== 'number') problems.push('RPC did not answer (rpcBlock is null)');
if (body.hermes !== true) problems.push('Hermes not reachable (check PYTH_API_KEY)');

if (problems.length) {
  console.error(`health check failed: ${problems.join('; ')}`);
  process.exit(1);
}
console.log('health check passed');

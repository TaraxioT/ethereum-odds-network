// What the composer should ask when it opens as a challenge: the challenged agent's own job, or the
// title's question, instead of always head-to-head. Read from ?template=&feed=&a=&b= or worked out here.

import { feedByLabel } from '../../core/feeds';
import type { AgentJob, QuestionKind } from '../../core/jobs';
import { TEMPLATE_IDS, type TemplateId } from '../../core/types';

export interface Preset {
  template: TemplateId;
  /** Feed symbol ("ETH/USD") for one-asset templates. */
  feed?: string;
  /** Head-to-head: the pick, and the asset it beats. */
  a?: string;
  b?: string;
}

const KIND_TEMPLATE: Record<QuestionKind, TemplateId> = { closes: 'above-below', range: 'range', touches: 'touch', beats: 'head-to-head' };

const symbolOf = (label: string | undefined): string | undefined => (label ? feedByLabel(label)?.symbol ?? feedByLabel(label.toUpperCase())?.symbol : undefined);

/** A worker's (or department's) job as a composer preset: "ETH closes" -> above/below on ETH. */
export function presetFromJob(job: Pick<AgentJob, 'kind' | 'assets'> | undefined | null): Preset | null {
  if (!job) return null;
  const template = KIND_TEMPLATE[job.kind];
  if (!template) return null;
  if (template === 'head-to-head') {
    const [a, b] = job.assets.map(symbolOf);
    return { template, ...(a ? { a } : {}), ...(b ? { b } : {}) };
  }
  const feed = symbolOf(job.assets[0]);
  return { template, ...(feed ? { feed } : {}) };
}

/** A title's question from its name: "eth-touch.title.oddsdesk.eth" -> touch on ETH; "head-to-head" -> head-to-head. */
export function presetFromTitle(name: string): Preset | null {
  const slug = name.split('.')[0] ?? '';
  if (slug === 'head-to-head' || slug === 'versus') return { template: 'head-to-head' };
  if (/^(long-?shots?|moonshots?)$/.test(slug)) return { template: 'moonshot' };
  const m = /^([a-z0-9]+)-(touch|touches|closes|close|range|ranges|moonshot|move|beats)$/.exec(slug);
  if (!m) return null;
  const template: TemplateId = m[2]!.startsWith('touch') ? 'touch' : m[2]!.startsWith('close') ? 'above-below' : m[2]!.startsWith('range') ? 'range' : m[2] === 'moonshot' ? 'moonshot' : m[2] === 'move' ? 'big-move' : 'head-to-head';
  const feed = symbolOf(m[1]);
  if (template === 'head-to-head') return feed ? { template, a: feed } : { template };
  return { template, ...(feed ? { feed } : {}) };
}

/** ?template=&feed=&a=&b= as a preset, when the template is a real one. */
export function presetFromSearch(search: URLSearchParams): Preset | null {
  const t = search.get('template');
  if (!t || !(TEMPLATE_IDS as readonly string[]).includes(t)) return null;
  const pick = (k: string) => {
    const v = search.get(k);
    return v && feedByLabel(v) ? feedByLabel(v)!.symbol : undefined;
  };
  const feed = pick('feed');
  const a = pick('a');
  const b = pick('b');
  return { template: t as TemplateId, ...(feed ? { feed } : {}), ...(a ? { a } : {}), ...(b ? { b } : {}) };
}

/** "&template=touch&feed=ETH%2FUSD" (empty when there is no preset). */
export function presetQuery(p: Preset | null): string {
  if (!p) return '';
  const q = new URLSearchParams({ template: p.template });
  if (p.feed) q.set('feed', p.feed);
  if (p.a) q.set('a', p.a);
  if (p.b) q.set('b', p.b);
  return `&${q}`;
}

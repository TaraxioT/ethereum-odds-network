// /tree (D71): the whole namespace under oddsdesk.eth as ENS holds it. Each name sits under the name whose
// subregistry it is registered in: the desk agent, its specialists and their sub-agents; people and their
// agents; titles and the Hall. Pruned agents stay, greyed, until their lease ends, so the evolution shows.
// A phone gets an indented outline (tap a name for its ENS facts); from 1240px it is a drawn tree with the
// facts beside it. A legend ties each element to the ENS prize clause it demonstrates, quoted verbatim.

import { useEffect, useMemo, useRef, type CSSProperties } from 'react';
import { Link, useSearchParams } from 'react-router';
import { citationFor, type TreeKind, type TreeNode, type TreeResponse, type TreeStatus } from '../../core/tree';
import { AddressLink, ExplorerLink } from '../components/ChainLinks';
import { EnsName } from '../components/EnsName';
import { useLive } from '../lib/api';
import { circuitColor } from '../lib/circuit';
import { utcWords } from '../lib/lives';
import { nameText } from '../lib/names';
import { formatAgo, formatLeft, useNow } from '../lib/time';

const KIND_WORD: Record<TreeKind, string> = {
  parent: 'the network’s name',
  desk: 'desk agent',
  specialist: 'specialist',
  'sub-agent': 'sub-agent',
  person: 'person',
  'person-agent': 'a person’s agent',
  namespace: 'holds a subregistry',
  title: 'title',
  champion: 'champion',
};

const AGENT_KINDS = new Set<TreeKind>(['desk', 'specialist', 'sub-agent', 'person-agent']);

function statusWord(n: TreeNode): string {
  const agent = AGENT_KINDS.has(n.kind);
  switch (n.status) {
    case 'left to expire':
      return agent ? 'pruned, left to expire' : 'left to expire';
    case 'lapsed':
      return agent ? 'pruned, lease lapsed' : 'lease lapsed';
    case 'unregistered':
      return agent ? 'pruned, unregistered' : 'unregistered';
    default:
      return n.status;
  }
}

const dim = (s: TreeStatus) => s !== 'live' && s !== 'permanent';

/** The label a node adds to its parent ("versus" of versus.agent.oddsdesk.eth); the full name at the top. */
const ownLabel = (n: TreeNode) => (n.parent && n.name.endsWith(`.${n.parent}`) ? n.name.slice(0, -n.parent.length - 1) : n.name);

/** A numbered link to the legend: [1] … [5]. */
function Cite({ id, ids }: { id: string | undefined; ids: string[] }) {
  if (!id) return null;
  const i = ids.indexOf(id);
  if (i < 0) return null;
  return (
    <a className="cite num" href={`#cite-${id}`} data-action="open-citation" aria-label={`Prize clause ${i + 1}`}>
      [{i + 1}]
    </a>
  );
}

function leaseWords(n: TreeNode, now: number): string | null {
  if (n.status === 'permanent') return 'never expires';
  if (!n.leaseEndsAt) return null;
  return n.leaseEndsAt > now ? `lease ends ${utcWords(n.leaseEndsAt)}, in ${formatLeft(n.leaseEndsAt - now)}` : `lease ended ${utcWords(n.leaseEndsAt)}`;
}

/** Everything ENS holds for one name, with each fact tied to its prize clause. */
function NodeFacts({ n, ids, now }: { n: TreeNode; ids: string[]; now: number }) {
  const lease = leaseWords(n, now);
  const profile = AGENT_KINDS.has(n.kind) || n.kind === 'person';
  return (
    <div className="tf" data-name={n.name} data-status={n.status}>
      <h2 className="tf-name">
        <EnsName name={n.name} kind={n.kind === 'person' ? 'person' : 'agent'} link={profile} explorer={false} />
      </h2>
      <p className="tf-links">
        <ExplorerLink name={n.name}>On the ENS explorer</ExplorerLink>
        {n.obituary && (
          <Link to={`/obituary/${n.name}`} className="chain-link" data-action="open-obituary" aria-label={`Read the obituary of ${n.name}`}>
            Its obituary
          </Link>
        )}
      </p>
      <dl className="tf-list">
        <div>
          <dt>What</dt>
          <dd>{KIND_WORD[n.kind]}</dd>
        </div>
        <div>
          <dt>Status</dt>
          <dd data-status={n.status}>
            {statusWord(n)}
            {lease && <span className="tf-sub num">{lease}</span>}
          </dd>
        </div>
        {n.generation !== undefined && (
          <div>
            <dt>Generation</dt>
            <dd className="num">
              {n.generation}
              {n.copiedFrom && <span className="tf-sub">copied from {nameText(n.copiedFrom)}</span>}
            </dd>
          </div>
        )}
        {n.model && (
          <div>
            <dt>Model</dt>
            <dd>{n.model}</dd>
          </div>
        )}
        {n.holder && (
          <div>
            <dt>Held by</dt>
            <dd>
              <EnsName name={n.holder} />
            </dd>
          </div>
        )}
        <div>
          <dt>
            Registered in <Cite id="subtree" ids={ids} />
          </dt>
          <dd>
            {n.parent ? `${nameText(n.parent) || n.parent}’s subregistry` : 'the .eth registry'}{' '}
            {n.registry ? <AddressLink address={n.registry} what="the registry" /> : <span className="tf-sub">not read</span>}
          </dd>
        </div>
        {n.subregistry && (
          <div>
            <dt>Its subregistry</dt>
            <dd>
              names under it are registered here <AddressLink address={n.subregistry} what="its subregistry" />
            </dd>
          </div>
        )}
        {n.resolver && (
          <div>
            <dt>
              Its own resolver <Cite id="access" ids={ids} />
            </dt>
            <dd>
              <AddressLink address={n.resolver} what="its resolver" />
            </dd>
          </div>
        )}
        {n.owner && (
          <div>
            <dt>
              Wallet <Cite id="find" ids={ids} />
            </dt>
            <dd>
              <AddressLink address={n.owner} what="its wallet" />
            </dd>
          </div>
        )}
      </dl>
      {n.records.length > 0 && (
        <>
          <h3 className="tf-head">Records</h3>
          <dl className="tf-records">
            {n.records.map((r) => (
              <div key={r.key} data-key={r.key}>
                <dt>
                  <code>{r.key === 'model' ? 'model: (agent-context)' : r.key}</code> <Cite id={citationFor(r.key)} ids={ids} />
                </dt>
                <dd>
                  {r.href && /^https?:/.test(r.href) ? (
                    <a href={r.href} target="_blank" rel="noreferrer" className="tf-value" data-action="open-record-link" aria-label={`Open ${r.key} of ${n.name}`}>
                      {r.value}
                    </a>
                  ) : r.href ? (
                    <Link to={r.href} className="tf-value" data-action="open-profile" aria-label={`Open ${r.value}'s profile`}>
                      {r.value}
                    </Link>
                  ) : (
                    <span className="tf-value">{r.display ?? r.value}</span>
                  )}
                  {!r.href && r.display && r.display !== r.value && <span className="tf-sub num">as written: {r.value}</span>}
                </dd>
              </div>
            ))}
          </dl>
        </>
      )}
    </div>
  );
}

function Branch({ n, kids, selected, pick, ids, now }: { n: TreeNode; kids: Map<string, TreeNode[]>; selected: string | null; pick: (name: string) => void; ids: string[]; now: number }) {
  const children = kids.get(n.name) ?? [];
  const open = selected === n.name;
  const agent = AGENT_KINDS.has(n.kind);
  const color = agent ? circuitColor(n.name, 'agent') : n.kind === 'person' ? circuitColor(n.name, 'person') : n.kind === 'title' || n.kind === 'champion' ? 'var(--gold)' : 'var(--line-2)';
  return (
    <li
      className="tn"
      data-kind={n.kind}
      data-status={n.status}
      data-dim={dim(n.status) ? 'true' : undefined}
      data-name={n.name}
      data-root={n.parent ? undefined : 'true'}
      style={{ ['--c' as string]: color } as CSSProperties}
    >
      <button
        type="button"
        className="tn-node"
        data-action="tree-node"
        data-name={n.name}
        data-state={open ? 'open' : 'closed'}
        aria-expanded={open}
        aria-label={`${open ? 'Hide' : 'Show'} the ENS facts for ${n.name}: ${KIND_WORD[n.kind]}, ${statusWord(n)}`}
        onClick={() => pick(n.name)}
      >
        <span className="tn-label">{ownLabel(n)}</span>
        <span className="tn-meta">
          {KIND_WORD[n.kind]} · <span data-status={n.status}>{statusWord(n)}</span>
        </span>
        {(n.generation !== undefined || n.model) && (
          <span className="tn-gen">
            {n.generation !== undefined ? `gen ${n.generation}` : ''}
            {n.generation !== undefined && n.model ? ' · ' : ''}
            {n.model ?? ''}
          </span>
        )}
      </button>
      {open && (
        <div className="tn-inline">
          <NodeFacts n={n} ids={ids} now={now} />
        </div>
      )}
      {children.length > 0 && (
        <ul className="tn-kids">
          {children.map((k) => (
            <Branch key={k.name} n={k} kids={kids} selected={selected} pick={pick} ids={ids} now={now} />
          ))}
        </ul>
      )}
    </li>
  );
}

const STATUS_KEY: Array<{ s: TreeStatus; say: string }> = [
  { s: 'live', say: 'registered, resolves' },
  {
    s: 'left to expire',
    say: 'pruned: not renewed, still resolves until its lease ends',
  },
  { s: 'lapsed', say: 'lease ended: no longer resolves' },
  { s: 'vacant', say: 'a title nobody holds' },
  { s: 'permanent', say: 'a Hall name: never expires' },
];

export function TreePage() {
  const tree = useLive<TreeResponse>('/api/tree', 20_000);
  const [params, setParams] = useSearchParams();
  const selected = params.get('name');
  const now = useNow();
  const scrolled = useRef(false);

  const t = tree.state === 'ready' ? tree.value : null;
  const kids = useMemo(() => {
    const m = new Map<string, TreeNode[]>();
    for (const n of t?.nodes ?? []) if (n.parent) m.set(n.parent, [...(m.get(n.parent) ?? []), n]);
    return m;
  }, [t]);
  const root = t?.nodes.find((n) => !n.parent) ?? null;
  const sel = t?.nodes.find((n) => n.name === selected) ?? null;
  const ids = (t?.citations ?? []).map((c) => c.id);

  const pick = (name: string) =>
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        if (next.get('name') === name) next.delete('name');
        else next.set('name', name);
        return next;
      },
      { replace: true },
    );

  // Opened on a name (/tree?name=…): bring it into view once.
  useEffect(() => {
    if (!t || !selected || scrolled.current) return;
    scrolled.current = true;
    document.querySelector(`.tn-node[data-name="${CSS.escape(selected)}"]`)?.scrollIntoView({ block: 'center' });
  }, [t, selected]);

  const agents = t?.nodes.filter((n) => AGENT_KINDS.has(n.kind)) ?? [];
  const counts = t
    ? [
        `${agents.filter((n) => n.status === 'live').length} agents live`,
        `${agents.filter((n) => n.status !== 'live').length} pruned`,
        `${t.nodes.filter((n) => n.kind === 'person').length} people`,
        `${t.nodes.filter((n) => n.kind === 'title' && n.status === 'live').length} of ${t.nodes.filter((n) => n.kind === 'title').length} titles held`,
        `${t.nodes.filter((n) => n.kind === 'champion').length} in the Hall`,
      ]
    : [];

  return (
    <article className="tree-page wide-page" data-state={tree.state} data-source={t?.source}>
      <header className="page-head">
        <h1 className="page-title">ENS tree</h1>
        <p className="page-lede">
          Every name under <b>{t?.parent ?? 'oddsdesk.eth'}</b>, as ENS holds it. Each one is registered in the subregistry of the name above it, with its own resolver. Pruned agents stay on the tree,
          greyed, until their lease ends.
        </p>
        {t && (
          <p className="tree-source num" data-action="tree-source">
            {t.source === 'universal-resolver' ? (
              <>
                Read live through the Universal Resolver at block {t.block?.toLocaleString('en-US')}, {utcWords(t.readAt)} ({formatAgo(t.readAt, now)}). <Cite id="resolve" ids={ids} />
              </>
            ) : (
              <>Sample data (DATA=fixtures), in the shapes the Universal Resolver returns live.</>
            )}
          </p>
        )}
        {t?.errors && t.errors.length > 0 && <p className="tree-errors">Some reads failed and are left out: {t.errors.join('; ')}</p>}
        {counts.length > 0 && <p className="tree-counts num">{counts.join(' · ')}</p>}
      </header>

      {tree.state === 'loading' && <p className="loading">Reading the tree from ENS…</p>}
      {tree.state === 'error' && (
        <div className="empty" role="status">
          <p>The tree didn't load: {tree.message}</p>
          <button type="button" className="btn btn-small" data-tone="quiet" data-action="retry-tree" aria-label="Try loading the ENS tree again" onClick={() => tree.reload()}>
            Try again
          </button>
        </div>
      )}

      {t && root && (
        <>
          <ul className="tree-key" aria-label="What the states mean">
            {STATUS_KEY.map((k) => (
              <li key={k.s} data-status={k.s} data-dim={dim(k.s) ? 'true' : undefined}>
                <i aria-hidden="true" /> <b>{k.s}</b> {k.say}
              </li>
            ))}
          </ul>
          <div className="tree-layout" data-selected={sel ? 'true' : undefined}>
            <div className="tree-draw">
              <ul className="tn-top">
                <Branch n={root} kids={kids} selected={selected} pick={pick} ids={ids} now={now} />
              </ul>
            </div>
            <aside className="tree-side" aria-label="ENS facts for the selected name">
              {sel ? <NodeFacts n={sel} ids={ids} now={now} /> : <p className="tree-hint">Pick a name to see what ENS holds for it: its registry, its own resolver, its wallet and its records.</p>}
            </aside>
          </div>

          <section className="tree-legend" aria-label="What this tree shows, clause by clause">
            <h2 className="section-head">What ENS shows here</h2>
            <ol>
              {t.citations.map((c) => (
                <li key={c.id} id={`cite-${c.id}`}>
                  <q>{c.clause}</q>
                  <p>{c.shows}</p>
                </li>
              ))}
            </ol>
            <p className="tree-cite-source">Quoted from the ENS prize text, “Best Integration of AI Agents with ENSv2”.</p>
          </section>
        </>
      )}
    </article>
  );
}

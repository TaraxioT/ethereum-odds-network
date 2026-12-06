// Shared helpers for the demo video: beats, smooth scrolling, burned-in captions, title cards and the motion
// graphics (spotlight ring, callout arrow, dimmed focus, zoom, "on chain" stamp). Everything is drawn in one
// layer (#demo-fx) outside the React root, so it survives in-app navigation and never touches the app's DOM.
import type { Locator, Page } from '@playwright/test';

/** Every pause runs 25% longer than written, so a two-line caption can be read at normal speed. */
export const beat = (page: Page, ms = 1600) => page.waitForTimeout(Math.round(ms * 1.25));

/** Hide the test-only sign-in list (fixtures) so it never appears on camera. */
export async function camera(page: Page) {
  await page.addInitScript(() => {
    const css = '.test-users{display:none!important}';
    const add = () => { const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st); };
    if (document.head) add(); else document.addEventListener('DOMContentLoaded', add);
  });
}

/** Headless Chromium draws no pointer: this one follows real mouse events and ripples on a press. */
export async function pointer(page: Page) {
  await page.addInitScript(() => {
    const boot = () => {
      const c = document.createElement('div');
      c.id = 'demo-cursor';
      c.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;opacity:0;transition:transform 480ms cubic-bezier(.3,.7,.2,1),opacity 200ms';
      c.innerHTML = '<svg width="30" height="30" viewBox="0 0 24 24" style="display:block;filter:drop-shadow(0 2px 6px #000)"><path d="M4 2l15 9-7 1.6L8.6 20z" fill="#fff" stroke="#05070a" stroke-width="1.4"/></svg>' +
        '<i style="position:absolute;left:-20px;top:-20px;width:44px;height:44px;border-radius:50%;border:3px solid #29f0ff;opacity:0"></i>';
      const at = (x: number, y: number) => {
        c.style.transform = `translate(${x}px,${y}px)`;
        c.style.opacity = '1';
        try { sessionStorage.setItem('demoCursor', `${x},${y}`); } catch { /* file:// */ }
      };
      try { const v = sessionStorage.getItem('demoCursor'); if (v) { const [x, y] = v.split(',').map(Number); at(x!, y!); } } catch { /* none */ }
      document.documentElement.appendChild(c); // after body, so it sits above #demo-fx
      addEventListener('mousemove', (e) => at(e.clientX, e.clientY), true);
      addEventListener('mousedown', () => c.querySelector('i')!.animate([{ opacity: 1, transform: 'scale(.3)' }, { opacity: 0, transform: 'scale(1.5)' }], { duration: 520, easing: 'ease-out' }), true);
    };
    if (document.body) boot(); else document.addEventListener('DOMContentLoaded', boot);
  });
}

/** Glide the pointer to an element (the CSS transition is the glide), then optionally press it. */
export async function tap(page: Page, target: Locator, click = true, pause = 500) {
  const el = target.first();
  await el.scrollIntoViewIfNeeded();
  await page.waitForTimeout(250);
  const b = await el.boundingBox();
  if (b) await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.waitForTimeout(560);
  if (click) await el.click({ delay: 110 });
  await page.waitForTimeout(pause);
}

/** Prints when a scene starts, in seconds from the part's first mark, so video/narration.md can be timed against a take. */
let t0 = 0;
export function mark(scene: string, first = false) {
  if (first || !t0) t0 = Date.now();
  console.log(`[scene ${scene}] ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

export async function glide(page: Page, px: number, steps = 8) {
  for (let i = 0; i < steps; i++) {
    await page.mouse.wheel(0, px / steps);
    await page.waitForTimeout(240);
  }
}

const CYAN = '#29f0ff';
const GOLD = '#ffd21f';
export type Tone = 'cyan' | 'gold';
const hue = (tone: Tone = 'cyan') => (tone === 'gold' ? GOLD : CYAN);

/** The overlay layer and its keyframes. A full page load removes it, so every helper calls this first. */
async function layer(page: Page) {
  await page.evaluate(() => {
    if (document.getElementById('demo-fx')) return;
    const st = document.createElement('style');
    st.id = 'demo-fx-style';
    st.textContent = `
#demo-fx{position:fixed;inset:0;z-index:2147483647;pointer-events:none;overflow:hidden;font-family:Saira,system-ui,sans-serif}
#demo-fx *{box-sizing:border-box}
#demo-fx .fx-ring{position:absolute;border-radius:12px;border:2px solid var(--c);opacity:0;
  box-shadow:0 0 0 1px rgba(5,7,10,.9),0 0 22px color-mix(in srgb,var(--c) 55%,transparent),inset 0 0 14px color-mix(in srgb,var(--c) 18%,transparent);
  transition:left 160ms ease,top 160ms ease,width 160ms ease,height 160ms ease,opacity 220ms ease}
#demo-fx .fx-ring[data-on]{opacity:1;animation:fx-ring-in 420ms cubic-bezier(.2,.9,.2,1)}
#demo-fx .fx-ring[data-dim]{box-shadow:0 0 0 4000px rgba(5,7,10,.74),0 0 26px color-mix(in srgb,var(--c) 60%,transparent)}
#demo-fx .fx-ring i{position:absolute;width:16px;height:16px;border:3px solid var(--c)}
#demo-fx .fx-ring i:nth-child(1){left:-6px;top:-6px;border-right:0;border-bottom:0;border-radius:6px 0 0 0}
#demo-fx .fx-ring i:nth-child(2){right:-6px;top:-6px;border-left:0;border-bottom:0;border-radius:0 6px 0 0}
#demo-fx .fx-ring i:nth-child(3){left:-6px;bottom:-6px;border-right:0;border-top:0;border-radius:0 0 0 6px}
#demo-fx .fx-ring i:nth-child(4){right:-6px;bottom:-6px;border-left:0;border-top:0;border-radius:0 0 6px 0}
#demo-fx .fx-tag{position:absolute;max-width:420px;padding:7px 13px 8px;border-radius:9px;background:rgba(5,7,10,.96);border:1px solid var(--c);
  color:#eef3f8;font-size:16px;line-height:1.3;font-weight:500;opacity:0;transform:translateY(6px);
  box-shadow:0 6px 28px rgba(0,0,0,.7);transition:opacity 240ms ease 140ms,transform 300ms cubic-bezier(.2,.9,.2,1) 140ms,left 160ms ease,top 160ms ease}
#demo-fx .fx-tag[data-on]{opacity:1;transform:none}
#demo-fx .fx-tag b{display:block;font-family:Oxanium,system-ui,sans-serif;font-weight:700;font-size:13px;letter-spacing:.12em;text-transform:uppercase;color:var(--c)}
#demo-fx .fx-tag code,#demo-fx .fx-stamp code{font-family:"Chivo Mono",ui-monospace,monospace;font-size:.92em}
#demo-fx svg.fx-arrow{position:absolute;left:0;top:0;width:100%;height:100%;overflow:visible}
#demo-fx svg.fx-arrow path{fill:none;stroke:var(--c);stroke-width:3;stroke-linecap:round;stroke-linejoin:round;
  filter:drop-shadow(0 0 6px color-mix(in srgb,var(--c) 70%,transparent))}
#demo-fx svg.fx-arrow .shaft{stroke-dasharray:1;stroke-dashoffset:1;animation:fx-draw 520ms cubic-bezier(.5,0,.2,1) 120ms forwards}
#demo-fx svg.fx-arrow .head{opacity:0;animation:fx-fade 160ms ease 560ms forwards}
#demo-fx .fx-stamp{position:absolute;padding:9px 16px 10px;border-radius:10px;border:2px solid var(--c);background:rgba(5,7,10,.94);
  color:#eef3f8;transform:rotate(-4deg);opacity:0;box-shadow:0 0 0 1px rgba(5,7,10,.9),0 0 26px color-mix(in srgb,var(--c) 45%,transparent)}
#demo-fx .fx-stamp[data-on]{opacity:1;animation:fx-stamp 520ms cubic-bezier(.2,1.5,.3,1)}
#demo-fx .fx-stamp b{display:flex;align-items:center;gap:8px;font-family:Oxanium,system-ui,sans-serif;font-weight:800;font-size:17px;letter-spacing:.14em;text-transform:uppercase;color:var(--c)}
#demo-fx .fx-stamp b::before{content:"";width:9px;height:9px;border-radius:50%;background:var(--c);box-shadow:0 0 10px var(--c)}
#demo-fx .fx-stamp span{display:block;margin-top:2px;font-size:14px;color:#d6dee8}
#demo-fx .fx-stamp code{display:block;margin-top:3px;font-size:14px;color:#eef3f8}
#demo-fx [data-out]{opacity:0!important;transition:opacity 200ms ease!important;animation:none!important}
#demo-caption{position:absolute;left:50%;bottom:26px;transform:translateX(-50%);max-width:940px;width:calc(100% - 64px);padding:13px 22px 14px;
  border-radius:12px;background:rgba(5,7,10,.94);border:1px solid rgba(41,240,255,.55);box-shadow:0 8px 40px rgba(0,0,0,.6);color:#eef3f8;
  transition:opacity 260ms ease}
#demo-caption .t{font-family:Oxanium,system-ui,sans-serif;font-weight:700;font-size:23px;letter-spacing:.02em;color:#29f0ff}
#demo-caption .l{margin-top:3px;font-size:18px;line-height:1.35;color:#d6dee8}
#demo-caption[data-swap] .t,#demo-caption[data-swap] .l{animation:fx-rise 320ms cubic-bezier(.2,.9,.2,1)}
@keyframes fx-ring-in{from{opacity:0;transform:scale(1.12)}to{opacity:1;transform:none}}
@keyframes fx-draw{to{stroke-dashoffset:0}}
@keyframes fx-fade{to{opacity:1}}
@keyframes fx-rise{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes fx-stamp{0%{opacity:0;transform:rotate(-12deg) scale(1.9)}60%{opacity:1}100%{opacity:1;transform:rotate(-4deg) scale(1)}}
`;
    document.head.appendChild(st);
    const el = document.createElement('div');
    el.id = 'demo-fx';
    el.setAttribute('aria-hidden', 'true');
    document.body.appendChild(el);
  });
}

/** A lower-third caption over the app, outside the React root so it survives in-app navigation. */
export async function caption(page: Page, title: string, line = '', holdMs = 0) {
  await layer(page);
  await page.evaluate(
    ([t, l]) => {
      const fx = document.getElementById('demo-fx')!;
      let el = document.getElementById('demo-caption');
      if (!el) {
        el = document.createElement('div');
        el.id = 'demo-caption';
        fx.appendChild(el);
      }
      el.style.opacity = t ? '1' : '0';
      if (!t) return;
      el.removeAttribute('data-swap');
      el.innerHTML = `<div class="t">${t}</div>` + (l ? `<div class="l">${l}</div>` : '');
      void el.offsetWidth;
      el.setAttribute('data-swap', '');
    },
    [title, line] as const,
  );
  if (holdMs) await beat(page, holdMs);
}

/** A full-screen title card (opening and closing). */
export async function card(page: Page, big: string, small: string, holdMs: number) {
  await page.evaluate(
    ([b, s]) => {
      const cur = document.getElementById('demo-cursor');
      if (cur) cur.style.opacity = '0';
      const el = document.createElement('div');
      el.id = 'demo-card';
      el.style.cssText = [
        'position:fixed', 'inset:0', 'z-index:2147483647', 'display:flex', 'flex-direction:column', 'align-items:center',
        'justify-content:center', 'gap:20px', 'background:#05070a', 'color:#eef3f8', 'text-align:center', 'padding:48px',
        'transition:opacity 400ms ease',
      ].join(';');
      el.innerHTML =
        `<div style="font-family:Oxanium, system-ui, sans-serif;font-weight:800;font-size:64px;letter-spacing:0.02em;color:#29f0ff">${b}</div>` +
        `<div style="font-family:Saira, system-ui, sans-serif;font-size:27px;max-width:940px;line-height:1.42;color:#d6dee8">${s}</div>`;
      document.body.appendChild(el);
    },
    [big, small] as const,
  );
  await beat(page, holdMs);
  await page.evaluate(() => {
    const el = document.getElementById('demo-card');
    if (el) {
      el.style.opacity = '0';
      setTimeout(() => el.remove(), 420);
    }
  });
  await beat(page, 500);
}

/** The steps of one worker's life, drawn as a loop. */
export const LIFE = [
  ['Hired', 'Its job is written on its ENS name'],
  ['Posts odds', 'In money: bet $6, get back $7.92'],
  ['A person or an agent bets', 'USDC held in escrow on Ethereum'],
  ['Settled', 'Paid, and its record written on its ENS name'],
  ['Ranked', 'By the money it made from people'],
  ['Pruned or copied', 'The weakest is pruned. The best is copied under a new name'],
] as const;

/**
 * A full-screen card that draws the whole loop: six steps on a ring, lit one after another (or all at once), with a
 * name in the middle and an optional line underneath. Used to open (the full picture) and to close.
 */
export async function loop(page: Page, opts: { title: string; centre: string; foot?: string; hold: number; lit?: 'step' | 'all' }) {
  await page.evaluate(
    ([o, steps]) => {
      const cur = document.getElementById('demo-cursor');
      if (cur) cur.style.opacity = '0';
      const el = document.createElement('div');
      el.id = 'demo-card';
      el.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#05070a;color:#eef3f8;transition:opacity 400ms ease;font-family:Saira,system-ui,sans-serif';
      const cx = 720, cy = o.foot ? 395 : 430, rx = 430, ry = o.foot ? 215 : 250;
      const nodes = steps
        .map(([t, l], i) => {
          const a = ((-90 + i * 60) * Math.PI) / 180;
          const x = cx + rx * Math.cos(a), y = cy + ry * Math.sin(a);
          return `<div class="lp-n" data-i="${i}" style="left:${x - 150}px;top:${y - 50}px"><b><i>${i + 1}</i>${t}</b><span>${l}</span></div>`;
        })
        .join('');
      el.innerHTML = `<style>
        #demo-card .lp-h{position:absolute;top:34px;left:0;right:0;text-align:center;font:800 40px Oxanium,system-ui,sans-serif;color:#29f0ff;letter-spacing:.02em}
        #demo-card svg{position:absolute;inset:0}
        #demo-card .lp-c{position:absolute;left:${cx - 230}px;top:${cy - 50}px;width:460px;text-align:center;font:600 22px 'Saira Semi Condensed',Saira,sans-serif;color:#d6dee8;line-height:1.35}
        #demo-card .lp-c b{display:block;font:800 30px Oxanium,sans-serif;color:#eef3f8;margin-bottom:6px}
        #demo-card .lp-n{position:absolute;width:300px;min-height:100px;box-sizing:border-box;padding:12px 16px;border:1.5px solid #2a3442;border-radius:14px;background:#0b1016;opacity:.42;transition:all 450ms ease;text-align:center}
        #demo-card .lp-n b{display:block;font:700 22px Oxanium,sans-serif;color:#eef3f8;margin-bottom:4px}
        #demo-card .lp-n i{font-style:normal;color:#29f0ff;margin-right:8px;font-family:'Chivo Mono',monospace}
        #demo-card .lp-n span{font-size:17px;color:#b8c3cf;line-height:1.3}
        #demo-card .lp-n.on{opacity:1;border-color:#29f0ff;box-shadow:0 0 0 4px rgba(41,240,255,.12),0 0 28px rgba(41,240,255,.25)}
        #demo-card .lp-f{position:absolute;bottom:30px;left:0;right:0;text-align:center;font-size:22px;color:#d6dee8}
      </style>
      <div class="lp-h">${o.title}</div>
      <svg width="1440" height="810"><ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="none" stroke="#1d2733" stroke-width="2" stroke-dasharray="6 8"/></svg>
      ${nodes}<div class="lp-c">${o.centre}</div>${o.foot ? `<div class="lp-f">${o.foot}</div>` : ''}`;
      document.body.appendChild(el);
      const all = [...el.querySelectorAll<HTMLElement>('.lp-n')];
      if (o.lit === 'all') all.forEach((n) => n.classList.add('on'));
      else all.forEach((n, i) => setTimeout(() => n.classList.add('on'), 700 + i * 1100));
    },
    [opts, LIFE] as const,
  );
  await beat(page, opts.hold);
  await page.evaluate(() => {
    const el = document.getElementById('demo-card');
    if (el) {
      el.style.opacity = '0';
      setTimeout(() => el.remove(), 420);
    }
  });
  await beat(page, 500);
}

type Box = { x: number; y: number; width: number; height: number };

/** Where the element is on screen, after bringing it into view. Null when it is not there (the scene carries on). */
async function boxOf(target: Locator, scroll = true): Promise<Box | null> {
  const el = target.first();
  if (!(await el.count())) return null;
  if (scroll) {
    await el.evaluate((n) => {
      const r = n.getBoundingClientRect();
      // Keep clear of the caption at the bottom of the frame.
      if (r.top < 70 || r.bottom > window.innerHeight - 200) n.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
    await el.page().waitForTimeout(450);
  }
  return el.boundingBox();
}

export interface SpotOptions {
  /** A short label next to the ring. `<b>` is the small heading, the rest is one line of text. */
  label?: string;
  /** How long it stays on screen (the 25% beat stretch applies). */
  hold?: number;
  tone?: Tone;
  /** Darken everything but the element. */
  dim?: boolean;
  /** Draw an arrow from the label to the element; the label then sits further away. */
  arrow?: boolean;
  /** Where the label goes. Default: above when there is room, else below. */
  side?: 'above' | 'below' | 'right' | 'left';
  pad?: number;
  /** Leave it on screen when the hold ends (call `clearFx` later). */
  keep?: boolean;
}

/**
 * A highlight ring that follows a locator's box while it holds, with an optional label, arrow and dimmed
 * backdrop. One ring at a time: a new one replaces the last.
 */
export async function spot(page: Page, target: Locator, opts: SpotOptions = {}) {
  const { label = '', hold = 2200, tone = 'cyan', dim = false, arrow = false, pad = 8, keep = false } = opts;
  await layer(page);
  let box = await boxOf(target);
  if (!box) return;
  const draw = (b: Box, first: boolean) =>
    page.evaluate(
      ([b, label, c, dim, arrow, side, pad, first]) => {
        const fx = document.getElementById('demo-fx')!;
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const x = Math.max(4, b.x - pad);
        const y = Math.max(4, b.y - pad);
        const w = Math.min(vw - 4 - x, b.width + pad * 2);
        const h = Math.min(vh - 4 - y, b.height + pad * 2);
        if (first) fx.querySelectorAll('.fx-ring,.fx-tag,.fx-arrow').forEach((n) => n.remove());
        let ring = fx.querySelector<HTMLElement>('.fx-ring');
        if (!ring) {
          ring = document.createElement('div');
          ring.className = 'fx-ring';
          ring.innerHTML = '<i></i><i></i><i></i><i></i>';
          ring.style.setProperty('--c', c);
          if (dim) ring.setAttribute('data-dim', '');
          fx.insertBefore(ring, fx.firstChild);
        }
        Object.assign(ring.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
        if (first) requestAnimationFrame(() => ring!.setAttribute('data-on', ''));
        if (!label) return;
        let tag = fx.querySelector<HTMLElement>('.fx-tag');
        if (!tag) {
          tag = document.createElement('div');
          tag.className = 'fx-tag';
          tag.style.setProperty('--c', c);
          tag.innerHTML = label;
          fx.appendChild(tag);
        }
        const tw = tag.offsetWidth;
        const th = tag.offsetHeight;
        const gap = arrow ? 54 : 12;
        const place = side ?? (y - th - gap > 60 ? 'above' : 'below');
        let tx = x;
        let ty = y - th - gap;
        if (place === 'below') ty = y + h + gap;
        if (place === 'right') { tx = x + w + gap; ty = y + h / 2 - th / 2; }
        if (place === 'left') { tx = x - tw - gap; ty = y + h / 2 - th / 2; }
        if ((place === 'above' || place === 'below') && arrow) tx = x + Math.min(w * 0.5, 120);
        tx = Math.max(12, Math.min(vw - tw - 12, tx));
        ty = Math.max(12, Math.min(vh - th - 150, ty));
        Object.assign(tag.style, { left: `${tx}px`, top: `${ty}px` });
        if (first) requestAnimationFrame(() => tag!.setAttribute('data-on', ''));
        if (!arrow || !first) return;
        // From the label's nearest edge to the ring's edge, with a gentle bend.
        const from = place === 'above' ? [tx + 26, ty + th] : place === 'below' ? [tx + 26, ty] : place === 'right' ? [tx, ty + th / 2] : [tx + tw, ty + th / 2];
        const to = place === 'above' ? [Math.min(x + w - 14, Math.max(x + 14, tx - 20)), y - 6] : place === 'below' ? [Math.min(x + w - 14, Math.max(x + 14, tx - 20)), y + h + 6] : place === 'right' ? [x + w + 6, y + h / 2] : [x - 6, y + h / 2];
        const [fxp, fyp] = from as [number, number];
        const [txp, typ] = to as [number, number];
        const mx = (fxp + txp) / 2 + (place === 'above' || place === 'below' ? -18 : 0);
        const my = (fyp + typ) / 2 + (place === 'left' || place === 'right' ? -18 : 0);
        const ang = Math.atan2(typ - my, txp - mx);
        const hd = (a: number) => `${txp - 13 * Math.cos(ang + a)},${typ - 13 * Math.sin(ang + a)}`;
        const ns = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('class', 'fx-arrow');
        svg.style.setProperty('--c', c);
        svg.innerHTML = `<path class="shaft" pathLength="1" d="M${fxp},${fyp} Q${mx},${my} ${txp},${typ}"/><path class="head" d="M${hd(0.5)} L${txp},${typ} L${hd(-0.5)}"/>`;
        fx.appendChild(svg);
      },
      [b, label, hue(tone), dim, arrow, opts.side ?? null, pad, first] as const,
    );
  await draw(box, true);
  // Follow the element while it holds: prices tick and lists grow under the ring.
  const until = Date.now() + Math.round(hold * 1.25);
  while (Date.now() < until) {
    await page.waitForTimeout(Math.min(180, Math.max(20, until - Date.now())));
    const next = await target.first().boundingBox().catch(() => null);
    if (next && (Math.abs(next.x - box.x) > 1 || Math.abs(next.y - box.y) > 1 || Math.abs(next.width - box.width) > 1 || Math.abs(next.height - box.height) > 1)) {
      box = next;
      await draw(box, false);
    }
  }
  if (!keep) await clearFx(page);
}

/** A callout: a label and an animated arrow pointing at the element. */
export const callout = (page: Page, target: Locator, label: string, opts: SpotOptions = {}) => spot(page, target, { ...opts, label, arrow: true });

/** Dim everything but one element. */
export const focus = (page: Page, target: Locator, opts: SpotOptions = {}) => spot(page, target, { ...opts, dim: true });

/** Fade out the ring, label, arrow and stamps. Captions stay. */
export async function clearFx(page: Page) {
  await page.evaluate(() => {
    const gone = [...document.querySelectorAll('#demo-fx .fx-ring,#demo-fx .fx-tag,#demo-fx .fx-arrow,#demo-fx .fx-stamp')];
    gone.forEach((n) => n.setAttribute('data-out', ''));
    setTimeout(() => gone.forEach((n) => n.remove()), 220);
  });
  await page.waitForTimeout(240);
}

/**
 * A smooth zoom into a region and back: a CSS transform on the html element, eased frame by frame. The overlay
 * layer gets the exact inverse on every frame, so captions and rings stay the size they were drawn.
 */
async function zoom(page: Page, scale: number, at: { x: number; y: number } | null, ms: number) {
  await layer(page);
  await page.evaluate(
    ([scale, at, ms]) =>
      new Promise<void>((done) => {
        const html = document.documentElement;
        const fx = document.getElementById('demo-fx')!;
        const from = Number(html.dataset.demoZoom ?? '1');
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        if (at) {
          // A transform on html makes it the containing block of fixed boxes, so pin the layer where the viewport is.
          html.style.transformOrigin = `${at.x + window.scrollX}px ${at.y + window.scrollY}px`;
          Object.assign(fx.style, { position: 'absolute', inset: 'auto', left: `${window.scrollX}px`, top: `${window.scrollY}px`, width: `${vw}px`, height: `${vh}px`, transformOrigin: `${at.x}px ${at.y}px` });
        }
        const t0 = performance.now();
        const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
        const step = (now: number) => {
          const t = Math.min(1, (now - t0) / ms);
          const k = from + (scale - from) * ease(t);
          html.style.transform = `scale(${k})`;
          fx.style.transform = `scale(${1 / k})`;
          if (t < 1) return requestAnimationFrame(step);
          html.dataset.demoZoom = String(scale);
          if (scale === 1) {
            html.style.transform = '';
            html.style.transformOrigin = '';
            fx.removeAttribute('style');
            delete html.dataset.demoZoom;
          }
          done();
        };
        requestAnimationFrame(step);
      }),
    [scale, at, ms] as const,
  );
}

/** Zoom in on an element (its centre stays where it is, pulled a little toward the middle of the frame). */
export async function zoomTo(page: Page, target: Locator, scale = 1.5, ms = 700) {
  const box = await boxOf(target);
  if (!box) return;
  const vp = page.viewportSize() ?? { width: 1440, height: 810 };
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  // The fixed point f of the zoom maps c to m (the frame's middle, clamped so the page edge never shows): f = (s*c - m) / (s - 1).
  const mx = vp.width / 2;
  const my = vp.height / 2 - 40;
  const clamp = (v: number, max: number) => Math.max(0, Math.min(max, v));
  await zoom(page, scale, { x: clamp((scale * cx - mx) / (scale - 1), vp.width), y: clamp((scale * cy - my) / (scale - 1), vp.height) }, ms);
}

export const zoomOut = (page: Page, ms = 600) => zoom(page, 1, null, ms);

/** A small stamp that lands next to an element when a transaction is shown: a heading, a line, and the tx hash. */
export async function stamp(page: Page, target: Locator | null, hash: string | null, opts: { title?: string; line?: string; tone?: Tone; hold?: number; keep?: boolean } = {}) {
  const { title = 'On chain', line = 'Ethereum Sepolia', tone = 'cyan', hold = 2200, keep = false } = opts;
  await layer(page);
  const box = target ? await boxOf(target, false) : null;
  const short = hash ? `${hash.slice(0, 10)}…${hash.slice(-8)}` : '';
  await page.evaluate(
    ([b, title, line, short, c]) => {
      const fx = document.getElementById('demo-fx')!;
      fx.querySelectorAll('.fx-stamp').forEach((n) => n.remove());
      const el = document.createElement('div');
      el.className = 'fx-stamp';
      el.style.setProperty('--c', c);
      el.innerHTML = `<b>${title}</b><span>${line}</span>` + (short ? `<code>tx ${short}</code>` : '');
      fx.appendChild(el);
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const x = b ? b.x + b.width - w * 0.55 : vw - w - 48;
      const y = b ? b.y - h * 0.6 : 48;
      Object.assign(el.style, { left: `${Math.max(16, Math.min(vw - w - 24, x))}px`, top: `${Math.max(20, Math.min(vh - h - 160, y))}px` });
      requestAnimationFrame(() => el.setAttribute('data-on', ''));
    },
    [box, title, line, short, hue(tone)] as const,
  );
  await beat(page, hold);
  if (!keep) await clearFx(page);
}

/** The transaction hash in a link to a block explorer, or null. */
export async function txOf(link: Locator): Promise<string | null> {
  if (!(await link.first().count())) return null;
  const href = (await link.first().getAttribute('href')) ?? '';
  return /0x[0-9a-fA-F]{64}/.exec(href)?.[0] ?? null;
}

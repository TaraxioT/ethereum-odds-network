// Shared helpers for the demo video: beats, smooth scrolling, burned-in captions and title cards.
import type { Page } from '@playwright/test';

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

export async function glide(page: Page, px: number, steps = 8) {
  for (let i = 0; i < steps; i++) {
    await page.mouse.wheel(0, px / steps);
    await page.waitForTimeout(240);
  }
}

/** A lower-third caption over the app, outside the React root so it survives in-app navigation. */
export async function caption(page: Page, title: string, line = '', holdMs = 0) {
  await page.evaluate(
    ([t, l]) => {
      let el = document.getElementById('demo-caption');
      if (!el) {
        el = document.createElement('div');
        el.id = 'demo-caption';
        el.setAttribute('aria-hidden', 'true');
        el.style.cssText = [
          'position:fixed', 'left:50%', 'bottom:28px', 'transform:translateX(-50%)', 'z-index:2147483647',
          'max-width:880px', 'width:calc(100% - 64px)', 'padding:14px 22px', 'border-radius:12px',
          'background:rgba(5,7,10,0.92)', 'border:1px solid rgba(41,240,255,0.55)', 'box-shadow:0 8px 40px rgba(0,0,0,0.6)',
          'color:#eef3f8', 'font-family:Saira, system-ui, sans-serif', 'pointer-events:none', 'transition:opacity 260ms ease',
        ].join(';');
        document.body.appendChild(el);
      }
      el.style.opacity = t ? '1' : '0';
      el.innerHTML = t
        ? `<div style="font-family:Oxanium, system-ui, sans-serif;font-weight:700;font-size:22px;letter-spacing:0.02em;color:#29f0ff">${t}</div>` +
          (l ? `<div style="margin-top:4px;font-size:17px;line-height:1.35;color:#d6dee8">${l}</div>` : '')
        : '';
    },
    [title, line] as const,
  );
  if (holdMs) await beat(page, holdMs);
}

/** A full-screen title card (opening and closing). */
export async function card(page: Page, big: string, small: string, holdMs: number) {
  await page.evaluate(
    ([b, s]) => {
      const el = document.createElement('div');
      el.id = 'demo-card';
      el.style.cssText = [
        'position:fixed', 'inset:0', 'z-index:2147483647', 'display:flex', 'flex-direction:column', 'align-items:center',
        'justify-content:center', 'gap:18px', 'background:#05070a', 'color:#eef3f8', 'text-align:center', 'padding:48px',
        'transition:opacity 400ms ease',
      ].join(';');
      el.innerHTML =
        `<div style="font-family:Oxanium, system-ui, sans-serif;font-weight:800;font-size:56px;letter-spacing:0.02em;color:#29f0ff">${b}</div>` +
        `<div style="font-family:Saira, system-ui, sans-serif;font-size:24px;max-width:820px;line-height:1.4;color:#d6dee8">${s}</div>`;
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


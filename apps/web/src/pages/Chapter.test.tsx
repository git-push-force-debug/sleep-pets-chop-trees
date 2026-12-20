// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import guide from '../../../../content/guide.json' with { type: 'json' };
import { AppRoutes } from '../App.tsx';
import { LangProvider } from '../i18n.tsx';

beforeEach(() => {
  window.matchMedia = vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
  // jsdom has no IntersectionObserver (used by scroll reveals): report everything as visible.
  globalThis.IntersectionObserver = class {
    constructor(private cb: IntersectionObserverCallback) {}
    observe(el: Element) { this.cb([{ isIntersecting: true, target: el } as IntersectionObserverEntry], this as unknown as IntersectionObserver); }
    unobserve() {}
    disconnect() {}
    takeRecords() { return []; }
  } as unknown as typeof IntersectionObserver;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

// Guide pages are lazy-loaded, so wait for the loading text to go away.
async function at(path: string) {
  const view = render(
    <MemoryRouter initialEntries={[path]}>
      <AppRoutes />
    </MemoryRouter>,
  );
  await waitFor(() => expect(screen.queryByText('Loading the guide…')).toBeNull(), { timeout: 5000 }); // first lazy import can be slow on a cold run
  return view;
}

describe('guide chapter page', () => {
  it('renders section anchors that bot sources link to', async () => {
    const { container } = await at('/guide/player-guide');
    expect(container.querySelector('#rebirth')).not.toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'Player guide' })).toBeTruthy();
  });

  it('renders guide tables and pictures', async () => {
    const { container } = await at('/guide/player-guide');
    expect(screen.getAllByText('$16,000,000,000').length).toBeGreaterThan(0);
    expect(container.querySelector('img[src^="/guide/img/"]')).not.toBeNull();
  });

  it('has no page for the admin-only creator chapter', async () => {
    await at('/guide/creator');
    expect(screen.getByRole('heading', { name: 'Page not found' })).toBeTruthy();
  });
});

describe('popular questions on the FAQ page', () => {
  const entries = [
    { id: '1', question: 'How do I trade pets?', answer: 'Not yet.', questionZh: '怎么交易宠物？', answerZh: '暂时不行。', sourceUrl: '/guide/player-guide#rebirth' },
    { id: '2', question: 'When does the team reply?', answer: 'Within a day.', questionZh: null, answerZh: null, sourceUrl: null },
  ];

  it('shows the published answers above the guide text', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ entries })));
    const { container } = await at('/guide/faq');
    await screen.findByRole('heading', { name: 'Popular questions' });
    expect(screen.getByText('Not yet.')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Read more/ }).getAttribute('href')).toBe('/guide/player-guide#rebirth');
    expect(container.querySelector('.guide-section')!.id).toBe('popular');
    expect(container.querySelector('#troubleshooting')).not.toBeNull();
  });

  it('uses the Chinese text, or the English one when there is no Chinese', async () => {
    localStorage.setItem('spct-lang', 'zh');
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ entries })));
    render(<LangProvider><MemoryRouter initialEntries={['/guide/faq']}><AppRoutes /></MemoryRouter></LangProvider>);
    expect(await screen.findByText('怎么交易宠物？', {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.getByText('When does the team reply?')).toBeTruthy();
  });

  it('keeps the page as it was when the answers cannot load', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
    const { container } = await at('/guide/faq');
    expect(container.querySelector('#troubleshooting')).not.toBeNull();
    expect(screen.queryByRole('heading', { name: 'Popular questions' })).toBeNull();
  });
});

describe('navigation', () => {
  it('has Home first and no Gallery, and the gallery page is gone', async () => {
    await at('/guide/gallery');
    const nav = screen.getAllByRole('navigation', { name: 'Main' })[0]!;
    const labels = [...nav.querySelectorAll('.nav-links a')].map((a) => a.textContent);
    expect(labels).toEqual(['Home', 'Guide', 'Wildlife', 'Gear', 'Rewards', 'FAQ', 'Support']);
    expect(screen.getByRole('heading', { name: 'Page not found' })).toBeTruthy();
  });
});

describe('support page', () => {
  it('offers three ways to get help and does not load a chat on the page', async () => {
    await at('/support');
    expect(screen.getByRole('heading', { level: 1, name: 'How can we help?' })).toBeTruthy();
    for (const name of ['Ask Pip', 'Talk to a person', 'Common questions']) expect(screen.getByRole('heading', { level: 2, name })).toBeTruthy();
    expect(screen.queryByLabelText('Message Pip')).toBeNull();
  });
});

describe('built bundle', () => {
  const dist = join(__dirname, '../../dist');
  it.skipIf(!existsSync(dist))('contains no creator-chapter text', () => {
    const titles = guide.chapters.find((c) => c.slug === 'creator')!.sections.map((s) => s.title);
    const js = readdirSync(join(dist, 'assets')).filter((f) => f.endsWith('.js')).map((f) => readFileSync(join(dist, 'assets', f), 'utf8')).join('\n');
    for (const title of titles) expect(js.includes(title), title).toBe(false);
  });
});

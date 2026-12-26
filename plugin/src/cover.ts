import { normalizeIsbn } from './book';

/**
 * A book's cover: 版元ドットコム's (img.hanmoto.com), shown from its own
 * address, unaltered, to introduce the book; it is never saved. Where it has
 * none (it answers a 50x71 "no image" placeholder), or the note says
 * `cover: none`, or the publisher refuses individuals' use of covers, the
 * book gets a cover drawn from its record instead; a cover saved in the note
 * only fills in where 版元ドットコム has none. The theme's decorate.py
 * (book_cover, drawn_cover) and side.js have the same rules.
 */
export const HANMOTO_COVER = (isbn: string): string => `https://img.hanmoto.com/bd/img/${isbn}.jpg`;
export const HANMOTO_PAGE = (isbn: string): string => `https://www.hanmoto.com/bd/isbn/${isbn}`;
/** Publishers whose covers are not shown, by ISBN prefix (978-4 and the publisher's code). */
export const NO_COVER_PUBLISHERS: Record<string, string> = {
  '978406': '講談社', // grants no use to individuals (kodansha.co.jp/copyright.html)
  '978408': '集英社', // reported to refuse individuals' use of covers
};
/** Whether the ISBN's publisher is one whose covers are not shown. */
export const coverWithheld = (isbn?: string): boolean => { const n = isbn ? normalizeIsbn(isbn) : undefined; return !!(n && NO_COVER_PUBLISHERS[n.slice(0, 6)]); };
const DRAWN_COLORS = ['#2f4f6f', '#7a3b2e', '#3d5a3d', '#5b4a7a', '#8a6d2f', '#6b3d5a', '#3a6a6a', '#5a5a5a'];

export interface CoverChoice { src?: string; fallback?: string; page?: string }

/** Where a book's cover comes from: `cover` is the note's front matter value(s), `saved` the saved cover's resource URL. */
export function bookCover(isbn: string | undefined, cover: string[] | undefined, saved?: string): CoverChoice {
  const isbn13 = isbn ? normalizeIsbn(isbn) : undefined;
  if ((cover ?? []).some(value => value.trim().toLowerCase() === 'none') || (isbn13 && NO_COVER_PUBLISHERS[isbn13.slice(0, 6)])) return {};
  if (isbn13) return { src: HANMOTO_COVER(isbn13), fallback: saved, page: HANMOTO_PAGE(isbn13) };
  return { src: saved };
}

/** The drawn cover's colour: the note's spine-color, else one picked by the label (or title). */
export function drawnColor(key: string, color?: string): string {
  if (color && /^#[0-9A-Fa-f]{6}$/.test(color)) return color;
  let hash = 0;
  for (const ch of key) hash = (hash * 31 + ch.codePointAt(0)!) >>> 0;
  return DRAWN_COLORS[hash % DRAWN_COLORS.length];
}

export function drawnCover(dom: Document, title: string, authors: string, label: string, color: string, cls = 'drawn-cover'): HTMLElement {
  const cover = dom.createElement('span'); cover.className = cls; cover.setAttribute('aria-hidden', 'true');
  cover.style.setProperty('--cover-color', color);
  for (const [name, text] of [['drawn-band', ''], ['drawn-title', title], ['drawn-author', authors], ['drawn-label', label]]) {
    const part = dom.createElement('span'); part.className = name; part.textContent = text; cover.append(part);
  }
  return cover;
}

/** The cover image, which gives way to `fallback`, then to nothing (`onGone`), when it fails or is the placeholder. */
export function coverImage(dom: Document, choice: CoverChoice, cls: string, onGone: (img: HTMLImageElement) => void): HTMLImageElement | undefined {
  if (!choice.src) return undefined;
  const img = dom.createElement('img'); img.className = cls; img.alt = '';
  let fallback = choice.fallback;
  if (/^https:\/\/img\.hanmoto\.com\//.test(choice.src)) img.crossOrigin = 'anonymous';
  const fail = () => {
    if (fallback) { const next = fallback; fallback = undefined; img.removeAttribute('crossorigin'); img.src = next; return; }
    onGone(img);
  };
  img.addEventListener('error', fail);
  img.addEventListener('load', () => { if (img.naturalWidth <= 60 && img.naturalHeight <= 80) fail(); });
  img.src = choice.src;
  return img;
}

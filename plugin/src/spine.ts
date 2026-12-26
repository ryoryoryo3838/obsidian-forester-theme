/**
 * Spines on the bookshelf (taxon Books), drawn from the note, as on the site
 * (miya-lis-forester-theme side.js keeps the same rules):
 *
 * - A label whose spines follow a known rule gets that layout: 講談社文庫
 *   (white, the author's colour as a band at the top, the call number and the
 *   label's name at the foot) and 電撃文庫 (the author's colour at the head
 *   with the label's name in white, the call number at the foot). The
 *   label's name is set as text; no logo is drawn.
 * - Any other book takes its colours from its cover: the ground from the
 *   cover's edge, the type from the strongest colour that stands out from it.
 *
 * `spine-color` and `spine-ink` (#RRGGBB) in the note override what the cover
 * gives (for a label, `spine-color` is the author's colour).
 */
export const SPINE_LABELS: Record<string, string> = { '講談社文庫': 'kodansha-bunko', '電撃文庫': 'dengeki-bunko' };
export const spineLabel = (series?: string): string | undefined =>
  series ? SPINE_LABELS[series.normalize('NFKC').replace(/\s+/g, '')] : undefined;

export type RGB = [number, number, number];
const channel = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const luminance = ([r, g, b]: RGB) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
export const contrast = (a: RGB, b: RGB) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
export const hex = (c: RGB) => '#' + c.map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
function hsv([r, g, b]: RGB): [number, number, number] {
  const max = Math.max(r, g, b) / 255, min = Math.min(r, g, b) / 255, d = max - min;
  let h = 0;
  if (d) h = max === r / 255 ? ((g - b) / 255 / d) % 6 : max === g / 255 ? (b - r) / 255 / d + 2 : (r - g) / 255 / d + 4;
  return [((h / 6) + 1) % 1, max ? d / max : 0, max];
}

/**
 * The colours of a cover's pixels (RGBA, `width` × `height`): the ground is the
 * commonest colour along the edge; the ink is the colour, among those that
 * stand out from the ground (contrast 3 or more), with the most pixels,
 * saturated ones counting more. With none, black or white.
 */
export function coverColors(data: ArrayLike<number>, width: number, height: number): { bg: string; ink: string } {
  const px = (x: number, y: number): RGB => { const i = (y * width + x) * 4; return [data[i], data[i + 1], data[i + 2]]; };
  const edge = new Map<string, { n: number; sum: RGB }>(), m = Math.max(2, Math.round(Math.min(width, height) / 20));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (x >= m && x < width - m && y >= m && y < height - m) continue;
    const c = px(x, y), k = c.map(v => Math.floor(v / 24)).join(), e = edge.get(k) ?? { n: 0, sum: [0, 0, 0] };
    e.n++; e.sum = [e.sum[0] + c[0], e.sum[1] + c[1], e.sum[2] + c[2]]; edge.set(k, e);
  }
  const top = [...edge.values()].sort((a, b) => b.n - a.n)[0];
  const bg: RGB = top ? [top.sum[0] / top.n, top.sum[1] / top.n, top.sum[2] / top.n] : [255, 255, 255];
  const buckets = new Map<string, { n: number; sum: RGB }>();
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const c = px(x, y);
    if (contrast(c, bg) < 3) continue;
    const [h, s, v] = hsv(c), k = (s > 0.35 && v > 0.25 ? String(Math.round(h * 12) % 12) : 'n') + '/' + Math.round(v * 4);
    const b = buckets.get(k) ?? { n: 0, sum: [0, 0, 0] };
    b.n++; b.sum = [b.sum[0] + c[0], b.sum[1] + c[1], b.sum[2] + c[2]]; buckets.set(k, b);
  }
  let ink: RGB | undefined, best = 0;
  for (const b of buckets.values()) {
    const c: RGB = [b.sum[0] / b.n, b.sum[1] / b.n, b.sum[2] / b.n], score = b.n * (0.35 + hsv(c)[1]);
    if (score > best) { best = score; ink = c; }
  }
  return { bg: hex(bg), ink: hex(ink ?? (luminance(bg) > 0.3 ? [17, 17, 17] : [255, 255, 255])) };
}

/** The cover's colours, read from the image at `src` on a small canvas; undefined when it cannot be read. */
export function readCoverColors(doc: Document, src: string): Promise<{ bg: string; ink: string } | undefined> {
  return new Promise(resolve => {
    const img = doc.createElement('img');
    if (/^https?:/.test(src)) img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const w = 48, h = Math.max(1, Math.round(48 * img.naturalHeight / Math.max(1, img.naturalWidth)));
        const canvas = doc.createElement('canvas'); canvas.width = w; canvas.height = h;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return resolve(undefined);
        ctx.drawImage(img, 0, 0, w, h);
        resolve(coverColors(ctx.getImageData(0, 0, w, h).data, w, h));
      } catch { resolve(undefined); }
    };
    img.onerror = () => resolve(undefined);
    img.src = src;
  });
}

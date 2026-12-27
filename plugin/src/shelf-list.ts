/**
 * A shelf note (taxon Books, Records) lists its books as ordinary links, one
 * per item of a bulleted or numbered list (`- [[喜嶋先生の静かな世界]]`), and
 * the shelf stands in the list's order. The list is the first one in the
 * note's own text whose every item is a single wiki link. The site's
 * decorate.py reads the same list from the page.
 */
const ITEM = /^\s*(?:[-*+]|\d+[.)])\s+(.*?)\s*$/;
const LINK = /^\[\[([^\]|#^]+)(?:[#^][^\]|]*)?(?:\|[^\]]*)?\]\]$/;

interface ShelfList { start: number; end: number; targets: string[] }

/** The first list of links among `lines`: its first and past-last line, and its targets. */
function findShelfList(lines: string[]): ShelfList | null {
  let fence = false;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i])) { fence = !fence; continue; }
    if (fence || !ITEM.test(lines[i])) continue;
    const start = i, targets: string[] = [];
    let ok = true;
    for (; i < lines.length && ITEM.test(lines[i]); i++) {
      const link = LINK.exec(ITEM.exec(lines[i])![1]);
      if (link) targets.push(link[1].trim()); else ok = false;
    }
    if (ok && targets.length) return { start, end: i, targets };
  }
  return null;
}

/** The list's link targets in order, or null when the note has no such list (then the shelf shows every book). */
export function shelfListTargets(source: string, from = 0, to = source.length): string[] | null {
  return findShelfList(source.slice(from, to).split('\n'))?.targets ?? null;
}

/**
 * The shelf note with `link` (a link text, as `[[link]]`) first in its list;
 * a new list at the end of the note when it has none; unchanged when the
 * book is listed already.
 */
export function addToShelfList(source: string, link: string): string {
  const body = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(source)?.[0].length ?? 0;
  const head = source.slice(0, body), lines = source.slice(body).split('\n');
  const found = findShelfList(lines);
  if (found?.targets.some(target => target === link)) return source;
  const item = `- [[${link}]]`;
  if (found) { lines.splice(found.start, 0, item); return head + lines.join('\n'); }
  const text = source.slice(body).replace(/\s*$/, '');
  return head + (text ? `${text}\n\n` : '') + item + '\n';
}

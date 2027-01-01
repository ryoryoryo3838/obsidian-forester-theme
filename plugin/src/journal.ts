/**
 * The journal, as on the site (decorate.py): a note a day (taxon Dates), which
 * stands in the report of its week (Weekly), that in its month's (Monthly) and
 * that in its year's (Yearly). Each is named by its id: 261119, 26W47 (ISO
 * 8601's week, from Monday), 2611, 26. A week belongs to the month of its
 * Thursday. One around January 1 is two weeks, so that a day stays in its own
 * year: the part with the Thursday keeps ISO's number, and the other is W53 to
 * December 31 or W00 from January 1. The journal's page (taxon Daily) shows the
 * lists written in it, in their order and depth; the calendar gathers the notes
 * by itself.
 */
import { decodeWikilinkLabel } from './hybrid-literal-label';
import type { HybridDocument, HybridResolution, HybridTree, SourceRange } from './hybrid-types';

export type JournalKind = 'year' | 'month' | 'week' | 'day';
interface Entry { tree: HybridTree; id: string; kind: JournalKind; title: string; week?: number; }
/** year -> month -> first day of the week -> days, all in UTC milliseconds. */
export interface Journal { notes: Map<string, Entry>; years: Map<number, Map<number, Map<number, number[]>>>; }

const DAY = 86400000;
const WEEKDAYS = '月火水木金土日';
const TAXA: Record<string, JournalKind> = { yearly: 'year', monthly: 'month', weekly: 'week', dates: 'day' };
const DAY_NAME = /^(?:\d{2}|\d{4})(-?)\d{2}\1\d{2}$/;
const OPENING = 110;
const COMMENTS = /<!--[\s\S]*?(?:-->|$)|%%[\s\S]*?(?:%%|$)/g;
const FENCES = /^ {0,3}(`{3,}|~{3,})[\s\S]*?(?:^ {0,3}\1.*$|$(?![\s\S]))/gm;

const two = (n: number) => String(n).padStart(2, '0');
const at = (time: number) => new Date(time);
const mondayOf = (day: number) => day - ((at(day).getUTCDay() + 6) % 7) * DAY;
const yearOf = (day: number) => at(day).getUTCFullYear();
/** A week is known by its first day: a Monday, or January 1. */
const weekOf = (day: number) => Math.max(mondayOf(day), Date.UTC(yearOf(day), 0, 1));
const weekEnd = (week: number) => Math.min(mondayOf(week) + 6 * DAY, Date.UTC(yearOf(week), 11, 31));
/** Counted in the week's own year, whose Thursdays make ISO's number: one before January 1 gives 0, one after December 31 gives 53. */
const weekNumber = (week: number) => 1 + Math.floor((mondayOf(week) + 3 * DAY - Date.UTC(yearOf(week), 0, 1)) / (7 * DAY));
/** The month of its Thursday, or its own if that is in the other year. */
const weekMonth = (week: number) => {
  const thursday = mondayOf(week) + 3 * DAY;
  return at(yearOf(thursday) === yearOf(week) ? thursday : week).getUTCMonth() + 1;
};
const dayId = (day: number) => two(at(day).getUTCFullYear() % 100) + two(at(day).getUTCMonth() + 1) + two(at(day).getUTCDate());
const weekId = (week: number) => `${two(yearOf(week) % 100)}W${two(weekNumber(week))}`;
const taxon = (tree: HybridTree) => tree.meta.taxon?.trim().toLowerCase() ?? '';

/** The journal's own page, whose lists are the journal's timeline. */
export const isJournalPage = (tree: HybridTree): boolean => taxon(tree) === 'daily';

function parse(id: string, kind: JournalKind): { year: number; month?: number; week?: number; day?: number } | null {
  const m = { year: /^(\d{2})$/, month: /^(\d{2})(\d{2})$/, week: /^(\d{2})W(\d{2})$/, day: /^(\d{2})(\d{2})(\d{2})$/ }[kind].exec(id);
  if (!m) return null;
  const year = 2000 + Number(m[1]), second = Number(m[2]);
  if (kind === 'year') return { year };
  if (kind === 'month') return second >= 1 && second <= 12 ? { year, month: second } : null;
  if (kind === 'week') {
    const week = Math.max(mondayOf(Date.UTC(year, 0, 4)) + (second - 1) * 7 * DAY, Date.UTC(year, 0, 1));
    return weekId(week) === id ? { year, week } : null;
  }
  const day = Date.UTC(year, second - 1, Number(m[3]));
  return dayId(day) === id ? { year, day, week: weekOf(day) } : null;
}

/** What a note is in the journal, by its taxon and id; a day may go without the taxon if its title is its date. */
export function journalKind(tree: HybridTree): JournalKind | null {
  const kind = TAXA[taxon(tree)] ?? (!taxon(tree) && DAY_NAME.test(tree.meta.title.trim()) ? 'day' : null);
  return kind && tree.id && parse(tree.id, kind) ? kind : null;
}

const ownTitle = (title: string, id?: string) => title === id || title === `20${id}` || DAY_NAME.test(title) ? '' : title;

export function gatherJournal(notes: HybridTree[]): Journal {
  const journal: Journal = { notes: new Map(), years: new Map() };
  const months = (year: number) => journal.years.get(year) ?? journal.years.set(year, new Map()).get(year)!;
  for (const tree of notes) {
    const kind = journalKind(tree);
    if (!kind) continue;
    const id = tree.id!, when = parse(id, kind)!;
    if (journal.notes.has(id)) continue;
    journal.notes.set(id, { tree, id, kind, week: when.week, title: ownTitle(tree.meta.title.trim(), id) });
    if (when.week === undefined) {
      const year = months(when.year);
      if (when.month && !year.has(when.month)) year.set(when.month, new Map());
      continue;
    }
    const year = months(when.year), month = weekMonth(when.week);
    const weeks = year.get(month) ?? year.set(month, new Map()).get(month)!;
    const days = weeks.get(when.week) ?? weeks.set(when.week, []).get(when.week)!;
    if (when.day !== undefined) days.push(when.day);
  }
  return journal;
}

/** How a note opens: its text before any section, without markup or embeds. */
export function journalOpening(source: string): string {
  const words = source.replace(COMMENTS, ' ').replace(FENCES, ' ')
    .split(/^ {0,3}#{1,6}\s/m)[0].replace(/!\[\[[^\]\n]*\]\]|!\[[^\]\n]*\]\([^)\n]*\)/g, ' ')
    .replace(/\[\[([^\]|\n]*)(?:\|([^\]\n]*))?\]\]/g, (_, target: string, alias?: string) => alias ?? target)
    .replace(/\[([^\]\n]*)\]\([^)\n]*\)/g, '$1').replace(/^\s*(?:>\s*)*(?:[-*+]|\d+[.)])?\s+(?:\[[ xX]\]\s+)?/gm, '')
    .replace(/(\*\*|__|==|~~|`)/g, '').replace(/\s+/g, ' ').trim();
  return words.length > OPENING ? words.slice(0, OPENING - 1).replace(/[ ,.、。]+$/, '') + '…' : words;
}

/** An item as written, its comments taken out. */
interface Item { text: string; children: Item[]; }
export interface JournalList extends SourceRange { items: Item[]; }

/** The lists of `source`, with their items nested by indentation as Markdown nests them. */
export function journalLists(source: string): JournalList[] {
  const blank = (text: string) => text.replace(/[^\r\n]/g, ' ');
  const lists: JournalList[] = [];
  let list: JournalList | undefined, open: { item: Item; inside: number }[] = [], from = 0;
  for (const line of source.replace(COMMENTS, blank).replace(FENCES, blank).split('\n')) {
    const marker = /^[ \t]*([-*])(?:[ \t]*\1){2,}\s*$/.test(line) ? null : /^([ \t]*)([-*+]|\d{1,9}[.)])(?=\s|$)(?:[ \t]+\[[ xX]\](?=\s))?(.*)$/.exec(line);
    const to = from + line.trimEnd().length, indent = [...marker?.[1] ?? ''].reduce((n, c) => c === '\t' ? n + 4 - n % 4 : n + 1, 0);
    if (marker && (list || indent < 4)) {
      if (!list) lists.push(list = { from, to, items: [] });
      while (open.length && indent < open[open.length - 1].inside) open.pop();
      const item: Item = { text: marker[3].trim(), children: [] };
      (open.length ? open[open.length - 1].item.children : list.items).push(item);
      open.push({ item, inside: indent + marker[2].length + 1 });
      list.to = to;
    } else if (list && line.trim()) {
      if (/^[ \t]/.test(line)) { const { item } = open[open.length - 1]; item.text = `${item.text} ${line.trim()}`.trim(); list.to = to; }
      else { list = undefined; open = []; }
    }
    from += line.length + 1;
  }
  return lists;
}

/** The journal's lists in the page's own text, above any section, at their places in its source. */
export function pageLists(document: HybridDocument): JournalList[] {
  const { root } = document;
  if (!isJournalPage(root)) return [];
  return journalLists(ownText(document, root)).map(list => ({ ...list, from: list.from + root.contentFrom, to: list.to + root.contentFrom }));
}
const ownText = (document: HybridDocument, tree: HybridTree) =>
  document.source.slice(tree.contentFrom, tree.children.reduce((to, child) => Math.min(to, child.from), tree.to));

/** What stands at an item: a note, a period without one, or (neither) words. */
export interface Place { text: string; title: string; opening: string; kind?: JournalKind; id?: string; tree?: HybridTree; children: Place[]; }

/** The periods that a note of the journal is in. */
function periodsOf(id: string, kind: JournalKind): string[] {
  const { year, week } = parse(id, kind)!;
  const yearId = two(year % 100);
  return week === undefined ? [yearId] : [weekId(week), yearId + two(weekMonth(week)), yearId];
}
const within = (places: Place[], period: string): boolean => places.some(place =>
  !!(place.tree && place.kind && periodsOf(place.id!, place.kind).includes(period)) || within(place.children, period));

/**
 * What the items show. A link to a note that is missing or not `shown` leaves
 * its children in its place; only a year, month or week with a shown note of
 * the journal in it still heads them, by its date alone, so that nothing tells
 * a withheld report from one never written.
 */
export function placeJournal(items: Item[], resolve: (target: string) => HybridResolution, shown: (document: HybridDocument, tree: HybridTree) => boolean): Place[] {
  return items.flatMap(({ text, children: inner }): Place[] => {
    const children = placeJournal(inner, resolve, shown), link = /^\[\[([^\]|]+)(?:\|([^\]]*))?\]\]$/.exec(text);
    if (!link) return text ? [{ text, title: journalOpening(text), opening: '', children }] : children;
    const found = resolve(link[1]), tree = found.status === 'resolved' ? found.tree : undefined;
    if (found.status === 'resolved' && shown(found.document, found.tree)) {
      const kind = journalKind(found.tree) ?? undefined, title = (link[2]?.trim() ? decodeWikilinkLabel(link[2]) : found.tree.meta.title).trim();
      return [{ text, title: kind ? ownTitle(title, found.tree.id) : title, opening: journalOpening(ownText(found.document, found.tree)), kind, id: found.tree.id, tree: found.tree, children }];
    }
    const id = tree ? tree.id ?? '' : link[1].trim(), kind = (['year', 'month', 'week'] as const).find(kind => parse(id, kind));
    return kind && within(children, id) ? [{ text: periodName(id, kind).join('. ').trim(), title: '', opening: '', kind, id, children }] : children;
  });
}

/** `source` with its lists as `placeJournal` leaves them: a period without a note is its name and the days it spans. */
export function publicLists(source: string, resolve: (target: string) => HybridResolution, shown: (document: HybridDocument, tree: HybridTree) => boolean): string {
  const lines = (places: Place[], indent: string): string[] => places.flatMap(place => [`${indent}- ${place.text}`, ...lines(place.children, `${indent}  `)]);
  return journalLists(source).reverse().reduce((text, list) =>
    text.slice(0, list.from) + lines(placeJournal(list.items, resolve, shown), '').join('\n') + text.slice(list.to), source);
}

/** A period's name and, for a week, the days it spans. */
function periodName(id: string, kind: JournalKind): [string, string] {
  if (kind === 'year') return [`20${id}年`, ''];
  if (kind === 'month') return [`${Number(id.slice(2))}月`, ''];
  const week = parse(id, kind)!.week!, from = at(week), to = at(weekEnd(week)), first = `${from.getUTCMonth() + 1}月${from.getUTCDate()}日`;
  return [id.slice(2), from.getTime() === to.getTime() ? first : `${first}–${to.getUTCMonth() === from.getUTCMonth() ? '' : `${to.getUTCMonth() + 1}月`}${to.getUTCDate()}日`];
}

/** A link target that names this very tree. */
export const treeTarget = (tree: HybridTree): string => tree.parentKey && tree.id ? `${tree.path}#^${tree.id}` : tree.path;

/** Opens a note; `newLeaf` with Ctrl or Cmd. */
export interface JournalHost { open(tree: HybridTree, newLeaf: boolean): void; register(cleanup: () => void): void; }

class Builder {
  constructor(private readonly dom: Document, private readonly host: JournalHost, private readonly current?: string) {}
  el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', ...children: (string | Node)[]): HTMLElementTagNameMap[K] {
    const el = this.dom.createElement(tag);
    if (cls) el.className = cls;
    el.append(...children.map(child => typeof child === 'string' ? this.dom.createTextNode(child) : child));
    return el;
  }
  link(tree: HybridTree, cls: string, ...children: (string | Node)[]): HTMLElement {
    const a = this.el('a', cls, ...children);
    a.setAttribute('href', '#');
    if (tree.id && tree.id === this.current) a.setAttribute('aria-current', 'page');
    const click = (event: MouseEvent) => { event.preventDefault(); event.stopPropagation(); this.host.open(tree, !!(event.ctrlKey || event.metaKey)); };
    a.addEventListener('click', click);
    this.host.register(() => a.removeEventListener('click', click));
    return a;
  }
  /** A period as Forester heads a tree: its name as the taxon, then its report's title and [id], or the days it spans. */
  heading(label: string, note?: { tree?: HybridTree; title: string }, span = ''): HTMLElement {
    const el = this.el('div', 'daily-heading', this.el('span', 'taxon', `${label}.`));
    if (note?.tree) el.append(...(note.title ? [` ${note.title}`] : []), ' ', this.link(note.tree, 'daily-slug', `[${note.tree.id}]`));
    else if (span) el.append(' ', this.el('span', 'daily-span', span));
    return el;
  }
  time(day: number, label: string): HTMLElement {
    const time = this.el('time', '', label);
    time.setAttribute('datetime', at(day).toISOString().slice(0, 10));
    return time;
  }
}
const newest = <T>(periods: Map<number, T>): [number, T][] => [...periods].sort((a, b) => b[0] - a[0]);

/**
 * The page's list as nested trees: a year is a section, a month or a week hangs
 * on a branch, and a day or any other note stands on a small circle. `month` is
 * the one around the places, which a day's date leaves out.
 */
export function renderJournal(dom: Document, places: Place[], host: JournalHost): HTMLElement | null {
  if (!places.length) return null;
  const b = new Builder(dom, host);
  const inside = (place: Place, month: number): HTMLElement[] => {
    if (place.kind === 'month') month = Number(place.id!.slice(2));
    if (place.kind && place.kind !== 'day') {
      const [name, span] = periodName(place.id!, place.kind);
      return [b.heading(name, place, span), ...(place.opening ? [b.el('div', 'daily-opening', place.opening)] : []), ...groups(place.children, month)];
    }
    const words: (string | Node)[] = [];
    if (place.kind) {
      const day = parse(place.id!, 'day')!.day!, date = at(day), own = date.getUTCMonth() + 1;
      words.push(b.el('span', 'taxon', b.time(day, `${own === month ? '' : `${own}月`}${date.getUTCDate()}日（${WEEKDAYS[(date.getUTCDay() + 6) % 7]}）`), '.'), ...(place.title ? [` ${place.title}`] : []));
    } else words.push(place.tree ? b.el('span', 'daily-title', place.title) : place.title);
    const line = b.el('span', 'daily-day', ...words);
    return [place.tree ? b.link(place.tree, 'daily-link', line, b.el('span', 'daily-opening', place.opening)) : line, ...groups(place.children, month)];
  };
  /** Neighbours of one kind share a list. */
  const groups = (places: Place[], month: number, top = false): HTMLElement[] => {
    const out: HTMLElement[] = [];
    for (const place of places) {
      if (top && place.kind === 'year') { out.push(b.el('section', 'daily-year', ...inside(place, month))); continue; }
      const cls = place.kind === 'year' || place.kind === 'month' ? 'daily-months' : place.kind === 'week' ? 'daily-weeks' : 'daily-days';
      if (out[out.length - 1]?.className !== cls) out.push(b.el('ul', cls));
      out[out.length - 1].append(b.el('li', '', ...inside(place, month)));
    }
    return out;
  };
  return b.el('div', 'daily', ...groups(places, 0, true));
}

/**
 * The small calendar for the sidebar, on the journal's page and its notes: the
 * months that hold something, each a fold, the current note's open; only the
 * weeks with a note or a report, a dot for a day without a note, nothing for a
 * day of the other year. Folds carry data-outline-key, by which the sidebar
 * keeps them as the reader left them.
 */
export function renderCalendar(dom: Document, journal: Journal, tree: HybridTree, host: JournalHost, kept: (key: string) => boolean | undefined = () => undefined): HTMLElement | null {
  const current = tree.id ? journal.notes.get(tree.id) : undefined;
  if (!journal.years.size || !(isJournalPage(tree) || current && journalKind(tree))) return null;
  const b = new Builder(dom, host, current?.id);
  const openYear = current ? 2000 + Number(current.id.slice(0, 2)) : Math.max(...journal.years.keys());
  const openMonth = current?.week !== undefined ? weekMonth(current.week) : current?.kind === 'month' ? Number(current.id.slice(2)) : Math.max(0, ...(journal.years.get(openYear)?.keys() ?? []));
  const fold = (key: string, heading: HTMLElement, inside: HTMLElement | null, opened: boolean): HTMLElement => {
    if (!inside) return heading;
    const details = b.el('details', '', b.el('summary', '', heading), inside);
    details.setAttribute('data-outline-key', key);
    if (kept(key) ?? opened) details.setAttribute('open', '');
    return details;
  };
  const root = b.el('div', 'side-calendar');
  for (const [year, months] of newest(journal.years)) {
    const yearId = two(year % 100), list = b.el('ul');
    for (const [month, weeks] of newest(months)) {
      const id = yearId + two(month), body = b.el('tbody');
      for (const [week, days] of [...weeks].sort((x, y) => x[0] - y[0])) {
        const name = `W${two(weekNumber(week))}`, report = journal.notes.get(weekId(week));
        const head = b.el('th', '', report ? b.link(report.tree, '', name) : name, '.');
        head.setAttribute('scope', 'row');
        if (report) head.setAttribute('title', report.title || report.id);
        const row = b.el('tr', '', head);
        for (let n = 0; n < 7; n++) {
          const day = mondayOf(week) + n * DAY;
          row.append(b.el('td', '', day < week || day > weekEnd(week) ? '' : days.includes(day) ? b.link(journal.notes.get(dayId(day))!.tree, '', b.time(day, String(at(day).getUTCDate()))) : '·'));
        }
        body.append(row);
      }
      const table = weeks.size ? b.el('table', '', b.el('thead', '', b.el('tr', '', b.el('td'), ...[...WEEKDAYS].map(d => b.el('th', '', d)))), body) : null;
      list.append(b.el('li', '', fold(`calendar:${id}`, b.heading(`${month}月`, journal.notes.get(id)), table, year === openYear && month === openMonth)));
    }
    root.append(fold(`calendar:${yearId}`, b.heading(`${year}年`, journal.notes.get(yearId)), months.size ? list : null, year === openYear));
  }
  return root;
}

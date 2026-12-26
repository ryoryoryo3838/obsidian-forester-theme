/**
 * The journal, as on the site (decorate.py): a note a day (taxon Dates), which
 * stands in the report of its week (Weekly), that in its month's (Monthly) and
 * that in its year's (Yearly). Each is named by its id: 261119, 26W47 (ISO
 * 8601's week, from Monday), 2611, 26. A week belongs to the month and year of
 * its Thursday; a period without a report still heads what was written in it.
 */
import type { HybridTree } from './hybrid-types';

export type JournalKind = 'year' | 'month' | 'week' | 'day';
export interface JournalNote { tree: HybridTree; opening: string; }
interface Entry extends JournalNote { id: string; kind: JournalKind; title: string; week?: number; }
/** year -> month -> Monday of the week -> days, all in UTC milliseconds. */
export interface Journal { notes: Map<string, Entry>; years: Map<number, Map<number, Map<number, number[]>>>; }

const DAY = 86400000;
const WEEKDAYS = '月火水木金土日';
const TAXA: Record<string, JournalKind> = { yearly: 'year', monthly: 'month', weekly: 'week', dates: 'day' };
const DAY_NAME = /^(?:\d{2}|\d{4})(-?)\d{2}\1\d{2}$/;
const OPENING = 110;

const two = (n: number) => String(n).padStart(2, '0');
const at = (time: number) => new Date(time);
const mondayOf = (day: number) => day - ((at(day).getUTCDay() + 6) % 7) * DAY;
const weekNumber = (monday: number) => 1 + Math.floor((monday + 3 * DAY - Date.UTC(at(monday + 3 * DAY).getUTCFullYear(), 0, 1)) / (7 * DAY));
const dayId = (day: number) => two(at(day).getUTCFullYear() % 100) + two(at(day).getUTCMonth() + 1) + two(at(day).getUTCDate());
const weekId = (monday: number) => `${two(at(monday + 3 * DAY).getUTCFullYear() % 100)}W${two(weekNumber(monday))}`;
const taxon = (tree: HybridTree) => tree.meta.taxon?.trim().toLowerCase() ?? '';

/** The journal's own page: every report and day under its heading. */
export const isJournalPage = (tree: HybridTree): boolean => taxon(tree) === 'daily';

function parse(id: string, kind: JournalKind): { year: number; month?: number; week?: number; day?: number } | null {
  const m = { year: /^(\d{2})$/, month: /^(\d{2})(\d{2})$/, week: /^(\d{2})W(\d{2})$/, day: /^(\d{2})(\d{2})(\d{2})$/ }[kind].exec(id);
  if (!m) return null;
  const year = 2000 + Number(m[1]), second = Number(m[2]);
  if (kind === 'year') return { year };
  if (kind === 'month') return second >= 1 && second <= 12 ? { year, month: second } : null;
  if (kind === 'week') {
    const week = mondayOf(Date.UTC(year, 0, 4)) + (second - 1) * 7 * DAY;
    return weekId(week) === id ? { year, week } : null;
  }
  const day = Date.UTC(year, second - 1, Number(m[3]));
  return dayId(day) === id ? { year, day, week: mondayOf(day) } : null;
}

/** What a note is in the journal, by its taxon and id; a day may go without the taxon if its title is its date. */
export function journalKind(tree: HybridTree): JournalKind | null {
  const kind = TAXA[taxon(tree)] ?? (!taxon(tree) && DAY_NAME.test(tree.meta.title.trim()) ? 'day' : null);
  return kind && tree.id && parse(tree.id, kind) ? kind : null;
}

export function gatherJournal(notes: JournalNote[]): Journal {
  const journal: Journal = { notes: new Map(), years: new Map() };
  const months = (year: number) => journal.years.get(year) ?? journal.years.set(year, new Map()).get(year)!;
  for (const note of notes) {
    const kind = journalKind(note.tree);
    if (!kind) continue;
    const id = note.tree.id!, when = parse(id, kind)!, title = note.tree.meta.title.trim();
    if (journal.notes.has(id)) continue;
    journal.notes.set(id, { ...note, id, kind, week: when.week, title: title === id || title === `20${id}` || DAY_NAME.test(title) ? '' : title });
    if (when.week === undefined) {
      const year = months(when.year);
      if (when.month && !year.has(when.month)) year.set(when.month, new Map());
      continue;
    }
    const thursday = at(when.week + 3 * DAY), year = months(thursday.getUTCFullYear()), month = thursday.getUTCMonth() + 1;
    const weeks = year.get(month) ?? year.set(month, new Map()).get(month)!;
    const days = weeks.get(when.week) ?? weeks.set(when.week, []).get(when.week)!;
    if (when.day !== undefined) days.push(when.day);
  }
  return journal;
}

/** How a note opens: its text before any section, without markup or embeds. */
export function journalOpening(source: string): string {
  const words = source.replace(/<!--[\s\S]*?(?:-->|$)|%%[\s\S]*?(?:%%|$)/g, ' ').replace(/^ {0,3}(`{3,}|~{3,})[\s\S]*?(?:^ {0,3}\1.*$|$(?![\s\S]))/gm, ' ')
    .split(/^ {0,3}#{1,6}\s/m)[0].replace(/!\[\[[^\]\n]*\]\]|!\[[^\]\n]*\]\([^)\n]*\)/g, ' ')
    .replace(/\[\[([^\]|\n]*)(?:\|([^\]\n]*))?\]\]/g, (_, target: string, alias?: string) => alias ?? target)
    .replace(/\[([^\]\n]*)\]\([^)\n]*\)/g, '$1').replace(/^\s*(?:>\s*)*(?:[-*+]|\d+[.)])?\s+(?:\[[ xX]\]\s+)?/gm, '')
    .replace(/(\*\*|__|==|~~|`)/g, '').replace(/\s+/g, ' ').trim();
  return words.length > OPENING ? words.slice(0, OPENING - 1).replace(/[ ,.、。]+$/, '') + '…' : words;
}

/** Opens a note; `newLeaf` with Ctrl or Cmd. */
export interface JournalHost { open(tree: HybridTree, newLeaf: boolean): void; register(cleanup: () => void): void; }

class Builder {
  constructor(private readonly dom: Document, private readonly journal: Journal, private readonly host: JournalHost, private readonly current?: string) {}
  el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', ...children: (string | Node)[]): HTMLElementTagNameMap[K] {
    const el = this.dom.createElement(tag);
    if (cls) el.className = cls;
    el.append(...children.map(child => typeof child === 'string' ? this.dom.createTextNode(child) : child));
    return el;
  }
  link(id: string, cls: string, ...children: (string | Node)[]): HTMLElement {
    const a = this.el('a', cls, ...children), tree = this.journal.notes.get(id)!.tree;
    a.setAttribute('href', '#');
    if (id === this.current) a.setAttribute('aria-current', 'page');
    const click = (event: MouseEvent) => { event.preventDefault(); event.stopPropagation(); this.host.open(tree, !!(event.ctrlKey || event.metaKey)); };
    a.addEventListener('click', click);
    this.host.register(() => a.removeEventListener('click', click));
    return a;
  }
  /** A period as Forester heads a tree: its name as the taxon, then its report's title and [id], or the days it spans. */
  heading(label: string, id: string, span = ''): HTMLElement {
    const el = this.el('div', 'daily-heading', this.el('span', 'taxon', `${label}.`)), note = this.journal.notes.get(id);
    if (note) el.append(...(note.title ? [` ${note.title}`] : []), ' ', this.link(id, 'daily-slug', `[${id}]`));
    else if (span) el.append(' ', this.el('span', 'daily-span', span));
    return el;
  }
  opening(id: string): HTMLElement[] {
    const words = this.journal.notes.get(id)?.opening;
    return words ? [this.el('div', 'daily-opening', words)] : [];
  }
  time(day: number, label: string): HTMLElement {
    const time = this.el('time', '', label);
    time.setAttribute('datetime', at(day).toISOString().slice(0, 10));
    return time;
  }
}
const newest = <T>(periods: Map<number, T>): [number, T][] => [...periods].sort((a, b) => b[0] - a[0]);

/** The journal as nested trees, newest first, for the page of taxon Daily. */
export function renderJournal(dom: Document, journal: Journal, host: JournalHost): HTMLElement | null {
  if (!journal.years.size) return null;
  const b = new Builder(dom, journal, host), root = b.el('div', 'daily');
  for (const [year, months] of newest(journal.years)) {
    const yearId = two(year % 100), inner = b.el('ul', 'daily-months');
    for (const [month, weeks] of newest(months)) {
      const id = yearId + two(month), groups = b.el('ul', 'daily-weeks');
      for (const [week, days] of newest(weeks)) {
        const from = at(week), to = at(week + 6 * DAY), items = b.el('ul', 'daily-days');
        for (const day of [...days].sort((x, y) => y - x)) {
          const note = journal.notes.get(dayId(day))!, date = at(day), other = date.getUTCMonth() + 1 !== month;
          const label = `${other ? `${date.getUTCMonth() + 1}月` : ''}${date.getUTCDate()}日（${WEEKDAYS[(date.getUTCDay() + 6) % 7]}）`;
          items.append(b.el('li', '', b.link(dayId(day), 'daily-link',
            b.el('span', 'daily-day', b.el('span', 'taxon', b.time(day, label), '.'), ...(note.title ? [` ${note.title}`] : [])),
            b.el('span', 'daily-opening', note.opening))));
        }
        const end = `${to.getUTCMonth() === from.getUTCMonth() ? '' : `${to.getUTCMonth() + 1}月`}${to.getUTCDate()}日`;
        groups.append(b.el('li', '', b.heading(`W${two(weekNumber(week))}`, weekId(week), `${from.getUTCMonth() + 1}月${from.getUTCDate()}日–${end}`),
          ...b.opening(weekId(week)), ...(days.length ? [items] : [])));
      }
      inner.append(b.el('li', '', b.heading(`${month}月`, id), ...b.opening(id), ...(weeks.size ? [groups] : [])));
    }
    root.append(b.el('section', 'daily-year', b.heading(`${year}年`, yearId), ...b.opening(yearId), ...(months.size ? [inner] : [])));
  }
  return root;
}

/**
 * The small calendar for the sidebar, on the journal's page and its notes: the
 * months that hold something, each a fold, the current note's open; only the
 * weeks with a note or a report, a dot for a day without a note. Folds carry
 * data-outline-key, by which the sidebar keeps them as the reader left them.
 */
export function renderCalendar(dom: Document, journal: Journal, tree: HybridTree, host: JournalHost, kept: (key: string) => boolean | undefined = () => undefined): HTMLElement | null {
  const current = tree.id ? journal.notes.get(tree.id) : undefined;
  if (!journal.years.size || !(isJournalPage(tree) || current && journalKind(tree))) return null;
  const b = new Builder(dom, journal, host, current?.id);
  const thursday = current?.week !== undefined ? at(current.week + 3 * DAY) : undefined;
  const openYear = thursday?.getUTCFullYear() ?? (current ? 2000 + Number(current.id.slice(0, 2)) : Math.max(...journal.years.keys()));
  const openMonth = thursday ? thursday.getUTCMonth() + 1 : current?.kind === 'month' ? Number(current.id.slice(2)) : Math.max(0, ...(journal.years.get(openYear)?.keys() ?? []));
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
        const head = b.el('th', '', report ? b.link(report.id, '', name) : name, '.');
        head.setAttribute('scope', 'row');
        if (report) head.setAttribute('title', report.title || report.id);
        const row = b.el('tr', '', head);
        for (let n = 0; n < 7; n++) {
          const day = week + n * DAY;
          row.append(b.el('td', '', days.includes(day) ? b.link(dayId(day), '', b.time(day, String(at(day).getUTCDate()))) : '·'));
        }
        body.append(row);
      }
      const table = weeks.size ? b.el('table', '', b.el('thead', '', b.el('tr', '', b.el('td'), ...[...WEEKDAYS].map(d => b.el('th', '', d)))), body) : null;
      list.append(b.el('li', '', fold(`calendar:${id}`, b.heading(`${month}月`, id), table, year === openYear && month === openMonth)));
    }
    root.append(fold(`calendar:${yearId}`, b.heading(`${year}年`, yearId), months.size ? list : null, year === openYear));
  }
  return root;
}

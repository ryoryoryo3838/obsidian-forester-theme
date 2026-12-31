import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { gatherJournal, journalKind, journalLists, journalOpening, placeJournal, publicLists, renderCalendar, renderJournal } from './build/journal.mjs';
const { document } = parseHTML('<html><body></body></html>');
const tree = (id, taxon, title = id) => ({ id, path: `DAILY/${id}.md`, key: id, meta: { title, taxon, authors: [], dates: [], citationAuthors: [] }, children: [] });
const host = () => { const opened = []; return { opened, open: (t, leaf) => opened.push([t.id, leaf]), register() {} }; };
const notes = [tree('26', 'Yearly', '言葉を絞る年'), tree('2612', 'Monthly'), tree('26W53', 'Weekly', '年またぎ'), tree('261231', 'Dates'), tree('270103', 'Dates'),
  tree('261224', 'Dates', '題のある日'), tree('260829', undefined, '2026-08-29'), tree('2609', 'Monthly', '休んだ月'), tree('25', 'Yearly'), tree('373924', undefined, 'ほかのノート')];
const journal = gatherJournal(notes);
const daily = tree('daily', 'Daily', 'Daily');

test('only dated notes of the journal belong to it', () => {
  assert.deepEqual([['261119', 'Dates'], ['26W47', 'Weekly'], ['2611', 'Monthly'], ['26', 'yearly'], ['261340', 'Dates'], ['26W54', 'Weekly'], ['2613', 'Monthly'], ['261119', 'Weekly'], ['261119', 'Book'], ['261119', undefined]]
    .map(args => journalKind(tree(...args))), ['day', 'week', 'month', 'year', null, null, null, null, null, 'day']);
  assert.equal(journalKind(tree('373924', undefined, 'メモ')), null);
});
/** The notes by id, as a link finds them; each opens with its id. */
const resolve = target => {
  const found = notes.find(note => note.id === target);
  if (!found) return { status: 'missing', message: '' };
  const source = `${target} の書き出し`, whole = { ...found, contentFrom: 0, to: source.length };
  return { status: 'resolved', tree: whole, document: { source, root: whole } };
};
const all = () => true, places = (source, shown = all) => journalLists(source).flatMap(list => placeJournal(list.items, resolve, shown));
const render = (source, h = host()) => renderJournal(document, places(source), h);
const texts = (el, s) => [...el.querySelectorAll(s)].map(e => e.textContent);
const PAGE = '- [[26]]\n  - [[2612]]\n    - [[26W53]]\n      - [[270103]]\n      - [[261231]]\n    - [[26W52]]\n      - [[261224]]\n  - [[2608]]\n    - [[26W35]]\n      - [[260829]]\n- [[25]]\n';

test('the page shows its list: years, months, weeks and days in the order and depth written', () => {
  const h = host(), el = render(PAGE, h);
  assert.deepEqual(texts(el, '.daily-year > .daily-heading'), ['2026年. 言葉を絞る年 [26]', '2025年. [25]']);
  assert.deepEqual(texts(el, '.daily-year > .daily-months > li > .daily-heading'), ['12月. [2612]', '8月.']);
  assert.deepEqual(texts(el, '.daily-months > li > .daily-weeks > li > .daily-heading'), ['W53. 年またぎ [26W53]', 'W52. 12月21日–27日', 'W35. 8月24日–30日']);
  assert.deepEqual(texts(el, '.daily-weeks > li > .daily-days .daily-day'), ['1月3日（日）.', '31日（木）.', '24日（木）. 題のある日', '29日（土）.']);
  assert.equal(texts(el, '.daily-link > .daily-opening')[0], '270103 の書き出し');
  el.querySelector('.daily-link').dispatchEvent(new (parseHTML('').window.Event)('click', { cancelable: true }));
  assert.deepEqual(h.opened, [['270103', false]]);
  assert.deepEqual(texts(render('- [[25]]\n- [[26]]\n  - [[260829]]\n  - [[261231]]\n'), '.taxon'), ['2025年.', '2026年.', '8月29日（土）.', '12月31日（木）.']);
});
test('undated notes, aliases and words stand anywhere, and a note as often as it is written', () => {
  const el = render('* [[373924]]\n* 旅 **先** %%[[25]]%%\n\t* [[261231|大晦日]]\n\n\t* [[261231]]\n\n1. [[373924|別名]]\n   続き\n');
  assert.deepEqual(texts(el, '.daily-day'), ['ほかのノート', '旅 先', '12月31日（木）. 大晦日', '12月31日（木）.', '別名 続き']);
  assert.deepEqual(texts(el, '.daily-title'), ['ほかのノート']); assert.equal(el.querySelectorAll('.daily-days .daily-days li').length, 2);
});
test('lists in comments and code, and an empty page, show nothing', () => {
  assert.deepEqual(journalLists('%%\n- [[26]]\n%%\n<!--\n- a\n-->\n```\n- b\n```\n---\n* * *\n    - code\n'), []);
  assert.equal(render('本文だけ。\n'), null);
  const source = '前\n\n- a\n  - b\n後\n\n- c\n'; assert.deepEqual(journalLists(source).map(l => source.slice(l.from, l.to)), ['- a\n  - b', '- c']);
});
test('a missing or withheld note leaves its children; a period heads them only by what is shown in it', () => {
  assert.deepEqual(texts(render('- [[ない]]\n  - [[25]]\n- [[261230]]\n- [[27]]\n  - [[373924]]\n'), '.daily-heading, .daily-day'), ['2025年. [25]', 'ほかのノート']);
  const open = new Set(['261231', '373924']), only = (_, t) => open.has(t.id);
  const wire = source => publicLists(source, resolve, only);
  assert.equal(wire(`前。\n\n${PAGE}\n後。`), '前。\n\n- 2026年.\n  - 12月.\n    - W53. 12月28日–1月3日\n      - [[261231]]\n\n後。');
  assert.equal(wire('- [[26W52|秘密の別名]]\n  - [[261224]]\n  - [[261231]]\n  - [[373924]]\n- [[2609]]\n- [[2610]]\n- 旅\n'), '- [[261231]]\n- [[373924]]\n- 旅\n');
  assert.equal(wire('- [[270103]]\n  - [[26W53]]\n    - [[270103]]\n'), '\n');
  // A withheld report (W53) and one never written (as W35) leave the same.
  assert.equal(publicLists('- [[26W53]]\n  - [[261231]]\n', resolve, only), publicLists('- [[26W53]]\n  - [[261231]]\n', target => target === '26W53' ? resolve('') : resolve(target), only));
});
test('the calendar shows on journal notes only, opens the month of the note and marks it', () => {
  const at = t => renderCalendar(document, journal, t, host());
  assert.equal(at(tree('x', 'Book')), null);
  const el = at(tree('270103', 'Dates')), open = el.querySelectorAll('li details[open]');
  assert.equal(open.length, 1); assert.equal(open[0].getAttribute('data-outline-key'), 'calendar:2612');
  assert.deepEqual([...open[0].querySelectorAll('tbody tr')].map(r => [...r.children].map(c => c.textContent).join(' ')), ['W52. · · · 24 · · ·', 'W53. · · · 31 · · 3']);
  assert.deepEqual([...el.querySelectorAll('[aria-current]')].map(a => a.textContent), ['3']);
  assert.deepEqual([...at(tree('26W53', 'Weekly')).querySelectorAll('[aria-current]')].map(a => a.textContent), ['W53']);
  assert.deepEqual([...at(tree('2609', 'Monthly')).querySelectorAll('[aria-current]')].map(a => a.textContent), ['[2609]']);
  assert.equal(at(daily).querySelector('li details[open]').getAttribute('data-outline-key'), 'calendar:2612');
  assert.equal(renderCalendar(document, journal, daily, host(), () => false).querySelector('details[open]'), null);
  assert.equal(renderCalendar(document, gatherJournal([]), daily, host()), null);
});
test('a note opens with its own words, without embeds, comments, code or later sections', () => {
  assert.equal(journalOpening('\n話す**速さ**を[[x|直す]]。\n%%内緒%%\n- [ ] 一つ\n- 二つ\n\n![[261119]]\n```\ncode\n```\n[a](https://x.example)\n## 節\nあと'), '話す速さを直す。 一つ 二つ a');
  assert.equal(journalOpening('あ'.repeat(200)).length, 110);
});

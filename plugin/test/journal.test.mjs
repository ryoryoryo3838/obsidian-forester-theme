import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { gatherJournal, journalKind, journalOpening, renderCalendar, renderJournal } from './build/journal.mjs';
const { document } = parseHTML('<html><body></body></html>');
const tree = (id, taxon, title = id) => ({ id, path: `DAILY/${id}.md`, key: id, meta: { title, taxon, authors: [], dates: [], citationAuthors: [] }, children: [] });
const note = (...args) => ({ tree: tree(...args), opening: `${args[0]} の書き出し` });
const host = () => { const opened = []; return { opened, open: (t, leaf) => opened.push([t.id, leaf]), register() {} }; };
const journal = gatherJournal([note('26', 'Yearly', '言葉を絞る年'), note('2612', 'Monthly'), note('26W53', 'Weekly', '年またぎ'), note('261231', 'Dates'), note('270103', 'Dates'),
  note('261224', 'Dates', '題のある日'), note('260829', undefined, '2026-08-29'), note('2609', 'Monthly', '休んだ月'), note('25', 'Yearly'), note('373924', undefined, 'ほかのノート')]);
const daily = tree('daily', 'Daily', 'Daily');

test('only dated notes of the journal belong to it', () => {
  assert.deepEqual([['261119', 'Dates'], ['26W47', 'Weekly'], ['2611', 'Monthly'], ['26', 'yearly'], ['261340', 'Dates'], ['26W54', 'Weekly'], ['2613', 'Monthly'], ['261119', 'Weekly'], ['261119', 'Book'], ['261119', undefined]]
    .map(args => journalKind(tree(...args))), ['day', 'week', 'month', 'year', null, null, null, null, null, 'day']);
  assert.equal(journalKind(tree('373924', undefined, 'メモ')), null);
});
test('the page nests years, months, weeks and days, newest first; a week has one place, by its Thursday', () => {
  const h = host(), el = renderJournal(document, journal, h), texts = s => [...el.querySelectorAll(s)].map(e => e.textContent);
  assert.deepEqual(texts('.daily-year > .daily-heading'), ['2026年. 言葉を絞る年 [26]', '2025年. [25]']);
  assert.deepEqual(texts('.daily-months > li > .daily-heading'), ['12月. [2612]', '9月. 休んだ月 [2609]', '8月.']);
  assert.deepEqual(texts('.daily-weeks > li > .daily-heading'), ['W53. 年またぎ [26W53]', 'W52. 12月21日–27日', 'W35. 8月24日–30日']);
  assert.deepEqual(texts('.daily-day'), ['1月3日（日）.', '31日（木）.', '24日（木）. 題のある日', '29日（土）.']);
  el.querySelector('.daily-link').dispatchEvent(new (parseHTML('').window.Event)('click', { cancelable: true }));
  assert.deepEqual(h.opened, [['270103', false]]);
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

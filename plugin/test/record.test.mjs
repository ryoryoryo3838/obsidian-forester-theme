import test from 'node:test';
import assert from 'node:assert/strict';
import { fillRecordFrontmatter, lookupRecord, recordFileNames, recordId, recordNote, searchRecords, sleeveUrl } from './build/record.mjs';

const ID = '14cfc058-73ac-3028-8661-5e87c101c029';
function fake(...answers) {
  const calls = [], waits = [];
  return { calls, waits, wait: async ms => { waits.push(ms); }, fetch: async (url, init) => {
    calls.push([url, init.headers['User-Agent']]);
    const answer = answers.shift();
    if (typeof answer === 'number') return { ok: false, status: answer, text: async () => '' };
    return { ok: true, status: 200, text: async () => JSON.stringify(answer) };
  } };
}
const group = { id: ID, title: '風街ろまん', 'primary-type': 'Album', 'first-release-date': '1971-11-20', 'artist-credit': [{ name: '甲', joinphrase: ' & ' }, { name: '乙' }] };
const release = (date, label, status = 'Official') => ({ date, status, 'label-info': label ? [{ label: { name: label } }] : [], 'release-group': group });
const failure = code => error => error.code === code;

test('search lists albums and asks a busy server again, spacing the requests', async () => {
  const deps = fake(503, { 'release-groups': [group, { title: 'no id' }] });
  assert.deepEqual(await searchRecords(deps, '風街 AC/DC'), [{ id: ID, title: '風街ろまん', artist: '甲 & 乙', kind: 'Album', year: '1971' }]);
  assert.equal(deps.calls.length, 2);
  assert.ok(deps.calls[0][0].endsWith('&query=' + encodeURIComponent('風街 AC/DC')));
  assert.ok(deps.calls.every(([, agent]) => agent.startsWith('forester-hybrid-records/')));
  assert.ok(deps.waits.every(ms => ms >= 1000));
});

test('a server that stays busy, or an unknown album, is a plain failure, and the next request still runs', async () => {
  const busy = fake(503, 503, 503, 503, 503);
  await assert.rejects(searchRecords(busy, 'x'), failure('musicbrainz-unavailable'));
  assert.equal(busy.calls.length, 4);
  await assert.rejects(lookupRecord(fake(404), ID), failure('not-found'));
  assert.equal(await lookupRecord(fake({ releases: [] }), ID), undefined);
});

test('the label is that of the earliest official release naming one', async () => {
  const deps = fake({ releases: [release('2009-02-18', '再発'), release('1971-11-20', '海賊', 'Bootleg'), release('1971-11-20', 'URC'), release('1970', '')] });
  assert.deepEqual(await lookupRecord(deps, ID), { id: ID, title: '風街ろまん', artists: ['甲', '乙'], year: '1971', label: 'URC' });
});

test('the note, and filling only what is empty', () => {
  const record = { id: ID, title: 'A: "B"', artists: ['甲'], year: '1971', label: 'URC' };
  assert.equal(recordNote(record, '12E3', '2026-12-22', ID + '.jpg'), `---
forester-id: "12E3"
title: "A: \\"B\\""
taxon: Record
dates: 2026-12-22
citation-authors:
  - "甲"
venue: "URC"
publication-year: "1971"
external: https://musicbrainz.org/release-group/${ID}
cover: "[[${ID}.jpg]]"
---

`);
  const fm = { title: '自分の題', venue: '' };
  assert.deepEqual(fillRecordFrontmatter(fm, record, '2026-12-22'), ['taxon', 'dates', 'citation-authors', 'venue', 'publication-year', 'external']);
  assert.equal(fm.title, '自分の題');
  assert.deepEqual(recordFileNames(record), ['A B', 'A B (甲)']);
  assert.equal(recordId(`https://musicbrainz.org/release-group/${ID}?x`), ID);
  assert.equal(recordId('https://example.com/release-group/' + ID), undefined);
  assert.equal(sleeveUrl(ID), `https://coverartarchive.org/release-group/${ID}/front-500`);
});

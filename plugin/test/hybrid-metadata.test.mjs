import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

// Exercise fresh production code without writing bundles or using a stale test/build artifact.
const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/hybrid-core.ts', import.meta.url))],
  bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'warning',
});
const core = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);
const options = { folders: ['hybrid'], publicFolders: [], reservedIds: [] };
const parse = (source, overrides = {}) => core.parseHybrid('hybrid/Metadata.md', source, { ...options, ...overrides });

test('contributors are preserved on their declaring tree, not inherited like authors and dates', () => {
  const source = `---
authors: ["[[Alice]]"]
dates: ["[[2026-10-04]]"]
contributors: ["[[Root contributor]]"]
---
# Root
%% contributors: "[[Root comment contributor]]" %%
Root body
## Parent
%% forester
contributors: ["[[Parent contributor]]", "[[Another contributor]]"]
authors: Bob
dates: [2025]
%%
Parent body
### Child
Child body
## Sibling
Sibling body
`;
  const doc = parse(source);
  const [root, parent, child, sibling] = doc.trees;
  assert.deepEqual(root.meta.contributors, ['[[Root contributor]]', '[[Root comment contributor]]']);
  assert.deepEqual(parent.meta.contributors, ['[[Parent contributor]]', '[[Another contributor]]']);
  for (const tree of [child, sibling]) assert.equal(Object.hasOwn(tree.meta, 'contributors'), false);
  assert.deepEqual(child.meta.authors, ['[[Alice]]', 'Bob']);
  assert.deepEqual(child.meta.dates, ['[[2026-10-04]]', '2025']);
  assert.deepEqual(sibling.meta.authors, ['[[Alice]]']);
  assert.deepEqual(sibling.meta.dates, ['[[2026-10-04]]']);
  assert.deepEqual(doc.diagnostics, []);
  assert.equal(doc.source, source);
  assert.ok(source.slice(parent.contentFrom).startsWith('Parent body\n'));
});

test('recognized native properties survive frontmatter and subtree comments without inheritance', () => {
  const rootProperties = {
    position: ['Professor'], institution: ['[[University]]', '[[Institute]]'],
    venue: ['Root venue'], source: ['[[Source]]'], doi: ['10.1000/root'],
    orcid: ['0000-0000-0000-000X'], external: ['https://example.org/root'],
    slides: ['https://example.org/slides', '[[Slides]]'], video: ['https://example.org/video'],
    bibtex: ['@article{root,\n  title = {Root title}\n}'],
  };
  const localProperties = Object.fromEntries(Object.keys(rootProperties).map(key => [key, [`Local ${key}`, `Second ${key}`]]));
  const source = `---
position: Professor
institution: ["[[University]]", "[[Institute]]"]
venue: Root venue
source: "[[Source]]"
doi: 10.1000/root
orcid: 0000-0000-0000-000X
external: https://example.org/root
slides: [https://example.org/slides, "[[Slides]]"]
video: https://example.org/video
bibtex: |-
  @article{root,
    title = {Root title}
  }
custom-private: {nested: [not, native, properties]}
citation-authors: [Bibliographic author]
publication-year: 2024
---
# Root
Root body
## Parent
%% forester
${JSON.stringify(localProperties)}
%%
Parent body
### Child
Child body
## Sibling
Sibling body
`;
  const doc = parse(source);
  const [root, parent, child, sibling] = doc.trees;
  assert.deepEqual(root.meta.properties, rootProperties);
  assert.deepEqual(parent.meta.properties, localProperties);
  for (const tree of [child, sibling]) assert.equal(Object.hasOwn(tree.meta, 'properties'), false);
  assert.deepEqual(root.meta.citationAuthors, ['Bibliographic author']);
  assert.equal(root.meta.publicationYear, '2024');
  assert.deepEqual(parent.meta.citationAuthors, []);
  assert.equal(parent.meta.publicationYear, undefined);
  assert.deepEqual(doc.diagnostics, []);
  assert.equal(doc.source, source);
  assert.ok(source.slice(parent.contentFrom).startsWith('Parent body\n'));
});

test('author display flags stay local native properties without erasing inherited authors', () => {
  for (const value of [false, 'false', ['false'], true, 'true']) {
    const source = `---
${JSON.stringify({ authors: ['Alice'], dates: ['2026-10-04'], author: value, 'citation-authors': ['Cite'], 'publication-year': 2020 })}
---
# Root
Root body
## Parent
%% author: false, authors: Bob %%
Parent body
### Child
Child body
`;
    const doc = parse(source);
    const [root, parent, child] = doc.trees;
    assert.deepEqual(root.meta.properties, { author: [String(value)] });
    assert.deepEqual(parent.meta.properties, { author: ['false'] });
    assert.equal(Object.hasOwn(child.meta, 'properties'), false);
    assert.deepEqual(root.meta.authors, ['Alice']);
    assert.deepEqual(child.meta.authors, ['Alice', 'Bob']);
    assert.deepEqual(child.meta.dates, ['2026-10-04']);
    assert.deepEqual(root.meta.citationAuthors, ['Cite']);
    assert.equal(root.meta.publicationYear, '2020');
    assert.deepEqual(child.meta.citationAuthors, []);
    assert.equal(child.meta.publicationYear, undefined);
    assert.deepEqual(doc.diagnostics, []);
  }
});

test('malformed native metadata is rejected rather than flattened or stored as empty declarations', () => {
  const keys = ['contributors', 'position', 'institution', 'venue', 'source', 'doi', 'orcid', 'external', 'slides', 'video', 'bibtex', 'author'];
  const invalidValues = [null, 42, { nested: 'not text' }, [['nested list']], ['valid', 42], ['valid', null], ['valid', false]];
  for (const key of keys) {
    for (const value of [...invalidValues, ...(key === 'author' ? [] : [false, true])]) {
      const values = { publish: true, 'public-title': true, [key]: value };
      for (const subtree of [false, true]) {
        const source = subtree
          ? `---\npublish: true\n---\n# Root\nRoot body\n## Child\n%% ${JSON.stringify(values)} %%\nChild body\n`
          : `---\n${JSON.stringify(values)}\n---\n# Root\nRoot body\n`;
        const doc = parse(source, { publicFolders: ['hybrid'] });
        const tree = subtree ? doc.trees[1] : doc.root;
        assert.ok(doc.diagnostics.some(d => d.code === 'invalid-metadata' && d.severity === 'error' && d.line === tree.line && d.message.startsWith(`${key} `)), `${key}: ${JSON.stringify(value)}`);
        assert.equal(Object.hasOwn(tree.meta, key === 'contributors' ? 'contributors' : 'properties'), false);
        assert.equal(tree.meta.publish, false);
        assert.equal(tree.meta.publicTitle, false);
        assert.equal(doc.source, source);
        if (subtree) assert.equal(doc.root.meta.publish, true);
      }
    }
  }
});

// Characterize the probed parser contract: singular author/date are not attribution aliases.
test('singular author and date do not populate plural attribution or publication citation fields', () => {
  const doc = parse(`---
author: Alice
date: 2026-10-04
---
# Root
Root body
## Child
%% author: Bob, date: 2025 %%
Child body
`);
  assert.deepEqual(doc.root.meta.properties, { author: ['Alice'] });
  assert.deepEqual(doc.trees[1].meta.properties, { author: ['Bob'] });
  for (const tree of doc.trees) {
    assert.deepEqual(tree.meta.authors, []);
    assert.deepEqual(tree.meta.dates, []);
    assert.deepEqual(tree.meta.citationAuthors, []);
    assert.equal(tree.meta.publicationYear, undefined);
  }
  assert.deepEqual(doc.diagnostics, []);
});

test('optional native fields remain absent for unknown metadata and disabled documents', () => {
  const source = `---
properties: {institution: [must not flatten]}
custom-private: {nested: [must, stay, unknown]}
---
# Root
%% properties: {venue: [must not flatten]} %%
Root body
## Child
Child body
`;
  const enabled = parse(source);
  assert.deepEqual(enabled.frontmatter.properties, { institution: ['must not flatten'] });
  assert.deepEqual(enabled.diagnostics, []);
  const disabled = parse('---\nforester-mode: false\ncontributors: Alice\nvenue: Private\nauthor: false\n---\n# Root\n', {excludedFolders: ['hybrid']});
  assert.equal(disabled.enabled, false);
  for (const doc of [enabled, disabled]) {
    for (const tree of doc.trees) {
      assert.equal(Object.hasOwn(tree.meta, 'contributors'), false);
      assert.equal(Object.hasOwn(tree.meta, 'properties'), false);
    }
  }
});

test('successive native declarations accumulate without mutating the CRLF source or body ranges', () => {
  const source = `---
contributors: First
venue: [First venue]
---
%% venue: Before H1, contributors: Before H1 %%
# Root
%% forester
venue: [After H1, "[[Venue]]"]
contributors: After H1
%%
Root body
## Child
%% venue: Child venue %%
%% venue: [Second child venue], contributors: [Child contributor] %%
Child body
`.replace(/\n/g, '\r\n');
  const doc = parse(source);
  assert.deepEqual(doc.root.meta.properties, { venue: ['First venue', 'Before H1', 'After H1', '[[Venue]]'] });
  assert.deepEqual(doc.root.meta.contributors, ['First', 'Before H1', 'After H1']);
  assert.deepEqual(doc.trees[1].meta.properties, { venue: ['Child venue', 'Second child venue'] });
  assert.deepEqual(doc.trees[1].meta.contributors, ['Child contributor']);
  assert.equal(doc.root.contentFrom, source.indexOf('Root body'));
  assert.equal(doc.trees[1].contentFrom, source.indexOf('Child body'));
  assert.equal(doc.root.metadataRanges.length, 3);
  assert.equal(doc.trees[1].metadataRanges.length, 2);
  assert.deepEqual(doc.diagnostics, []);
  assert.equal(doc.source, source);
  const empty = parse('---\ncontributors: []\nbibtex: []\n---\n# Root\n');
  assert.deepEqual(empty.root.meta.contributors, []);
  assert.deepEqual(empty.root.meta.properties, { bibtex: [] });
  assert.deepEqual(empty.diagnostics, []);
});

test('preserving local native metadata does not extend the public projection contract', async () => {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL('../src/hybrid-public.ts', import.meta.url))],
    bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'warning',
  });
  const { projectPublic } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);
  // v0.6: the root is unmarked (default private), so its #public child can still be an island.
  const doc = parse(`---
forester-id: PRIVATE
contributors: PRIVATE-CONTRIBUTOR-CANARY
institution: PRIVATE-INSTITUTION-CANARY
author: false
citation-authors: [PRIVATE-CITATION-CANARY]
publication-year: 2001
---
# Private
PRIVATE-BODY-CANARY
## Public ^PUBLIC
%% forester
publish: true
contributors: LOCAL-CONTRIBUTOR-CANARY
institution: LOCAL-INSTITUTION-CANARY
author: false
citation-authors: [Cite]
publication-year: 2024
%%
Public body
### Private child ^CHILD
%% publish: false %%
PRIVATE-CHILD-CANARY
`);
  assert.deepEqual(doc.root.meta.contributors, ['PRIVATE-CONTRIBUTOR-CANARY']);
  assert.deepEqual(doc.trees[1].meta.contributors, ['LOCAL-CONTRIBUTOR-CANARY']);
  assert.deepEqual(doc.trees[1].meta.properties, { institution: ['LOCAL-INSTITUTION-CANARY'], author: ['false'] });
  assert.deepEqual(projectPublic(core.indexHybrid([doc])), {
    trees: [{ id: 'PUBLIC', title: 'Public', body: 'Public body', citationAuthors: ['Cite'], publicationYear: '2024' }],
    diagnostics: [],
  });
});

test('a book note shows its record under the meta line: cover beside one field per row, venue/external off the meta line', async () => {
  const { parseHTML } = await import('linkedom');
  const { document } = parseHTML('<html><body></body></html>');
  const { outputFiles: [header] } = await build({
    entryPoints: [fileURLToPath(new URL('../src/hybrid-header.ts', import.meta.url))],
    bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'warning',
  });
  const { renderMetadata, hasMetadata } = await import(`data:text/javascript;base64,${Buffer.from(header.text).toString('base64')}`);
  const tree = parse('---\ntitle: 論理哲学論考\ntaxon: Book\ndates: 2026-12-18\ncitation-authors: [ウィトゲンシュタイン, 野矢茂樹]\nvenue: 岩波書店\npublication-year: "2003"\nisbn: "9784003368916"\nexternal: https://ndlsearch.ndl.go.jp/books/R1\ncover: "[[9784003368916.jpg]]"\n---\n').root;
  const looked = [];
  const host = { resolve: () => ({ status: 'missing', message: '' }), open() {}, register() {}, image: (target, path) => { looked.push([target, path]); return 'app://cover'; } };
  assert.ok(hasMetadata(tree));
  const el = renderMetadata(document, tree, host);
  assert.deepEqual([...el.querySelectorAll('ul:not(.book-fields) > li')].map(li => li.textContent), ['2026年12月18日']);
  // 版元ドットコム's cover, linked to its page; the saved one only if that fails; a drawn one behind both.
  assert.equal(el.querySelector('.book-record > a.book-cover-link').getAttribute('href'), 'https://www.hanmoto.com/bd/isbn/9784003368916');
  assert.equal(el.querySelector('.book-record img.book-cover').getAttribute('src'), 'https://img.hanmoto.com/bd/img/9784003368916.jpg');
  assert.equal(el.querySelector('.book-record .drawn-cover .drawn-title').textContent, '論理哲学論考');
  assert.deepEqual(looked, [['9784003368916.jpg', 'hybrid/Metadata.md']]);
  assert.deepEqual([...el.querySelectorAll('.book-fields li')].map(li => [li.querySelector('.book-field').textContent, li.querySelector('.book-value').textContent]),
    [['著者', 'ウィトゲンシュタイン, 野矢茂樹'], ['出版', '岩波書店'], ['出版年', '2003'], ['ISBN', '9784003368916'], ['書誌', 'NDLサーチ']]);
  // A publisher that refuses individuals (講談社, 978-4-06), or `cover: none`, gets only the drawn cover.
  for (const front of ['isbn: "9784062776813"', 'isbn: "9784003368916"\ncover: none']) {
    const quiet = renderMetadata(document, parse(`---\ntitle: 喜嶋先生の静かな世界\ntaxon: Book\n${front}\n---\n`).root, host);
    assert.equal(quiet.querySelector('img.book-cover'), null);
    assert.ok(quiet.querySelector('.drawn-cover'));
  }
  // Any other taxon keeps venue and external on the meta line, and no record.
  const other = parse('---\ntitle: X\nvenue: 岩波書店\n---\n').root;
  const plain = renderMetadata(document, other, host);
  assert.equal(plain.querySelector('.book-record'), null);
  assert.deepEqual([...plain.querySelectorAll('li')].map(li => li.textContent), ['岩波書店']);
});

test('a bookshelf (taxon Books) lists every book note, newest first, as covers or spines with a switch', async () => {
  const { parseHTML } = await import('linkedom');
  const { document } = parseHTML('<html><body></body></html>');
  const { outputFiles: [header] } = await build({
    entryPoints: [fileURLToPath(new URL('../src/hybrid-header.ts', import.meta.url))],
    bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'warning',
  });
  const { renderMetadata, hasMetadata } = await import(`data:text/javascript;base64,${Buffer.from(header.text).toString('base64')}`);
  const shelf = core.parseHybrid('hybrid/Books.md', '---\ntitle: 本棚\ntaxon: Books\n---\n', options).root;
  const older = core.parseHybrid('hybrid/A.md', '---\ntitle: 古い本\ntaxon: Book\ndates: 2026-12-01\ncitation-authors: [甲]\nisbn: "9784003368916"\ncover: "[[a.jpg]]"\n---\n', options).root;
  const newer = core.parseHybrid('hybrid/B.md', '---\ntitle: 新しい本\ntaxon: Book\ndates: 2026-12-18\ncitation-authors: [乙, 丙]\n---\n', options).root;
  const opened = [];
  const host = { resolve: () => ({ status: 'missing', message: '' }), open: (target) => opened.push(target), register() {},
    image: target => target === 'a.jpg' ? 'app://a' : undefined, books: () => [older, newer] };
  assert.ok(hasMetadata(shelf));
  const el = renderMetadata(document, shelf, host);
  const books = [...el.querySelectorAll('.bookshelf-books > li')];
  assert.deepEqual(books.map(li => li.querySelector('.shelf-title').textContent), ['新しい本', '古い本']);
  assert.deepEqual(books.map(li => li.querySelector('.shelf-author').textContent), ['乙, 丙', '甲']);
  // No ISBN: a drawn cover only. With one: 版元ドットコム's (the saved cover is not shown).
  assert.equal(books[0].querySelector('img'), null);
  assert.ok(books[0].querySelector('.drawn-cover'));
  assert.ok(books[1].classList.contains('has-cover'));
  assert.equal(books[1].querySelector('img.shelf-cover').getAttribute('src'), 'https://img.hanmoto.com/bd/img/9784003368916.jpg');
  assert.ok(el.querySelector('.shelf-credit'));
  const shelfEl = el.querySelector('.bookshelf');
  assert.equal(shelfEl.dataset.view, 'covers');
  el.querySelector('button[data-view="spines"]').dispatchEvent(new document.defaultView.Event('click'));
  assert.equal(shelfEl.dataset.view, 'spines');
  books[1].querySelector('a').dispatchEvent(new document.defaultView.Event('click'));
  assert.deepEqual(opened, ['hybrid/A.md']);
  // A record shelf (taxon Records) holds the record notes, and the bookshelf leaves them out.
  const album = core.parseHybrid('hybrid/C.md', '---\ntitle: 盤\ntaxon: Record\ncitation-authors: [丁]\nvenue: 某レーベル\npublication-year: "1971"\nexternal: https://musicbrainz.org/release-group/x\n---\n', options).root;
  const records = core.parseHybrid('hybrid/Records.md', '---\ntitle: レコード棚\ntaxon: Records\n---\n', options).root;
  const both = { ...host, books: () => [older, album, newer] };
  const titles = tree => [...renderMetadata(document, tree, both).querySelectorAll('.shelf-title')].map(e => e.textContent);
  assert.deepEqual(titles(shelf), ['新しい本', '古い本']);
  assert.deepEqual(titles(records), ['盤']);
  const rack = renderMetadata(document, records, both).querySelector('.bookshelf');
  assert.ok(rack.classList.contains('is-music'));
  assert.equal(rack.querySelector('.bookshelf-views').textContent, '[ ジャケット / 背 ]');
  assert.deepEqual([...renderMetadata(document, album, both).querySelectorAll('.book-record.is-music .book-fields li')].map(li => [...li.children].map(e => e.textContent)),
    [['アーティスト', '丁'], ['レーベル', '某レーベル'], ['発売年', '1971'], ['書誌', 'MusicBrainz']]);
  // No book notes: no shelf.
  assert.equal(renderMetadata(document, shelf, { ...host, books: () => [] })?.querySelector('.bookshelf') ?? null, null);
  // A list of links in the shelf note sets which books stand, in its order; the rest are named under the shelf.
  const third = core.parseHybrid('hybrid/D.md', '---\ntitle: 三冊目\ntaxon: Book\ndates: 2026-12-10\n---\n', options).root;
  const listedSource = '---\ntitle: 本棚\ntaxon: Books\n---\n読んだ本.\n\n- [[A]]\n- [[D|三冊目]]\n';
  const listed = core.parseHybrid('hybrid/Books.md', listedSource, options).root;
  const notes = { 'A': older, 'D': third };
  const byList = { ...host, books: () => [older, newer, third], source: path => path === 'hybrid/Books.md' ? listedSource : undefined,
    resolve: target => notes[target] ? { status: 'resolved', tree: notes[target], document: { path: notes[target].path } } : { status: 'missing', message: '' } };
  const ordered = renderMetadata(document, listed, byList);
  assert.deepEqual([...ordered.querySelectorAll('.shelf-title')].map(e => e.textContent), ['古い本', '三冊目']);
  assert.equal(ordered.querySelector('.shelf-unlisted').textContent, '一覧にない本: 新しい本');
});

test('a shelf note\'s list of links: read in order, and a new book goes first', async () => {
  const { outputFiles: [mod] } = await build({
    entryPoints: [fileURLToPath(new URL('../src/shelf-list.ts', import.meta.url))],
    bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'warning',
  });
  const { shelfListTargets, addToShelfList } = await import(`data:text/javascript;base64,${Buffer.from(mod.text).toString('base64')}`);
  const note = '---\ntitle: 本棚\ntaxon: Books\n---\n読んだ本.\n\n- 説明の行\n\n- [[甲]]\n- [[乙|別名]]\n1. ignored\n';
  // A list with any item that is not a single link is not the shelf's; the next one is.
  assert.equal(shelfListTargets('- [[甲]] と\n'), null);
  assert.deepEqual(shelfListTargets('- [[甲]]\n* [[乙#見出し]]\n'), ['甲', '乙']);
  assert.equal(shelfListTargets('本文だけ\n'), null);
  assert.equal(addToShelfList('---\ntaxon: Books\n---\n- [[甲]]\n', '乙'), '---\ntaxon: Books\n---\n- [[乙]]\n- [[甲]]\n');
  assert.equal(addToShelfList('---\ntaxon: Books\n---\n- [[甲]]\n', '甲'), '---\ntaxon: Books\n---\n- [[甲]]\n');
  assert.equal(addToShelfList('---\ntaxon: Books\n---\n読んだ本.\n', '甲'), '---\ntaxon: Books\n---\n読んだ本.\n\n- [[甲]]\n');
  assert.equal(shelfListTargets(note), null);
  assert.deepEqual(shelfListTargets(note.replace('1. ignored\n', '')), ['甲', '乙']);
});

test('a book links its authors to their pages (taxon Person), and a person lists their works', async () => {
  const { parseHTML } = await import('linkedom');
  const { document } = parseHTML('<html><body></body></html>');
  const { outputFiles: [header] } = await build({
    entryPoints: [fileURLToPath(new URL('../src/hybrid-header.ts', import.meta.url))],
    bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'warning',
  });
  const { renderMetadata, hasMetadata } = await import(`data:text/javascript;base64,${Buffer.from(header.text).toString('base64')}`);
  const person = core.parseHybrid('hybrid/people/森博嗣.md', '---\ntitle: 森博嗣\ntaxon: Person\n---\n', options).root;
  const book = core.parseHybrid('hybrid/A.md', '---\ntitle: 喜嶋先生の静かな世界\ntaxon: Book\ncitation-authors: [森 博嗣, 誰か]\nvenue: 講談社\npublication-year: "2013"\n---\n', options).root;
  const paper = core.parseHybrid('hybrid/P.md', '---\ntitle: 論文\ncitation-authors: [森博嗣]\npublication-year: "2020"\n---\n', options).root;
  const opened = [];
  const host = { resolve: () => ({ status: 'missing', message: '' }), open: (target) => opened.push(target), register() {}, trees: () => [person, book, paper] };
  const record = renderMetadata(document, book, host);
  const authors = record.querySelector('.book-fields li .book-value');
  assert.equal(authors.textContent, '森 博嗣, 誰か');
  assert.deepEqual([...authors.querySelectorAll('a')].map(a => a.textContent), ['森 博嗣']);
  authors.querySelector('a').dispatchEvent(new document.defaultView.Event('click'));
  assert.deepEqual(opened, ['hybrid/people/森博嗣.md']);
  assert.ok(hasMetadata(person));
  const page = renderMetadata(document, person, host);
  assert.deepEqual([...page.querySelectorAll('.person-works-list li')].map(li => li.textContent), ['2020論文', '2013喜嶋先生の静かな世界 · 講談社']);
});

test('a citation author written as [[link]] is published as the name and links to the note it names', async () => {
  const { parseHTML } = await import('linkedom');
  const { document } = parseHTML('<html><body></body></html>');
  const build1 = async (file) => { const { outputFiles: [out] } = await build({ entryPoints: [fileURLToPath(new URL(file, import.meta.url))], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'warning' });
    return import(`data:text/javascript;base64,${Buffer.from(out.text).toString('base64')}`); };
  const { citationAuthorName } = await build1('../src/citation-author.ts');
  assert.equal(citationAuthorName('[[森博嗣]]'), '森博嗣');
  assert.equal(citationAuthorName('[[PUBLIC/people/森博嗣.md|森 博嗣]]'), '森 博嗣');
  assert.equal(citationAuthorName('[[people/森博嗣#^x]]'), '森博嗣');
  assert.equal(citationAuthorName('森博嗣'), '森博嗣');
  const { renderMetadata } = await build1('../src/hybrid-header.ts');
  const person = core.parseHybrid('hybrid/people/森博嗣.md', '---\ntitle: 森博嗣\ntaxon: Person\n---\n', options).root;
  const book = core.parseHybrid('hybrid/A.md', '---\ntitle: 本\ntaxon: Book\ncitation-authors: ["[[森博嗣]]"]\npublication-year: "2013"\n---\n', options).root;
  const opened = [];
  const host = { resolve: (target) => target === '森博嗣' ? { status: 'resolved', tree: person } : { status: 'missing', message: '' }, open: (t) => opened.push(t), register() {}, trees: () => [person, book] };
  const value = renderMetadata(document, book, host).querySelector('.book-value');
  assert.equal(value.textContent, '森博嗣');
  value.querySelector('a').dispatchEvent(new document.defaultView.Event('click'));
  assert.deepEqual(opened, ['hybrid/people/森博嗣.md']);
  assert.deepEqual([...renderMetadata(document, person, host).querySelectorAll('.person-works-list li')].map(li => li.textContent), ['2013本']);
});

test('a spine takes its ground from the cover edge and its type from the colour that stands out', async () => {
  const { outputFiles: [out] } = await build({ entryPoints: [fileURLToPath(new URL('../src/spine.ts', import.meta.url))], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'warning' });
  const { coverColors, spineLabel } = await import(`data:text/javascript;base64,${Buffer.from(out.text).toString('base64')}`);
  const w = 40, h = 60, data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4, title = x > 25 && x < 32 && y > 5 && y < 40, art = x > 5 && x < 20 && y > 30 && y < 55;
    const c = title ? [220, 30, 50] : art ? [90, 90, 90] : [240, 240, 236];
    data.set([...c, 255], i);
  }
  assert.deepEqual(coverColors(data, w, h), { bg: '#f0f0ec', ink: '#dc1e32' });
  assert.equal(spineLabel('講談社文庫'), 'kodansha-bunko');
  assert.equal(spineLabel('電撃 文庫'), 'dengeki-bunko');
  assert.equal(spineLabel('新潮文庫'), undefined);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { HybridController } from './build/hybrid-controller.mjs';
import { createHarness, document } from './controller-obsidian-mock.mjs';
import { parseEmbedLine } from './build/hybrid-display.mjs';

const book = '---\nforester-id: book-id\ntitle: Book\n---\n# Book\n\n## Part ^part-id\n%% dates: ["2026-11-26"] %%\nBody text\n';
async function start(page = '# Page\n\n') {
  const h = createHarness({ 'Page.md': page, 'Book.md': book });
  const c = new HybridController(h.plugin, h.getter); await c.initialize();
  return { h, c };
}

test('v0.6: an embed line reads | flags, keeps aliases as defaults, and refuses conflicts', () => {
  assert.deepEqual(parseEmbedLine('![[Book#^part-id|-h -e +m]]'),
    { target: 'Book#^part-id', heading: false, toc: true, numbered: true, expanded: false, metadata: true });
  assert.deepEqual(parseEmbedLine('![[Book|別名]]'), { target: 'Book', heading: true, toc: true });
  assert.match(parseEmbedLine('![[Book|-h -heading]]').error, /more than once/);
  assert.match(parseEmbedLine('![[Book|-h]] %%t%%').error, /not both/);
});

test('v0.6: | suggests the flags not yet written, filters by the typed word, and skips images', async () => {
  const { h } = await start();
  const suggest = h.plugin.suggesters.at(-1);
  const at = async line => {
    const view = h.open('Page.md', `# Page\n\n${line}`);
    view.editor.setCursor({ line: 2, ch: line.length });
    const trigger = suggest.onTrigger(view.editor.getCursor(), view.editor, view.file);
    if (!trigger) return { view, choices: null };
    suggest.context = { ...trigger, editor: view.editor, file: view.file };
    return { view, choices: suggest.getSuggestions(suggest.context).map(choice => choice.token) };
  };
  assert.deepEqual((await at('![[Book|')).choices, ['-h', '-t', '-n', '-e', '+m']);
  assert.deepEqual((await at('![[Book|-h ')).choices, ['-t', '-n', '-e', '+m']);
  assert.deepEqual((await at('![[Book|-h -e')).choices, ['-e'], 'the word being typed is not yet written');
  assert.deepEqual((await at('![[Book|-exp')).choices, ['-e']);
  assert.equal((await at('![[photo.png|')).choices, null);
  const { view } = await at('![[Book|');
  suggest.selectSuggestion({ token: '-h', name: 'heading', note: '' });
  assert.equal(view.editor.getValue(), '# Page\n\n![[Book|-h ');
  h.plugin.unload();
});

test('v0.6: rendered embeds follow -n, -e and +m like Forester', async () => {
  const { h, c } = await start();
  const render = flags => {
    const el = document.createElement('div');
    c.renderEmbed(el, 'Book#^part-id', { target: 'Book#^part-id', heading: true, toc: true, ...flags }, 'Page.md');
    return el;
  };
  const plain = render({});
  assert.ok(plain.querySelector('.hybrid-taxon-number'), 'numbered by default');
  assert.equal(plain.querySelector('.hybrid-metadata'), null, 'metadata hidden by default, as in Forester');
  assert.equal(render({ numbered: false }).querySelector('.hybrid-taxon-number'), null);
  assert.ok(render({ metadata: true }).querySelector('.hybrid-metadata'));
  const collapsed = render({ expanded: false });
  const body = collapsed.querySelector('.hybrid-tree-body');
  const heading = collapsed.querySelector('.hybrid-tree-header > :is(h1, h2)');
  const click = target => target.dispatchEvent(new collapsed.ownerDocument.defaultView.Event('click', { bubbles: true }));
  assert.equal(body.hidden, true);
  assert.equal(collapsed.querySelector('button.hybrid-embed-toggle'), null, 'the heading is the toggle, as on the site');
  assert.ok(collapsed.classList.contains('hybrid-embed-collapsed'));
  click(heading);
  assert.equal(body.hidden, false);
  assert.equal(heading.getAttribute('aria-expanded'), 'true');
  assert.ok(!collapsed.classList.contains('hybrid-embed-collapsed'));
  click(heading);
  assert.equal(body.hidden, true);
  const bare = render({ expanded: false, heading: false });
  const toggle = bare.querySelector('button.hybrid-embed-toggle');
  assert.equal(toggle.textContent, '…');
  click(toggle);
  assert.equal(bare.querySelector('.hybrid-tree-body').hidden, false);
  h.plugin.unload();
});

test('confirming a ## ![[x]] line with Enter writes it as ![[x|h2]]', async () => {
  const { h } = await start();
  const line = '## ![[Book|-e]]';
  const view = h.open('Page.md', `# Page\n\n${line}`);
  view.editor.setCursor({ line: 2, ch: line.length });
  view.editor.replaceRange(']', { line: 2, ch: line.length }, { line: 2, ch: line.length });
  view.editor.undo();
  assert.equal(view.editor.getValue(), `# Page\n\n${line}`, 'typing on the line itself changes nothing');
  view.editor.setCursor({ line: 3, ch: 0 });
  view.editor.replaceRange('\n', { line: 2, ch: line.length });
  assert.equal(view.editor.getValue(), '# Page\n\n![[Book|-e h2]]\n');
});

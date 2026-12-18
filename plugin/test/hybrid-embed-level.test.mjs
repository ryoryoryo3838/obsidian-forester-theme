import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from './build/hybrid-core.mjs';
import { parseEmbedLine } from './build/hybrid-display.mjs';

const options = { folders: ['hybrid'], publicFolders: [], reservedIds: [] };
const parse = source => core.parseHybrid('hybrid/Note.md', source, options);

test('hN reads as an embed level beside the other flags, once', () => {
  assert.deepEqual(core.parseEmbedFlags('-e h2'), { flags: { ...core.DEFAULT_EMBED_FLAGS, expanded: false }, level: 2 });
  assert.deepEqual(core.parseEmbedFlags('h3').level, 3);
  assert.equal(core.parseEmbedFlags('h1'), undefined, 'h1 is the tree itself, so it is an alias');
  assert.match(core.parseEmbedFlags('h2 h3').error, /more than once/);
  assert.equal(parseEmbedLine('![[Book|-e h2]]').error, undefined);
  assert.equal(parseEmbedLine('![[Book|-e h2]]').expanded, false);
});

test('an embed with hN ends the open sections of level N or deeper', () => {
  const source = '# Root\n\n## A\n\nbody\n\n### A1\n\n![[X|-e h2]]\n\nafter\n\n## B\n';
  const doc = parse(source);
  const [a, b] = doc.root.children;
  assert.equal(a.headingTitle, 'A');
  assert.equal(source.slice(a.contentFrom, a.to).includes('![[X'), false, 'the embed is not in A');
  assert.equal(a.children[0].to, a.to);
  assert.equal(b.headingTitle, 'B');
  const nested = parse('# Root\n\n## A\n\n### A1\n\n![[X|h3]]\n');
  const [only] = nested.root.children;
  assert.ok(nested.source.slice(only.contentFrom, only.to).includes('![[X|h3]]'), 'h3 stays inside A, after A1');
  assert.ok(!nested.source.slice(only.children[0].contentFrom, only.children[0].to).includes('![[X'));
  const plain = parse('# Root\n\n## A\n\n![[X|-e]]\n');
  assert.ok(plain.source.slice(plain.root.children[0].contentFrom, plain.root.children[0].to).includes('![[X'));
  const fenced = parse('# Root\n\n## A\n\n```\n![[X|h2]]\n```\n');
  assert.ok(fenced.source.slice(fenced.root.children[0].contentFrom, fenced.root.children[0].to).includes('![[X'));
});

test('## ![[x]] is written as ![[x|h2]], keeping flags and leaving aliases and files alone', () => {
  assert.equal(core.headingEmbedLine('## ![[baResearch]]'), '![[baResearch|h2]]');
  assert.equal(core.headingEmbedLine('### ![[baResearch|-e]] '), '![[baResearch|-e h3]]');
  assert.equal(core.headingEmbedLine('## ![[baResearch|-e h4]]'), '![[baResearch|-e h2]]');
  assert.equal(core.headingEmbedLine('## ![[baResearch|別名]]'), undefined);
  assert.equal(core.headingEmbedLine('## ![[photo.png]]'), undefined);
  assert.equal(core.headingEmbedLine('# ![[x]]'), undefined);
  assert.equal(core.headingEmbedLine('## see ![[x]]'), undefined);
});

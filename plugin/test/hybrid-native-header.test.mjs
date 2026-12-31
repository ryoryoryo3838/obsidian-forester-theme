import assert from 'node:assert/strict';
import test from 'node:test';
import {EditorView} from '@codemirror/view';
import {createHarness, document, window} from './controller-obsidian-mock.mjs';
import {HybridController} from './build/hybrid-controller.mjs';
const optin=(body,extra='')=>`---\nforester-mode: hybrid-v1\n${extra}---\n${body}`;
const source=optin('# Main\n#Claim\n\n## Part ^ABCD01\n#Lemma\n\nBody\n','forester-id: main-id\nauthors: ["[[Person]]"]\ndates: [2026-10-04]\n');
const entries={'Main.md':source,'Person.md':optin('# Alice','forester-id: person-id\n')};
const drain=async()=>{for(let n=0;n<6;n++)await new Promise(setImmediate);};

test('Reading root taxon sits above H1, ID beside title, and metadata below; repeated passes do not duplicate',async()=>{
 const h=createHarness(entries); const c=new HybridController(h.plugin,h.getter); await c.initialize();
 const el=document.createElement('section');el.innerHTML='<h1>Main</h1><h2>Part ^ABCD01</h2><p>Body</p>';
 const ctx=h.context('Main.md',source.split('\n').indexOf('# Main'),source.split('\n').length-1);
 await h.plugin.postprocessors[0](el,ctx);
 const h1=el.querySelector('h1');
 assert.equal(h1.querySelector('.hybrid-root-taxon')?.textContent.trim(),'Claim');
 assert.equal(h1.firstElementChild?.className,'hybrid-taxon-number hybrid-root-taxon');
 assert.equal(h1.querySelector('.hybrid-slug')?.textContent,'[main-id]');
 assert.equal(h1.nextElementSibling?.className,'hybrid-metadata');
 assert.ok(h1.nextElementSibling.textContent.includes('Alice'));
 assert.ok(h1.nextElementSibling.textContent.includes('2026年10月4日'));
 const person=h1.nextElementSibling.querySelector('a');person.dispatchEvent(new window.Event('click',{bubbles:true,cancelable:true}));
 assert.equal(h.workspace.opens.at(-1)?.[0],'Person.md');
 assert.equal(el.querySelector('h2 .hybrid-slug')?.textContent,'[ABCD01]');
 assert.ok(!el.querySelector('h2').textContent.includes('^ABCD01'));
 await h.plugin.postprocessors[0](el,ctx);
 assert.equal(el.querySelectorAll('.hybrid-slug').length,2);
 assert.equal(el.querySelectorAll('.hybrid-metadata').length,2);
 h.plugin.unload();
 const count=h.workspace.opens.length;person.dispatchEvent(new window.Event('click',{bubbles:true,cancelable:true}));assert.equal(h.workspace.opens.length,count);
});

test('Live Preview shows root taxon, inline ID and metadata without rewriting text; heading cursor restores caret editing',async()=>{
 const h=createHarness(entries); const c=new HybridController(h.plugin,h.getter);await c.initialize();
 const view=h.open('Main.md');let state=view.editor.attach(h.plugin.extensions);
 const widgets=s=>{const out=[];for(const ds of s.facet(EditorView.decorations))if(typeof ds.between==='function')ds.between(0,s.doc.length,(from,to,d)=>{if(d.spec.widget)out.push({from,to,widget:d.spec.widget});});return out;};
 let dom=document.createElement('div');for(const w of widgets(state))dom.append(w.widget.toDOM({dispatch(){},focus(){}}));
 assert.equal(dom.querySelector('.hybrid-root-taxon')?.textContent.trim(),'Claim');
 assert.equal(dom.querySelector('.hybrid-slug')?.textContent,'[main-id]');
 assert.ok(dom.querySelector('.hybrid-metadata')?.textContent.includes('Alice'));
 assert.ok([...dom.querySelectorAll('.hybrid-slug')].some(el=>el.textContent==='[ABCD01]'));
 assert.equal(state.doc.toString(),source);
 state=state.update({selection:{anchor:source.indexOf('## Part')+4}}).state;
 dom=document.createElement('div');for(const w of widgets(state))dom.append(w.widget.toDOM({dispatch(){},focus(){}}));
 assert.ok(![...dom.querySelectorAll('.hybrid-slug')].some(el=>el.textContent==='[ABCD01]'));
 assert.equal(state.doc.toString(),source);
 h.plugin.unload();
});

test('transclusions use the same native header and ht hides the complete header, not just title',async()=>{
 const page=optin('# Page\n\n![[main-id]]\n\n![[main-id]] %%ht%%\n\nEnd');
 const h=createHarness({...entries,'Page.md':page});const c=new HybridController(h.plugin,h.getter);await c.initialize();
 const view=h.open('Page.md'),state=view.editor.attach(h.plugin.extensions),widgets=[];
 for(const ds of state.facet(EditorView.decorations))if(typeof ds.between==='function')ds.between(0,state.doc.length,(_from,_to,d)=>{if(d.spec.widget?.span?.kind==='embed')widgets.push(d.spec.widget);});
 const dom=widgets[0].toDOM({dispatch(){},focus(){}});await drain();
 assert.equal(dom.querySelector('header h2 .hybrid-taxon-number:not(.hybrid-root-taxon)')?.textContent.trim(),'Claim 1','headed like a section of Page and numbered where it sits, as the site does');
 assert.equal(dom.querySelector('header .hybrid-slug')?.textContent,'[main-id]');
 // v0.6: Forester hides a transclusion's metadata by default; `+m` shows it.
 assert.equal(dom.querySelector('header .hybrid-metadata'),null);
 const hidden=widgets[1].toDOM({dispatch(){},focus(){}});await drain();assert.equal(hidden.querySelector('header'),null);
 for(const widget of widgets)widget.destroy();h.plugin.unload();
});

test('frontmatter meta keys join the Forester meta line in metadata.xsl order; author: false hides the byline',async()=>{
 const person=optin('# Me\n','forester-id: me\ndates: 2026-08-02\nauthors: [Alice]\ninstitution: "Univ"\norcid: "0009-0000-4771-5212"\nexternal: "https://miya-lis.net"\n');
 const quiet=optin('# Quiet\n','forester-id: quiet\nauthors: [Alice]\nauthor: false\nvenue: "Conf"\n');
 const h=createHarness({'Me.md':person,'Quiet.md':quiet});const c=new HybridController(h.plugin,h.getter);await c.initialize();
 const meta=path=>{const state=h.open(path).editor.attach(h.plugin.extensions),dom=document.createElement('div');
  for(const ds of state.facet(EditorView.decorations))if(typeof ds.between==='function')ds.between(0,state.doc.length,(_f,_t,d)=>{if(d.spec.widget)dom.append(d.spec.widget.toDOM({dispatch(){},focus(){}}));});
  return [...dom.querySelectorAll('.hybrid-metadata li')];};
 const items=meta('Me.md');
 assert.deepEqual(items.map(li=>li.textContent),['2026年8月2日','Alice','Univ','0009-0000-4771-5212','https://miya-lis.net']);
 assert.equal(items[3].querySelector('a').href,'https://orcid.org/0009-0000-4771-5212');
 assert.deepEqual(meta('Quiet.md').map(li=>li.textContent),['Conf']);
 h.plugin.unload();
});

test('the timeline stands in place of the list on the page of taxon Daily, in Reading view and Live Preview', async () => {
  const note = (id, taxon, body) => `---\nforester-id: "${id}"\ntaxon: ${taxon}\n---\n# ${id}\n${body}\n`;
  const page = '---\nforester-id: daily\ntaxon: Daily\n---\n# 日々の記録\n毎日のノート.\n\n- [[26W47]]\n  - [[261119]]\n\n## 節\n- [[261119]]\n';
  const h = createHarness({ 'PUBLIC/daily.md': page, 'DAILY/20261119.md': note('261119', 'Dates', '散歩。'), 'DAILY/2026W47.md': note('26W47', 'Weekly', '話す**速さ**を直す。\n\n![[261119]]') });
  const c = new HybridController(h.plugin, h.getter); await c.initialize();
  const shown = el => { assert.equal(el.querySelector('.daily-weeks .daily-heading')?.textContent, 'W47. [26W47]');
    assert.deepEqual([...el.querySelectorAll('.daily-opening')].map(e => e.textContent), ['話す速さを直す。', '散歩。']); };
  const el = document.createElement('section'); el.innerHTML = '<ul><li><a class="internal-link" data-href="26W47">26W47</a><ul><li><a class="internal-link" data-href="261119">261119</a></li></ul></li></ul>';
  const ctx = h.context('PUBLIC/daily.md', 7, 8);
  await h.plugin.postprocessors[0](el, ctx); await h.plugin.postprocessors[0](el, ctx);
  shown(el); assert.equal(el.querySelectorAll('.daily').length, 1); assert.equal(el.querySelector('.internal-link'), null);
  el.querySelector('.daily-link').dispatchEvent(new window.Event('click', { bubbles: true, cancelable: true }));
  assert.equal(h.workspace.opens.at(-1)?.[0], 'DAILY/20261119.md');
  const section = document.createElement('section'); section.innerHTML = '<ul><li>a</li></ul>';
  await h.plugin.postprocessors[0](section, h.context('PUBLIC/daily.md', 11, 11)); assert.equal(section.querySelector('.daily'), null);
  for (const child of ctx.children) child.unload(); assert.equal(el.querySelectorAll('.internal-link').length, 2);
  const list = page.indexOf('- [[26W47]]'), end = page.indexOf('\n\n## 節');
  const widgets = anchor => { const found = [], state = h.open('PUBLIC/daily.md').editor.attach(h.plugin.extensions).update({ selection: { anchor } }).state;
    for (const ds of state.facet(EditorView.decorations)) if (typeof ds.between === 'function') ds.between(0, state.doc.length, (from, to, d) => { if (d.spec.widget?.constructor.name === 'JournalWidget') found.push([from, to, d.spec.widget]); }); return found; };
  const [[from, to, widget]] = widgets(0); assert.deepEqual([from, to], [list, end]); shown(widget.toDOM({}));
  assert.ok(widget.eq(widgets(1)[0][2])); assert.deepEqual(widgets(list + 3), []);
  h.plugin.unload();
});

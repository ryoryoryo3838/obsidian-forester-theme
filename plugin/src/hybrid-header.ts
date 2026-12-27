import { shelfListTargets } from './shelf-list';
import type { HybridResolution, HybridTree } from './hybrid-types';
import { citationAuthorName } from './citation-author';
import { gatherJournal, isJournalPage, renderJournal, type JournalNote } from './journal';
import { bookCover, coverImage, drawnColor, drawnCover, type CoverChoice } from './cover';
import { readCoverColors, spineLabel } from './spine';
export interface HeaderHost {
  resolve(target:string,path:string):HybridResolution;
  open(target:string,path:string):void;
  register(cleanup:()=>void):void;
  /** A vault image's resource URL, for a book note's cover. */
  image?(target:string,path:string):string|undefined;
  /** Every book and record note (taxon Book, Record) of the vault, for their shelves (taxon Books, Records). */
  books?():HybridTree[];
  /** A note's Markdown source, for a shelf's list of its books. */
  source?(path:string):string|undefined;
  /** Every tree of the vault (nested ones too), for authors' pages and their works. */
  trees?():HybridTree[];
  /** Every note's root tree with how the note opens, for the journal's page (taxon Daily). */
  journal?():JournalNote[];
}
/** Meta-line date labels, without treating note authors as citation authors. */
function dateLabel(value:string):string {
  const m=/^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(value);
  if(!m)return value;
  const month=Number(m[2]),day=Number(m[3]);
  if(!m[2])return m[1];
  if(month<1||month>12||m[3]&&(day<1||day>new Date(Date.UTC(Number(m[1]),month,0)).getUTCDate()))return value;
  // The design system's date: 2026年8月2日, as on the site.
  return `${m[1]}年${month}月${m[3]?day+'日':''}`;
}
function relationText(el:HTMLElement,value:string,path:string,host:HeaderHost,date=false):void {
  const pattern=/\[\[([^\]\r\n]+)\]\]/g;let from=0;
  for(let m;(m=pattern.exec(value));){
    el.append(el.ownerDocument.createTextNode(value.slice(from,m.index)));
    const [target,...alias]=m[1].split('|'),resolved=host.resolve(target,path);
    const label=alias.length?alias.join('|'):resolved.status==='resolved'?resolved.tree.meta.title:target;
    const a=el.ownerDocument.createElement('a');a.className='internal-link';a.textContent=date?dateLabel(label):label;a.href='#';
    const click=(event:Event)=>{event.preventDefault();event.stopPropagation();host.open(target,path);};
    a.addEventListener('click',click);host.register(()=>a.removeEventListener('click',click));el.append(a);from=pattern.lastIndex;
  }
  el.append(el.ownerDocument.createTextNode(date?dateLabel(value.slice(from)):value.slice(from)));
}
export function appendSlug(heading:HTMLElement,tree:HybridTree,host:HeaderHost):void {
  if(!tree.id)return;
  const a=heading.ownerDocument.createElement('a');a.className='hybrid-slug';a.textContent=`[${tree.id}]`;a.href='#';
  const target=tree.level===1?tree.path:`${tree.path}#^${tree.id}`;
  const click=(event:Event)=>{event.preventDefault();event.stopPropagation();host.open(target,tree.path);};
  a.addEventListener('click',click);host.register(()=>a.removeEventListener('click',click));heading.append(heading.ownerDocument.createTextNode(' '),a);
}
export function appendTaxon(heading:HTMLElement,tree:HybridTree,label:string,root=tree.level===1):void {
  if(!label)return;
  const span=heading.ownerDocument.createElement('span');span.className='hybrid-taxon-number'+(root?' hybrid-root-taxon':'');
  span.setAttribute('data-hybrid-badge',tree.key);span.textContent=label+(root?'':' ');heading.prepend(span);
}
/** Frontmatter keys shown on the meta line, in the order Forester's metadata.xsl emits them. */
const META_LINE=['position','institution','venue','source','doi','orcid','external','slides','video'] as const;
const META_HREF:Partial<Record<typeof META_LINE[number],(value:string)=>[string,string]>>={
  doi:v=>['https://www.doi.org/'+v,v],orcid:v=>['https://orcid.org/'+v,v],external:v=>[v,v],slides:v=>[v,'Slides'],video:v=>[v,'Video'],
};
const isRecord=(tree:HybridTree)=>tree.meta.taxon?.trim().toLowerCase()==='record';
/** A note that opens with a bibliographic record: a book or a music record. */
const isBook=(tree:HybridTree)=>tree.meta.taxon?.trim().toLowerCase()==='book'||isRecord(tree);
/** NDL Search and the like read better by name than by URL. */
const RECORD_HOSTS:Record<string,string>={'musicbrainz.org':'MusicBrainz','ndlsearch.ndl.go.jp':'NDLサーチ','ci.nii.ac.jp':'CiNii Books','www.hanmoto.com':'版元ドットコム'};
const isPerson=(tree:HybridTree)=>tree.meta.taxon?.trim().toLowerCase()==='person';
const nameKey=(s:string)=>s.normalize('NFC').replace(/\s+/g,'').toLowerCase();
const fileName=(path:string)=>path.split('/').pop()!.replace(/\.md$/i,'');
/** The page (taxon Person) of an author named `name`: its title or file name. */
function personPage(host:HeaderHost,name:string):HybridTree|undefined{
  const key=nameKey(name);
  return host.trees?.().find(t=>t.level===1&&isPerson(t)&&(nameKey(t.meta.title)===key||nameKey(fileName(t.path))===key));
}
const treeTarget=(tree:HybridTree)=>tree.level===1||!tree.id?tree.path:`${tree.path}#^${tree.id}`;
function treeLink(dom:Document,tree:HybridTree,text:string,host:HeaderHost,cls='internal-link'):HTMLAnchorElement{
  const a=dom.createElement('a');a.className=cls;a.href='#';a.textContent=text;
  const click=(event:Event)=>{event.preventDefault();event.stopPropagation();host.open(treeTarget(tree),tree.path);};
  a.addEventListener('click',click);host.register(()=>a.removeEventListener('click',click));return a;
}
/** An author's page: the note a `[[link]]` names, else the Person page of that name. */
function authorPage(host:HeaderHost,value:string,path:string):HybridTree|undefined{
  const link=/^\s*\[\[([^\]\r\n]+)\]\]\s*$/.exec(value);
  if(link){const resolved=host.resolve(link[1].split('|')[0],path);if(resolved.status==='resolved')return resolved.tree;}
  return personPage(host,citationAuthorName(value));
}
/** The authors, each a link to their page (taxon Person, or the note `[[name]]` links) when they have one. */
function authorLinks(dom:Document,names:string[],host:HeaderHost,path:string):HTMLElement{
  const span=dom.createElement('span');
  names.forEach((value,i)=>{if(i)span.append(dom.createTextNode(', '));const name=citationAuthorName(value),page=authorPage(host,value,path);span.append(page?treeLink(dom,page,name,host):dom.createTextNode(name));});
  return span;
}
/**
 * An author's page (taxon Person) lists, under its heading, every tree whose
 * citation authors name them (books, papers), as on the site: one per row
 * between rules, the year in a muted column, the title a link, the venue after it.
 */
function renderWorks(dom:Document,person:HybridTree,host:HeaderHost):HTMLElement|null{
  const keys=new Set([nameKey(person.meta.title),nameKey(fileName(person.path))]);
  const names=(t:HybridTree,a:string)=>keys.has(nameKey(citationAuthorName(a)))||authorPage(host,a,t.path)===person;
  const works=(host.trees?.()??[]).filter(t=>t!==person&&t.meta.citationAuthors.some(a=>names(t,a)))
    .sort((a,b)=>a.meta.title.localeCompare(b.meta.title)).sort((a,b)=>(b.meta.publicationYear??'').localeCompare(a.meta.publicationYear??''));
  if(!works.length)return null;
  const el=dom.createElement('div');el.className='person-works';
  const label=dom.createElement('div');label.className='person-works-title';label.textContent='著作';
  const list=dom.createElement('ul');list.className='person-works-list';
  for(const work of works){
    const li=dom.createElement('li'),year=dom.createElement('span'),what=dom.createElement('span');
    year.className='work-year';year.textContent=work.meta.publicationYear??'';what.className='work-what';
    what.append(treeLink(dom,work,work.meta.title,host));
    const venue=work.meta.properties?.venue?.[0];
    if(venue){const v=dom.createElement('span');v.className='work-venue';v.textContent=` · ${venue}`;what.append(v);}
    li.append(year,what);list.append(li);
  }
  el.append(label,list);return el;
}
/**
 * A book note (taxon Book) opens with its record, as on the site: the cover
 * (`cover: "[[x.jpg]]"`) beside the authors, publisher, year, ISBN and
 * catalogue record, one field per row. venue and external leave the meta line.
 * A record note (taxon Record) has its sleeve, artists, label and year.
 */
function renderBookRecord(dom:Document,tree:HybridTree,host:HeaderHost):HTMLElement|null {
  const p=tree.meta.properties??{},rows:[string,string|HTMLElement][]=[],music=isRecord(tree);
  if(tree.meta.citationAuthors.length)rows.push([music?'アーティスト':'著者',authorLinks(dom,tree.meta.citationAuthors,host,tree.path)]);
  if(p.venue?.length)rows.push([music?'レーベル':'出版',p.venue.join(', ')]);
  if(tree.meta.publicationYear)rows.push([music?'発売年':'出版年',tree.meta.publicationYear]);
  if(p.series?.length&&!music)rows.push(['レーベル',[p.series[0],...(p['call-number']??[]).slice(0,1)].join(' ')]);
  if(p.isbn?.length&&!music)rows.push(['ISBN',p.isbn[0]]);
  const url=p.external?.[0];
  if(url){const a=dom.createElement('a');a.className='external-link';a.href=url;a.target='_blank';a.rel='noopener';
    let host='';try{host=new URL(url).host;}catch{/* shown as written */}
    a.textContent=RECORD_HOSTS[host]??(host||url);rows.push(['書誌',a]);}
  const target=coverTarget(tree),saved=target&&target.toLowerCase()!=='none'?host.image?.(target,tree.path):undefined;
  if(music&&!rows.length&&!saved)return null;
  const record=dom.createElement('div');record.className='book-record'+(music?' is-music':'');
  if(music){if(saved){const img=dom.createElement('img');img.className='book-cover';img.src=saved;img.alt='';record.append(img);}}
  else{
    // A book's cover: 版元ドットコム's, else drawn (src/cover.ts).
    const choice=bookCover(p.isbn?.[0],p.cover); // a saved cover is not shown, as on the site
    const img=coverImage(dom,choice,'book-cover',gone=>{(gone.parentElement?.classList.contains('book-cover-link')?gone.parentElement:gone).remove();});
    if(img){if(choice.page){const a=dom.createElement('a');a.className='book-cover-link';a.href=choice.page;a.target='_blank';a.rel='noopener';a.append(img);record.append(a);}else record.append(img);}
    record.append(drawnCover(dom,tree.meta.title,tree.meta.citationAuthors.map(citationAuthorName).join(', '),(p.series?.[0]??p.venue?.[0]??'').trim(),
      drawnColor((p.series?.[0]??p.venue?.[0]??tree.meta.title).trim(),p['spine-color']?.[0]),'book-cover drawn-cover'));
  }
  if(rows.length){const list=dom.createElement('ul');list.className='book-fields';
    for(const [field,value] of rows){const li=dom.createElement('li'),name=dom.createElement('span'),text=dom.createElement('span');
      name.className='book-field';name.textContent=field;text.className='book-value';text.append(value);li.append(name,text);list.append(li);}
    record.append(list);}
  return record;
}
const isRecordShelf=(tree:HybridTree)=>tree.meta.taxon?.trim().toLowerCase()==='records';
const isBookshelf=(tree:HybridTree)=>tree.meta.taxon?.trim().toLowerCase()==='books'||isRecordShelf(tree);
const SHELF_VIEW='forester-bookshelf-view';
const coverTarget=(tree:HybridTree,key='cover')=>{const value=tree.meta.properties?.[key]?.[0]?.trim();return value?(/^\[\[([^\]|#\r\n]+)/.exec(value)?.[1]??value).trim():undefined;};
/** The spine's height and width steps, from the note, so a book keeps its own. */
function spineSteps(key:string):[number,number]{let h=2166136261;for(const c of key){h^=c.codePointAt(0)!;h=Math.imul(h,16777619)>>>0;}return [h%5,(h>>>8)%4];}
/**
 * A bookshelf (taxon Books) lists every book note under its heading, as on
 * the site: the most recently made first, as covers standing on a shelf or as
 * spines, switched with [ 表紙 / 背表紙 ] (the choice is kept). A book with no
 * cover stands as its spine in the covers view too. A record shelf (taxon
 * Records) is the same for the record notes, with square sleeves and
 * [ ジャケット / 背 ].
 */
function renderBookshelf(dom:Document,tree:HybridTree,host:HeaderHost):HTMLElement|null {
  const music=isRecordShelf(tree);
  let books=(host.books?.()??[]).filter(note=>isRecord(note)===music).sort((a,b)=>a.meta.title.localeCompare(b.meta.title))
    .sort((a,b)=>{const da=[...a.meta.dates].sort().pop()??'',db=[...b.meta.dates].sort().pop()??'';return da<db?1:da>db?-1:0;});
  // The note's list of links, when it has one, sets which books stand and in what order (shelf-list.ts).
  const source=host.source?.(tree.path),targets=source===undefined?null:shelfListTargets(source,tree.contentFrom,tree.to);
  let unlisted:HybridTree[]=[];
  if(targets){
    const byPath=new Map(books.map(book=>[book.path,book]));
    const listed=[...new Set(targets.map(target=>{const r=host.resolve(target,tree.path);return r.status==='resolved'?r.document.path:undefined;}))]
      .map(path=>path&&byPath.get(path)).filter((book):book is HybridTree=>!!book);
    unlisted=books.filter(book=>!listed.includes(book));books=listed;
  }
  if(!books.length)return null;
  const shelf=dom.createElement('div');shelf.className='bookshelf is-switchable'+(music?' is-music':'');
  const views=dom.createElement('div');views.className='bookshelf-views';views.setAttribute('role','group');views.setAttribute('aria-label','表示');
  const buttons:HTMLButtonElement[]=[];
  const show=(view:string)=>{shelf.dataset.view=view;for(const b of buttons)b.setAttribute('aria-pressed',String(b.dataset.view===view));};
  views.append(dom.createTextNode('[ '));
  for(const [view,label] of [['covers',music?'ジャケット':'表紙'],['spines',music?'背':'背表紙']] as const){
    if(buttons.length)views.append(dom.createTextNode(' / '));
    const b=dom.createElement('button');b.type='button';b.dataset.view=view;b.textContent=label;buttons.push(b);views.append(b);
    const click=(event:Event)=>{event.preventDefault();event.stopPropagation();show(view);try{dom.defaultView?.localStorage.setItem(SHELF_VIEW,view);}catch{/* not kept */}};
    b.addEventListener('click',click);host.register(()=>b.removeEventListener('click',click));
  }
  views.append(dom.createTextNode(' ]'));
  const list=dom.createElement('ul');list.className='bookshelf-books';
  let sourced=false;
  for(const book of books){
    const target=coverTarget(book),saved=target&&target.toLowerCase()!=='none'?host.image?.(target,book.path):undefined,[h,w]=spineSteps(book.id??book.path);
    const bp=book.meta.properties??{},choice:CoverChoice=music?{src:saved}:bookCover(bp.isbn?.[0],bp.cover),src=choice.src;
    if(src?.startsWith('https://img.hanmoto.com/'))sourced=true;
    const li=dom.createElement('li');li.className='shelf-book'+(src?' has-cover':'');li.style.setProperty('--spine-h',String(h));li.style.setProperty('--spine-w',String(w));
    const a=dom.createElement('a');a.className='shelf-link';a.href='#';
    const stand=dom.createElement('span');stand.className='shelf-stand';
    const authors=book.meta.citationAuthors.map(citationAuthorName).join(', ');
    if(music){if(src){const img=dom.createElement('img');img.className='shelf-cover';img.src=src;img.alt='';stand.append(img);}}
    else{
      const img=coverImage(dom,choice,'shelf-cover',gone=>{gone.remove();li.classList.remove('has-cover');});
      if(img)stand.append(img);
      const label=(bp.series?.[0]??bp.venue?.[0]??'').trim();
      stand.append(drawnCover(dom,book.meta.title,authors,label,drawnColor(label||book.meta.title,bp['spine-color']?.[0])));
    }
    const span=(cls:string,text:string)=>{const e=dom.createElement('span');e.className=cls;e.textContent=text;return e;};
    const spine=span('shelf-spine',''),p=book.meta.properties??{},series=p.series?.[0]?.trim(),label=spineLabel(series);
    const color=/^#[0-9A-Fa-f]{6}$/.test(p['spine-color']?.[0]??'')?p['spine-color']![0]:undefined,ink=/^#[0-9A-Fa-f]{6}$/.test(p['spine-ink']?.[0]??'')?p['spine-ink']![0]:undefined;
    if(label)spine.dataset.label=label;
    if(color)spine.style.setProperty('--spine-color',color);
    if(ink)spine.style.setProperty('--spine-ink',ink);
    const foot=span('shelf-spine-foot','');foot.append(span('shelf-spine-author',authors));
    if(p['call-number']?.[0])foot.append(span('shelf-spine-number',p['call-number'][0]));
    if(series&&label!=='dengeki-bunko')foot.append(span('shelf-spine-series',series));
    spine.append(span('shelf-spine-head',label==='dengeki-bunko'?series??'':''),span('shelf-spine-title',book.meta.title),foot);stand.append(spine);
    // A spine image (OpenCover's, or one saved by hand) stands in for the drawn one.
    const spineTarget=music?undefined:coverTarget(book,'spine'),spineSrc=spineTarget?host.image?.(spineTarget,book.path):undefined;
    if(spineSrc){const img=dom.createElement('img');img.className='shelf-spine-image';img.src=spineSrc;img.alt='';spine.classList.add('has-image');spine.append(img);}
    // Colours the note does not give come from the cover.
    if(!music&&src&&!spineSrc&&(!color||!ink&&!label))void readCoverColors(dom,src).then(found=>{if(!found)return;
      if(!color)spine.style.setProperty('--spine-color',label?found.ink:found.bg);
      if(!ink&&!label)spine.style.setProperty('--spine-ink',found.ink);});
    const caption=span('shelf-caption','');caption.append(span('shelf-title',book.meta.title),span('shelf-author',authors));
    a.append(stand,caption);
    const click=(event:Event)=>{event.preventDefault();event.stopPropagation();host.open(book.path,book.path);};
    a.addEventListener('click',click);host.register(()=>a.removeEventListener('click',click));
    li.append(a);list.append(li);
  }
  let saved:string|null=null;try{saved=dom.defaultView?.localStorage.getItem(SHELF_VIEW)??null;}catch{/* not kept */}
  show(saved==='spines'?'spines':'covers');
  shelf.append(views,list);
  if(sourced){const credit=dom.createElement('p');credit.className='shelf-credit';
    credit.textContent='書影は版元ドットコムから、本の紹介のために表示しています。権利者の方で掲載に問題がある場合は、お問い合わせください。すみやかに取り下げます。';
    shelf.append(credit);}
  // Only here, in the vault: the book notes the list leaves out (the site does not show them).
  if(unlisted.length){const note=dom.createElement('p');note.className='shelf-unlisted';
    note.textContent=(music?'一覧にないレコード: ':'一覧にない本: ')+unlisted.map(book=>book.meta.title).join(', ');shelf.append(note);}
  return shelf;
}
export function hasMetadata(tree:HybridTree):boolean {
  if(isBook(tree)||isBookshelf(tree)||isPerson(tree)||isJournalPage(tree))return true;
  return tree.meta.dates.length>0||tree.meta.authors.length>0||!!tree.meta.contributors?.length||META_LINE.some(key=>tree.meta.properties?.[key]?.length);
}
export function renderMetadata(dom:Document,tree:HybridTree,host:HeaderHost):HTMLElement|null {
  const el=dom.createElement('div');el.className='hybrid-metadata';const list=dom.createElement('ul');el.append(list);
  const item=()=>{const li=dom.createElement('li');li.className='meta-item';list.append(li);return li;};
  for(const date of tree.meta.dates)relationText(item(),date,tree.path,host,true);
  // Native `author: false` hides the byline, as on the site.
  const contributors=tree.meta.contributors??[];
  if(tree.meta.properties?.author?.[0]!=='false'&&(tree.meta.authors.length||contributors.length)){const address=dom.createElement('address');address.className='author';
    tree.meta.authors.forEach((value,i)=>{if(i)address.append(dom.createTextNode(', '));relationText(address,value,tree.path,host);});
    if(contributors.length){address.append(dom.createTextNode(' with contributions from '));contributors.forEach((value,i)=>{if(i)address.append(dom.createTextNode(', '));relationText(address,value,tree.path,host);});}
    item().append(address);}
  const book=isBook(tree);
  for(const key of META_LINE)if(!(book&&(key==='venue'||key==='external')))for(const value of tree.meta.properties?.[key]??[]){
    const href=META_HREF[key]?.(value);
    if(!href){relationText(item(),value,tree.path,host);continue;}
    const a=dom.createElement('a');a.className='external-link';a.href=href[0];a.textContent=href[1];a.target='_blank';a.rel='noopener';item().append(a);
  }
  if(!list.childElementCount)list.remove();
  const record=book?renderBookRecord(dom,tree,host):null;if(record)el.append(record);
  const shelf=isBookshelf(tree)?renderBookshelf(dom,tree,host):null;if(shelf)el.append(shelf);
  const works=isPerson(tree)?renderWorks(dom,tree,host):null;if(works)el.append(works);
  const journal=isJournalPage(tree)?renderJournal(dom,gatherJournal(host.journal?.()??[]),{open:note=>host.open(note.path,note.path),register:cleanup=>host.register(cleanup)}):null;if(journal)el.append(journal);
  return el.childElementCount?el:null;
}
/** `placed`: an embed that sits in a note's outline is headed like that note's sections (h2, number inline), whatever its own level. */
export function renderTreeHeader(dom:Document,tree:HybridTree,label:string,host:HeaderHost,showMetadata=true,placed=false):HTMLElement {
  const header=dom.createElement('header');header.className='hybrid-tree-header';
  const root=tree.level===1&&!placed;
  const heading=dom.createElement(root?'h1':'h2');heading.textContent=tree.meta.title;appendTaxon(heading,tree,label,root);appendSlug(heading,tree,host);header.append(heading);
  const metadata=showMetadata?renderMetadata(dom,tree,host):null;if(metadata)header.append(metadata);return header;
}

/**
 * Book notes from an ISBN, shared by the Obsidian command and the fetch-book
 * CLI: openBD's summary first, NDL Search fills the gaps. The cover comes only
 * from openBD (its licence), and only as a URL; the caller downloads it and
 * keeps it only as a sanitized baseline JPEG. Pure: the caller gives fetch.
 */
export type Fetch=(url:string,init?:{headers?:Record<string,string>;signal?:AbortSignal})=>Promise<{ok:boolean;status:number;text():Promise<string>;arrayBuffer():Promise<ArrayBuffer>}>;
export interface BookDeps{fetch:Fetch;}
export interface Book{isbn:string;title?:string;authors:string[];year?:string;publisher?:string;external?:string;cover?:string;sources:string[];
 /** The label (叢書名, e.g. 講談社文庫) and its call number on the spine (e.g. も28-37), from NDL's series title. */
 series?:string;callNumber?:string;}
export interface NdlItem{isbns:string[];title?:string;volume?:string;creators:string[];publisher?:string;issued?:string;link?:string;seriesTitle?:string;}

export const USER_AGENT='forester-hybrid-fetch-book/1.0 (+personal Obsidian book notes; contact via repository)';
const OPENBD='https://api.openbd.jp/v1/get?isbn=',NDL='https://ndlsearch.ndl.go.jp/api/opensearch';
/** A generic failure code: no paths, URLs or remote payloads. */
export class Failure extends Error{constructor(readonly code:string){super(code);}}

/** ISBN-10/13 with checksum; returns ISBN-13 digits or undefined. */
export function normalizeIsbn(input:string):string|undefined{
 const s=input.trim().replace(/^ISBN(?:-?1[03])?:?/i,'').replace(/[-\s]/g,'').toUpperCase();
 if(/^\d{13}$/.test(s)){
  const sum=[...s].reduce((a,c,i)=>a+Number(c)*(i%2?3:1),0);
  return sum%10===0&&/^97[89]/.test(s)?s:undefined;
 }
 if(/^\d{9}[\dX]$/.test(s)){
  const sum=[...s].reduce((a,c,i)=>a+(c==='X'?10:Number(c))*(10-i),0);
  if(sum%11)return undefined;
  const body='978'+s.slice(0,9),check=(10-[...body].reduce((a,c,i)=>a+Number(c)*(i%2?3:1),0)%10)%10;
  return body+check;
 }
 return undefined;
}

const entities=(s:string)=>s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,'$1').replace(/&(lt|gt|quot|apos|amp|#\d+|#x[0-9a-f]+);/gi,(_,e:string)=>{
 const k=e.toLowerCase();
 if(k[0]==='#')return String.fromCodePoint(k[1]==='x'?parseInt(k.slice(2),16):parseInt(k.slice(1),10));
 return ({lt:'<',gt:'>',quot:'"',apos:"'",amp:'&'} as Record<string,string>)[k];
}).trim();
const tags=(xml:string,name:string,attr?:RegExp)=>[...xml.matchAll(new RegExp(`<${name}(\\s[^>]*)?>([\\s\\S]*?)</${name}>`,'g'))].filter(m=>!attr||attr.test(m[1]??'')).map(m=>entities(m[2])).filter(Boolean);

/** NDL OpenSearch RSS → items. Regex over a fixed vocabulary; no entity expansion beyond the XML five. */
export function parseNdl(xml:string):NdlItem[]{
 return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([,x])=>{
  const link=tags(x,'link')[0];
  return {
   isbns:tags(x,'dc:identifier',/dcndl:ISBN(13)?"/).map(normalizeIsbn).filter((v):v is string=>!!v),
   title:tags(x,'dc:title')[0],volume:tags(x,'dcndl:volume')[0],creators:tags(x,'dc:creator'),
   publisher:tags(x,'dc:publisher')[0],issued:tags(x,'dcterms:issued')[0]??tags(x,'dc:date')[0],
   seriesTitle:tags(x,'dcndl:seriesTitle')[0],
   link:link&&/^https:\/\/ndlsearch\.ndl\.go\.jp\/books\/[A-Za-z0-9_-]+$/.test(link)?link:undefined,
  };
 });
}

const AUTHOR_ROLES=/^(著|作|文|原作|原著|編|編著|著者|作者|共著|ほか著|他著)$/;
const ANY_ROLE=/^(著|作|文|原作|原著|編|編著|著者|作者|共著|ほか著|他著|訳|翻訳|共訳|監訳|絵|画|イラスト|監修|解説|写真)$/;
/** "森, 博嗣, 1957-" → "森博嗣"; "Smith, John, 1950-" → "John Smith". */
function heading(name:string):string{
 const parts=name.split(/\s*,\s*/).filter(p=>p&&!/^\d/.test(p));
 if(parts.length<2)return parts[0]??'';
 return /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(parts[0])?parts[0]+parts[1]:parts[1]+' '+parts[0];
}
/** Split openBD/NDL author strings into names, dropping obvious role suffixes; keep only authors when roles are explicit. */
export function cleanAuthors(raw:string[]):string[]{
 const entries:{name:string;role?:string}[]=[];
 for(const value of raw){
  const roled=[...value.matchAll(/([^／\s][^／]*?)\s*／\s*([^\s／]+)/g)];
  if(roled.length){for(const [,name,role] of roled)entries.push({name,role});continue;}
  let name=value.trim(),role:string|undefined,m=/^(.*?)\s*\[([^\]]+)\]$/.exec(name);
  if(m){name=m[1];role=m[2];}
  else if((m=/^(.*\S)\s+(\S+)$/.exec(name))&&ANY_ROLE.test(m[2])){name=m[1];role=m[2];}
  entries.push({name,role});
 }
 const named=entries.map(e=>({...e,name:heading(e.name.trim()).replace(/\s+/g,' ').trim()})).filter(e=>e.name);
 const authors=named.filter(e=>!e.role||AUTHOR_ROLES.test(e.role));
 return [...new Set((authors.length?authors:named).map(e=>e.name))];
}

export async function get(deps:BookDeps,url:string,code:string):Promise<{text():Promise<string>;arrayBuffer():Promise<ArrayBuffer>}|undefined>{
 let response;
 try{response=await deps.fetch(url,{headers:{'User-Agent':USER_AGENT},signal:AbortSignal.timeout(10000)});}catch{throw new Failure(code);}
 if(response.status===404)return undefined;
 if(!response.ok)throw new Failure(code);
 return response;
}
export const ndlQuery=async(deps:BookDeps,query:string)=>{
 const r=await get(deps,NDL+'?'+query,'ndl-unavailable');
 try{return r?parseNdl(await r.text()):[];}catch{throw new Failure('ndl-unavailable');}
};


export interface BookHit{isbn:string;title:string;creator:string;publisher:string;issued:string;}
/** NDL Search by title (and creator): one hit per ISBN, in NDL's order. */
export async function searchBooks(deps:BookDeps,title:string,creator?:string):Promise<BookHit[]>{
 const seen=new Set<string>(),hits:BookHit[]=[];
 const query='title='+encodeURIComponent(title)+(creator?'&creator='+encodeURIComponent(creator):'')+'&mediatype=books&cnt=20';
 for(const item of await ndlQuery(deps,query)){
  const isbn=item.isbns[0];
  if(!isbn||seen.has(isbn))continue;
  seen.add(isbn);
  hits.push({isbn,title:[item.title,item.volume].filter(Boolean).join(' '),creator:item.creators.join('; '),publisher:item.publisher??'',issued:item.issued??''});
 }
 return hits;
}

/**
 * NDL's series title, "講談社文庫 ; [も28-37]" or "電撃文庫 ; 0024", as the
 * label and the call number printed on the spine.
 */
export function splitSeries(title:string):{series?:string;callNumber?:string}{
 const [label,...rest]=title.split(/\s*;\s*/);
 const series=label?.replace(/\s+/g,' ').trim()||undefined;
 const callNumber=rest.join(' ').replace(/^\[|\]$/g,'').replace(/\s+/g,'').trim()||undefined;
 return {series,...(callNumber?{callNumber}:{})};
}

/** The book's record from openBD, then NDL Search; undefined when neither knows the ISBN. */
export async function lookupBook(deps:BookDeps,isbn:string):Promise<Book|undefined>{
 const book:Book={isbn,authors:[],sources:[]};
 const bd=await get(deps,OPENBD+isbn,'openbd-unavailable');
 let record:unknown;
 try{record=bd?JSON.parse(await bd.text())?.[0]:undefined;}catch{throw new Failure('openbd-unavailable');}
 const summary=record&&typeof record==='object'?(record as {summary?:Record<string,unknown>}).summary:undefined;
 if(summary&&typeof summary==='object'){
  const s=(k:string)=>typeof summary[k]==='string'&&(summary[k] as string).trim()?(summary[k] as string).trim():undefined;
  book.title=s('title')?.split(' = ')[0].trim()||undefined;book.authors=s('author')?cleanAuthors([s('author')!]):[];
  book.year=/^(\d{4})/.exec(s('pubdate')??'')?.[1];book.publisher=s('publisher');
  const cover=s('cover');if(cover&&/^https:\/\/[^\s]+$/.test(cover))book.cover=cover;
  book.sources.push('openbd');
 }
 const ndl=(await ndlQuery(deps,'isbn='+isbn)).find(item=>item.isbns.includes(isbn));
 if(ndl){
  book.title??=[ndl.title,ndl.volume].filter(Boolean).join(' ')||undefined;
  if(!book.authors.length)book.authors=cleanAuthors(ndl.creators);
  book.year??=/(\d{4})/.exec(ndl.issued??'')?.[1];
  book.publisher??=ndl.publisher;
  book.external=ndl.link;
  if(ndl.seriesTitle){const {series,callNumber}=splitSeries(ndl.seriesTitle);book.series=series;book.callNumber=callNumber;}
  book.sources.push('ndl');
 }
 return book.title?book:undefined;
}

export const fileTitle=(title:string)=>title.normalize('NFC').replace(/[\u0000-\u001f\u007f\\/:*?"<>|#^[\]]/g,' ').replace(/\s+/g,' ').trim().replace(/^\.+/,'').slice(0,120).trim();
const yamlString=(s:string)=>JSON.stringify(s);

/**
 * The note: front matter only (the reading notes are the body). The cover,
 * when there is one, is `cover: "[[<file>]]"`; the site and the hybrid header
 * set it beside the record. `date` is the day the note is made.
 */
export function bookNote(book:Book,id:string,date:string,cover?:string,spine?:string):string{
 return [
  '---',
  `forester-id: ${/^[0-9]+E[0-9]+$/.test(id)?yamlString(id):id}`,
  `title: ${yamlString(book.title??'')}`,
  'taxon: Book',
  `dates: ${date}`,
  'citation-authors:'+(book.authors.length?'\n'+book.authors.map(a=>'  - '+yamlString(a)).join('\n'):' []'),
  ...(book.publisher?[`venue: ${yamlString(book.publisher)}`]:[]),
  ...(book.year?[`publication-year: ${yamlString(book.year)}`]:[]),
  `isbn: ${yamlString(book.isbn)}`,
  ...(book.external?[`external: ${yamlString(book.external)}`]:[]),
  ...(cover?[`cover: ${yamlString('[['+cover+']]')}`]:[]),
  ...(spine?[`spine: ${yamlString('[['+spine+']]')}`]:[]),
  ...(book.series?[`series: ${yamlString(book.series)}`]:[]),
  ...(book.callNumber?[`call-number: ${yamlString(book.callNumber)}`]:[]),
  '---',
  '',
  '',
 ].join('\n');
}

/** An author's page (taxon Person): front matter only; the site and the header list the works under it. */
export function personNote(name:string,id:string):string{
 return ['---',`forester-id: ${/^[0-9]+E[0-9]+$/.test(id)?yamlString(id):id}`,`title: ${yamlString(name)}`,'taxon: Person','---','',''].join('\n');
}
/** Whether a note (its front matter and file name) is the page of the person `name`. */
export function isPersonNote(fm:Record<string,unknown>,basename:string,name:string):boolean{
 if(String(fm.taxon??'').trim().toLowerCase()!=='person')return false;
 const key=(s:unknown)=>typeof s==='string'?s.normalize('NFC').replace(/\s+/g,'').toLowerCase():'';
 const aliases=Array.isArray(fm.aliases)?fm.aliases:[fm.aliases];
 return [fm.title,basename,...aliases].some(v=>key(v)&&key(v)===key(name));
}

const blank=(value:unknown)=>value===undefined||value===null||(typeof value==='string'&&!value.trim())||(Array.isArray(value)&&!value.length);
/**
 * Fill a note's front matter from the book's record: only the fields that are
 * missing or empty, so what the note already says stays. Returns the keys set.
 */
export function fillBookFrontmatter(fm:Record<string,unknown>,book:Book,date:string,cover?:string,spine?:string):string[]{
 const set:string[]=[];
 const put=(key:string,value:unknown)=>{if(blank(value)||!blank(fm[key]))return;fm[key]=value;set.push(key);};
 put('title',book.title);
 put('taxon','Book');
 put('dates',date);
 put('citation-authors',book.authors.length?[...book.authors]:undefined);
 put('venue',book.publisher);
 put('publication-year',book.year);
 put('isbn',book.isbn);
 put('external',book.external);
 put('cover',cover?'[['+cover+']]':undefined);
 put('spine',spine?'[['+spine+']]':undefined);
 put('series',book.series);
 put('call-number',book.callNumber);
 return set;
}

/**
 * Where a spine image may be had: OpenCover's (opencover.jp, drawn from the
 * book's label style; free to use to introduce books). It covers the main
 * shinsho and some bunko labels; other books get a drawn spine instead.
 */
export const spineSource=(isbn:string):string|undefined=>{const n=normalizeIsbn(isbn);return n?`https://image.opencover.jp/v1/cover/spine/isbn/${n}.webp`:undefined;};

/**
 * Where a cover may be had, in order: openBD's (publishers consented), then
 * Google Books' thumbnail. Each is tried until one decodes; the caller keeps
 * it only re-encoded as a sanitized baseline JPEG.
 */
export async function coverSources(deps:BookDeps,book:Book):Promise<string[]>{
 const sources=book.cover?[book.cover]:[];
 try{
  const r=await get(deps,'https://www.googleapis.com/books/v1/volumes?q=isbn:'+book.isbn,'google-unavailable');
  const items=r?(JSON.parse(await r.text()) as {items?:{volumeInfo?:{imageLinks?:Record<string,string>}}[]}).items:undefined;
  const links=items?.[0]?.volumeInfo?.imageLinks;
  const url=links?.thumbnail??links?.smallThumbnail;
  if(url&&/^https?:\/\/books\.google(?:usercontent)?\.com\//.test(url))sources.push(url.replace(/^http:/,'https:').replace(/&edge=curl/,''));
 }catch{/* Google Books is only a fallback */}
 return sources;
}

/**
 * The book's page on Amazon.co.jp, for opening in the browser (a cover is saved
 * from there by hand; nothing is fetched from Amazon). A 978 ISBN-13's ISBN-10
 * is the book's ASIN; a 979 has none, so it is a search in Books.
 */
export function amazonUrl(isbn13:string):string{
 if(isbn13.startsWith('978')){
  const body=isbn13.slice(3,12),sum=[...body].reduce((a,c,i)=>a+Number(c)*(10-i),0),check=(11-sum%11)%11;
  return 'https://www.amazon.co.jp/dp/'+body+(check===10?'X':String(check));
 }
 return 'https://www.amazon.co.jp/s?k='+isbn13+'&i=stripbooks';
}

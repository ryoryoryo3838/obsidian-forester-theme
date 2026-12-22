/**
 * Record notes (taxon Record) from MusicBrainz: an album is found by title
 * and artist, its record comes from its releases, and its sleeve from the
 * Cover Art Archive. Pure: the caller gives fetch and the wait between calls.
 */
import {Failure,fileTitle,type Fetch} from './book';

export interface RecordDeps{fetch:Fetch;wait(ms:number):Promise<void>;}
export interface RecordHit{id:string;title:string;artist:string;kind:string;year:string;}
export interface MusicRecord{id:string;title:string;artists:string[];year?:string;label?:string;}

/** MusicBrainz asks that a client name an address where its maintainers can be reached. */
export const RECORD_USER_AGENT='forester-hybrid-records/1.0 ( https://github.com/ryoryoryo3838/obsidian-forester-theme )';
const API='https://musicbrainz.org/ws/2/';
const UUID=/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/;
/** MusicBrainz allows one request per second from an address. */
const INTERVAL=1100,ATTEMPTS=4;

type Json=Record<string,unknown>;
const object=(value:unknown):Json=>value&&typeof value==='object'?value as Json:{};
const list=(value:unknown):Json[]=>Array.isArray(value)?value.map(object):[];
const text=(value:unknown)=>typeof value==='string'?value.trim():'';
const year=(value:unknown)=>/^\d{4}/.exec(text(value))?.[0];
const credits=(value:unknown)=>list(value).map(c=>text(c.name)).filter(Boolean);

let queue:Promise<unknown>=Promise.resolve();
/** One MusicBrainz request at a time, spaced out; a busy server (503) is asked again. */
function ask(deps:RecordDeps,path:string):Promise<Json>{
 const run=async()=>{
  for(let attempt=1;;attempt++){
   let response;
   try{response=await deps.fetch(API+path,{headers:{'User-Agent':RECORD_USER_AGENT}});}catch{throw new Failure('musicbrainz-unavailable');}
   finally{await deps.wait(INTERVAL*attempt);}
   if(response.ok){try{return object(JSON.parse(await response.text()));}catch{throw new Failure('musicbrainz-unavailable');}}
   if(response.status===404)throw new Failure('not-found');
   if(response.status!==503||attempt===ATTEMPTS)throw new Failure('musicbrainz-unavailable');
  }
 };
 const result=queue.then(run,run);
 queue=result.catch(()=>undefined);
 return result;
}

/** Albums, EPs and singles matching the words of a title and an artist, best first. */
export async function searchRecords(deps:RecordDeps,query:string):Promise<RecordHit[]>{
 const found=await ask(deps,'release-group?fmt=json&limit=20&dismax=true&query='+encodeURIComponent(query));
 return list(found['release-groups']).filter(g=>UUID.test(text(g.id))&&text(g.title)).map(g=>({
  id:text(g.id),title:text(g.title),
  artist:list(g['artist-credit']).map(c=>text(c.name)+(typeof c.joinphrase==='string'?c.joinphrase:'')).join('').trim(),
  kind:text(g['primary-type']),year:year(g['first-release-date'])??'',
 }));
}

/**
 * The album's record: its title, artists and first year, and the label of its
 * earliest official release that names one.
 */
export async function lookupRecord(deps:RecordDeps,id:string):Promise<MusicRecord|undefined>{
 const found=await ask(deps,`release?fmt=json&limit=100&inc=labels+release-groups+artist-credits&release-group=${id}`);
 const releases=list(found.releases),group=object(releases[0]?.['release-group']),title=text(group.title);
 if(!title)return undefined;
 const label=releases.filter(r=>text(r.status)==='Official')
  .sort((a,b)=>(text(a.date)||'9999').localeCompare(text(b.date)||'9999'))
  .flatMap(r=>list(r['label-info']).map(l=>text(object(l.label).name))).find(name=>name&&name!=='[no label]');
 return {id,title,artists:[...new Set(credits(group['artist-credit']))],year:year(group['first-release-date']),label};
}

export const recordUrl=(id:string)=>'https://musicbrainz.org/release-group/'+id;
/** The front of the sleeve, 500 px wide. */
export const sleeveUrl=(id:string)=>`https://coverartarchive.org/release-group/${id}/front-500`;
/** The album a note or a pasted address names. */
export const recordId=(value:unknown)=>typeof value==='string'?new RegExp(`^https?://musicbrainz\\.org/release-group/(${UUID.source})`).exec(value.trim())?.[1]:undefined;

const blank=(value:unknown)=>value===undefined||value===null||(typeof value==='string'&&!value.trim())||(Array.isArray(value)&&!value.length);
/** Fill only the missing or empty fields of a note's front matter. Returns the keys set. */
export function fillRecordFrontmatter(fm:Record<string,unknown>,record:MusicRecord,date:string,sleeve?:string):string[]{
 const fields:[string,unknown][]=[['title',record.title],['taxon','Record'],['dates',date],['citation-authors',[...record.artists]],
  ['venue',record.label],['publication-year',record.year],['external',recordUrl(record.id)],['cover',sleeve?`[[${sleeve}]]`:undefined]];
 return fields.filter(([key,value])=>!blank(value)&&blank(fm[key])).map(([key,value])=>{fm[key]=value;return key;});
}

/** The note: front matter only; why the record is recommended is the body. */
export function recordNote(record:MusicRecord,id:string,date:string,sleeve?:string):string{
 const q=(s:string)=>JSON.stringify(s);
 return ['---',`forester-id: ${q(id)}`,`title: ${q(record.title)}`,'taxon: Record',`dates: ${date}`,
  'citation-authors:'+(record.artists.length?'\n'+record.artists.map(a=>'  - '+q(a)).join('\n'):' []'),
  ...(record.label?[`venue: ${q(record.label)}`]:[]),
  ...(record.year?[`publication-year: ${q(record.year)}`]:[]),
  `external: ${recordUrl(record.id)}`,
  ...(sleeve?[`cover: ${q(`[[${sleeve}]]`)}`]:[]),
  '---','',''].join('\n');
}

/** The note's file name; the artist is added when another note has the title. */
export function recordFileNames(record:MusicRecord):string[]{
 return [record.title,`${record.title} (${record.artists.join(', ')})`].map(fileTitle).filter(Boolean);
}

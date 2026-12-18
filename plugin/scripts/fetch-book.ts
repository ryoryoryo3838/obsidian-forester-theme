import {readdir,readFile,mkdir,writeFile,lstat,realpath,rm} from 'node:fs/promises';
import {resolve,join,relative,isAbsolute,sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import {drawHybridId,parseHybrid} from '../src/hybrid-core';
import {hybridOptions} from '../src/hybrid-config';
import {sanitizeJpeg} from '../src/hybrid-public-jpeg';
import {Failure,bookNote,cleanAuthors,fileTitle,get,lookupBook,ndlQuery,normalizeIsbn,parseNdl,type Fetch} from '../src/book';
export {cleanAuthors,normalizeIsbn,parseNdl};

/**
 * Book note from an ISBN: openBD summary first, NDL Search fills gaps. Cover
 * only from openBD (licence), only as a sanitized baseline JPEG. Never
 * overwrites, never writes outside the vault, never echoes paths or payloads.
 */
export interface BookDeps{fetch:Fetch;out:(line:string)=>void;random?:()=>number;}

const inside=(root:string,path:string)=>{const rel=relative(root,path);return rel===''||(!isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+sep));};
/** Only plain directories below the canonical vault; symlinked components refuse. */
async function ensureFolder(vault:string,folder:string):Promise<string>{
 let dir=vault;
 for(const part of folder.split('/')){
  dir=join(dir,part);
  try{const info=await lstat(dir);if(info.isSymbolicLink()||!info.isDirectory())throw new Failure('unsafe-folder');}
  catch(e){if(e instanceof Failure||(e as NodeJS.ErrnoException).code!=='ENOENT')throw e;await mkdir(dir);}
 }
 if(!inside(vault,await realpath(dir)))throw new Failure('unsafe-folder');
 return dir;
}

/** Every frontmatter `forester-id`/`id` and every parsed tree ID, so the draw never collides. */
async function vaultIds(vault:string):Promise<string[]>{
 const ids:string[]=[],options=hybridOptions(undefined);
 const walk=async(dir:string):Promise<void>=>{
  for(const entry of await readdir(dir,{withFileTypes:true})){
   if(entry.name.startsWith('.')||entry.name==='node_modules'||entry.isSymbolicLink())continue;
   const p=join(dir,entry.name);
   if(entry.isDirectory()){await walk(p);continue;}
   if(!entry.isFile()||!entry.name.endsWith('.md'))continue;
   const source=await readFile(p,'utf8'),front=/^﻿?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(source);
   if(front)for(const m of front[1].matchAll(/^(?:forester-id|id)\s*:\s*["']?([^"'\s#]+)["']?\s*(?:#.*)?$/gm))ids.push(m[1]);
   try{for(const tree of parseHybrid(relative(vault,p),source,options).trees)if(tree.id)ids.push(tree.id);}catch{/* frontmatter scan still applies */}
  }
 };
 await walk(vault);
 return ids;
}

export async function fetchBook(argv:string[],deps:BookDeps):Promise<void>{
 const allowed=new Set(['--vault','--isbn','--folder','--search','--creator']),values=new Map<string,string>();
 for(let i=0;i<argv.length;i+=2){
  if(!argv[i+1]||!allowed.has(argv[i])||values.has(argv[i]))throw new Failure('usage');
  values.set(argv[i],argv[i+1]);
 }
 if(values.has('--search')){
  if(values.size!==(values.has('--creator')?2:1))throw new Failure('usage');
  const creator=values.has('--creator')?'&creator='+encodeURIComponent(values.get('--creator')!):'';
  const seen=new Set<string>();
  for(const item of await ndlQuery(deps,'title='+encodeURIComponent(values.get('--search')!)+creator+'&mediatype=books&cnt=20')){
   const isbn=item.isbns[0];
   if(!isbn||seen.has(isbn))continue;
   seen.add(isbn);
   deps.out(JSON.stringify({isbn,title:[item.title,item.volume].filter(Boolean).join(' '),creator:item.creators.join('; '),publisher:item.publisher??'',issued:item.issued??''}));
  }
  return;
 }
 if(!values.has('--vault')||!values.has('--isbn')||values.has('--creator'))throw new Failure('usage');
 const folder=values.get('--folder')??'PUBLIC/books';
 if(!/^[^/.][^/]*(?:\/[^/.][^/]*)*$/.test(folder)||folder.includes('\\'))throw new Failure('unsafe-folder');
 const isbn=normalizeIsbn(values.get('--isbn')!);
 if(!isbn)throw new Failure('invalid-isbn');
 let vault:string;
 try{vault=await realpath(resolve(values.get('--vault')!));if(!(await lstat(vault)).isDirectory())throw 0;}catch{throw new Failure('invalid-vault');}

 const book=await lookupBook(deps,isbn);
 if(!book?.title)throw new Failure('not-found');
 const name=fileTitle(book.title);
 if(!name)throw new Failure('unsafe-title');

 const dir=await ensureFolder(vault,folder),note=join(dir,name+'.md');
 try{await lstat(note);throw new Failure('exists');}catch(e){if(e instanceof Failure)throw e;}
 let cover:Uint8Array|undefined;
 if(book.cover){
  const response=await get(deps,book.cover,'cover-unavailable').catch(()=>undefined);
  if(response){try{cover=sanitizeJpeg(new Uint8Array(await response.arrayBuffer()))?.bytes;}catch{cover=undefined;}}
 }
 const id=drawHybridId(await vaultIds(vault),[],deps.random);
 let image:string|undefined;
 if(cover){
  const assets=await ensureFolder(vault,folder+'/_assets');
  image=join(assets,isbn+'.jpg');
  await writeFile(image,cover,{flag:'wx',mode:0o644}).catch(()=>{throw new Failure('exists');});
 }
 const today=new Date(),date=`${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,'0')}-${String(today.getDate()).padStart(2,'0')}`;
 try{await writeFile(note,bookNote(book,id,date,cover?isbn+'.jpg':undefined),{flag:'wx',mode:0o644});}
 catch{if(image)await rm(image,{force:true});throw new Failure('exists');}
 deps.out(JSON.stringify({status:'ok',path:relative(vault,note).split(sep).join('/'),id,cover:!!cover,...(book.cover&&!cover?{coverSkipped:'unsupported-or-unavailable'}:{}),sources:book.sources}));
}

async function main():Promise<void>{
 try{await fetchBook(process.argv.slice(2),{fetch:globalThis.fetch as unknown as Fetch,out:line=>process.stdout.write(line+'\n')});}
 catch(e){
  // Generic codes only: no paths, URLs or remote payloads.
  process.stdout.write(JSON.stringify({status:'error',code:e instanceof Failure?e.code:'failed'})+'\n');process.exitCode=1;
 }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)void main();

import { App, FuzzySuggestModal, Modal, Notice, Setting, SuggestModal, TFile, TFolder, normalizePath, requestUrl } from 'obsidian';
import { Failure, USER_AGENT, amazonUrl, bookNote, spineSource, coverSources, fileTitle, fillBookFrontmatter, isPersonNote, personNote, lookupBook, normalizeIsbn, searchBooks, type Book, type BookHit, type Fetch } from './book';
import { drawHybridId } from './hybrid-core';
import { citationAuthorName } from './citation-author';
import { sanitizeJpeg } from './hybrid-public-jpeg';

/** Obsidian's requestUrl as the fetch the book lookup takes (no CORS in the app). */
export const obsidianFetch: Fetch = async (url, init) => {
  const response = await requestUrl({ url, headers: { 'User-Agent': USER_AGENT, ...init?.headers }, throw: false });
  return { ok: response.status >= 200 && response.status < 300, status: response.status,
    text: async () => response.text, arrayBuffer: async () => response.arrayBuffer };
};

const MESSAGES: Record<string, string> = {
  'invalid-isbn': 'ISBN が正しくありません（桁数かチェックディジット）。',
  'not-found': 'openBD にも NDL サーチにもこの ISBN の本が見つかりません。',
  'openbd-unavailable': 'openBD に接続できません。',
  'ndl-unavailable': 'NDL サーチに接続できません。',
  'unsafe-title': '書名からファイル名を作れません。',
  'exists': '同じ書名のノートか書影が既にあります。',
  'unsafe-folder': '保存先フォルダを作れません。',
};

export async function folder(app: App, path: string): Promise<void> {
  const existing = app.vault.getAbstractFileByPath(path);
  if (existing instanceof TFolder) return;
  if (existing) throw new Failure('unsafe-folder');
  await app.vault.createFolder(path);
}

/**
 * Make a book note from an ISBN in `root` (PUBLIC/books by default): the
 * record from openBD and NDL Search, and openBD's cover, when it is a
 * baseline JPEG, saved as _assets/<isbn>.jpg beside it. Without one the note
 * has no cover property; put a JPEG you saved yourself in _assets and set
 * `cover: "[[that.jpg]]"`.
 */
export async function createBookNote(app: App, input: string, root: string, taken: string[], people?: string): Promise<{ file: TFile; cover: boolean; people: number }> {
  const isbn = normalizeIsbn(input);
  if (!isbn) throw new Failure('invalid-isbn');
  const book = await lookupBook({ fetch: obsidianFetch }, isbn);
  if (!book?.title) throw new Failure('not-found');
  const name = fileTitle(book.title);
  if (!name) throw new Failure('unsafe-title');
  const dir = normalizePath(root), notePath = normalizePath(`${dir}/${name}.md`);
  if (app.vault.getAbstractFileByPath(notePath)) throw new Failure('exists');
  const cover = await saveCover(app, book, dir);
  const spine = await saveSpine(app, book.isbn, dir);
  await folder(app, dir);
  const id = drawHybridId(taken);
  taken.push(id.toLowerCase());
  const file = await app.vault.create(notePath, bookNote(book, id, today(), cover, spine));
  return { file, cover: !!cover, people: people ? await ensurePeople(app, book.authors, people, taken) : 0 };
}

/**
 * Each author's page (taxon Person) in `root` (PUBLIC/people by default),
 * made when no note of taxon Person already has that name as its title, file
 * name or alias. Returns how many were made.
 */
export async function ensurePeople(app: App, names: string[], root: string, taken: string[]): Promise<number> {
  const dir = normalizePath(root);
  let made = 0;
  for (const name of new Set(names.map(n => citationAuthorName(n).trim()).filter(Boolean))) {
    const exists = app.vault.getMarkdownFiles().some(file => isPersonNote(app.metadataCache.getFileCache(file)?.frontmatter ?? {}, file.basename, name));
    const file = fileTitle(name);
    if (exists || !file) continue;
    const path = normalizePath(`${dir}/${file}.md`);
    if (app.vault.getAbstractFileByPath(path)) continue;
    await folder(app, dir);
    const id = drawHybridId(taken);
    taken.push(id.toLowerCase());
    await app.vault.create(path, personNote(name, id));
    made++;
  }
  return made;
}

const authorNames = (value: unknown): string[] => (Array.isArray(value) ? value : [value]).filter((v): v is string => typeof v === 'string');

export const today = (): string => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/**
 * Any image the app can decode (JPEG, PNG, WebP, GIF, AVIF, progressive or
 * not) drawn on a canvas and re-encoded as a baseline JPEG, then sanitized:
 * the only form the public projection takes. Undefined when it will not decode.
 */
export async function toPublicJpeg(bytes: ArrayBuffer): Promise<Uint8Array | undefined> {
  try {
    const bitmap = await createImageBitmap(new Blob([bytes]));
    if (bitmap.width < 2 || bitmap.height < 2) return undefined;
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width; canvas.height = bitmap.height;
    const context = canvas.getContext('2d');
    if (!context) return undefined;
    context.fillStyle = '#ffffff'; context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0); bitmap.close();
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.9));
    return blob ? sanitizeJpeg(new Uint8Array(await blob.arrayBuffer()))?.bytes : undefined;
  } catch { return undefined; }
}

export async function writeCover(app: App, dir: string, name: string, bytes: Uint8Array, replace = false): Promise<string> {
  await folder(app, dir); await folder(app, `${dir}/_assets`);
  const path = normalizePath(`${dir}/_assets/${name}`), existing = app.vault.getAbstractFileByPath(path);
  const data = bytes.slice().buffer;
  if (existing instanceof TFile) { if (!replace) throw new Failure('exists'); await app.vault.modifyBinary(existing, data); }
  else await app.vault.createBinary(path, data);
  return name;
}

/**
 * The book's cover saved as <dir>/_assets/<isbn>.jpg (an existing file of that
 * name is kept and used): openBD's, else Google Books'.
 * Returns its file name, or undefined when none of them has one.
 */
async function saveCover(app: App, book: Book, dir: string): Promise<string | undefined> {
  const name = `${book.isbn}.jpg`;
  if (app.vault.getAbstractFileByPath(normalizePath(`${dir}/_assets/${name}`)) instanceof TFile) return name;
  for (const url of await coverSources({ fetch: obsidianFetch }, book)) {
    try {
      const response = await obsidianFetch(url);
      const jpeg = response.ok ? await toPublicJpeg(await response.arrayBuffer()) : undefined;
      if (jpeg) return await writeCover(app, dir, name, jpeg);
    } catch (error) { if (error instanceof Failure) throw error; /* try the next source */ }
  }
  return undefined;
}

/**
 * The book's spine image from OpenCover, saved as <dir>/_assets/<isbn>-spine.jpg
 * (an existing file is kept and used). Only a tall, narrow image counts as a
 * spine. Undefined when OpenCover has none: the shelf then draws one.
 */
async function saveSpine(app: App, isbn: string, dir: string): Promise<string | undefined> {
  const url = spineSource(isbn);
  if (!url) return undefined;
  const name = `${normalizeIsbn(isbn)}-spine.jpg`;
  if (app.vault.getAbstractFileByPath(normalizePath(`${dir}/_assets/${name}`)) instanceof TFile) return name;
  try {
    const response = await obsidianFetch(url);
    if (!response.ok) return undefined;
    const bytes = await response.arrayBuffer();
    const size = await imageSize(bytes);
    if (!size || size.height < size.width * 2.5) return undefined;
    const jpeg = await toPublicJpeg(bytes);
    return jpeg ? await writeCover(app, dir, name, jpeg) : undefined;
  } catch (error) { if (error instanceof Failure) throw error; return undefined; }
}
async function imageSize(bytes: ArrayBuffer): Promise<{ width: number; height: number } | undefined> {
  try { const bitmap = await createImageBitmap(new Blob([bytes])); const size = { width: bitmap.width, height: bitmap.height }; bitmap.close(); return size; }
  catch { return undefined; }
}

const IMAGE = /^(jpe?g|png|webp|gif|avif)$/i;

/** Pick an image in the vault (one you saved yourself, from anywhere) to become the open note's cover. */
class CoverPicker extends FuzzySuggestModal<TFile> {
  constructor(app: App, private choose: (file: TFile) => void) { super(app); this.setPlaceholder('書影にする画像を選ぶ'); }
  getItems(): TFile[] { return this.app.vault.getFiles().filter(f => IMAGE.test(f.extension)).sort((a, b) => b.stat.mtime - a.stat.mtime); }
  getItemText(file: TFile): string { return file.path; }
  onChooseItem(file: TFile): void { this.choose(file); }
}

/** Re-encode image bytes as the note's cover, _assets/<isbn or note name>.jpg, and point cover at it. */
async function setCover(app: App, note: TFile, bytes: ArrayBuffer): Promise<void> {
  const jpeg = await toPublicJpeg(bytes);
  if (!jpeg) { new Notice('この画像は読み込めませんでした。'); return; }
  const fm = app.metadataCache.getFileCache(note)?.frontmatter ?? {};
  const name = `${normalizeIsbn(String(fm.isbn ?? '')) ?? fileTitle(note.basename)}.jpg`;
  await writeCover(app, note.parent?.path ?? '', name, jpeg, true);
  await app.fileManager.processFrontMatter(note, front => { front.cover = `[[${name}]]`; });
  new Notice(`書影を _assets/${name} に保存しました。`, 6000);
}

const coverFailed = (error: unknown): void => { new Notice('書影を保存できませんでした。'); console.error('Forester: book cover', error); };

/** The command: a picked vault image becomes the open note's cover (the image itself stays). */
export function setCoverFromImage(app: App): void {
  const note = app.workspace.getActiveFile();
  if (!note || note.extension !== 'md') { new Notice('書影を付けるノートを開いてください。'); return; }
  new CoverPicker(app, image => { void app.vault.readBinary(image).then(bytes => setCover(app, note, bytes)).catch(coverFailed); }).open();
}

/** The command: the image on the clipboard (copied from a page in the browser) becomes the open note's cover. */
export function setCoverFromClipboard(app: App): void {
  const note = app.workspace.getActiveFile();
  if (!note || note.extension !== 'md') { new Notice('書影を付けるノートを開いてください。'); return; }
  void (async () => {
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find(t => t.startsWith('image/'));
      if (type) { await setCover(app, note, await (await item.getType(type)).arrayBuffer()); return; }
    }
    new Notice('クリップボードに画像がありません。ブラウザで画像をコピーしてから実行してください。');
  })().catch(coverFailed);
}

/** Fill the open note's empty book fields from the ISBN's record; its cover goes in _assets beside it. */
export async function fillBookNote(app: App, file: TFile, isbn: string, people?: string, taken: string[] = []): Promise<{ set: string[]; cover: boolean; people: number }> {
  const book = await lookupBook({ fetch: obsidianFetch }, isbn);
  if (!book?.title) throw new Failure('not-found');
  const current = app.metadataCache.getFileCache(file)?.frontmatter ?? {};
  const cover = typeof current.cover === 'string' && current.cover.trim() ? undefined : await saveCover(app, book, file.parent?.path ?? '');
  const spine = typeof current.spine === 'string' && current.spine.trim() ? undefined : await saveSpine(app, book.isbn, file.parent?.path ?? '');
  let set: string[] = [];
  let authors: string[] = [];
  await app.fileManager.processFrontMatter(file, fm => { set = fillBookFrontmatter(fm, book, today(), cover, spine); authors = authorNames(fm['citation-authors']); });
  return { set, cover: !!cover, people: people ? await ensurePeople(app, authors, people, taken) : 0 };
}

/** The ISBN to fill from: typed as one, or picked from an NDL Search title search. */
export class BookSearchModal extends SuggestModal<BookHit> {
  private timer?: number;
  constructor(app: App, private initial: string, private choose: (isbn: string) => void) {
    super(app);
    this.setPlaceholder('書名で検索、または ISBN');
    this.emptyStateText = '見つかりません（書名を変えるか ISBN を入れてください）';
  }
  onOpen(): void { super.onOpen(); this.inputEl.value = this.initial; this.inputEl.dispatchEvent(new Event('input')); }
  getSuggestions(query: string): Promise<BookHit[]> {
    const isbn = normalizeIsbn(query.trim());
    if (isbn) return Promise.resolve([{ isbn, title: `ISBN ${isbn}`, creator: '', publisher: '', issued: '' }]);
    window.clearTimeout(this.timer);
    if (query.trim().length < 2) return Promise.resolve([]);
    // NDL Search is asked once typing pauses, not on every key.
    return new Promise(resolve => { this.timer = window.setTimeout(() => {
      searchBooks({ fetch: obsidianFetch }, query.trim()).then(resolve, () => { new Notice('NDL サーチに接続できません。'); resolve([]); });
    }, 400); });
  }
  renderSuggestion(hit: BookHit, el: HTMLElement): void {
    el.createDiv({ text: hit.title });
    el.createEl('small', { text: [hit.creator, hit.publisher, hit.issued, hit.isbn].filter(Boolean).join(' · ') });
  }
  onChooseSuggestion(hit: BookHit): void { this.choose(hit.isbn); }
}

/** The ISBN in the open note's front matter (`isbn`, number or string, "ISBN 978-…" too), if any. */
export function activeIsbn(app: App): { file: TFile; isbn: string } | undefined {
  const file = app.workspace.getActiveFile();
  if (!file || file.extension !== 'md') return undefined;
  const isbn = normalizeIsbn(String(app.metadataCache.getFileCache(file)?.frontmatter?.isbn ?? ''));
  return isbn ? { file, isbn } : undefined;
}

/** The command: the open note's book on Amazon.co.jp in the browser, to save its cover by hand. */
export function openOnAmazon(app: App): void {
  const found = activeIsbn(app);
  if (!found) { new Notice('isbn のあるノートを開いてください。'); return; }
  window.open(amazonUrl(found.isbn));
}

/** The command: the note's own isbn when it has one, otherwise a search. */
export function fillActiveBookNote(app: App, people?: string, taken: () => string[] = () => []): void {
  const file = app.workspace.getActiveFile();
  if (!file || file.extension !== 'md') { new Notice('書誌を埋めるノートを開いてください。'); return; }
  const fm = app.metadataCache.getFileCache(file)?.frontmatter ?? {};
  const run = (isbn: string): void => { void fillBookNote(app, file, isbn, people, taken()).then(({ set, cover, people: made }) => {
    const madeText = made ? `著者ページを${made}件作りました。` : '';
    new Notice(set.length ? `書誌を埋めました（${set.join(', ')}）。${madeText}${cover ? '' : '書影は見つからなかったので、画像を保存して「Set book cover from image」を使ってください。'}` : `空いている項目はありませんでした。${madeText}`, 8000);
  }, error => {
    const code = error instanceof Failure ? error.code : 'failed';
    new Notice(`書誌を取れませんでした: ${MESSAGES[code] ?? code}`);
    if (!(error instanceof Failure)) console.error('Forester: book record', error);
  }); };
  const isbn = normalizeIsbn(String(fm.isbn ?? ''));
  if (isbn) { run(isbn); return; }
  const title = typeof fm.title === 'string' && fm.title.trim() ? fm.title.trim() : file.basename;
  new BookSearchModal(app, title, run).open();
}

export class BookModal extends Modal {
  private isbn = '';
  constructor(app: App, private root: () => string, private taken: () => string[], private people?: () => string) { super(app); }
  onOpen(): void {
    this.titleEl.setText('ISBN から読書ノートを作成');
    const submit = (): void => { void this.create(); };
    new Setting(this.contentEl).setName('ISBN').setDesc(`保存先: ${this.root()}`).addText(text => {
      text.setPlaceholder('978-4-00-336891-6').onChange(value => { this.isbn = value; });
      text.inputEl.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); submit(); } });
      window.setTimeout(() => text.inputEl.focus());
    });
    new Setting(this.contentEl).addButton(button => button.setButtonText('作成').setCta().onClick(submit));
  }
  private async create(): Promise<void> {
    try {
      const { file, cover, people } = await createBookNote(this.app, this.isbn, this.root(), this.taken(), this.people?.());
      this.close();
      await this.app.workspace.getLeaf(false).openFile(file);
      const made = people ? `著者ページを${people}件作りました。` : '';
      new Notice(cover ? `読書ノートを作りました。${made}` : `読書ノートを作りました。${made}書影は見つからなかったので、画像を保存して「Set book cover from image」を使ってください。`, cover ? 4000 : 10000);
    } catch (error) {
      const code = error instanceof Failure ? error.code : 'failed';
      new Notice(`読書ノートを作れませんでした: ${MESSAGES[code] ?? code}`);
      if (!(error instanceof Failure)) console.error('Forester: book note', error);
    }
  }
  onClose(): void { this.contentEl.empty(); }
}

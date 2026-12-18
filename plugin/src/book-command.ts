import { App, Modal, Notice, Setting, SuggestModal, TFile, TFolder, normalizePath, requestUrl } from 'obsidian';
import { Failure, USER_AGENT, bookNote, fileTitle, fillBookFrontmatter, lookupBook, normalizeIsbn, searchBooks, type Book, type BookHit, type Fetch } from './book';
import { drawHybridId } from './hybrid-core';
import { sanitizeJpeg } from './hybrid-public-jpeg';

/** Obsidian's requestUrl as the fetch the book lookup takes (no CORS in the app). */
const obsidianFetch: Fetch = async (url, init) => {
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

async function folder(app: App, path: string): Promise<void> {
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
export async function createBookNote(app: App, input: string, root: string, taken: string[]): Promise<{ file: TFile; cover: boolean }> {
  const isbn = normalizeIsbn(input);
  if (!isbn) throw new Failure('invalid-isbn');
  const book = await lookupBook({ fetch: obsidianFetch }, isbn);
  if (!book?.title) throw new Failure('not-found');
  const name = fileTitle(book.title);
  if (!name) throw new Failure('unsafe-title');
  const dir = normalizePath(root), notePath = normalizePath(`${dir}/${name}.md`);
  if (app.vault.getAbstractFileByPath(notePath)) throw new Failure('exists');
  const cover = await saveCover(app, book, dir);
  await folder(app, dir);
  const file = await app.vault.create(notePath, bookNote(book, drawHybridId(taken), today(), cover));
  return { file, cover: !!cover };
}

const today = (): string => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/**
 * openBD's cover, when it is a baseline JPEG, saved sanitized as
 * <dir>/_assets/<isbn>.jpg (an existing file of that name is kept and used).
 * Returns its file name, or undefined when there is none to save.
 */
async function saveCover(app: App, book: Book, dir: string): Promise<string | undefined> {
  const imagePath = normalizePath(`${dir}/_assets/${book.isbn}.jpg`);
  if (app.vault.getAbstractFileByPath(imagePath) instanceof TFile) return `${book.isbn}.jpg`;
  if (!book.cover) return undefined;
  try {
    const response = await obsidianFetch(book.cover);
    const clean = response.ok ? sanitizeJpeg(new Uint8Array(await response.arrayBuffer())) : null;
    if (!clean) return undefined;
    await folder(app, dir); await folder(app, `${dir}/_assets`);
    await app.vault.createBinary(imagePath, clean.bytes.slice().buffer);
    return `${book.isbn}.jpg`;
  } catch (error) { if (error instanceof Failure) throw error; return undefined; /* no cover: the record still fills */ }
}

/** Fill the open note's empty book fields from the ISBN's record; its cover goes in _assets beside it. */
export async function fillBookNote(app: App, file: TFile, isbn: string): Promise<{ set: string[]; cover: boolean }> {
  const book = await lookupBook({ fetch: obsidianFetch }, isbn);
  if (!book?.title) throw new Failure('not-found');
  const current = app.metadataCache.getFileCache(file)?.frontmatter ?? {};
  const cover = typeof current.cover === 'string' && current.cover.trim() ? undefined : await saveCover(app, book, file.parent?.path ?? '');
  let set: string[] = [];
  await app.fileManager.processFrontMatter(file, fm => { set = fillBookFrontmatter(fm, book, today(), cover); });
  return { set, cover: !!cover };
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

/** The command: the note's own isbn when it has one, otherwise a search. */
export function fillActiveBookNote(app: App): void {
  const file = app.workspace.getActiveFile();
  if (!file || file.extension !== 'md') { new Notice('書誌を埋めるノートを開いてください。'); return; }
  const fm = app.metadataCache.getFileCache(file)?.frontmatter ?? {};
  const run = (isbn: string): void => { void fillBookNote(app, file, isbn).then(({ set, cover }) => {
    new Notice(set.length ? `書誌を埋めました（${set.join(', ')}）。${cover ? '' : '書影は取れなかったので、JPEG を _assets に置いて cover に指定してください。'}` : '空いている項目はありませんでした。', 8000);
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
  constructor(app: App, private root: () => string, private taken: () => string[]) { super(app); }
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
      const { file, cover } = await createBookNote(this.app, this.isbn, this.root(), this.taken());
      this.close();
      await this.app.workspace.getLeaf(false).openFile(file);
      new Notice(cover ? '読書ノートを作りました。' : '読書ノートを作りました。書影は取れなかったので、JPEG を _assets に置いて cover に指定してください。', cover ? 4000 : 10000);
    } catch (error) {
      const code = error instanceof Failure ? error.code : 'failed';
      new Notice(`読書ノートを作れませんでした: ${MESSAGES[code] ?? code}`);
      if (!(error instanceof Failure)) console.error('Forester: book note', error);
    }
  }
  onClose(): void { this.contentEl.empty(); }
}

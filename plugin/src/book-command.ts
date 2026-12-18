import { App, Modal, Notice, Setting, TFile, TFolder, normalizePath, requestUrl } from 'obsidian';
import { Failure, USER_AGENT, bookNote, fileTitle, lookupBook, normalizeIsbn, type Fetch } from './book';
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
  let cover: string | undefined;
  if (book.cover) {
    try {
      const response = await obsidianFetch(book.cover);
      const clean = response.ok ? sanitizeJpeg(new Uint8Array(await response.arrayBuffer())) : null;
      if (clean) {
        await folder(app, dir); await folder(app, `${dir}/_assets`);
        const imagePath = normalizePath(`${dir}/_assets/${isbn}.jpg`);
        if (app.vault.getAbstractFileByPath(imagePath)) throw new Failure('exists');
        await app.vault.createBinary(imagePath, clean.bytes.slice().buffer);
        cover = `${isbn}.jpg`;
      }
    } catch (error) { if (error instanceof Failure) throw error; /* no cover: the note still opens */ }
  }
  await folder(app, dir);
  const today = new Date(), date = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const file = await app.vault.create(notePath, bookNote(book, drawHybridId(taken), date, cover));
  return { file, cover: !!cover };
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

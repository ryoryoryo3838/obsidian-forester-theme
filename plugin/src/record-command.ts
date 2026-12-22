import { App, Notice, SuggestModal, TFile, normalizePath } from 'obsidian';
import { Failure } from './book';
import { folder, obsidianFetch, today, toPublicJpeg, writeCover } from './book-command';
import { drawHybridId } from './hybrid-core';
import { RECORD_USER_AGENT, fillRecordFrontmatter, lookupRecord, recordFileNames, recordId, recordNote, recordUrl, searchRecords, sleeveUrl, type RecordDeps, type RecordHit } from './record';

const deps: RecordDeps = { fetch: obsidianFetch, wait: ms => new Promise(resolve => window.setTimeout(resolve, ms)) };

const MESSAGES: Record<string, string> = {
  'not-found': 'MusicBrainz にこの盤が見つかりません。',
  'musicbrainz-unavailable': 'MusicBrainz に接続できないか、混み合っています。少し待ってからもう一度試してください。',
  'unsafe-title': '題からファイル名を作れません。',
  'exists': '同じ題のノートが既にあります。',
  'unsafe-folder': '保存先フォルダを作れません。',
};
const NO_SLEEVE = 'ジャケット画像は見つからなかったので、画像を保存して「Set book cover from image」を使ってください。';

const failed = (error: unknown): void => {
  const code = error instanceof Failure ? error.code : 'failed';
  new Notice(`レコードの情報を取れませんでした: ${MESSAGES[code] ?? code}`, 8000);
  if (!(error instanceof Failure)) console.error('Forester: record', error);
};

/**
 * The sleeve from the Cover Art Archive, saved as <dir>/_assets/<album id>.jpg.
 * A saved one is used as it is unless `again`. Undefined when there is none.
 */
async function saveSleeve(app: App, id: string, dir: string, again = false): Promise<string | undefined> {
  const name = `${id}.jpg`;
  if (!again && app.vault.getAbstractFileByPath(normalizePath(`${dir}/_assets/${name}`)) instanceof TFile) return name;
  let jpeg: Uint8Array | undefined;
  try {
    const response = await obsidianFetch(sleeveUrl(id), { headers: { 'User-Agent': RECORD_USER_AGENT } });
    jpeg = response.ok ? await toPublicJpeg(await response.arrayBuffer()) : undefined;
  } catch { return undefined; }
  return jpeg ? writeCover(app, dir, name, jpeg, again) : undefined;
}

/** Make the album's note in `root` (PUBLIC/records by default). */
async function createRecordNote(app: App, id: string, root: string, taken: string[]): Promise<{ file: TFile; sleeve: boolean }> {
  const record = await lookupRecord(deps, id);
  if (!record) throw new Failure('not-found');
  const dir = normalizePath(root), names = recordFileNames(record);
  if (!names.length) throw new Failure('unsafe-title');
  if (app.vault.getMarkdownFiles().some(f => f.path.startsWith(dir + '/') && recordId(app.metadataCache.getFileCache(f)?.frontmatter?.external) === id)) throw new Failure('exists');
  const path = names.map(name => normalizePath(`${dir}/${name}.md`)).find(p => !app.vault.getAbstractFileByPath(p));
  if (!path) throw new Failure('exists');
  await folder(app, dir);
  const sleeve = await saveSleeve(app, id, dir);
  return { file: await app.vault.create(path, recordNote(record, drawHybridId(taken), today(), sleeve)), sleeve: !!sleeve };
}

/** An album picked from a MusicBrainz search, or named by its MusicBrainz address. */
class RecordSearchModal extends SuggestModal<RecordHit> {
  private timer?: number;
  private asked = 0;
  constructor(app: App, private initial: string, private choose: (id: string) => void) {
    super(app);
    this.setPlaceholder('題とアーティスト名で検索');
    this.emptyStateText = '見つかりません（題やアーティスト名を変えてください）';
  }
  onOpen(): void { super.onOpen(); this.inputEl.value = this.initial; this.inputEl.dispatchEvent(new Event('input')); }
  getSuggestions(query: string): Promise<RecordHit[]> {
    const words = query.trim(), id = recordId(words), turn = ++this.asked;
    window.clearTimeout(this.timer);
    if (id) return Promise.resolve([{ id, title: recordUrl(id), artist: '', kind: '', year: '' }]);
    if (words.length < 2) return Promise.resolve([]);
    // MusicBrainz is asked once typing pauses, not on every key.
    return new Promise(resolve => { this.timer = window.setTimeout(() => {
      searchRecords(deps, words).then(resolve, error => { if (turn === this.asked) failed(error); resolve([]); });
    }, 700); });
  }
  renderSuggestion(hit: RecordHit, el: HTMLElement): void {
    el.createDiv({ text: hit.title });
    el.createEl('small', { text: [hit.artist, hit.kind, hit.year].filter(Boolean).join(' · ') });
  }
  onChooseSuggestion(hit: RecordHit): void { this.choose(hit.id); }
}

/** The command: search for an album and make its note. */
export function newRecordNote(app: App, root: string, taken: () => string[]): void {
  new RecordSearchModal(app, '', id => { void createRecordNote(app, id, root, taken()).then(async ({ file, sleeve }) => {
    await app.workspace.getLeaf(false).openFile(file);
    new Notice(`レコードのノートを作りました。${sleeve ? '本文に感想を書くと、サイトにもジャケット画像が出ます。' : NO_SLEEVE}`, 8000);
  }).catch(failed); }).open();
}

/** The command: fill the open note's empty fields, from the album it names or a search. */
export function fillActiveRecordNote(app: App): void {
  const file = app.workspace.getActiveFile();
  if (!file || file.extension !== 'md') { new Notice('レコードのノートを開いてください。'); return; }
  const fm = app.metadataCache.getFileCache(file)?.frontmatter ?? {};
  const run = (id: string): void => { void (async () => {
    const record = await lookupRecord(deps, id);
    if (!record) throw new Failure('not-found');
    const has = typeof fm.cover === 'string' && !!fm.cover.trim();
    const sleeve = has ? undefined : await saveSleeve(app, id, file.parent?.path ?? '');
    let set: string[] = [];
    await app.fileManager.processFrontMatter(file, front => { set = fillRecordFrontmatter(front, record, today(), sleeve); });
    new Notice(`${set.length ? `空いている項目を埋めました（${set.join(', ')}）。` : '空いている項目はありませんでした。'}${has || sleeve ? '' : NO_SLEEVE}`, 8000);
  })().catch(failed); };
  const id = recordId(fm.external);
  if (id) { run(id); return; }
  new RecordSearchModal(app, typeof fm.title === 'string' && fm.title.trim() ? fm.title.trim() : file.basename, run).open();
}

/** The command: fetch the open record's sleeve again, in place of the saved one. */
export function refetchSleeve(app: App): void {
  const file = app.workspace.getActiveFile(), id = file ? recordId(app.metadataCache.getFileCache(file)?.frontmatter?.external) : undefined;
  if (!file || !id) { new Notice('external に MusicBrainz のアドレスがあるノートを開いてください。'); return; }
  void (async () => {
    const sleeve = await saveSleeve(app, id, file.parent?.path ?? '', true);
    if (!sleeve) { new Notice(NO_SLEEVE, 8000); return; }
    await app.fileManager.processFrontMatter(file, front => { front.cover = `[[${sleeve}]]`; });
    new Notice('ジャケット画像を取り直しました。');
  })().catch(failed);
}

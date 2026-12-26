// The ESM browser build avoids yaml's Node-only `require(process)` in a bundled ESM artifact.
// @ts-expect-error yaml publishes this ESM entry without declarations; its public API is typed below.
import { parseDocument as browserParseDocument } from '../node_modules/yaml/browser/index.js';
import type { parseDocument as YamlParseDocument } from 'yaml';
const parseDocument = browserParseDocument as typeof YamlParseDocument;
import type { HybridDiagnostic, HybridDocument, HybridIndex, HybridOptions, HybridRaw, HybridResolution, HybridSavePlan, HybridTree, SourceRange } from './hybrid-types';

// Preserve option-only reservations without extending the shared document contract.
const reservations = new WeakMap<HybridDocument, readonly string[]>();
const publicFolderSettings = new WeakMap<HybridDocument, readonly string[]>();
const headingName = (tree: HybridTree): string | null => tree.headingTitle !== undefined ? tree.headingTitle : tree.meta.title;

const has = (object: Record<string, unknown>, key: string): boolean => Object.prototype.hasOwnProperty.call(object, key);
const inFolders = (path: string, folders: string[]): boolean => folders.some(folder => {
  const prefix = folder.replace(/^\/+|\/+$/g, '');
  return (folder === '/' || (prefix !== '' && path.startsWith(`${prefix}/`)));
});
const isMapping = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** A one-line scalar whose value under the core schema is plain to see, else undefined. */
function simpleScalar(text: string): { value: unknown } | undefined {
  const quote = text[0];
  if (quote === '"' || quote === "'") {
    const inner = text.slice(1, -1);
    return text.length > 1 && text.endsWith(quote) && !inner.includes(quote) && !(quote === '"' && inner.includes('\\')) ? { value: inner } : undefined;
  }
  if (text === '[]') return { value: [] };
  if (/^(?:0|[1-9]\d{0,14})$/.test(text)) return { value: Number(text) };
  if (/^(?:true|True|TRUE)$/.test(text)) return { value: true };
  if (/^(?:false|False|FALSE)$/.test(text)) return { value: false };
  // Letters or digits first, nothing that reads as a number, null, comment or nested mapping.
  if (!/^[\p{L}\p{N}]/u.test(text) || /^[\d.]+(?:[eE][-+]?\d*)?$|^0[xo]|^null$/i.test(text) || /:(?: |$)| #/.test(text)) return undefined;
  return { value: text };
}

/**
 * Most frontmatter is flat: `key: value` and lists of scalars. Reading that
 * directly spares every note of the vault a full YAML parse at startup. Any
 * other line gives up on the whole block, so the YAML parser stays the
 * authority on everything not listed here, errors included.
 */
export function simpleYamlMapping(source: string): Record<string, unknown> | undefined {
  if (!source || /[\t\r]/.test(source)) return undefined;
  const value: Record<string, unknown> = {}, lines = source.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const entry = /^([A-Za-z][\w-]*):(?: +(.*?))? *$/.exec(lines[i]);
    if (!entry || has(value, entry[1])) return undefined;
    if (entry[2]) {
      const scalar = simpleScalar(entry[2]);
      if (!scalar) return undefined;
      value[entry[1]] = scalar.value;
      continue;
    }
    const items: unknown[] = [];
    let indent: string | undefined;
    for (let item; (item = /^( *)- +(.*?) *$/.exec(lines[i + 1] ?? '')); i++) {
      const scalar = simpleScalar(item[2]);
      if (!scalar || (indent !== undefined && item[1] !== indent)) return undefined;
      indent = item[1];
      items.push(scalar.value);
    }
    value[entry[1]] = items.length ? items : null;
  }
  return value;
}

function readYamlMapping(source: string, allowEmpty = false): Record<string, unknown> {
  const simple = simpleYamlMapping(source);
  if (simple) return simple;
  const parsed = parseDocument(source, { schema: 'core' });
  if (parsed.errors.length) throw new Error(parsed.errors.map(error => error.message).join('; '));
  // toJS can throw for unresolved/excessive aliases even when parsed.errors is empty.
  const value: unknown = parsed.toJS({ maxAliasCount: 100 });
  if (value === null && allowEmpty) return {};
  if (!isMapping(value)) throw new Error('Metadata must be a YAML mapping');
  return value;
}

function frontmatter(source: string, path: string, diagnostics: HybridDiagnostic[]): { value: Record<string, unknown>; range?: SourceRange } {
  // Check only the prefix before looking for a closing line. Ordinary bodies
  // must not be split/normalized just to ask whether the dialect is active.
  const prefix = source.startsWith('\uFEFF') ? 1 : 0;
  const opening = source.startsWith('---\n', prefix) ? prefix + 4 : source.startsWith('---\r\n', prefix) ? prefix + 5 :
    ((source.length === prefix + 3 && source.startsWith('---', prefix)) ||
      (source.length === prefix + 4 && source.startsWith('---\r', prefix))) ? source.length : 0;
  if (!opening) return { value: {} };
  // LF anchors preserve the existing frontmatter grammar, including CRLF;
  // multiline ^/$ would incorrectly accept a delimiter beside a bare CR.
  const closing = /\n(?:---|\.\.\.)\r?(?:\n|$)/g;
  closing.lastIndex = opening - 1;
  const match = closing.exec(source);
  const range = { from: 0, to: match ? match.index + match[0].length : source.length };
  const fail = (message: string) => diagnostics.push({ code: 'invalid-frontmatter', message, path, line: 0, severity: 'error' });
  if (!match) { fail('Unclosed YAML frontmatter'); return { value: {}, range }; }
  try {
    const value = readYamlMapping(source.slice(opening, match.index).replace(/\r(?=\n|$)/g, ''), true);
    return { value, range };
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
    return { value: {}, range };
  }
}

/** Cheap path-scope gate: source syntax and legacy forester-mode never select the dialect. */
export function hybridModeEnabled(path: string, _source: string, options: HybridOptions): boolean {
  if (!/\.md$/i.test(path)) return false;
  const relativePath = normalizedPath(path);
  return !(options.excludedFolders ?? []).some(folder => {
    const prefix = normalizedPath(folder);
    return folder === '/' || (prefix !== '' && relativePath.startsWith(`${prefix}/`));
  });
}

interface SourceLine { text: string; from: number; end: number; line: number; }
function sourceLineCount(source: string): number {
  let count = 0, from = 0;
  while (from < source.length) {
    count++;
    const newline = source.indexOf('\n', from);
    if (newline < 0) break;
    from = newline + 1;
  }
  return count;
}

function sourceLines(source: string): SourceLine[] {
  const lines: SourceLine[] = [];
  let from = source.startsWith('\uFEFF') ? 1 : 0;
  while (from < source.length) {
    const newline = source.indexOf('\n', from);
    const end = newline < 0 ? source.length : newline + 1;
    lines.push({ text: source.slice(from, newline < 0 ? end : newline).replace(/\r$/, ''), from, end, line: lines.length });
    from = end;
  }
  return lines;
}

const overlaps = (ranges: SourceRange[], from: number, to: number): boolean => ranges.some(range => range.from < to && from < range.to);
function maskSpan(source: string, from: number, to: number, ranges: SourceRange[]): string {
  let text = source.slice(from, to);
  for (const range of ranges) {
    const left = Math.max(from, range.from), right = Math.min(to, range.to);
    if (left < right) text = text.slice(0, left - from) + ' '.repeat(right - left) + text.slice(right - from);
  }
  return text;
}
function escaped(source: string, offset: number): boolean {
  let backslashes = 0;
  for (let i = offset - 1; i >= 0 && source[i] === '\\'; i--) backslashes++;
  return backslashes % 2 === 1;
}

function scanRaw(source: string, from: number): HybridRaw {
  const codeFrom = from + 2;
  let cursor = codeFrom, depth = 1;
  while (cursor < source.length) {
    if (source[cursor] === '%') {
      const newline = source.indexOf('\n', cursor + 1);
      cursor = newline < 0 ? source.length : newline + 1;
      continue;
    }
    if (source[cursor] === '\\') {
      if (/^\\startverb\b/.test(source.slice(cursor))) {
        const start = cursor + '\\startverb'.length;
        const stop = /\\stopverb\b/.exec(source.slice(start));
        cursor = stop ? start + stop.index + stop[0].length : source.length;
        continue;
      }
      const verb = /^\\verb([^\w\s])/.exec(source.slice(cursor));
      if (verb) {
        const close = source.indexOf(verb[1], cursor + verb[0].length);
        cursor = close < 0 ? source.length : close + 1;
        continue;
      }
      if ('{}%\\'.includes(source[cursor + 1] ?? '')) { cursor += 2; continue; }
      cursor++; continue;
    }
    if (source[cursor] === '{') depth++;
    if (source[cursor] === '}' && --depth === 0) return { from, to: cursor + 1, codeFrom, codeTo: cursor, code: source.slice(codeFrom, cursor) };
    cursor++;
  }
  return { from, to: source.length, codeFrom, codeTo: source.length, code: source.slice(codeFrom), error: 'Unclosed raw Forester region or verbatim literal' };
}

/** Inline guards stop at real paragraphs/blocks, including every thematic-break marker. */
function inlineParagraphEnd(source: string, from: number, to = source.length): number {
  // CommonMark thematic breaks: <=3 leading spaces, >=3 identical *, _ or -,
  // with arbitrary spaces/tabs between/after markers, and no other characters.
  // Bare CR is also a line ending, but CRLF is indivisible: the negative
  // lookahead prevents one CRLF from backtracking into two blank-line endings.
  // Search the original string at an offset, not a normalized remaining suffix.
  const bounded = to < source.length;
  const text = bounded ? source.slice(from, to) : source;
  const offset = bounded ? from : 0;
  const matcher = /(?:\r\n|\r(?!\n)|\n)[ \t]*(?:\r\n|\r(?!\n)|\n)|(?:\r\n|\r(?!\n)|\n) {0,3}(?:(?:(?:\*[ \t]*){3,}|(?:_[ \t]*){3,}|(?:-[ \t]*){3,})(?=\r\n|\r(?!\n)|\n|$)|`{3,}|~{3,}|#{1,6}(?:\s|$)|>|<|(?:[-+*]|\d+[.)])[ \t]|[-=]{2,}(?:\s|$))/g;
  matcher.lastIndex = from - offset;
  const boundary = matcher.exec(text);
  return boundary ? offset + boundary.index : to;
}

function backtickRunEnd(source: string, from: number): number {
  let end = from;
  while (source[end] === '`') end++;
  return end;
}

/** Inline code may cross soft line breaks, but never a paragraph or block boundary. */
export function inlineCodeEnd(source: string, from: number): number {
  return codeSpanEnd(source, from);
}

interface InlineScanContext {
  paragraphEnd(from: number): number;
  nextCodeEnd(from: number, openingEnd: number): number;
}

function codeSpanEnd(source: string, from: number, context?: InlineScanContext): number {
  if (source[from] !== '`') return -1;
  const openingEnd = backtickRunEnd(source, from);
  let search = openingEnd;
  const length = openingEnd - from;
  const limit = context ? context.paragraphEnd(search) : source.length;
  if (context) {
    const end = context.nextCodeEnd(from, openingEnd);
    return end >= 0 && end - length < limit ? end : -1;
  }
  while ((search = source.indexOf('`', search)) >= 0 && search < limit) {
    const end = backtickRunEnd(source, search);
    if (end - search === length) {
      // Standalone/public callers only need to inspect the candidate span.
      // Include its closing backticks so an artificial EOF cannot create a block.
      return search < inlineParagraphEnd(source, openingEnd, end) ? end : -1;
    }
    search = end;
  }
  return -1;
}

const startsGuard = (code: number): boolean => code === 37 /* % */ || code === 60 /* < */ || code === 96 /* ` */ || code === 36 /* $ */ || code === 92 /* \\ */;
/** After a newline, or after the byte order mark before the first line. */
const startsLine = (previous: number): boolean => previous === 10 || previous === 0xfeff;

/** Conservative Markdown guards shared by parsing and save planning. */
function scanProtected(source: string, lines: SourceLine[], front?: SourceRange, raw?: HybridRaw[], diagnostics?: HybridDiagnostic[], path = ''): SourceRange[] {
  const ranges: SourceRange[] = front ? [front] : [];
  const lineByOffset = new Map(lines.map(line => [line.from, line]));
  // Closing-delimiter lookups may jump ahead of the main cursor. A local
  // parity table makes both forward and out-of-order escape checks constant
  // time, including long runs of backslashes; it dies with this scan.
  const escapeFlags = new Uint8Array(source.length);
  let parity = 0;
  const firstEscape = source.indexOf('\\');
  for (let i = firstEscape < 0 ? source.length : firstEscape; i < source.length; i++) {
    escapeFlags[i] = parity;
    parity = source[i] === '\\' ? parity ^ 1 : 0;
  }
  const escapedAt = (offset: number): boolean => escapeFlags[offset] === 1;
  // The scanner advances monotonically. Reuse the next block boundary until
  // it is passed; no global source cache (or retained private body) is needed.
  let boundaryFrom = -1, boundaryEnd = -1;
  const paragraphEnd = (from: number): number => {
    if (from < boundaryFrom || from > boundaryEnd) {
      boundaryFrom = from;
      boundaryEnd = inlineParagraphEnd(source, from);
    }
    return boundaryEnd;
  };
  // Index each backtick run once, grouped by length. Per-length cursors only
  // move forward, including a suffix opener inside an escaped opening run.
  let codeRuns: Map<number, number[]> | undefined;
  const codePositions = new Map<number, number>();
  const nextCodeEnd = (from: number, openingEnd: number): number => {
    if (!codeRuns) {
      codeRuns = new Map();
      let start = source.indexOf('`');
      while (start >= 0) {
        const end = backtickRunEnd(source, start);
        const length = end - start;
        const runs = codeRuns.get(length) ?? [];
        runs.push(end);
        codeRuns.set(length, runs);
        start = source.indexOf('`', end);
      }
    }
    const length = openingEnd - from;
    const runs = codeRuns.get(length);
    if (!runs) return -1;
    let position = codePositions.get(length) ?? 0;
    while (position < runs.length && runs[position] <= openingEnd) position++;
    codePositions.set(length, position);
    return runs[position] ?? -1;
  };
  const inlineContext: InlineScanContext = { paragraphEnd, nextCodeEnd };
  const protect = (from: number, to: number) => { ranges.push({ from, to }); return to; };
  // Cache the next unescaped closer (including a missing one). Starts advance
  // monotonically for each of the four math tokens even after a boundary
  // rejects a candidate, so a missing closer is never searched through again.
  const delimiterCache = new Map<string, { from: number; close: number }>();
  const delimiterEnd = (token: string, start: number): number => {
    const cached = delimiterCache.get(token);
    if (cached && start >= cached.from && (cached.close < 0 || start <= cached.close)) return cached.close;
    let close = source.indexOf(token, start);
    while (close >= 0 && escapedAt(close)) close = source.indexOf(token, close + token.length);
    delimiterCache.set(token, { from: start, close });
    return close;
  };
  let cursor = front?.to ?? 0;
  while (cursor < source.length) {
    const line = lineByOffset.get(cursor);
    if (line) {
      const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line.text);
      if (fence && !(fence[1][0] === '`' && fence[2].includes('`'))) {
        const token = fence[1][0], length = fence[1].length;
        let closing = line.line + 1;
        const endFence = new RegExp(`^ {0,3}${token === '`' ? '`' : '~'}{${length},}[ \\t]*$`);
        while (closing < lines.length && !endFence.test(lines[closing].text)) closing++;
        cursor = protect(cursor, closing < lines.length ? lines[closing].end : source.length);
        continue;
      }
      if (/^ {0,3}>/.test(line.text)) {
        let last = line.line;
        while (last + 1 < lines.length) {
          const next = lines[last + 1].text;
          if (/^ {0,3}>/.test(next)) { last++; continue; }
          // Lazy paragraph continuation belongs to the quote until a blank or a new block.
          if (!next.trim() || /^ {0,3}(?:#{1,6}(?:\s|$)|`{3,}|~{3,}|\$\$|[-+*]\s|\d+[.)]\s|(?:-{3,}|_{3,}|\*{3,})\s*$)/.test(next)) break;
          last++;
        }
        cursor = protect(cursor, lines[last].end); continue;
      }
      if (/^(?: {4}|\t)/.test(line.text)) { cursor = protect(cursor, line.end); continue; }
    }
    if (!escapedAt(cursor) && (source.startsWith('%%', cursor) || source.startsWith('<!--', cursor))) {
      const html = source.startsWith('<!--', cursor);
      const opening = html ? 4 : 2, token = html ? '-->' : '%%';
      const close = source.indexOf(token, cursor + opening);
      cursor = protect(cursor, close < 0 ? source.length : close + token.length);
      continue;
    }
    if (source[cursor] === '`' && !escapedAt(cursor)) {
      const runEnd = backtickRunEnd(source, cursor);
      const end = codeSpanEnd(source, cursor, inlineContext);
      if (end >= 0) { cursor = protect(cursor, end); continue; }
      cursor = runEnd; continue;
    }
    const math = !escapedAt(cursor) && (source.startsWith('$$', cursor) ? '$$' : source.startsWith('\\[', cursor) ? '\\[' : source.startsWith('\\(', cursor) ? '\\(' : source[cursor] === '$' ? '$' : undefined);
    if (math) {
      const token = math === '\\[' ? '\\]' : math === '\\(' ? '\\)' : math;
      let close = delimiterEnd(token, cursor + math.length);
      const inline = math === '$' || math === '\\(';
      if (inline) {
        // Code and inline math share the same paragraph/block boundary semantics.
        if (close >= paragraphEnd(cursor + math.length)) close = -1;
      }
      if (close < 0 && !inline) diagnostics?.push({code:'unclosed-math',message:'Unclosed block math region',path,line:line?.line,severity:'error'});
      if (close >= 0 || !inline) { cursor = protect(cursor, close < 0 ? source.length : close + token.length); continue; }
    }
    if (raw && source.startsWith('\\{', cursor) && !escapedAt(cursor)) {
      const region = scanRaw(source, cursor);
      raw.push(region);
      cursor = protect(cursor, region.to);
      continue;
    }
    cursor++;
    // Nothing above can start inside plain text: go on to the next delimiter or line start.
    while (cursor < source.length && !startsGuard(source.charCodeAt(cursor)) && !startsLine(source.charCodeAt(cursor - 1))) cursor++;
  }
  return ranges;
}

function applyMetadata(tree: HybridTree, values: Record<string, unknown>, diagnostics: HybridDiagnostic[]): void {
  const list = (key: string, numbers = false): string[] | undefined => {
    if (!has(values, key)) return [];
    const value = values[key];
    const entries = Array.isArray(value) ? value : [value];
    if (entries.every(entry => typeof entry === 'string' || (numbers && typeof entry === 'number' && Number.isFinite(entry)))) return entries.map(String);
    diagnostics.push({ code: 'invalid-metadata', message: `${key} must be a string or list of strings`, path: tree.path, line: tree.line, severity: 'error' });
    return undefined;
  };
  if (has(values, 'publish')) {
    // v0.5 spelling of the v0.6 #public/#private marker; settled with the others.
    if (typeof values.publish === 'boolean') mark(tree, values.publish ? 'public' : 'private', diagnostics);
    else {
      tree.meta.visibility = 'private';
      diagnostics.push({ code: 'invalid-metadata', message: 'publish must be a boolean, not a string or another YAML type', path: tree.path, line: tree.line, severity: 'error' });
    }
  }
  if (has(values, 'public-title')) {
    if (typeof values['public-title'] === 'boolean') tree.meta.publicTitle = values['public-title'] as boolean;
    else {
      tree.meta.publicTitle = false;
      diagnostics.push({ code: 'invalid-metadata', message: 'public-title must be a boolean, not a string or another YAML type', path: tree.path, line: tree.line, severity: 'error' });
    }
  }
  tree.meta.authors = [...tree.meta.authors, ...(list('authors') ?? [])];
  tree.meta.dates = [...tree.meta.dates, ...(list('dates', true) ?? [])];
  if (has(values, 'contributors')) {
    const contributors = list('contributors');
    if (contributors) tree.meta.contributors = [...(tree.meta.contributors ?? []), ...contributors];
  }
  for (const key of ['position', 'institution', 'venue', 'source', 'doi', 'orcid', 'external', 'slides', 'video', 'bibtex', 'author', 'isbn', 'cover', 'spine', 'series', 'call-number', 'spine-color', 'spine-ink']) {
    if (!has(values, key)) continue;
    // Native `author: false` controls display, not author attribution or inheritance.
    const entries = key === 'author' && typeof values[key] === 'boolean' ? [String(values[key])] : list(key);
    if (!entries) continue;
    const properties = tree.meta.properties ?? (tree.meta.properties = {});
    properties[key] = [...(properties[key] ?? []), ...entries];
  }
  if (has(values, 'citation-authors')) {
    tree.meta.citationAuthors = list('citation-authors') ?? [];
    tree.meta.citationAuthorsDeclared = true;
  }
  for (const key of ['title', 'taxon'] as const) {
    if (!has(values, key)) continue;
    if (typeof values[key] === 'string' && (values[key] as string).trim()) {
      tree.meta[key] = values[key] as string;
      if (key === 'title') tree.meta.titleSource = 'metadata';
    } else diagnostics.push({ code: 'invalid-metadata', message: `${key} must be a nonempty string`, path: tree.path, line: tree.line, severity: 'error' });
  }
  const year = values['publication-year'];
  if (has(values, 'publication-year')) {
    if (typeof year === 'string' || (typeof year === 'number' && Number.isFinite(year))) {
      tree.meta.publicationYear = String(year);
      tree.meta.publicationYearDeclared = true;
    } else diagnostics.push({ code: 'invalid-metadata', message: 'publication-year must be a string or finite number', path: tree.path, line: tree.line, severity: 'error' });
  }
  if (diagnostics.some(d => d.path === tree.path && d.line === tree.line && d.severity === 'error' && (d.code === 'invalid-metadata' || d.code === 'invalid-frontmatter'))) {
    tree.meta.visibility = 'private';
    tree.meta.publicTitle = false;
  }
}

/**
 * Record one explicit marker. Both on the same tree is a contradiction, settled
 * fail-closed as private and reported.
 */
function mark(tree: HybridTree, visibility: 'public' | 'private', diagnostics: HybridDiagnostic[]): void {
  if (tree.meta.visibility && tree.meta.visibility !== visibility) {
    diagnostics.push({ code: 'conflicting-visibility', message: 'A tree is marked both public and private', path: tree.path, line: tree.line, severity: 'error' });
    tree.meta.visibility = 'private';
  } else tree.meta.visibility = visibility;
}

const visibilityTag = /(?:^|\s)#(public|private)(?=\s|$)/giu;

/** v0.6 #public/#private in a heading: a marker, removed from the title like the ID. */
function headingVisibility(tree: HybridTree, title: string, safeTitle: string, diagnostics: HybridDiagnostic[]): { title: string; safeTitle: string } {
  const ranges: [number, number][] = [];
  let match: RegExpExecArray | null;
  visibilityTag.lastIndex = 0;
  while ((match = visibilityTag.exec(safeTitle))) {
    mark(tree, match[1].toLowerCase() as 'public' | 'private', diagnostics);
    ranges.push([match.index, visibilityTag.lastIndex]);
  }
  for (const [from, to] of ranges.reverse()) {
    title = title.slice(0, from) + title.slice(to);
    safeTitle = safeTitle.slice(0, from) + safeTitle.slice(to);
  }
  return { title: title.trim(), safeTitle: safeTitle.trim() };
}

/** OFM `tags` may be a list or one string; a leading # and case do not matter. */
function fileTags(frontmatter: Record<string, unknown>): string[] {
  const value = frontmatter.tags;
  const items = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,\s]+/) : [];
  return items.filter((item): item is string => typeof item === 'string').map(item => item.replace(/^#/, '').toLowerCase());
}

/**
 * Settle effective publication for every tree of a document. A tree is public
 * only when some marker on its chain (enclosing folders, the file, enclosing
 * headings, itself) is public and none is private: an explicit private reaches
 * everything below it, while the unmarked default does not.
 */
function settlePublication(document: HybridDocument, folders: ('public' | 'private' | undefined)[], warn = false): void {
  const byKey = new Map(document.trees.map(tree => [tree.key, tree]));
  const base = { public: folders.includes('public'), private: folders.includes('private') };
  for (const tree of document.trees) {
    let isPublic = base.public, isPrivate = base.private;
    for (let node: HybridTree | undefined = tree; node; node = node.parentKey ? byKey.get(node.parentKey) : undefined) {
      if (node.meta.visibility === 'public') isPublic = true;
      if (node.meta.visibility === 'private') isPrivate = true;
    }
    tree.meta.publish = document.enabled && isPublic && !isPrivate;
    if (warn && tree.meta.visibility === 'public' && isPrivate &&
        !document.diagnostics.some(d => d.code === 'public-in-private' && d.line === tree.line)) document.diagnostics.push({ code: 'public-in-private',
      message: 'A public marker inside an explicitly private folder, file or heading has no effect', path: tree.path, line: tree.line, severity: 'warning' });
  }
}

const folderChain = (path: string): string[] => {
  const parts = path.split('/').slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
};

const taxonAliases = new Map([['ref', 'Reference'], ['reference', 'Reference'], ['person', 'Person']]);
const knownTaxon = (tag: string): string | undefined => taxonAliases.get(tag.toLowerCase());
const tagLine = /^(#[\p{L}\p{N}_/-]+)(?:[ \t]+#[\p{L}\p{N}_/-]+)*[ \t]*$/u;

// v0.6: a heading that opens with an italic word ending in a period names its
// taxon, as Forester itself renders it ("Claim. Title"). Only the syntax
// decides, so "Vol. 2" stays a title unless the author italicizes it.
const italicTaxon = /^(\*|_)([^\s*_.](?:[^*_.]*[^\s*_.])?)\.\1(?:[ \t]+|$)/u;

function headingTaxon(title: string, safeTitle: string, path: string, line: number, diagnostics: HybridDiagnostic[]): { title: string; taxon?: string } {
  const italic = italicTaxon.exec(safeTitle);
  if (italic) return { title: title.slice(italic[0].length).trim(), taxon: italic[2] };
  const tags: { tag: string; from: number; to: number }[] = [];
  const matcher = /(?:^|\s)#([\p{L}\p{N}_/-]+)(?=\s|$)/gu;
  let match: RegExpExecArray | null;
  while ((match = matcher.exec(safeTitle))) if (knownTaxon(match[1])) tags.push({ tag: match[1], from: match.index, to: matcher.lastIndex });
  if (tags.length === 1) {
    const tag = tags[0];
    diagnostics.push({ code: 'legacy-taxon-tag', message: `Write the taxon as *${knownTaxon(tag.tag)}.* at the start of the heading`, path, line, severity: 'warning' });
    return { title: (title.slice(0, tag.from) + title.slice(tag.to)).trim(), taxon: knownTaxon(tag.tag) };
  }
  if (tags.length > 1) diagnostics.push({ code: 'ambiguous-taxon', message: 'Heading has multiple taxon tags', path, line, severity: 'warning' });
  return { title };
}

function consumeMetadata(tree: HybridTree, source: string, diagnostics: HybridDiagnostic[]): void {
  let cursor = tree.contentFrom;
  let tagConsumed = false;
  while (cursor < source.length) {
    const whitespace = /^(?:[ \t]*\r?\n)*/.exec(source.slice(cursor))![0];
    const start = cursor + whitespace.length;
    const newline = source.indexOf('\n', start);
    const endOfLine = newline < 0 ? source.length : newline + 1;
    const line = start < source.length ? { text: source.slice(start, newline < 0 ? endOfLine : newline).replace(/\r$/, ''), end: endOfLine - start } : undefined;
    if (!tagConsumed && line && /^ {0,3}#/.test(line.text) && tagLine.test(line.text.trim())) {
      const tags = line.text.trim().split(/[ \t]+/);
      if (tags.length !== 1) {
        diagnostics.push({ code: 'ambiguous-taxon', message: 'A dedicated taxon line must contain exactly one tag', path: tree.path, line: tree.line, severity: 'warning' });
        return;
      }
      tagConsumed = true;
      const taxon = tags[0].slice(1);
      tree.meta.taxon = knownTaxon(taxon) ?? taxon;
      tree.metadataRanges.push({ from: start, to: start + line.end });
      cursor = start + line.end;
      cursor += /^(?:[ \t]*\r?\n)*/.exec(source.slice(cursor))![0].length;
      tree.contentFrom = cursor;
      continue;
    }
    const opening = /^ {0,3}%%/.exec(source.slice(start));
    if (!opening) { tree.contentFrom = cursor; return; }
    const content = start + opening[0].length;
    const close = source.indexOf('%%', content);
    let yaml = source.slice(content, close < 0 ? source.length : close).trim();
    // `p` is definition metadata, not an embed display flag. Reuse the
    // longhand publication path, including malformed/unclosed fail-closed handling.
    if (yaml === 'p' || (close < 0 && /^p[ \t]*\r?\n/.test(yaml))) yaml = 'publish: false';
    if (!/^(?:forester(?:\s|$)|[\w-]+\s*:|\{)/.test(yaml)) return;
    if (close < 0) {
      diagnostics.push({ code: 'invalid-metadata', message: 'Unclosed Forester metadata comment', path: tree.path, line: tree.line, severity: 'error' });
      tree.meta.visibility = 'private';
      tree.meta.publicTitle = false;
      tree.metadataRanges.push({ from: start, to: source.length });
      tree.contentFrom = source.length;
      return;
    }
    yaml = yaml.replace(/^forester(?:\s+|$)/, '').trim();
    if (!yaml.includes('\n') && /,\s*[\w-]+\s*:/.test(yaml) && !yaml.startsWith('{')) yaml = `{${yaml}}`;
    try {
      applyMetadata(tree, readYamlMapping(yaml), diagnostics);
    } catch (error) {
      diagnostics.push({ code: 'invalid-metadata', message: error instanceof Error ? error.message : String(error), path: tree.path, line: tree.line, severity: 'error' });
      tree.meta.visibility = 'private';
      tree.meta.publicTitle = false;
    }
    let end = close + 2;
    const ending = /^[ \t]*(?:\r?\n|$)/.exec(source.slice(end));
    if (ending) end += ending[0].length;
    tree.metadataRanges.push({ from: start, to: end });
    cursor = end;
    const blanks = /^(?:[ \t]*\r?\n)*/.exec(source.slice(cursor))![0];
    cursor += blanks.length;
    tree.contentFrom = cursor;
  }
}

/** Forester 6.0 transclusion flags (`default_section_flags`); only departures are written. */
export interface EmbedFlags { heading: boolean; toc: boolean; numbered: boolean; expanded: boolean; metadata: boolean; }
export const DEFAULT_EMBED_FLAGS: EmbedFlags = { heading: true, toc: true, numbered: true, expanded: true, metadata: false };
const embedFlagNames: Record<string, keyof EmbedFlags> = {
  heading: 'heading', h: 'heading', toc: 'toc', t: 'toc', numbered: 'numbered', n: 'numbered',
  expanded: 'expanded', e: 'expanded', metadata: 'metadata', m: 'metadata',
};

/**
 * v0.6 embed flags after `|` in `![[target|-h -t +m]]`. The text is flags only
 * when every space-separated word is `+name`, `-name` or a level `h2`–`h6`;
 * otherwise it is an ordinary alias and this returns `undefined`. A flag given
 * twice, or both ways, is an error rather than a silent choice.
 *
 * `hN` places the embedded tree at heading level N: every section of level N
 * or deeper that is still open above the embed ends there, so the tree becomes
 * a sibling of the `##`…`######` of that level instead of the last section's
 * child. It is structure, read by parseHybrid, not a Forester flag.
 */
export function parseEmbedFlags(text: string): { flags: EmbedFlags; level?: number; error?: string } | undefined {
  const words = text.trim().split(/[ \t]+/);
  const isFlag = (word: string) => /^h[2-6]$/.test(word) ||
    (/^[+-][a-z]+$/.test(word) && Object.prototype.hasOwnProperty.call(embedFlagNames, word.slice(1)));
  if (!text.trim() || !words.every(isFlag)) return undefined;
  const flags = { ...DEFAULT_EMBED_FLAGS };
  const seen = new Set<keyof EmbedFlags>();
  let level: number | undefined;
  for (const word of words) {
    if (word[0] === 'h') {
      if (level !== undefined) return { flags, level, error: 'The embed level is given more than once' };
      level = Number(word.slice(1));
      continue;
    }
    const name = embedFlagNames[word.slice(1)];
    if (seen.has(name)) return { flags, level, error: `The embed flag ${name} is given more than once` };
    seen.add(name);
    flags[name] = word[0] === '+';
  }
  return { flags, ...(level !== undefined ? { level } : {}) };
}

/** The `hN` level of an embed standing alone on its line, if it carries one. */
export function embedLevel(line: string): number | undefined {
  const m = /^ {0,3}!\[\[[^\]|\n]+\|([^\]\n]*)\]\][ \t]*\r?$/.exec(line);
  return m ? parseEmbedFlags(m[1])?.level : undefined;
}

/**
 * `## ![[x]]` — a heading made of one embed — is written `![[x|h2]]`: the embed
 * at heading level 2 (see parseEmbedFlags). Flags already after `|` are kept and
 * the level replaces any written before; an alias, or anything else beside the
 * embed, leaves the line alone. Returns the rewritten line, or undefined.
 */
export function headingEmbedLine(line: string): string | undefined {
  const m = /^ {0,3}(#{2,6})[ \t]+!\[\[([^[\]|\r\n]+)(?:\|([^[\]\r\n]*))?\]\][ \t]*$/.exec(line);
  if (!m) return undefined;
  const [, hashes, target, alias] = m;
  if (/\.[A-Za-z0-9]+$/.test(target) && !/\.md$/i.test(target)) return undefined; // an attachment, not a tree
  let words: string[] = [];
  if (alias !== undefined && alias.trim()) {
    if (!parseEmbedFlags(alias)) return undefined;
    words = alias.trim().split(/[ \t]+/).filter(word => !/^h[2-6]$/.test(word));
  }
  return `![[${target}|${[...words, `h${hashes.length}`].join(' ')}]]`;
}

/** Parse default-on Markdown without rewriting source; exclusions remain ordinary Markdown. */
export function parseHybrid(path: string, source: string, options: HybridOptions): HybridDocument {
  const diagnostics: HybridDiagnostic[] = [];
  const fm = frontmatter(source, path, diagnostics);
  const enabled = hybridModeEnabled(path, source, options);
  // Syntax failure refuses semantic/public parsing, not path activation.
  const parseable = enabled && diagnostics.length === 0;
  const lines = parseable ? sourceLines(source) : [];
  const raw: HybridRaw[] = [];
  const protectedRanges = parseable ? scanProtected(source, lines, fm.range, raw, diagnostics, path) : fm.range ? [fm.range] : [];
  for (const region of raw) if (region.error) diagnostics.push({ code: 'unclosed-raw', message: region.error, path, line: lines.find(line => line.from <= region.from && region.from < line.end)?.line, severity: 'error' });
  const root: HybridTree = {
    key: `${path}:root`, path, level: 1, line: 0, headingTitle: null,
    endLine: parseable ? lines.length : sourceLineCount(source), from: 0, to: source.length, contentFrom: 0,
    meta: { title: path.split('/').pop()!.replace(/\.md$/i, ''), titleSource: 'filename', authors: [], dates: [], citationAuthors: [], publish: false, publicTitle: false },
    metadataRanges: [], children: [], number: '',
  };
  if (parseable) {
    if (has(fm.value, 'id')) diagnostics.push({ code: 'legacy-id', message: 'Legacy id is not a root identity; use forester-id', path, line: 0, severity: 'warning' });
    if (has(fm.value, 'forester-id')) {
      const id = fm.value['forester-id'];
      if (typeof id === 'string' && /^[A-Za-z0-9-]+$/.test(id)) root.id = id;
      else diagnostics.push({ code: 'invalid-id', message: 'forester-id must be a nonempty string of letters, digits or hyphens', path, line: 0, severity: 'error' });
    }
    root.contentFrom = fm.range?.to ?? (source.startsWith('\uFEFF') ? 1 : 0);
    root.metadataRanges = fm.range ? [fm.range] : [];
    const h1 = lines.find(line => line.from >= root.contentFrom && /^ {0,3}#[ \t]+/.test(line.text) && !overlaps(protectedRanges, line.from, line.from + line.text.indexOf('#') + 1));
    if (h1) {
      const written = h1.text.replace(/^ {0,3}#[ \t]+/, '').replace(/[ \t]+#+[ \t]*$/, '').trim();
      const from = h1.from + h1.text.indexOf(written, 1);
      const { title, safeTitle } = headingVisibility(root, written, maskSpan(source, from, from + written.length, protectedRanges), diagnostics);
      const classified = headingTaxon(title, safeTitle, path, h1.line, diagnostics);
      root.meta.title = classified.title;
      root.meta.titleSource = 'heading';
      root.meta.taxon = classified.taxon;
      root.headingTitle = root.meta.title;
    }
    const fallbackTitle = root.meta.title;
    const fallbackTitleSource = root.meta.titleSource;
    applyMetadata(root, fm.value, diagnostics);
    for (const tag of fileTags(fm.value)) if (tag === 'public' || tag === 'private') mark(root, tag, diagnostics);
    consumeMetadata(root, source, diagnostics);
    if (h1 && source.slice(root.contentFrom, h1.from).trim() === '' && root.contentFrom <= h1.from) {
      root.contentFrom = h1.end;
      consumeMetadata(root, source, diagnostics);
    }
    root.meta.title = typeof fm.value.title === 'string' && fm.value.title.trim() ? fm.value.title : fallbackTitle;
    root.meta.titleSource = typeof fm.value.title === 'string' && fm.value.title.trim() ? 'metadata' : fallbackTitleSource;
  }
  const trees = [root];
  if (parseable) {
    const stack = [root];
    for (const line of lines) {
      if (line.from < (fm.range?.to ?? 0)) continue;
      const heading = /^ {0,3}(#{1,6})(?:[ \t]+(.*?)|[ \t]*)$/.exec(line.text);
      if (!heading) {
        // `![[x|h2]]` ends the open sections of its level or deeper, as a heading would.
        const placed = embedLevel(line.text);
        if (placed !== undefined && !overlaps(protectedRanges, line.from, line.end)) {
          while (stack.length > 1 && stack[stack.length - 1].level >= placed) {
            const ended = stack.pop()!;
            ended.to = line.from;
            ended.endLine = line.line;
          }
        }
        continue;
      }
      if (overlaps(protectedRanges, line.from, line.from + line.text.indexOf('#') + heading[1].length)) continue;
      const level = heading[1].length;
      while (stack.length > 1 && stack[stack.length - 1].level >= level) {
        const ended = stack.pop()!;
        ended.to = line.from;
        ended.endLine = line.line;
      }
      if (level === 1) continue;
      let title = (heading[2] ?? '').replace(/[ \t]+#+[ \t]*$/, '').trim();
      const titleFrom = line.from + line.text.indexOf(title, level);
      let safeTitle = maskSpan(source, titleFrom, titleFrom + title.length, protectedRanges);
      let anchor = /(?:^|\s)\^([A-Za-z0-9-]+)$/.exec(safeTitle);
      const carets = (safeTitle.match(/(?:^|\s)\^/g) ?? []).length;
      if (carets && (carets !== 1 || !anchor)) {
        diagnostics.push({ code: 'invalid-id', message: 'Heading must have at most one valid final native caret ID', path, line: line.line, severity: 'error' });
        anchor = null;
      }
      const id = anchor?.[1];
      if (anchor) { title = title.slice(0, anchor.index).trim(); safeTitle = safeTitle.slice(0, title.length); }
      const parent = stack[stack.length - 1];
      const child: HybridTree = {
        key: `${path}:${line.from}`, id, path, parentKey: parent.key, level, line: line.line, headingTitle: title,
        endLine: lines.length, from: line.from, to: source.length, contentFrom: line.end,
        meta: { title, titleSource: 'heading', authors: [...parent.meta.authors], dates: [...parent.meta.dates], citationAuthors: [], publish: false, publicTitle: false }, metadataRanges: [], children: [],
        number: [parent.number, String(parent.children.length + 1)].filter(Boolean).join('.'),
      };
      ({ title, safeTitle } = headingVisibility(child, title, safeTitle, diagnostics));
      const classified = headingTaxon(title, safeTitle, path, line.line, diagnostics);
      child.meta.title = child.headingTitle = classified.title;
      if (classified.taxon !== undefined) child.meta.taxon = classified.taxon;
      consumeMetadata(child, source, diagnostics);
      parent.children.push(child);
      trees.push(child);
      stack.push(child);
    }
  }
  const document: HybridDocument = { path, source, enabled, frontmatter: fm.value, root, trees, protectedRanges, raw, diagnostics };
  reservations.set(document, [...options.reservedIds]);
  // Folder notes are other documents; indexHybrid settles again with them. A
  // document whose syntax could not be parsed is never public, whatever its folder.
  if (parseable) {
    publicFolderSettings.set(document, [...options.publicFolders]);
    settlePublication(document, [inFolders(path, options.publicFolders) ? 'public' : undefined]);
  }
  return document;
}

const stem = (path: string): string => path.split('/').pop()!.replace(/\.md$/i, '');
function aliases(document: HybridDocument): string[] {
  const value = document.frontmatter.aliases;
  return (Array.isArray(value) ? value : typeof value === 'string' ? [value] : []).filter((item): item is string => typeof item === 'string');
}

/** Keep all conflicting identities; consumers must not choose the first match. Keys are lowercase. */
export function indexHybrid(documents: Iterable<HybridDocument>): HybridIndex {
  const indexed = new Map<string, HybridDocument>();
  for (const document of documents) indexed.set(document.path, document);
  // A folder note (`A/B/B.md`) marks its folder with its own file-level marker.
  const folderMarkers = new Map<string, 'public' | 'private'>();
  for (const document of indexed.values()) {
    const parts = document.path.split('/');
    if (parts.length > 1 && document.enabled && stem(document.path) === parts[parts.length - 2] && document.root.meta.visibility)
      folderMarkers.set(parts.slice(0, -1).join('/'), document.root.meta.visibility);
  }
  for (const document of indexed.values()) {
    const settings = publicFolderSettings.get(document);
    if (!settings) continue;
    settlePublication(document, [inFolders(document.path, [...settings]) ? 'public' : undefined,
      ...folderChain(document.path).map(folder => folderMarkers.get(folder))], true);
  }
  const ids = new Map<string, HybridTree[]>();
  const diagnostics: HybridDiagnostic[] = [];
  for (const document of indexed.values()) {
    diagnostics.push(...document.diagnostics);
    if (!document.enabled) continue;
    for (const tree of document.trees) {
      if (!tree.id) continue;
      const key = tree.id.toLowerCase();
      const matches = ids.get(key) ?? [];
      matches.push(tree);
      ids.set(key, matches);
    }
  }
  for (const [id, matches] of ids) if (matches.length > 1) {
    for (const tree of matches) diagnostics.push({ code: 'duplicate-id', message: `Identity ${id} is not globally unique`, path: tree.path, line: tree.line, severity: 'error' });
  }
  for (const document of indexed.values()) {
    for (const [name, code] of [[stem(document.path), 'file-id-collision'], ...aliases(document).map(alias => [alias, 'alias-id-collision'])]) {
      if (ids.has(name.toLowerCase())) diagnostics.push({ code, message: `File name or alias ${name} collides with a tree identity`, path: document.path, severity: 'warning' });
    }
  }
  return { documents: indexed, ids, diagnostics };
}

function resolution(index: HybridIndex, trees: HybridTree[], target: string): HybridResolution {
  const unique = [...new Map(trees.map(tree => [tree.key, tree])).values()];
  if (!unique.length) return { status: 'missing', message: `Target not found: ${target}` };
  if (unique.length > 1) return { status: 'ambiguous', message: `Target has multiple matches: ${target}` };
  const tree = unique[0];
  return { status: 'resolved', tree, document: index.documents.get(tree.path)! };
}

function normalizedPath(path: string): string {
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return parts.join('/');
}
/** Documents by lowercase path without `.md`, and by lowercase file name or
 * alias, built once per index: a link must not walk the whole vault. Both keep
 * the index's order, and a document appears once under each name. */
const fileNameCache = new WeakMap<HybridIndex, { paths: Map<string, HybridDocument[]>; names: Map<string, HybridDocument[]> }>();
function fileNames(index: HybridIndex): { paths: Map<string, HybridDocument[]>; names: Map<string, HybridDocument[]> } {
  let files = fileNameCache.get(index);
  if (!files) {
    files = { paths: new Map(), names: new Map() };
    const add = (map: Map<string, HybridDocument[]>, key: string, document: HybridDocument): void => {
      const matches = map.get(key);
      if (matches) matches.push(document); else map.set(key, [document]);
    };
    for (const document of index.documents.values()) {
      add(files.paths, document.path.replace(/\.md$/i, '').toLowerCase(), document);
      for (const name of new Set([stem(document.path), ...aliases(document)].map(name => name.toLowerCase()))) add(files.names, name, document);
    }
    fileNameCache.set(index, files);
  }
  return files;
}

function fileMatches(index: HybridIndex, file: string, fromPath: string): HybridDocument[] {
  const directory = fromPath.split('/').slice(0, -1).join('/');
  const relative = file.startsWith('./') || file.startsWith('../');
  const wanted = normalizedPath(relative ? `${directory}/${file}` : file).replace(/\.md$/i, '').toLowerCase();
  const { paths, names } = fileNames(index);
  const exact = paths.get(wanted) ?? [];
  if ((exact.length && (relative || file.includes('/') || /\.md$/i.test(file))) || relative || file.includes('/')) return exact;
  if (/\.md$/i.test(file)) {
    const nearby = paths.get(normalizedPath(`${directory}/${file}`).replace(/\.md$/i, '').toLowerCase()) ?? [];
    if (nearby.length) return nearby;
  }
  return names.get(wanted) ?? [];
}

/** Resolve file paths/anchors before bare names; preserve duplicate heading and ID ambiguity. */
const folderOf = (path: string): string => path.split('/').slice(0, -1).join('/');

/** Tree notes by folder and lowercase name X, built once per index: X.md
 * that states a forester-id, or the older X.tree.md. A note with no
 * forester-id is an ordinary Obsidian note, whose links stay native. */
const treeNoteCache = new WeakMap<HybridIndex, Map<string, HybridDocument[]>>();
function treeNotes(index: HybridIndex): Map<string, HybridDocument[]> {
  let notes = treeNoteCache.get(index);
  if (!notes) {
    notes = new Map();
    for (const document of index.documents.values()) {
      const name = stem(document.path);
      const older = /\.tree$/i.test(name);
      if (!older && !document.root.id) continue;
      const key = `${folderOf(document.path)}\u0000${(older ? name.slice(0, -'.tree'.length) : name).toLowerCase()}`;
      notes.set(key, [...(notes.get(key) ?? []), document]);
    }
    treeNoteCache.set(index, notes);
  }
  return notes;
}

export function resolveHybrid(index: HybridIndex, target: string, fromPath: string): HybridResolution {
  const hash = target.indexOf('#');
  if (hash >= 0) {
    const file = target.slice(0, hash), anchor = target.slice(hash + 1);
    const documents = file ? fileMatches(index, file, fromPath) : [index.documents.get(fromPath)].filter((doc): doc is HybridDocument => !!doc);
    if (documents.length !== 1) return { status: documents.length ? 'ambiguous' : 'missing', message: `File is not unique or missing: ${file || fromPath}` };
    const document = documents[0];
    if (anchor.startsWith('^')) {
      const id = anchor.slice(1);
      if (!/^[A-Za-z0-9-]+$/.test(id)) return { status: 'missing', message: 'Invalid block identity' };
      const global = index.ids.get(id.toLowerCase()) ?? [];
      if (global.length > 1) return { status: 'ambiguous', message: `Duplicate global identity: ${id}` };
      return resolution(index, global.filter(tree => tree.path === document.path), target);
    }
    const segments = anchor.split('#').map(segment => segment.toLowerCase());
    const byKey = new Map(document.trees.map(tree => [tree.key, tree]));
    const candidates = document.trees.filter(tree => {
      if (headingName(tree) === null) return false;
      const titles: string[] = [];
      let ancestor: HybridTree | undefined = tree;
      while (ancestor) {
        const name = headingName(ancestor);
        if (name !== null) titles.unshift(name.toLowerCase());
        ancestor = ancestor.parentKey ? byKey.get(ancestor.parentKey) : undefined;
      }
      return segments.every((segment, i) => segment !== '' && segment === titles[titles.length - segments.length + i]);
    });
    return resolution(index, candidates, target);
  }
  if (target.includes('/') || /\.md$/i.test(target)) return resolution(index, fileMatches(index, target, fromPath).map(document => document.root), target);
  const key = target.toLowerCase();
  // A tree note named X (X.md with a forester-id, or X.tree.md) beside the source wins
  // over the forest-wide identity X: from en/aboutme.md, [[research]] is
  // en/research.md whatever its identity, while from aboutme.md it stays
  // research.md. So a folder of translations links among itself
  // with the same names as the originals. Only one such neighbour settles it;
  // otherwise the forest-wide lookup below decides, ambiguity included.
  const neighbours = (treeNotes(index).get(`${folderOf(fromPath)}\u0000${key}`) ?? []).filter(document => document.path !== fromPath);
  if (neighbours.length === 1) return resolution(index, [neighbours[0].root], target);
  const candidates = [...(index.ids.get(key) ?? []), ...(fileNames(index).names.get(key) ?? []).map(document => document.root)];
  return resolution(index, candidates, target);
}

/** Portable secure randomness: never fall back to Math.random on desktop or mobile. */
function secureRandom(): number {
  if (!globalThis.crypto?.getRandomValues) throw new Error('Secure crypto.getRandomValues is unavailable');
  return globalThis.crypto.getRandomValues(new Uint32Array(1))[0] / 0x100000000;
}

export function drawHybridId(taken: Iterable<string>, reserved: Iterable<string> = [], random: () => number = secureRandom): string {
  const occupied = new Set([...taken, ...reserved].map(id => id.toLowerCase()));
  for (let attempt = 0; attempt < 1024; attempt++) {
    const sample = random();
    if (!Number.isFinite(sample) || sample < 0 || sample >= 1) throw new Error('Invalid random RNG output: expected a finite value in [0, 1)');
    const number = 0x111111 + Math.floor(sample * (0xFFFFFF - 0x111111 + 1));
    const id = number.toString(16).toUpperCase().padStart(6, '0');
    if (!/^\d{6}$/.test(id) && !occupied.has(id.toLowerCase())) return id;
  }
  throw new Error('Unable to draw an available ID after 1024 attempts (RNG or namespace exhaustion)');
}

interface TextChange extends SourceRange { text: string; }
function rootIdChange(source: string, id: string): TextChange {
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  // Six-hex IDs such as 1E0000 are YAML scientific notation unless quoted.
  const scalar = /^[0-9]+E[0-9]+$/.test(id) ? JSON.stringify(id) : id;
  const opening = /^\uFEFF?---\r?\n/.exec(source);
  if (opening) return { from: opening[0].length, to: opening[0].length, text: `forester-id: ${scalar}${newline}` };
  const from = source.startsWith('\uFEFF') ? 1 : 0;
  return { from, to: from, text: `---${newline}forester-id: ${scalar}${newline}---${newline}` };
}

/** Pure snapshots only: the caller owns compare-and-swap, writes and target autosave. */
export function planHybridSave(index: HybridIndex, fromPath: string, draw?: () => string): HybridSavePlan {
  const document = index.documents.get(fromPath);
  if (!document) return { edits: [], diagnostics: [] };
  const diagnostics = index.diagnostics.filter(d => d.path === fromPath && d.severity === 'error');
  if (diagnostics.length || !document.enabled) return { edits: [], diagnostics };
  const changes = new Map<string, TextChange[]>();
  const lineCache = new Map<HybridDocument, SourceLine[]>();
  const linesOf = (doc: HybridDocument): SourceLine[] => {
    let lines = lineCache.get(doc);
    if (!lines) { lines = sourceLines(doc.source); lineCache.set(doc, lines); }
    return lines;
  };
  const minted = new Map<string, string>();
  const occupied = new Set(index.ids.keys());
  for (const doc of index.documents.values()) {
    for (const name of [stem(doc.path), ...aliases(doc), ...(reservations.get(doc) ?? [])]) occupied.add(name.toLowerCase());
  }
  const allocate = (): string => {
    for (let attempt = 0; attempt < 1024; attempt++) {
      const id = draw ? draw() : drawHybridId(occupied);
      if (typeof id !== 'string' || !/^[0-9A-F]{6}$/.test(id) || /^\d{6}$/.test(id) || parseInt(id, 16) < 0x111111) throw new Error('ID allocator must return uppercase nondecimal six-hex ID in 111111..FFFFFF');
      if (occupied.has(id.toLowerCase())) continue;
      occupied.add(id.toLowerCase());
      return id;
    }
    throw new Error('ID allocator exhausted 1024 attempts');
  };
  const change = (doc: HybridDocument, edit: TextChange) => {
    const edits = changes.get(doc.path) ?? [];
    edits.push(edit); changes.set(doc.path, edits);
  };
  const ensureRoot = (doc: HybridDocument): string => {
    const existing = doc.root.id ?? minted.get(doc.root.key);
    if (existing) return existing;
    const id = allocate();
    minted.set(doc.root.key, id);
    change(doc, rootIdChange(doc.source, id));
    return id;
  };
  const ensureTree = (tree: HybridTree, doc: HybridDocument, needsRoot = true): string => {
    if (tree === doc.root) return ensureRoot(doc);
    if (needsRoot) ensureRoot(doc);
    const existing = tree.id ?? minted.get(tree.key);
    if (existing) return existing;
    const id = allocate();
    minted.set(tree.key, id);
    const line = linesOf(doc)[tree.line];
    const suffix = /[ \t]+#+[ \t]*$/.exec(line.text);
    const from = line.from + (suffix ? suffix.index : line.text.replace(/[ \t]+$/, '').length);
    change(doc, { from, to: from, text: ` ^${id}` });
    return id;
  };
  // v0.6 writes no display text: Forester and the editor show the target's own
  // title. A heading-named link is still pinned to the heading's ID, so a
  // renamed heading cannot break it.
  const references: { target: string; hash: number; from: number; tree: HybridTree; document: HybridDocument }[] = [];
  const links = /!?\[\[([^\]\r\n]+)\]\]/g;
  let match: RegExpExecArray | null;
  while ((match = links.exec(document.source))) {
    if (overlaps(document.protectedRanges, match.index, links.lastIndex) || escaped(document.source, match.index)) continue;
    const target = match[1].split('|')[0];
    const hash = target.indexOf('#');
    const fixesHeading = hash >= 0 && target[hash + 1] !== '^';
    if (!fixesHeading) continue;
    const resolved = resolveHybrid(index, target, fromPath);
    if (resolved.status !== 'resolved') {
      diagnostics.push({ code: resolved.status === 'ambiguous' ? 'ambiguous-reference' : 'missing-reference', message: resolved.message, path: fromPath, line: linesOf(document).find(line => line.from <= match!.index && match!.index < line.end)?.line, severity: 'warning' });
      continue;
    }
    if (!resolved.document.enabled) continue;
    const from = match.index + (match[0].startsWith('!') ? 3 : 2);
    references.push({ target, hash, from, tree: resolved.tree, document: resolved.document });
  }
  const touched = new Set(references.map(reference => reference.document.path));
  for (const diagnostic of index.diagnostics) if (touched.has(diagnostic.path) && diagnostic.path !== fromPath && diagnostic.severity === 'error') diagnostics.push(diagnostic);
  if (diagnostics.some(d => d.severity === 'error')) return { edits: [], diagnostics };
  try {
    // Keep root routing on demand; private, unreferenced notes need no YAML identity.
    if (references.length || document.root.meta.publish) ensureRoot(document);
    // Explicit publication under a private parent requires a stable independent route.
    for (const tree of document.trees) {
      const parent = tree.parentKey ? document.trees.find(candidate => candidate.key === tree.parentKey) : undefined;
      if (tree !== document.root && tree.meta.publish && !parent?.meta.publish) ensureTree(tree, document);
    }
    for (const reference of references) {
      const id = ensureTree(reference.tree, reference.document);
      change(document, { from: reference.from, to: reference.from + reference.target.length, text: `${reference.target.slice(0, reference.hash)}#^${id}` });
    }
    // Only the settled source receives automatic IDs. Referenced targets above
    // retain their existing targeted mint behavior, never a vault-wide rewrite.
    for (const tree of document.trees) if (tree !== document.root) ensureTree(tree, document, false);
  } catch (error) {
    diagnostics.push({ code: 'id-allocation-failed', message: error instanceof Error ? error.message : String(error), path: fromPath, severity: 'error' });
    return { edits: [], diagnostics };
  }
  const edits = [...changes].map(([path, edits]) => {
    const before = index.documents.get(path)!.source;
    let after = before;
    for (const edit of [...edits].sort((a, b) => b.from - a.from || b.to - a.to)) after = after.slice(0, edit.from) + edit.text + after.slice(edit.to);
    return { path, before, after };
  }).filter(edit => edit.before !== edit.after);
  return { edits, diagnostics };
}

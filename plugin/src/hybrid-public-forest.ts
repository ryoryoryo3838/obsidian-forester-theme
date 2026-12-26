import { coverWithheld } from './cover';
import type { HybridDiagnostic, HybridDocument, HybridIndex, HybridTree, SourceRange } from './hybrid-types';
import type { PublicAttribution, PublicForestNode, PublicForestProjection, PublicForestTree, PublicImageCatalog, PublicJpeg } from './hybrid-public-forest-types';
import { DEFAULT_EMBED_FLAGS, parseEmbedFlags, resolveHybrid } from './hybrid-core';
import { error, LINKS, markdown, privateImageRanges, publicBibliography, publicIndexDiagnostics, referenceText, safeExternalUrl, safeLive } from './hybrid-public';

/** Images the projection placed, keyed by digest; only these enter the asset registry. */
type PlacedImages = Map<string, PublicJpeg>;

/** Obsidian-style attachment lookup restricted to the caller's vetted catalog. */
function catalogImage(catalog: PublicImageCatalog | undefined, target: string, fromPath: string): PublicJpeg | undefined {
  if (!catalog) return undefined;
  const wanted = target.toLowerCase();
  const directory = fromPath.includes('/') ? fromPath.slice(0, fromPath.lastIndexOf('/') + 1).toLowerCase() : '';
  const matches = [...catalog.images].filter(([path]) => {
    const lower = path.toLowerCase();
    return wanted.includes('/') ? lower === wanted || lower === directory + wanted : lower.split('/').pop() === wanted;
  });
  return matches.length === 1 ? matches[0][1] : undefined;
}

/**
 * An Obsidian block reference (file#^block) is not a tree identity, so it does
 * not resolve as one. It is still a known private placement when the file
 * resolves uniquely to a wholly private note that really carries that block.
 */
function privateBlock(index: HybridIndex, target: string, fromPath: string): boolean {
  const match = /^([^#]+)#\^([A-Za-z0-9-]+)$/.exec(target);
  if (!match) return false;
  const file = resolveHybrid(index, match[1], fromPath);
  if (file.status !== 'resolved' || file.tree !== file.document.root) return false;
  if (file.document.enabled && file.document.trees.some(tree => tree.meta.publish)) return false;
  return new RegExp(`(?:^|[ \\t])\\^${match[2]}[ \\t]*$`, 'm').test(file.document.source);
}

/** Taxa of the journal's page and of its reports, which embed the notes below them. */
const JOURNAL = /^(?:daily|yearly|monthly|weekly)$/i;

/** Bibliographic Reference trees for literature notes that public trees cite, keyed by citationKey. */
type CitedReferences = Map<string, PublicForestTree>;

/**
 * A zotflow literature note (`citationKey` and `zotero-key` in its frontmatter)
 * stays private, but when a public tree links to it, it is published as a
 * Reference tree holding only bibliographic fields: never its body, tags,
 * Zotero keys or anything else in the note. Citing it in public is the
 * author's explicit act of naming the work.
 */
function citedReference(resolved: ReturnType<typeof resolveHybrid>, diagnostics: HybridDiagnostic[], cited: CitedReferences): PublicForestTree | undefined {
  if (resolved.status !== 'resolved' || resolved.tree !== resolved.document.root || resolved.tree.meta.publish) return undefined;
  const fm = resolved.document.frontmatter;
  if (typeof fm.citationKey !== 'string' || !Object.prototype.hasOwnProperty.call(fm, 'zotero-key')) return undefined;
  const id = fm.citationKey;
  if (!/^[A-Za-z0-9-]+$/.test(id)) {
    diagnostics.push(error('unaddressable-reference', `引用した文献の citationKey（${id}）は公開IDに使えない文字を含みます。`));
    return undefined;
  }
  const known = cited.get(id);
  if (known) return known;
  const text = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value.trim() : undefined;
  const title = text(fm.title);
  if (!title) { diagnostics.push(error('missing-citation-metadata', '引用した文献にタイトルがありません。')); return undefined; }
  const creators = Array.isArray(fm.creators) ? fm.creators.map(text).filter((v): v is string => !!v) : [];
  const year = typeof fm.year === 'number' && Number.isFinite(fm.year) ? String(fm.year) : text(fm.year);
  const properties: Record<string, string[]> = {};
  const venue = text(fm.publication), doi = text(fm.doi), url = text(fm.url);
  if (venue) properties.venue = [venue];
  if (doi) properties.doi = [doi];
  if (url && safeExternalUrl(url)) properties.external = [url];
  for (const value of [title, ...creators, venue ?? '', doi ?? '', year ?? '']) literalMetadata(value, diagnostics);
  const reference: PublicForestTree = { id, title, taxon: 'Reference', authors: creators.map(value => ({ kind: 'literal', value })),
    dates: [], contributors: [], properties, citationAuthors: [], ...(year ? { publicationYear: year } : {}), content: [] };
  cited.set(id, reference);
  return reference;
}

function chunk(document: HybridDocument, tree: HybridTree, index: HybridIndex, diagnostics: HybridDiagnostic[], source: string,
  catalog?: PublicImageCatalog, placed: PlacedImages = new Map(), cited: CitedReferences = new Map()): PublicForestTree['content'] {
  const content: PublicForestTree['content'] = [];
  // Keep physical offsets across scanner callbacks: an inline literal is content,
  // not an artificial end of line. Comments cannot join formerly separate tokens.
  const parts: { text: string; from: number; literal: boolean }[] = [];
  const comments: SourceRange[] = [];
  const controls: { from: number; letters: string }[] = [];
  let offset = 0;
  const part = (text: string, literal: boolean) => {
    parts.push({ text, from: offset, literal }); offset += text.length; return '';
  };
  markdown(source, text => part(text, false), {
    literal: text => part(text, true),
    comment: (text, from) => {
      const control = /^%%([^\s%]+)%%$/.exec(text);
      if (control) controls.push({ from, letters: control[1] });
      const before = source.slice(source.lastIndexOf('\n', from - 1) + 1, from);
      if (/^%%[a-z]+%%$/.test(text) && /^ {0,3}!\[\[[^\]\n]+\]\][ \t]*$/.test(before)) return text;
      comments.push({ from, to: from + text.length });
      return text.replace(/[^\r\n]/g, ' ');
    },
  });
  const physical = parts.map(p => {
    if (!p.literal) return p.text;
    const block = (p.from === 0 || source[p.from - 1] === '\n') && /^(?: {0,3}(?:`{3,}|~{3,})| {4}|\t)/.test(p.text);
    return p.text.replace(/[^\r\n]/g, block ? ' ' : 'x');
  }).join('');
  const lines = physical.split('\n');
  for (let i = 1; i < lines.length; i++) {
    if (lines[i - 1].trim() && /^ {0,3}(?:=+|-+)[ \t]*\r?$/.test(lines[i])) {
      diagnostics.push(error('unsupported-tree-declaration', '構造化されていない見出しは公開できません。'));
      return content;
    }
  }
  const placements = new RegExp(LINKS.source, 'g');
  let placement: RegExpExecArray | null;
  while ((placement = placements.exec(physical))) if (placement[2]) {
    const from = physical.lastIndexOf('\n', placement.index - 1) + 1;
    const newline = physical.indexOf('\n', placements.lastIndex);
    const to = newline < 0 ? physical.length : newline;
    const flags = controls.filter(control => control.from >= placements.lastIndex && control.from < to);
    // Validate the original complete line, not a comment-masked prefix/suffix.
    // Prefix/intervening comments and multiple controls are outside public-v2's
    // block-only grammar; trailing ordinary comments are not display controls.
    if (!/^ {0,3}$/.test(source.slice(from, placement.index)) || flags.length > 1 ||
        flags.some(flag => !/^[ \t]*$/.test(source.slice(placements.lastIndex, flag.from)))) {
      diagnostics.push(error('unsupported-transclusion-placement', 'この埋め込み位置は公開未対応です。'));
      return content;
    }
    if (flags.some(flag => /[^ht]/.test(flag.letters))) {
      diagnostics.push(error('unsupported-transclusion-flags', '未対応の埋め込みフラグです。'));
      return content;
    }
    if (!/^[ \t]*$/.test(physical.slice(from, placement.index)) ||
        !/^[ \t]*(?:%%[a-z]+%%)?[ \t]*\r?$/.test(physical.slice(placements.lastIndex, to))) {
      diagnostics.push(error('unsupported-transclusion-placement', 'この埋め込み位置は公開未対応です。'));
      return content;
    }
    const destination = placement[3].split('|')[0];
    const resolved = resolveHybrid(index, destination, document.path);
    if (resolved.status === 'resolved' && (!resolved.document.enabled || !resolved.tree.meta.publish) &&
        !(/\.[A-Za-z0-9]+(?:#.*)?$/.test(destination) && !/\.md(?:#.*)?$/i.test(destination))) {
      // An unavailable placement must also validate the original physical line:
      // unclosed comments vanish from callbacks; noncanonical controls are masked.
      const newline = source.indexOf('\n', placements.lastIndex);
      const end = newline < 0 ? source.length : newline;
      const suffix = source.slice(placements.lastIndex, end).split('');
      for (const range of comments) {
        if (range.from < placements.lastIndex || range.from >= end) continue;
        if (source.startsWith('%%', range.from)) {
          const words = source.slice(range.from + 2, range.to - 2).trim().split(/[ \t]+/);
          if (words.length === 1 || words[0].length === 1 || /^[htp]+$/i.test(words[0]) ||
              /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(words.join(' '))) {
            diagnostics.push(error('unsupported-transclusion-flags', '未対応の埋め込みフラグです。'));
            return content;
          }
        }
        for (let i = range.from; i < Math.min(end, range.to); i++) suffix[i - placements.lastIndex] = ' ';
      }
      if (!/^[ \t]*(?:%%[ht]+%%)?[ \t]*\r?$/.test(suffix.join(''))) {
        diagnostics.push(error('unsupported-transclusion-flags', '未対応の埋め込みフラグです。'));
        return content;
      }
    }
  }
  const visible = (text: string, from: number, start: number, end: number) => {
    let value = '', cursor = start;
    for (const range of comments) {
      const a = Math.max(start, range.from - from), b = Math.min(end, range.to - from);
      if (a >= b) continue;
      value += text.slice(cursor, a);
      const newlines = text.slice(a, b).replace(/[^\r\n]/g, '');
      value += newlines || (/\S/.test(text[a - 1] ?? '') && /\S/.test(text[b] ?? '') ? ' ' : '');
      cursor = b;
    }
    return value + text.slice(cursor, end);
  };
  const reference = (value: string, citation = false) => {
    const resolved = resolveHybrid(index, value.split('|')[0], document.path);
    if (resolved.status === 'resolved' && resolved.document.enabled && !resolved.tree.meta.publish && resolved.tree.meta.publicTitle)
      literalMetadata(resolved.tree.meta.title, diagnostics);
    return referenceText(document, index, diagnostics, [], value, false, citation);
  };
  let pending = '';
  const flush = () => {
    const text = pending.replace(/^(?:[ \t]*\r?\n)+/, '').replace(/\s+$/, '');
    if (text) content.push({ kind: 'markdown', text });
    pending = '';
  };
  for (const { text: active, from, literal: isLiteral } of parts) {
    if (isLiteral) { pending += active; continue; }
    if (!safeLive(active, diagnostics)) continue;
    if (/^ {0,3}#{1,6}(?:[ \t]|$)/m.test(active)) {
      diagnostics.push(error('unsupported-tree-declaration', '構造化されていない見出しは公開できません。')); continue;
    }
    const tokens = new RegExp(LINKS.source, 'g');
    let cursor = 0;
    let match: RegExpExecArray | null;
    while ((match = tokens.exec(active))) {
      pending += visible(active, from, cursor, match.index);
      const [literal, citation, embed, target, label, destination] = match;
      cursor = tokens.lastIndex;
      if (embed) {
        const endOfLine = active.indexOf('\n', cursor);
        const end = endOfLine < 0 ? active.length : endOfLine;
        const prefix = pending.slice(pending.lastIndexOf('\n') + 1);
        const suffix = active.slice(cursor, end).replace(/\r$/, '');
        const flags = /^[ \t]*(?:%%([a-z]+)%%)?[ \t]*$/.exec(suffix);
        if (!/^ {0,3}$/.test(prefix) || !flags) {
          diagnostics.push(error('unsupported-transclusion-placement', 'この埋め込み位置は公開未対応です。')); continue;
        }
        const letters = flags[1] ?? '';
        if (/[^ht]/.test(letters)) diagnostics.push(error('unsupported-transclusion-flags', '未対応の埋め込みフラグです。'));
        const destination = target.split('|')[0];
        const alias = target.includes('|') ? target.slice(target.indexOf('|') + 1) : undefined;
        const resolved = resolveHybrid(index, destination, document.path);
        const image = /\.jpe?g$/i.test(destination) ? catalogImage(catalog, destination, document.path) : undefined;
        if (image) {
          // Only a caller-vetted, sanitized JPEG; its alt is a literal, never a size or directive.
          if (letters || (alias !== undefined && (/^\d+(?:x\d+)?$/.test(alias) || /<!--|%%|#\{|\\[A-Za-z<{]|[\u0000-\u001f\u007f]/.test(alias))))
            diagnostics.push(error('unsupported-image-embed', '未対応の画像埋め込み指定です。'));
          else {
            flush();
            placed.set(image.sha256, image);
            content.push({ kind: 'image', sha256: image.sha256, alt: alias ?? '' });
          }
        }
        else if (/\.[A-Za-z0-9]+(?:#.*)?$/.test(destination) && !/\.md(?:#.*)?$/i.test(destination))
          diagnostics.push(error('unvetted-asset', '検証済み公開マニフェストのないアセットは公開できません。'));
        else if (resolved.status !== 'resolved' && privateBlock(index, destination, document.path)) {
          flush();
          content.push({ kind: 'unavailable' });
        }
        else if (resolved.status !== 'resolved') diagnostics.push(error('unresolved-reference', '公開参照先を一意に確認できません。'));
        else if (!resolved.document.enabled || !resolved.tree.meta.publish) {
          const withheld = unavailable(resolved.document, resolved.tree, diagnostics);
          // A report of the journal embeds a note a day: a mark in place of a
          // private one would tell that the day was written, so it leaves nothing.
          if (withheld.kind !== 'unavailable' || withheld.label !== undefined || !JOURNAL.test(document.root.meta.taxon?.trim() ?? '')) {
            flush();
            content.push(withheld);
          }
        }
        else if (!resolved.tree.id) diagnostics.push(error('unresolved-reference', '公開参照先を一意に確認できません。'));
        else {
          // v0.6 flags after `|`; v0.5 `%%ht%%` still reads, but not both at once.
          const parsed = alias !== undefined ? parseEmbedFlags(alias) : undefined;
          if (parsed?.error) diagnostics.push(error('conflicting-transclusion-flags', '同じ埋め込みフラグが重複しています。'));
          else if (parsed && letters) diagnostics.push(error('unsupported-transclusion-flags', '埋め込みフラグは | の後ろか %% のどちらか一方に書いてください。'));
          else {
            const flags = parsed?.flags ?? { ...DEFAULT_EMBED_FLAGS, heading: !letters.includes('h'), toc: !letters.includes('t') };
            flush();
            content.push({ kind: 'transclude', id: resolved.tree.id, header: flags.heading, toc: flags.toc,
              ...(flags.numbered ? {} : { numbered: false as const }), ...(flags.expanded ? {} : { expanded: false as const }),
              ...(flags.metadata ? { metadata: true as const } : {}) });
          }
        }
        cursor = endOfLine < 0 ? end : end + 1;
        tokens.lastIndex = cursor;
        continue;
      }
      const ordinaryTarget = target?.split('|')[0] ?? destination?.replace(/^<|>$/g, '');
      if (ordinaryTarget !== undefined && citation === undefined && !safeExternalUrl(ordinaryTarget) &&
          !(/\.[A-Za-z0-9]+(?:#.*)?$/.test(ordinaryTarget) && !/\.md(?:#.*)?$/i.test(ordinaryTarget))) {
        const resolved = resolveHybrid(index, ordinaryTarget, document.path);
        const work = citedReference(resolved, diagnostics, cited);
        if (work) {
          const written = target?.includes('|') ? target.slice(target.indexOf('|') + 1) : label;
          const shown = written !== undefined && written.trim() ? written : work.title;
          literalMetadata(shown, diagnostics);
          pending += `[[${work.id}|${shown.replace(/[[\]|]/g, ' ')}]]`;
          continue;
        }
        const start = source.lastIndexOf('\n', from + match.index - 1) + 1;
        const newline = source.indexOf('\n', from + cursor);
        const end = newline < 0 ? source.length : newline;
        const previous = source.slice(source.lastIndexOf('\n', start - 2) + 1, start);
        const nextEnd = newline < 0 ? -1 : source.indexOf('\n', newline + 1);
        const next = newline < 0 ? '' : source.slice(newline + 1, nextEnd < 0 ? source.length : nextEnd);
        // A whole reference paragraph can use the block wire kind. Never split
        // soft-line-break paragraphs or manufacture trusted relative Markdown.
        if (resolved.status === 'resolved' && (!resolved.document.enabled || !resolved.tree.meta.publish) &&
            source.slice(start, from + match.index) === '' &&
            /^[ \t]*\r?$/.test(source.slice(from + cursor, end)) && !previous.trim() && !next.trim()) {
          const withheld = unavailable(resolved.document, resolved.tree, diagnostics);
          // A report of the journal embeds a note a day: a mark in place of a
          // private one would tell that the day was written, so it leaves nothing.
          if (withheld.kind !== 'unavailable' || withheld.label !== undefined || !JOURNAL.test(document.root.meta.taxon?.trim() ?? '')) {
            flush();
            content.push(withheld);
          }
          continue;
        }
      }
      if (destination !== undefined) {
        const value = destination.replace(/^<|>$/g, '');
        pending += safeExternalUrl(value) ? literal : reference(`${value}|${label}`);
      } else {
        pending += reference(citation ?? target, citation !== undefined);
      }
    }
    pending += visible(active, from, cursor, active.length);
  }
  flush();
  return content;
}

// Character classes match the previous /iu scheme tokens, but word boundaries
// stay case-sensitive ASCII. Consume each maximal scheme run only once.
function unavailableUri(label: string): boolean {
  const letter = /[A-Za-z\u0130\u0131\u017f\u212a]/u;
  const part = /[A-Za-z0-9+.\-\u0130\u0131\u017f\u212a]/u;
  const word = /[A-Za-z0-9_]/;
  const whitespace = /\p{White_Space}/u;
  let cursor = 0;
  while (cursor < label.length) {
    if (!part.test(label[cursor])) { cursor++; continue; }
    const from = cursor;
    let eligible = false;
    do {
      if (letter.test(label[cursor]) && !word.test(label[cursor - 1] ?? '')) eligible = true;
      cursor++;
    } while (cursor < label.length && part.test(label[cursor]));
    if (eligible && label[cursor] === ':' && cursor + 1 < label.length && !whitespace.test(label[cursor + 1])) return true;
    // A known protocol may be a suffix whose predecessor is non-ASCII even
    // inside this run. Its longest spelling is 10 code units; never rescan the
    // whole run or an overlapping suffix. Only known protocols allow spaces
    // before the colon and do not require a following payload.
    const known = /(?:https?|ma[i\u0130\u0131]lto|javascr[i\u0130\u0131]pt|data|f[i\u0130\u0131]le|vbscr[i\u0130\u0131]pt)$/iu.exec(label.slice(Math.max(from, cursor - 10), cursor));
    if (known && !word.test(label[cursor - known[0].length - 1] ?? '')) {
      while (cursor < label.length && whitespace.test(label[cursor])) cursor++;
      if (label[cursor] === ':') return true;
    }
  }
  // Cursor never retreats: run/whitespace traversal visits each code unit once,
  // with bounded character predicates and at most a 10-unit check per run.
  return false;
}

function unavailable(document: HybridDocument, tree: HybridTree, diagnostics: HybridDiagnostic[]): PublicForestNode {
  const label = document.enabled && tree.meta.publicTitle ? tree.meta.title : undefined;
  if (label !== undefined) {
    if (tree.meta.titleSource === 'filename') diagnostics.push(error('implicit-public-title', '公開タイトルには明示的なタイトルまたは見出しが必要です。'));
    literalMetadata(label, diagnostics);
    // Closed producer-output subset of site literal()/unavailable_label(). Keep
    // the original label bytes; validation never repairs a title or grants it.
    // Python's Unicode case-insensitive ASCII ranges also include dotted/dotless
    // I (JS /iu already handles long s and Kelvin sign). Boundary predicates use
    // ASCII words without /i: a stable subset of Python words, never host L/N.
    const hasMatch = (pattern: RegExp, boundary: (match: RegExpExecArray) => boolean): boolean => {
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(label))) if (boundary(match)) return true;
      return false;
    };
    // Cheap linear literal gates precede any lexical matching. Reject without
    // normalizing or changing the encoded-byte cap or the original label.
    if (!label.trim() || /[\ud800-\udfff]/u.test(label) || new TextEncoder().encode(label).length > 1024 * 1024 ||
        /[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069<>\[\]{}\\/|`]/u.test(label) ||
        unavailableUri(label) || /^[^\p{White_Space}]+\.[A-Za-z0-9]{1,16}$/u.test(label) ||
        hasMatch(/\.(?:md|markdown|tree|txt|json|ya?ml|html?|xml|png|jpe?g|g[i\u0130\u0131]f|svg|webp|pdf)/giu,
          match => !/[A-Za-z0-9_]/.test(label[match.index + match[0].length] ?? '')))
      diagnostics.push(error('unsafe-unavailable-label', '非公開参照の公開タイトルを安全に確認できません。'));
  }
  return { kind: 'unavailable', ...(label !== undefined ? { label } : {}) };
}

const propertyKeys = ['position', 'institution', 'venue', 'source', 'doi', 'orcid', 'external', 'slides', 'video', 'bibtex', 'author', 'isbn', 'series', 'call-number', 'spine-color', 'spine-ink'];

function literalMetadata(value: string, diagnostics: HybridDiagnostic[]): void {
  if (/<!--|%%|\[\[|\u0000/.test(value)) diagnostics.push(error('unsupported-public-metadata', 'メタデータに未対応のローカル構文があります。'));
}

function metadata(document: HybridDocument, tree: HybridTree, index: HybridIndex, diagnostics: HybridDiagnostic[], topLevel: boolean):
  Pick<PublicForestTree, 'authors' | 'dates' | 'contributors' | 'properties'> {
  const byKey = new Map(document.trees.map(t => [t.key, t]));
  const local = (node: HybridTree, key: 'authors' | 'dates'): string[] => {
    const parent = node.parentKey ? byKey.get(node.parentKey) : undefined;
    const inherited = parent?.meta[key] ?? [];
    if (inherited.some((value, i) => node.meta[key][i] !== value)) {
      diagnostics.push(error('invalid-metadata-lineage', 'メタデータの宣言元を確認できません。'));
      return [];
    }
    return node.meta[key].slice(inherited.length);
  };
  const lineage: HybridTree[] = [tree];
  if (topLevel) {
    let node = tree;
    while (node.parentKey) { node = byKey.get(node.parentKey)!; lineage.unshift(node); }
  }
  const attribute = (values: string[]): PublicAttribution[] => {
    const result: PublicAttribution[] = [];
    for (const value of values) {
      const link = /^\[\[([^\]\n]+)\]\]$/.exec(value.trim());
      if (!link) {
        if (/\[\[|\]\(/.test(value)) diagnostics.push(error('unsupported-public-metadata', '未対応のメタデータ参照です。'));
        else { literalMetadata(value, diagnostics); result.push({ kind: 'literal', value }); }
        continue;
      }
      const resolved = resolveHybrid(index, link[1].split('|')[0], document.path);
      if (resolved.status !== 'resolved') { diagnostics.push(error('unresolved-attribution', '帰属先を一意に確認できません。')); continue; }
      const target = resolved.tree;
      if (resolved.document.enabled && target.meta.publish && target.id) result.push({ kind: 'tree', id: target.id });
      else if (resolved.document.enabled && target.meta.publish) diagnostics.push(error('unaddressed-public-attribution', '公開帰属先には明示的なIDが必要です。'));
      else if (resolved.document.enabled && target.meta.publicTitle && target.meta.titleSource !== 'filename') {
        literalMetadata(target.meta.title, diagnostics);
        result.push({ kind: 'literal', value: `${target.meta.title} 🔒` });
      }
    }
    return result;
  };
  const authors: string[] = [];
  const dates: string[] = [];
  for (const node of lineage) if (node.meta.publish) { authors.push(...local(node, 'authors')); dates.push(...local(node, 'dates')); }
  for (const date of dates) {
    if (/\[\[/.test(date)) diagnostics.push(error('unsupported-date-link', 'リンク形式の日付導出は未対応です。'));
    else if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date + 'T00:00:00Z')) ||
      new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) !== date) diagnostics.push(error('invalid-public-date', '公開日付は有効なISO日付である必要があります。'));
  }
  const properties: Record<string, string[]> = {};
  for (const key of propertyKeys) if (Object.prototype.hasOwnProperty.call(tree.meta.properties ?? {}, key)) {
    properties[key] = [...tree.meta.properties![key]];
    for (const value of properties[key]) {
      literalMetadata(value, diagnostics);
      if (/\[\[|\]\(/.test(value)) diagnostics.push(error('unsupported-public-metadata', '未対応のメタデータ参照です。'));
      if ((['external', 'slides', 'video'].includes(key) || /^[A-Za-z][\w+.-]*:|^\/\//.test(value)) && !safeExternalUrl(value))
        diagnostics.push(error('unsafe-public-property', '安全な公開プロパティを確認できません。'));
      if (key === 'isbn' && !/^[0-9X-]{1,17}$/.test(value)) diagnostics.push(error('unsafe-public-property', 'ISBN は数字・X・ハイフンのみです。'));
      if ((key === 'spine-color' || key === 'spine-ink') && !/^#[0-9A-Fa-f]{6}$/.test(value)) diagnostics.push(error('unsafe-public-property', '背表紙の色は #RRGGBB で書きます。'));
    }
  }
  // `cover: none` takes a book's cover down: no image anywhere, a drawn cover instead.
  if ((tree.meta.properties?.cover ?? []).some(value => value.trim().toLowerCase() === 'none')) properties.cover = ['none'];
  return { authors: attribute(authors), dates, contributors: attribute(tree.meta.contributors ?? []), properties };
}

/** Validate the public-only dependency graph, including anonymous containment edges. */
function validateGraph(trees: PublicForestTree[], diagnostics: HybridDiagnostic[]): void {
  const all: PublicForestTree[] = [];
  const ids = new Map<string, PublicForestTree>();
  const collect = (tree: PublicForestTree) => {
    all.push(tree);
    if (tree.id) ids.set(tree.id, tree);
    for (const node of tree.content) if (node.kind === 'subtree') collect(node.tree);
  };
  trees.forEach(collect);
  const graph = new Map<PublicForestTree, PublicForestTree[]>();
  for (const tree of all) {
    const edges: PublicForestTree[] = [];
    for (const node of tree.content) {
      if (node.kind === 'subtree') edges.push(node.tree);
      else if (node.kind === 'transclude') {
        const target = ids.get(node.id);
        if (target) edges.push(target);
        else diagnostics.push(error('unresolved-reference', '公開参照先の定義がありません。'));
      }
    }
    graph.set(tree, edges);
  }
  const colors = new Map<PublicForestTree, number>();
  for (const tree of all) {
    if (colors.has(tree)) continue;
    const stack: { tree: PublicForestTree; cursor: number }[] = [{ tree, cursor: 0 }];
    colors.set(tree, 1);
    while (stack.length) {
      const frame = stack[stack.length - 1];
      const edges = graph.get(frame.tree)!;
      if (frame.cursor === edges.length) { colors.set(frame.tree, 2); stack.pop(); continue; }
      const child = edges[frame.cursor++];
      if (colors.get(child) === 1) { diagnostics.push(error('forest-cycle', '包含と埋め込みの循環は公開できません。')); return; }
      if (!colors.has(child)) { colors.set(child, 1); stack.push({ tree: child, cursor: 0 }); }
    }
  }
}

/** The index, never link reachability, supplies publication authority. */
export function projectPublicForest(index: HybridIndex, catalog?: PublicImageCatalog): PublicForestProjection {
  const placed: PlacedImages = new Map();
  const cited: CitedReferences = new Map();
  const diagnostics = publicIndexDiagnostics(index);
  const trees: PublicForestTree[] = [];
  if (!diagnostics.length) for (const document of index.documents.values()) {
    if (!document.enabled) continue;
    const byKey = new Map(document.trees.map(tree => [tree.key, tree]));
    for (const tree of document.trees) {
      if (!tree.meta.publish || (tree.parentKey && byKey.get(tree.parentKey)?.meta.publish)) continue;
      if (!tree.id) { diagnostics.push(error('unaddressed-public-tree', '公開する独立ツリーには明示的なIDが必要です。')); continue; }
      const build = (node: HybridTree, topLevel = false): PublicForestTree => {
        if (node.meta.titleSource === 'filename') diagnostics.push(error('implicit-public-title', '公開タイトルには明示的なタイトルが必要です。'));
        const bibliography = publicBibliography(document, node);
        for (const value of [node.meta.title, node.meta.taxon ?? '', ...bibliography.citationAuthors, bibliography.publicationYear ?? '']) literalMetadata(value, diagnostics);
        if ([...bibliography.citationAuthors, bibliography.publicationYear ?? ''].some(value => /\[\[|\]\(/.test(value)))
          diagnostics.push(error('unsupported-public-metadata', '未対応の文献メタデータ参照です。'));
        const content: PublicForestTree['content'] = [];
        // A `cover` property (a book note's cover, `cover: "[[x.jpg]]"`) opens the
        // content as an image: only a caller-vetted JPEG, as a body embed would be.
        // A `spine` property (its spine image, from OpenCover or saved by hand)
        // follows it, as an image whose alt is "spine": the theme takes it
        // out of the page and stands it on the bookshelf.
        for (const [key, alt, label] of [['cover', '', '書影（cover）'], ['spine', 'spine', '背表紙（spine）']] as const)
        for (const value of node.meta.properties?.[key] ?? []) {
          // A cover taken down (`cover: none`) or of a publisher whose covers are not shown is not published at all.
          // A book's saved cover is not published at all: the site shows 版元ドットコム's
          // from its address or a drawn one (src/cover.ts). Records keep their sleeves.
          if (key === 'cover' && (value.trim().toLowerCase() === 'none' || coverWithheld(node.meta.properties?.isbn?.[0]) || node.meta.taxon?.trim().toLowerCase() === 'book')) continue;
          const target = (/^\[\[([^\]|#\r\n]+)(?:\|[^\]\r\n]*)?\]\]$/.exec(value.trim())?.[1] ?? value).trim();
          const image = /\.jpe?g$/i.test(target) ? catalogImage(catalog, target, document.path) : undefined;
          if (!image) { diagnostics.push(error('unvetted-asset', `${label}は公開範囲内の JPEG である必要があります。`)); continue; }
          placed.set(image.sha256, image);
          content.push({ kind: 'image', sha256: image.sha256, alt });
        }
        const append = (from: number, to: number) => {
          let cursor = from;
          let source = '';
          const ranges = document.trees.reduce((all, t) => all.concat(t.metadataRanges), [] as SourceRange[])
            .concat(privateImageRanges(document, from, to))
            .filter(r => r.from < to && r.to > from).sort((a, b) => a.from - b.from);
          for (const range of ranges) {
            source += document.source.slice(cursor, Math.max(cursor, range.from));
            cursor = Math.min(to, Math.max(cursor, range.to));
          }
          source += document.source.slice(cursor, to);
          content.push(...chunk(document, node, index, diagnostics, source, catalog, placed, cited));
        };
        let cursor = node.contentFrom;
        for (const child of [...node.children].sort((a, b) => a.from - b.from)) {
          append(cursor, child.from);
          if (child.meta.publish) content.push({ kind: 'subtree', tree: build(child) });
          cursor = child.to; // Omit the entire private child; its public islands are separate roots.
        }
        append(cursor, node.to);
        return { ...(node.id !== undefined ? { id: node.id } : {}), title: node.meta.title,
          ...(node.meta.taxon !== undefined ? { taxon: node.meta.taxon } : {}),
          ...metadata(document, node, index, diagnostics, topLevel), ...bibliography, content };
      };
      trees.push(build(tree, true));
    }
  }
  // Cited literature joins as its own Reference roots; an ID already public is a collision, never a choice.
  const publicIds = new Set<string>();
  const collect = (tree: PublicForestTree) => { if (tree.id) publicIds.add(tree.id.toLowerCase());
    for (const node of tree.content) if (node.kind === 'subtree') collect(node.tree); };
  trees.forEach(collect);
  for (const reference of cited.values()) {
    if (publicIds.has(reference.id!.toLowerCase())) diagnostics.push(error('id-collision', `引用した文献の citationKey（${reference.id}）が公開ツリーのIDと衝突します。`));
    else trees.push(reference);
  }
  if (!diagnostics.length) validateGraph(trees, diagnostics);
  trees.sort((a, b) => a.id! < b.id! ? -1 : a.id! > b.id! ? 1 : 0);
  const assets = diagnostics.length ? [] : [...placed.values()].sort((a, b) => a.sha256 < b.sha256 ? -1 : a.sha256 > b.sha256 ? 1 : 0);
  return { forest: { schema: 'forester-public-v2', trees: diagnostics.length ? [] : trees, assets }, diagnostics };
}

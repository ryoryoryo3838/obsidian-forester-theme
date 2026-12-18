/**
 * ```bibtex code blocks, in Obsidian only: a closed fold whose summary names
 * the entry (`@inproceedings{seimiya2026a}`) and offers a copy button; opened,
 * its fields are set as rows between rules, name beside value, like the
 * career lists. The copy button always copies the source as written.
 * The site keeps its own rendering of these blocks.
 */

export interface BibtexToken {
	kind: "type" | "key" | "field" | "value" | "punct" | "text";
	text: string;
}

/** The first `@type{key,` in the source, if there is one. */
export function bibtexHead(source: string): { type: string; key: string } | undefined {
	const m = /@([A-Za-z]+)\s*[{(]\s*([^,\s})]*)/.exec(source);
	return m ? { type: m[1].toLowerCase(), key: m[2] } : undefined;
}

/**
 * Splits BibTeX source into display tokens. Joining their text gives the
 * source back unchanged; nothing is parsed beyond what the colours need.
 */
export function bibtexTokens(source: string): BibtexToken[] {
	const tokens: BibtexToken[] = [];
	const push = (kind: BibtexToken["kind"], text: string) => {
		if (!text) return;
		const last = tokens[tokens.length - 1];
		if (last && last.kind === kind && kind !== "value") last.text += text;
		else tokens.push({ kind, text });
	};
	let i = 0;
	const n = source.length;
	while (i < n) {
		const at = source.indexOf("@", i);
		if (at < 0) { push("text", source.slice(i)); break; }
		push("text", source.slice(i, at));
		const head = /^@([A-Za-z]+)(\s*)([{(])(\s*)([^,\s})]*)/.exec(source.slice(at));
		if (!head) { push("text", "@"); i = at + 1; continue; }
		push("type", "@" + head[1]);
		push("text", head[2]);
		push("punct", head[3]);
		push("text", head[4]);
		push("key", head[5]);
		i = at + head[0].length;
		const close = head[3] === "{" ? "}" : ")";
		// Fields: name = value, separated by commas, until the entry's closer.
		while (i < n) {
			const ws = /^[\s,]*/.exec(source.slice(i))![0];
			for (const ch of ws) push(ch === "," ? "punct" : "text", ch);
			i += ws.length;
			if (i >= n) break;
			if (source[i] === close) { push("punct", close); i++; break; }
			const field = /^([A-Za-z][\w:.-]*)(\s*)(=)(\s*)/.exec(source.slice(i));
			if (!field) { push("text", source[i]); i++; continue; }
			push("field", field[1]);
			push("text", field[2]);
			push("punct", field[3]);
			push("text", field[4]);
			i += field[0].length;
			// A value: {…} with nesting, "…", or a bare word, joined by #.
			const start = i;
			while (i < n) {
				if (source[i] === "{") {
					let depth = 0;
					do { if (source[i] === "{") depth++; else if (source[i] === "}") depth--; i++; } while (i < n && depth > 0);
				} else if (source[i] === '"') {
					i++;
					while (i < n && source[i] !== '"') i++;
					i++;
				} else {
					while (i < n && !/[\s,#}{)]/.test(source[i])) i++;
				}
				const rest = /^\s*#\s*/.exec(source.slice(i));
				if (rest) { i += rest[0].length; continue; }
				break;
			}
			push("value", source.slice(start, Math.min(i, n)));
		}
	}
	return tokens;
}

/** A value's parts joined by `#`, splitting only outside braces and quotes. */
function concatParts(value: string): string[] {
	const parts: string[] = [];
	let depth = 0, quoted = false, start = 0;
	for (let i = 0; i < value.length; i++) {
		const ch = value[i];
		if (ch === "{") depth++;
		else if (ch === "}") depth--;
		else if (ch === '"' && depth === 0) quoted = !quoted;
		else if (ch === "#" && depth === 0 && !quoted) { parts.push(value.slice(start, i).trim()); start = i + 1; }
	}
	parts.push(value.slice(start).trim());
	return parts;
}

/** The fields of the first entry, values as read: outer braces or quotes and protective inner braces dropped. */
export function bibtexFields(source: string): Array<{ name: string; value: string }> {
	const fields: Array<{ name: string; value: string }> = [];
	let name: string | undefined;
	let entries = 0;
	for (const token of bibtexTokens(source)) {
		if (token.kind === "type" && ++entries > 1) break;
		if (token.kind === "field") name = token.text;
		else if (token.kind === "value" && name !== undefined) {
			const value = concatParts(token.text)
				.map((part) => part.replace(/^\{([\s\S]*)\}$/, "$1").replace(/^"([\s\S]*)"$/, "$1"))
				.join("")
				.replace(/(?<!\\)[{}]/g, "")
				.replace(/\s+/g, " ")
				.trim();
			fields.push({ name: name.toLowerCase(), value });
			name = undefined;
		}
	}
	return fields;
}

const LINKS: Record<string, (value: string) => string | undefined> = {
	url: (v) => (/^https?:\/\//i.test(v) ? v : undefined),
	doi: (v) => (/^10\.\S+$/.test(v) ? `https://doi.org/${v}` : /^https?:\/\//i.test(v) ? v : undefined),
};

/** Fills `el` with the fold for one ```bibtex block. */
export function renderBibtex(source: string, el: HTMLElement, copy: (text: string) => Promise<void> | void): void {
	const dom = el.ownerDocument;
	const text = source.replace(/\s+$/, "");
	const details = dom.createElement("details");
	details.className = "forester-bibtex";
	const summary = dom.createElement("summary");
	const label = dom.createElement("span");
	label.className = "forester-bibtex-label";
	label.textContent = "BibTeX";
	summary.append(label);
	const head = bibtexHead(text);
	if (head) {
		const name = dom.createElement("span");
		name.className = "forester-bibtex-name";
		const type = dom.createElement("span");
		type.className = "forester-bibtex-type";
		type.textContent = `@${head.type}`;
		const key = dom.createElement("span");
		key.className = "forester-bibtex-key";
		key.textContent = head.key;
		name.append(type, key);
		summary.append(name);
	}
	const button = dom.createElement("button");
	button.type = "button";
	button.className = "forester-bibtex-copy";
	button.textContent = "Copy";
	button.setAttribute("aria-label", "Copy BibTeX");
	button.addEventListener("click", (event) => {
		// The button sits in the summary: copying must not also open or close the fold.
		event.preventDefault();
		event.stopPropagation();
		void Promise.resolve(copy(text)).then(() => {
			button.textContent = "Copied";
			setTimeout(() => { button.textContent = "Copy"; }, 1500);
		});
	});
	summary.append(button);
	// Opened: one row per field between rules, the field name in a column of
	// its own, as the career lists are set. Source that yields no fields is
	// shown as it is written.
	const fields = bibtexFields(text);
	if (fields.length) {
		const list = dom.createElement("dl");
		list.className = "forester-bibtex-fields";
		for (const { name, value } of fields) {
			const row = dom.createElement("div");
			const dt = dom.createElement("dt");
			dt.textContent = name;
			const dd = dom.createElement("dd");
			const href = LINKS[name]?.(value);
			if (href) {
				const a = dom.createElement("a");
				a.className = "external-link";
				a.href = href;
				a.target = "_blank";
				a.rel = "noopener";
				a.textContent = value;
				dd.append(a);
			} else dd.textContent = value;
			row.append(dt, dd);
			list.append(row);
		}
		details.append(summary, list);
	} else {
		const pre = dom.createElement("pre");
		const code = dom.createElement("code");
		code.className = "language-bibtex";
		for (const token of bibtexTokens(text)) {
			if (token.kind === "text") { code.append(dom.createTextNode(token.text)); continue; }
			const span = dom.createElement("span");
			span.className = `forester-bibtex-${token.kind}`;
			span.textContent = token.text;
			code.append(span);
		}
		pre.append(code);
		details.append(summary, pre);
	}
	el.replaceChildren(details);
}

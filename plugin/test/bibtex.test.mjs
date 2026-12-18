import { test } from "node:test";
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { bibtexHead, bibtexTokens, renderBibtex } from "./build/bibtex.mjs";

const entry = `@inproceedings{seimiya2026b,
  author = {Ryotaro Seimiya and Koichiro Watanabe},
  title = {日本語の {LLM} 評価},
  year = 2026,
  note = "a" # {b},
  url = {https://example.org/x.pdf#page=116}
}`;

test("tokens give the source back and tell the parts apart", () => {
	const tokens = bibtexTokens(entry);
	assert.equal(tokens.map((t) => t.text).join(""), entry);
	const of = (kind) => tokens.filter((t) => t.kind === kind).map((t) => t.text);
	assert.deepEqual(of("type"), ["@inproceedings"]);
	assert.deepEqual(of("key"), ["seimiya2026b"]);
	assert.deepEqual(of("field"), ["author", "title", "year", "note", "url"]);
	assert.deepEqual(of("value"), ["{Ryotaro Seimiya and Koichiro Watanabe}", "{日本語の {LLM} 評価}", "2026", '"a" # {b}', "{https://example.org/x.pdf#page=116}"]);
	for (const odd of ["no entry", "@misc{", "@book{k, title = {unclosed", "@string{x = \"y\"}\n@article{a, b={c}}"])
		assert.equal(bibtexTokens(odd).map((t) => t.text).join(""), odd);
	assert.deepEqual(bibtexHead(entry), { type: "inproceedings", key: "seimiya2026b" });
});

test("renders a closed fold with the entry name and a copy button that does not toggle it", async () => {
	const { document } = parseHTML("<div></div>");
	const el = document.querySelector("div");
	let copied;
	renderBibtex(entry + "\n\n", el, (text) => { copied = text; });
	const details = el.querySelector("details.forester-bibtex");
	assert.equal(details.hasAttribute("open"), false);
	assert.equal(el.querySelector("summary .forester-bibtex-type").textContent, "@inproceedings");
	assert.equal(el.querySelector("summary .forester-bibtex-key").textContent, "seimiya2026b");
	assert.equal(el.querySelector("pre code").textContent, entry);
	const click = new document.defaultView.Event("click", { bubbles: true, cancelable: true });
	el.querySelector(".forester-bibtex-copy").dispatchEvent(click);
	await new Promise((r) => setTimeout(r, 0));
	assert.equal(copied, entry);
	assert.equal(click.defaultPrevented, true);
	assert.equal(el.querySelector(".forester-bibtex-copy").textContent, "Copied");
});

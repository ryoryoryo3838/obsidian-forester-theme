import { test } from "node:test";
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { bibtexFields, bibtexHead, bibtexTokens, renderBibtex } from "./build/bibtex.mjs";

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
	const rows = Array.from(el.querySelectorAll("dl.forester-bibtex-fields > div")).map((row) => [row.querySelector("dt").textContent, row.querySelector("dd").textContent]);
	assert.deepEqual(rows.map((r) => r[0]), ["author", "title", "year", "note", "url"]);
	assert.equal(el.querySelector("dd a").getAttribute("href"), "https://example.org/x.pdf#page=116");
	const raw = document.createElement("div");
	renderBibtex("% not an entry", raw, () => {});
	assert.equal(raw.querySelector("pre code").textContent, "% not an entry");
	const click = new document.defaultView.Event("click", { bubbles: true, cancelable: true });
	el.querySelector(".forester-bibtex-copy").dispatchEvent(click);
	await new Promise((r) => setTimeout(r, 0));
	assert.equal(copied, entry);
	assert.equal(click.defaultPrevented, true);
	assert.equal(el.querySelector(".forester-bibtex-copy").textContent, "Copied");
});

test("field values read without their braces", () => {
	assert.deepEqual(bibtexFields(entry), [
		{ name: "author", value: "Ryotaro Seimiya and Koichiro Watanabe" },
		{ name: "title", value: "日本語の LLM 評価" },
		{ name: "year", value: "2026" },
		{ name: "note", value: "ab" },
		{ name: "url", value: "https://example.org/x.pdf#page=116" },
	]);
});

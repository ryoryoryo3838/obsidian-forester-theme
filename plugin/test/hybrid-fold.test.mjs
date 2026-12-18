import { test } from "node:test";
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { foldSections } from "./build/hybrid-fold.mjs";

test("a heading in an embedded body folds the blocks up to the next heading of its level", () => {
	const { document } = parseHTML(`<div id="b"><div><h2>A</h2></div><div><p>a</p></div><div><h3>A1</h3></div><div><p>a1</p></div><div><h2>B <a href="#">x</a></h2></div><div><p>b</p></div></div>`);
	const body = document.getElementById("b");
	const events = [], cleanups = [];
	foldSections(body, { registerDomEvent: (el, type, fn) => events.push({ el, type, fn }), register: (fn) => cleanups.push(fn) });
	const blocks = Array.from(body.children);
	const shown = () => blocks.map((b) => (b.hidden ? 0 : 1)).join("");
	const click = (text, target) => {
		const h = Array.from(body.querySelectorAll("h2, h3")).find((x) => x.textContent.startsWith(text));
		const e = { target: target ?? h, preventDefault() {} };
		events.find((x) => x.el === h && x.type === "click").fn(e);
	};
	assert.equal(shown(), "111111");
	click("A1"); assert.equal(shown(), "111011");
	click("A"); assert.equal(shown(), "100011", "A folds A1 too");
	click("A"); assert.equal(shown(), "111011", "A1 stays folded inside A");
	click("B", body.querySelector("a")); assert.equal(shown(), "111011", "a link in the heading keeps its click");
	assert.ok(body.querySelector("h3").classList.contains("hybrid-section-folded"));
	cleanups.forEach((fn) => fn());
	assert.equal(shown(), "111111");
	assert.equal(body.querySelector(".hybrid-section-toggle"), null);
});

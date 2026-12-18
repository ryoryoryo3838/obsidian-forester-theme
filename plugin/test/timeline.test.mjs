import { test } from "node:test";
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { markTimeline } from "./build/timeline.mjs";

const B = '<span class="list-bullet"></span>';
const render = () => {
	const { document } = parseHTML(
		`<div><div class="callout" data-callout="timeline"><div class="callout-content"><ul>` +
			`<li>${B}2026<ul>` +
			`<li>${B}2026-12-11 <a href="#">記事</a> · note<ul><li>${B}一言</li></ul></li>` +
			`<li>${B}2026-08-29 <a class="internal-link" href="daily">日報</a></li>` +
			`</ul></li></ul></div></div></div>`,
	);
	const root = document.querySelector("div");
	markTimeline(root);
	return root;
};

test("the year and the day as taxa, the venue below", () => {
	const root = render();
	assert.equal(root.querySelector(".timeline-year .taxon").textContent, "2026.");
	const titles = root.querySelectorAll(".timeline-title");
	assert.equal(titles.length, 2);
	assert.equal(titles[0].querySelector(".taxon").textContent, "12月11日.");
	assert.equal(titles[0].querySelector("time").getAttribute("datetime"), "2026-12-11");
	assert.equal(titles[0].querySelector("a").textContent, "記事");
	assert.ok(!titles[0].textContent.includes("·"));
	assert.equal(root.querySelector(".timeline-venue").textContent, "note");
	assert.equal(titles[1].querySelector(".taxon").textContent, "8月29日.");
	assert.equal(root.querySelectorAll(".timeline-venue").length, 1);
	assert.equal(root.querySelectorAll(".list-bullet").length, 4);
});

test("runs once per item", () => {
	const root = render();
	markTimeline(root);
	assert.equal(root.querySelectorAll(".timeline-title .taxon").length, 2);
	assert.equal(root.querySelectorAll(".timeline-year").length, 1);
});

test("a month alone", () => {
	const { document } = parseHTML(
		'<div><div class="callout" data-callout="timeline"><ul><li>2026<ul><li>2026-03 卒業 · 筑波大学</li></ul></li></ul></div></div>',
	);
	const root = document.querySelector("div");
	markTimeline(root);
	assert.equal(root.querySelector(".timeline-title .taxon").textContent, "3月.");
	assert.equal(root.querySelector("time").getAttribute("datetime"), "2026-03");
	assert.equal(root.querySelector(".timeline-venue").textContent, "筑波大学");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { markCareer } from "./build/career.mjs";

const render = (items) => {
	const { document } = parseHTML(
		`<div><div class="callout" data-callout="career"><div class="callout-content"><ul>${items
			.map((x) => `<li><span class="list-bullet"></span>${x}</li>`)
			.join("")}</ul></div></div></div>`,
	);
	const root = document.querySelector("div");
	markCareer(root);
	return Array.from(root.querySelectorAll("li"));
};

test("splits the period off each item", () => {
	const items = render([
		"2023年4月–2026年3月 筑波大学",
		'2026年4月– <a href="#">研究室</a> リサーチアシスタント',
		"Apr 2023–Mar 2026 University of Tsukuba",
		"Mar 2026 B. A.",
		"no period here",
	]);
	const date = (li) => li.querySelector(".career-date")?.textContent;
	const what = (li) => li.querySelector(".career-what")?.innerHTML;
	assert.equal(date(items[0]), "2023年4月–2026年3月");
	assert.equal(what(items[0]), "筑波大学");
	assert.equal(date(items[1]), "2026年4月–");
	assert.equal(what(items[1]), '<a href="#">研究室</a> リサーチアシスタント');
	assert.equal(date(items[2]), "Apr 2023–Mar 2026");
	assert.equal(date(items[3]), "Mar 2026");
	assert.equal(date(items[4]), undefined);
	assert.ok(items[0].firstElementChild.classList.contains("list-bullet"));
});

test("runs once per item", () => {
	const { document } = parseHTML(
		'<div class="callout" data-callout="career"><ul><li>2026年3月 学士</li></ul></div>',
	);
	const callout = document.querySelector(".callout");
	markCareer(callout);
	markCareer(callout);
	assert.equal(callout.querySelectorAll(".career-date").length, 1);
});

test("timeline callouts: a day opens each item", () => {
	const { document } = parseHTML(
		'<div><div class="callout" data-callout="timeline"><ul><li>2026-12-11 <a href="#">記事</a>, note</li><li>2026年8月29日 日報</li></ul></div></div>',
	);
	const root = document.querySelector("div");
	markCareer(root);
	const dates = Array.from(root.querySelectorAll(".career-date")).map((x) => x.textContent);
	assert.deepEqual(dates, ["2026-12-11", "2026年8月29日"]);
	assert.equal(root.querySelector(".career-what").innerHTML, '<a href="#">記事</a>, note');
});

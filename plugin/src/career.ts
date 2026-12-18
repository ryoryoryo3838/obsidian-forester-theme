/**
 * "> [!career]" callouts, as the site sets them: each list item opens with a
 * period, as the vault's ORCID sync writes it ("2023年4月–2026年3月 ...",
 * "2026年4月– ...", "Apr 2023–Mar 2026 ...", "Mar 2026 ..."). The period is
 * wrapped in .career-date and the rest of the item in .career-what, so the
 * theme can set the two in columns, as the site's decorate.py does.
 * "> [!timeline]" callouts (the notes index) are set the same way; their
 * items open with a day ("2026-12-11 ...").
 */

const DATE = String.raw`(?:\d{4}-\d{2}(?:-\d{2})?|\d{4}年(?:\d{1,2}月(?:\d{1,2}日)?)?|(?:[A-Z][a-z]{2} (?:\d{1,2}, )?)?\d{4})`;
const CALLOUTS = '.callout:is([data-callout="career"], [data-callout="timeline"])';
const PERIOD = new RegExp(String.raw`^\s*(${DATE}(?:–(?:${DATE})?)?)\s+`);
/** Obsidian's own markers inside a list item, which stay where they are. */
const MARKERS = ["list-bullet", "list-collapse-indicator"];

/** Splits the period off every item of the career and timeline callouts in `root`. */
export function markCareer(root: HTMLElement): void {
	const callouts = root.matches(CALLOUTS) ? [root] : Array.from(root.querySelectorAll<HTMLElement>(CALLOUTS));
	for (const callout of callouts) {
		for (const item of Array.from(callout.querySelectorAll<HTMLElement>("li"))) markItem(item);
	}
}

function markItem(item: HTMLElement): void {
	if (item.querySelector(":scope > .career-date")) return;
	const nodes = Array.from(item.childNodes).filter(
		(node) => !(node.nodeType === 1 && MARKERS.some((name) => (node as Element).classList.contains(name))),
	);
	const first = nodes[0];
	if (!first || first.nodeType !== 3) return;
	const match = PERIOD.exec(first.textContent ?? "");
	if (!match) return;
	const doc = item.ownerDocument;
	const date = doc.createElement("span");
	date.className = "career-date";
	date.textContent = match[1];
	const what = doc.createElement("span");
	what.className = "career-what";
	first.textContent = (first.textContent ?? "").slice(match[0].length);
	item.insertBefore(date, first);
	item.insertBefore(what, first);
	for (const node of nodes) what.appendChild(node);
}

/**
 * "> [!timeline]" callouts (the notes index), as the site sets them: a bullet
 * list of writings under an item per year,
 *
 *     - 2026
 *         - 2026-12-11 [title](url) · note
 *             - one line on what it is
 *
 * set the way Forester sets tree headings. The year item reads "2026."
 * (.timeline-year > .taxon); an item that opens with a day reads
 * "12月11日. title" (or, opening with a month, 2026-03, "3月. title") (.timeline-title, the day in .taxon around a <time>),
 * with what follows its last " · " on a line below (.timeline-meta >
 * .timeline-venue), as the site's decorate.py writes them.
 */

const YEAR = /^\s*(\d{4})\s*$/;
const DAY = /^\s*(\d{4})-(\d{2})(?:-(\d{2}))?\s+/;
const VENUE = /\s+·\s+([^·]*?)\s*$/;
/** Obsidian's own markers inside a list item, which stay where they are. */
const MARKERS = ["list-bullet", "list-collapse-indicator"];
const CALLOUT = '.callout[data-callout="timeline"]';

/** Sets every timeline callout in `root`. */
export function markTimeline(root: HTMLElement): void {
	const callouts = root.matches(CALLOUT) ? [root] : Array.from(root.querySelectorAll<HTMLElement>(CALLOUT));
	for (const callout of callouts) {
		for (const item of Array.from(callout.querySelectorAll<HTMLElement>("li"))) markItem(item);
	}
}

const isMarker = (node: Node) =>
	node.nodeType === 1 && MARKERS.some((name) => (node as Element).classList.contains(name));
const isList = (node: Node) => node.nodeType === 1 && ["UL", "OL"].includes((node as Element).tagName);

function markItem(item: HTMLElement): void {
	if (item.querySelector(":scope > .timeline-year, :scope > .timeline-title")) return;
	// The item's own text: its children up to a nested list, markers aside.
	const own: Node[] = [];
	for (const node of Array.from(item.childNodes)) {
		if (isList(node)) break;
		if (!isMarker(node)) own.push(node);
	}
	const first = own.find((node) => !(node.nodeType === 3 && !(node.textContent ?? "").trim()));
	if (!first || first.nodeType !== 3) return;
	const doc = item.ownerDocument;
	const text = first.textContent ?? "";
	const year = YEAR.exec(text);
	if (year && own.length === 1 && Array.from(item.childNodes).some(isList)) {
		const span = doc.createElement("span");
		span.className = "timeline-year";
		const taxon = span.appendChild(doc.createElement("span"));
		taxon.className = "taxon";
		taxon.textContent = `${year[1]}.`;
		item.replaceChild(span, first);
		return;
	}
	const day = DAY.exec(text);
	if (!day) return;
	const [, y, m, d] = day;
	const title = doc.createElement("span");
	title.className = "timeline-title";
	const taxon = title.appendChild(doc.createElement("span"));
	taxon.className = "taxon";
	const time = taxon.appendChild(doc.createElement("time"));
	time.setAttribute("datetime", d ? `${y}-${m}-${d}` : `${y}-${m}`);
	time.textContent = d ? `${Number(m)}月${Number(d)}日` : `${Number(m)}月`;
	taxon.appendChild(doc.createTextNode("."));
	title.appendChild(doc.createTextNode(" "));
	first.textContent = text.slice(day[0].length);
	// The venue: what follows " · " in the last text node of the item's own text.
	let meta: HTMLElement | null = null;
	const last = own[own.length - 1];
	if (last && last.nodeType === 3) {
		const venue = VENUE.exec(last.textContent ?? "");
		if (venue && venue[1]) {
			last.textContent = (last.textContent ?? "").slice(0, venue.index);
			meta = doc.createElement("span");
			meta.className = "timeline-meta";
			const span = meta.appendChild(doc.createElement("span"));
			span.className = "timeline-venue";
			span.textContent = venue[1];
		}
	}
	item.insertBefore(title, first);
	for (const node of own) if (node.textContent !== "" || node.nodeType !== 3) title.appendChild(node);
	if (meta) title.after(meta);
}

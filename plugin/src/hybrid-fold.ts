/**
 * Headings inside an embedded tree's body fold what follows them, as
 * Obsidian's own heading folds do in a note: clicking a heading hides the
 * blocks after it up to the next heading of the same or a higher level, and
 * a folded heading ends with the muted " …" of a collapsed embed.
 *
 * Only the body's own blocks take part. MarkdownRenderer wraps each block in
 * a div, so a heading is a block whose element is, or opens with, h2–h6.
 */

interface FoldOwner {
	registerDomEvent(el: HTMLElement, type: "click" | "keydown", handler: (event: Event) => void): void;
	register(cleanup: () => void): void;
}

function headingOf(block: Element): HTMLElement | null {
	if (/^H[2-6]$/.test(block.tagName)) return block as HTMLElement;
	const first = block.firstElementChild;
	return first && /^H[2-6]$/.test(first.tagName) && block.children.length === 1 ? (first as HTMLElement) : null;
}

export function foldSections(body: HTMLElement, owner: FoldOwner): void {
	const blocks = Array.from(body.children) as HTMLElement[];
	const heads = blocks.map((block) => {
		const heading = headingOf(block);
		return heading ? { heading, level: Number(heading.tagName.slice(1)) } : null;
	});
	if (!heads.some(Boolean)) return;
	const folded = new Set<HTMLElement>();
	const hiddenBefore = new Map<HTMLElement, boolean>(blocks.map((block) => [block, block.hidden]));
	const apply = () => {
		// Levels of the folded headings still open above the current block.
		let foldedAt = Infinity;
		blocks.forEach((block, i) => {
			const head = heads[i];
			if (head && head.level <= foldedAt) foldedAt = Infinity;
			block.hidden = hiddenBefore.get(block)! || foldedAt !== Infinity;
			if (head && foldedAt === Infinity && folded.has(head.heading)) foldedAt = head.level;
			if (head) {
				head.heading.classList.toggle("hybrid-section-folded", folded.has(head.heading));
				head.heading.setAttribute("aria-expanded", String(!folded.has(head.heading)));
			}
		});
	};
	for (const head of heads) {
		if (!head) continue;
		const { heading } = head;
		heading.classList.add("hybrid-section-toggle");
		heading.tabIndex = 0;
		heading.setAttribute("role", "button");
		const flip = () => {
			if (folded.has(heading)) folded.delete(heading);
			else folded.add(heading);
			apply();
		};
		owner.registerDomEvent(heading, "click", (event) => {
			if ((event.target as Element | null)?.closest?.("a, .hybrid-slug, .hybrid-taxon-link")) return;
			event.preventDefault();
			flip();
		});
		owner.registerDomEvent(heading, "keydown", (event) => {
			const key = (event as KeyboardEvent).key;
			if (event.target !== heading || (key !== "Enter" && key !== " ")) return;
			event.preventDefault();
			flip();
		});
	}
	apply();
	owner.register(() => {
		for (const block of blocks) block.hidden = hiddenBefore.get(block)!;
		for (const head of heads) {
			if (!head) continue;
			head.heading.classList.remove("hybrid-section-toggle", "hybrid-section-folded");
			head.heading.removeAttribute("role");
			head.heading.removeAttribute("tabindex");
			head.heading.removeAttribute("aria-expanded");
		}
	});
}

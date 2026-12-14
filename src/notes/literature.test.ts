import { describe, expect, it } from "vitest";
import type { Paper, PaperStatus } from "../types";
import { nextStatusInCycle } from "../types";
import {
	LiteratureNoteManager,
	bodyHasUserContent,
	linkPdf,
	readFrontmatterArxiv,
	setPdfLink,
	insertPdfLine,
	pdfBodyLine,
	readFrontmatterTags,
	withNoteClass,
} from "./literature";
import { makeNote, makeVault } from "../../test/fakes";

const NOTE_CLASS = "citation-graph-note";

/** The note body createNote writes, before the user touches it. */
const scaffold = (opts: { doi?: boolean; arxiv?: boolean; notes?: string } = {}) =>
	`---
title: Attention Is All You Need
doi: 10.1000/xyz
status: unread
---

# Attention Is All You Need

**Authors**: A. Vaswani, N. Shazeer
**Year**: 2017
${opts.doi === false ? "" : "**DOI**: [10.1000/xyz](https://doi.org/10.1000/xyz)"}
${opts.arxiv === false ? "" : "**arXiv**: [1706.03762](https://arxiv.org/abs/1706.03762)"}

## Notes

${opts.notes ?? ""}`;

describe("bodyHasUserContent", () => {
	it("is false for an untouched generated note", () => {
		expect(bodyHasUserContent(scaffold())).toBe(false);
	});

	it("is false when the DOI and arXiv lines are blank", () => {
		expect(bodyHasUserContent(scaffold({ doi: false, arxiv: false }))).toBe(false);
	});

	it("is true for content written under '## Notes'", () => {
		expect(bodyHasUserContent(scaffold({ notes: "Key idea: scaled dot-product attention." }))).toBe(true);
	});

	it("counts a heading the user wrote in place of '## Notes', even when empty", () => {
		// Deliberate: only the exact generated `## Notes` heading is scaffold.
		// Renaming it is itself an act of engagement with the paper, so the
		// note counts as annotated before a word is written under it.
		expect(bodyHasUserContent(scaffold().replace("## Notes", "## Reading log"))).toBe(true);
	});

	it("is true for a custom heading with content under it", () => {
		const body = scaffold({ notes: "Dropped: no code." }).replace("## Notes", "## Reading log");
		expect(bodyHasUserContent(body)).toBe(true);
	});

	it("counts an LLM-written '## Summary' as content", () => {
		const body = scaffold().replace("## Notes", "## Summary\n\nTransformers replace recurrence.\n\n## Notes");
		expect(bodyHasUserContent(body)).toBe(true);
	});

	it("is false when '## Notes' is deleted entirely and nothing written", () => {
		expect(bodyHasUserContent(scaffold().replace("## Notes", ""))).toBe(false);
	});

	it("counts a checkbox list as content", () => {
		expect(bodyHasUserContent(scaffold({ notes: "- [ ] reread section 3" }))).toBe(true);
	});

	it("counts a blockquote as content", () => {
		expect(bodyHasUserContent(scaffold({ notes: "> attention is all you need" }))).toBe(true);
	});

	it("handles a note with no frontmatter at all", () => {
		const body = "# Attention Is All You Need\n\n**Year**: 2017\n\n## Notes\n";
		expect(bodyHasUserContent(body)).toBe(false);
		expect(bodyHasUserContent(body + "\nmy thoughts")).toBe(true);
	});

	it("is false for an untouched note with CRLF line endings", () => {
		expect(bodyHasUserContent(scaffold().replace(/\n/g, "\r\n"))).toBe(false);
	});

	it("is true for a CRLF note carrying notes", () => {
		const body = scaffold({ notes: "solid paper" }).replace(/\n/g, "\r\n");
		expect(bodyHasUserContent(body)).toBe(true);
	});

	it("is false for a title heading with no metadata lines", () => {
		expect(bodyHasUserContent("# Attention Is All You Need\n")).toBe(false);
	});

	it("counts a second '#' heading as content", () => {
		// Only the first `#` heading is the generated title; a second one is
		// something the user wrote.
		expect(bodyHasUserContent("# Attention Is All You Need\n\n# My take\n")).toBe(true);
	});

	it("ignores whitespace-only additions", () => {
		expect(bodyHasUserContent(scaffold({ notes: "   \n\t\n  " }))).toBe(false);
	});

	it("strips frontmatter containing '---' inside a value", () => {
		const body = `---
title: "A --- B"
doi: 10.1000/xyz
---

# A --- B

**Year**: 2017

## Notes
`;
		expect(bodyHasUserContent(body)).toBe(false);
	});
});

describe("readFrontmatterArxiv", () => {
	it("reads a quoted string through unchanged", () => {
		expect(readFrontmatterArxiv({ arxiv: "1706.03762" })).toBe("1706.03762");
	});

	it("stringifies a number, since YAML parses a bare arXiv ID as a float", () => {
		expect(readFrontmatterArxiv({ arxiv: 2108.07909 })).toBe("2108.07909");
	});

	it("returns null for missing, null and empty values", () => {
		expect(readFrontmatterArxiv({})).toBeNull();
		expect(readFrontmatterArxiv({ arxiv: null })).toBeNull();
		expect(readFrontmatterArxiv({ arxiv: "" })).toBeNull();
		expect(readFrontmatterArxiv(undefined)).toBeNull();
		expect(readFrontmatterArxiv(null)).toBeNull();
	});
});

describe("withNoteClass", () => {
	it("writes the status it is given as a class", () => {
		expect(withNoteClass([], "reading")).toEqual([
			NOTE_CLASS,
			"citation-graph-status-reading",
		]);
	});

	it("writes no status class when none is given", () => {
		expect(withNoteClass([])).toEqual([NOTE_CLASS]);
		expect(withNoteClass([], null)).toEqual([NOTE_CLASS]);
	});

	// A paper carries at most one status class, or the stylesheet would apply
	// two labels to the same node and the later rule would win by accident.
	it("replaces a stale status class rather than adding to it", () => {
		expect(withNoteClass(["citation-graph-status-reading"], "read")).toEqual([
			NOTE_CLASS,
			"citation-graph-status-read",
		]);
	});

	it("strips a stale status class when no status is given", () => {
		expect(withNoteClass(["citation-graph-status-reading"])).toEqual([NOTE_CLASS]);
	});

	it("keeps the user's own classes", () => {
		expect(withNoteClass(["citation-graph-status-read", "wide-page"], "abandoned")).toEqual([
			NOTE_CLASS,
			"citation-graph-status-abandoned",
			"wide-page",
		]);
	});

	it("adds the marker class to an adopted note", () => {
		expect(withNoteClass(["wide-page"])).toEqual([NOTE_CLASS, "wide-page"]);
	});

	it("normalizes a string cssclasses value into a list", () => {
		expect(withNoteClass("wide-page")).toEqual([NOTE_CLASS, "wide-page"]);
	});

	it("does not duplicate the marker class", () => {
		expect(withNoteClass([NOTE_CLASS, "wide-page"])).toEqual([NOTE_CLASS, "wide-page"]);
	});

	it("drops empty entries and missing values", () => {
		expect(withNoteClass(["", "  ", "wide-page"])).toEqual([NOTE_CLASS, "wide-page"]);
		expect(withNoteClass(undefined)).toEqual([NOTE_CLASS]);
		expect(withNoteClass(null)).toEqual([NOTE_CLASS]);
	});
});

describe("LiteratureNoteManager.isPaperNote", () => {
	const isPaperNote = (fm: Record<string, unknown> | null): boolean => {
		const note = makeNote({ fm });
		return new LiteratureNoteManager(note.app, "papers").isPaperNote(note.file);
	};

	it("accepts a plugin-created note, whose id fields are present but null", () => {
		expect(
			isPaperNote({
				title: "Attention Is All You Need",
				doi: null,
				arxiv: null,
				citekey: null,
				semantic_scholar_id: null,
			})
		).toBe(true);
	});

	it("accepts an adopted note carrying a real DOI", () => {
		expect(isPaperNote({ title: "A paper", doi: "10.1000/xyz" })).toBe(true);
	});

	it("accepts an adopted note carrying only an arXiv ID", () => {
		expect(isPaperNote({ arxiv: "1706.03762" })).toBe(true);
	});

	it("accepts an adopted note carrying only a citekey", () => {
		expect(isPaperNote({ citekey: "vaswani2017attention" })).toBe(true);
	});

	it("rejects the user's own note, which has no id fields", () => {
		// A regression here stamped a user's note with a status they could not
		// change, and would have wiped a colour they set by hand.
		expect(isPaperNote({ title: "Thesis outline", tags: ["writing"] })).toBe(false);
	});

	it("rejects a note with unrelated frontmatter", () => {
		expect(isPaperNote({ aliases: ["outline"], cssclasses: ["wide-page"] })).toBe(false);
	});

	it("rejects a note with no frontmatter at all", () => {
		expect(isPaperNote(null)).toBe(false);
	});

	it("rejects a note titled like a paper but carrying no ids", () => {
		expect(isPaperNote({ title: "Attention Is All You Need", year: 2017 })).toBe(false);
	});
});

describe("LiteratureNoteManager.getStatus", () => {
	const getStatus = (fm: Record<string, unknown> | null) => {
		const note = makeNote({ fm });
		return new LiteratureNoteManager(note.app, "papers").getStatus(note.file);
	};

	it("reads a stored status", () => {
		expect(getStatus({ status: "reading" })).toBe("reading");
		expect(getStatus({ status: "abandoned" })).toBe("abandoned");
	});

	it("reads legacy 'read: true' as read", () => {
		expect(getStatus({ read: true })).toBe("read");
	});

	it("reads legacy 'read: false' as unread", () => {
		expect(getStatus({ read: false })).toBe("unread");
	});

	it("reads a note with no frontmatter as unread", () => {
		expect(getStatus(null)).toBe("unread");
	});

	it("prefers 'status' over the legacy 'read' field", () => {
		expect(getStatus({ status: "reading", read: true })).toBe("reading");
	});

	it("falls back to the legacy field when 'status' is junk", () => {
		expect(getStatus({ status: "finished", read: true })).toBe("read");
	});
});

describe("LiteratureNoteManager.getTopicStatus", () => {
	const topicOf = (fm: Record<string, unknown> | null) => {
		const note = makeNote({ fm });
		return new LiteratureNoteManager(note.app, "papers").getTopicStatus(note.file);
	};

	it("reads a topic status from one of the user's own notes", () => {
		expect(topicOf({ status: "Exploring" })).toBe("exploring");
	});

	it("is null for a note with no topic status, so its colour is left alone", () => {
		expect(topicOf({ title: "Thesis outline" })).toBeNull();
		expect(topicOf({ status: "draft" })).toBeNull();
		expect(topicOf(null)).toBeNull();
	});

	it("is null for a paper, even one whose status looks like a topic status", () => {
		expect(topicOf({ doi: "10.1000/xyz", status: "exploring" })).toBeNull();
	});
});

describe("LiteratureNoteManager.setTopicStatus", () => {
	it("writes only the status, leaving cssclasses and other fields alone", async () => {
		const note = makeNote({ fm: { tags: ["qml"], cssclasses: ["wide-page"], status: "planned" } });
		await new LiteratureNoteManager(note.app, "papers").setTopicStatus(note.file, "understood");
		expect(note.fm()).toEqual({ tags: ["qml"], cssclasses: ["wide-page"], status: "understood" });
	});
});

describe("LiteratureNoteManager.setStatus", () => {
	it("writes the status and drops the legacy 'read' field", async () => {
		const note = makeNote({ fm: { doi: "10.1000/xyz", read: true } });
		await new LiteratureNoteManager(note.app, "papers").setStatus(note.file, "reading");
		expect(note.fm()).toEqual({
			doi: "10.1000/xyz",
			status: "reading",
			cssclasses: [NOTE_CLASS, "citation-graph-status-reading"],
		});
	});

	// The stored status, never the displayed one: "annotated" is derived from
	// the note body, which processFrontMatter's callback cannot read.
	it("writes the stored status as a class", async () => {
		const note = makeNote({ fm: { doi: "10.1000/xyz" } });
		await new LiteratureNoteManager(note.app, "papers").setStatus(note.file, "read");
		expect(note.fm()?.cssclasses).toEqual([NOTE_CLASS, "citation-graph-status-read"]);
	});

	it("replaces a stale status class and keeps the user's own", async () => {
		const note = makeNote({
			fm: { doi: "10.1000/xyz", cssclasses: ["citation-graph-status-unread", "wide-page"] },
		});
		await new LiteratureNoteManager(note.app, "papers").setStatus(note.file, "read");
		expect(note.fm()?.cssclasses).toEqual([
			NOTE_CLASS,
			"citation-graph-status-read",
			"wide-page",
		]);
	});

	it("gives an adopted note the marker class", async () => {
		const note = makeNote({ fm: { doi: "10.1000/xyz" } });
		await new LiteratureNoteManager(note.app, "papers").setStatus(note.file, "unread");
		expect(note.fm()?.cssclasses).toEqual([NOTE_CLASS, "citation-graph-status-unread"]);
	});

	it("normalizes a string cssclasses value and preserves it", async () => {
		const note = makeNote({ fm: { doi: "10.1000/xyz", cssclasses: "wide-page" } });
		await new LiteratureNoteManager(note.app, "papers").setStatus(note.file, "unread");
		expect(note.fm()?.cssclasses).toEqual([
			NOTE_CLASS,
			"citation-graph-status-unread",
			"wide-page",
		]);
	});
});

describe("LiteratureNoteManager.updateStatus", () => {
	it("hands the callback the stored status and writes its answer", async () => {
		const note = makeNote({ fm: { doi: "10.1000/xyz", status: "reading" } });
		const seen: PaperStatus[] = [];

		const written = await new LiteratureNoteManager(note.app, "papers").updateStatus(
			note.file,
			(current) => {
				seen.push(current);
				return nextStatusInCycle(current);
			},
		);

		expect(seen).toEqual(["reading"]);
		expect(written).toBe("read");
		expect(note.fm()?.status).toBe("read");
	});

	it("reads a note with no status at all as unread", async () => {
		const note = makeNote({ fm: { doi: "10.1000/xyz" } });
		const seen: PaperStatus[] = [];
		await new LiteratureNoteManager(note.app, "papers").updateStatus(note.file, (c) => {
			seen.push(c);
			return c;
		});
		expect(seen).toEqual(["unread"]);
	});

	it("reads the legacy 'read: true' field as read", async () => {
		const note = makeNote({ fm: { doi: "10.1000/xyz", read: true } });
		const seen: PaperStatus[] = [];
		await new LiteratureNoteManager(note.app, "papers").updateStatus(note.file, (c) => {
			seen.push(c);
			return c;
		});
		expect(seen).toEqual(["read"]);
		expect(note.fm()).not.toHaveProperty("read");
	});

	// The regression this exists for: the cycle command used to read the current
	// status from metadataCache, which Obsidian had not refreshed yet, so a
	// second press decided from the status before the first press and the paper
	// never advanced past the same two values.
	it("advances every time, even while the metadata cache lags behind", async () => {
		const note = makeNote({ fm: { doi: "10.1000/xyz", status: "unread" } });
		const manager = new LiteratureNoteManager(note.app, "papers");
		note.freezeCache();

		const seen: PaperStatus[] = [];
		for (let press = 0; press < 3; press++) {
			seen.push(await manager.updateStatus(note.file, nextStatusInCycle));
		}

		expect(seen).toEqual(["reading", "read", "unread"]);
	});
});

describe("LiteratureNoteManager.syncNoteClass", () => {
	it("is a no-op when the note already carries the right classes", async () => {
		const note = makeNote({
			fm: { doi: "10.1000/xyz", cssclasses: [NOTE_CLASS, "citation-graph-status-read"] },
		});
		const changed = await new LiteratureNoteManager(note.app, "papers").syncNoteClass(
			note.file,
			"read",
		);
		expect(changed).toBe(false);
	});

	// The case that makes this method exist: setStatus stored "read", and the
	// note turns out to have notes written in it, so the canvas says so.
	it("upgrades a stored status to the derived one", async () => {
		const note = makeNote({
			fm: { doi: "10.1000/xyz", cssclasses: [NOTE_CLASS, "citation-graph-status-read"] },
		});
		const changed = await new LiteratureNoteManager(note.app, "papers").syncNoteClass(
			note.file,
			"annotated",
		);
		expect(changed).toBe(true);
		expect(note.fm()?.cssclasses).toEqual([
			NOTE_CLASS,
			"citation-graph-status-annotated",
		]);
	});

	it("gives a note with no classes at all the marker and the status", async () => {
		const note = makeNote({ fm: { doi: "10.1000/xyz" } });
		await new LiteratureNoteManager(note.app, "papers").syncNoteClass(note.file, "abandoned");
		expect(note.fm()?.cssclasses).toEqual([
			NOTE_CLASS,
			"citation-graph-status-abandoned",
		]);
	});

	// The regression this exists for: setting a status on a paper that already
	// had notes written in it left the note saying "Reading" while the canvas
	// node was painted green for "Read + notes written". syncNoteClass had
	// compared against the metadata cache, which Obsidian had not yet refreshed
	// after setStatus wrote, decided nothing needed doing, and skipped the
	// write that would have corrected the class.
	it("compares against the note on disk, not the stale metadata cache", async () => {
		const note = makeNote({
			fm: { doi: "10.1000/xyz", cssclasses: [NOTE_CLASS, "citation-graph-status-annotated"] },
		});
		const manager = new LiteratureNoteManager(note.app, "papers");
		note.freezeCache();

		await manager.setStatus(note.file, "reading");
		const changed = await manager.syncNoteClass(note.file, "annotated");

		expect(changed).toBe(true);
		expect(note.fm()?.cssclasses).toEqual([
			NOTE_CLASS,
			"citation-graph-status-annotated",
		]);
	});
});

describe("LiteratureNoteManager.ensureNoteClass", () => {
	it("adds the marker class to an adopted note", async () => {
		const note = makeNote({ fm: { doi: "10.1000/xyz", cssclasses: ["wide-page"] } });
		await new LiteratureNoteManager(note.app, "papers").ensureNoteClass(note.file);
		expect(note.fm()?.cssclasses).toEqual([NOTE_CLASS, "wide-page"]);
	});

	it("leaves a note that already carries it untouched", async () => {
		const note = makeNote({ fm: { doi: "10.1000/xyz", cssclasses: [NOTE_CLASS, "wide-page"] } });
		await new LiteratureNoteManager(note.app, "papers").ensureNoteClass(note.file);
		expect(note.fm()?.cssclasses).toEqual([NOTE_CLASS, "wide-page"]);
	});
});

describe("LiteratureNoteManager.displayStatusFor", () => {
	const displayStatus = (fm: Record<string, unknown>, body: string) => {
		const note = makeNote({ fm, body });
		const manager = new LiteratureNoteManager(note.app, "papers");
		return manager.displayStatusFor(note.file, manager.getStatus(note.file));
	};

	it("leaves 'read' alone on an empty note", async () => {
		expect(await displayStatus({ status: "read" }, scaffold())).toBe("read");
	});

	it("derives 'annotated' from a read note carrying notes", async () => {
		expect(await displayStatus({ status: "read" }, scaffold({ notes: "good" }))).toBe("annotated");
	});

	// "Read + notes written" has to mean both. Deriving it from the body alone
	// labelled papers that had never been opened, because the plugin's own
	// Write summary puts content in the note, and it froze the reading list:
	// cycling a summarised paper never changed what the canvas showed.
	it("leaves an unread note carrying notes unread", async () => {
		expect(await displayStatus({ status: "unread" }, scaffold({ notes: "good" }))).toBe("unread");
	});

	it("leaves a reading note carrying notes on 'reading'", async () => {
		expect(await displayStatus({ status: "reading" }, scaffold({ notes: "good" }))).toBe("reading");
	});

	it("keeps an abandoned note abandoned even when it carries notes", async () => {
		// Notes on an abandoned paper are usually a record of why it was dropped.
		expect(await displayStatus({ status: "abandoned" }, scaffold({ notes: "no code" }))).toBe(
			"abandoned"
		);
	});

	it("leaves 'reading' alone on an empty note", async () => {
		expect(await displayStatus({ status: "reading" }, scaffold())).toBe("reading");
	});
});

describe("createNote folder handling", () => {
	const paper = () => ({
		id: "s2:1",
		title: "Attention Is All You Need",
		authors: ["A. Vaswani"],
		year: 2017,
	}) as unknown as Paper;

	it("writes to the vault root when the folder is empty", async () => {
		const vault = makeVault({});
		const path = await new LiteratureNoteManager(vault.app, "/").createNote(paper());
		expect(path).toBe("Attention Is All You Need.md");
		// The root always exists; creating it would throw in Obsidian.
		expect(vault.createdFolders).toEqual([]);
	});

	it("creates the folder when one is configured", async () => {
		const vault = makeVault({});
		const path = await new LiteratureNoteManager(vault.app, "papers/ml").createNote(paper());
		expect(path).toBe("papers/ml/Attention Is All You Need.md");
		expect(vault.createdFolders).toEqual(["papers", "papers/ml"]);
	});
});

describe("setPdfLink", () => {
	it("writes the link into an empty pdf property", async () => {
		const note = makeNote({ fm: { doi: "10.1000/xyz", pdf: null } });
		expect(await setPdfLink(note.app, note.file, "file:///z/a.pdf")).toBe(true);
		expect(note.fm()?.pdf).toBe("file:///z/a.pdf");
	});

	it("never overwrites a pdf the note already links", async () => {
		const note = makeNote({ fm: { doi: "10.1000/xyz", pdf: "[[mine.pdf]]" } });
		expect(await setPdfLink(note.app, note.file, "file:///z/a.pdf")).toBe(false);
		expect(note.fm()?.pdf).toBe("[[mine.pdf]]");
	});
});

describe("readFrontmatterTags", () => {
	it("reads a list, dropping a leading # and blanks", () => {
		expect(readFrontmatterTags(["#ml", "theory", " ", null])).toEqual(["ml", "theory"]);
	});

	it("reads a comma- or space-separated string", () => {
		expect(readFrontmatterTags("ml, theory #optics")).toEqual(["ml", "theory", "optics"]);
	});

	it("reads a missing or malformed value as no tags", () => {
		expect(readFrontmatterTags(undefined)).toEqual([]);
		expect(readFrontmatterTags({ tag: "ml" })).toEqual([]);
	});
});

describe("LiteratureNoteManager.getTags", () => {
	const tags = (fm: Record<string, unknown> | null): string[] => {
		const note = makeNote({ fm });
		return new LiteratureNoteManager(note.app, "papers").getTags(note.file);
	};

	it("reads every tag in order", () => {
		expect(tags({ doi: "10.1/x", tags: ["optics", "#ml"] })).toEqual(["optics", "ml"]);
	});

	it("is empty for an untagged or frontmatter-less note", () => {
		expect(tags({ doi: "10.1/x", tags: [] })).toEqual([]);
		expect(tags(null)).toEqual([]);
	});
});

describe("linkPdf", () => {
	const note = "papers/A.md";

	it("writes a wikilink to the PDF", async () => {
		const vault = makeVault({ [note]: { fm: { doi: null } } });
		await linkPdf(vault.app, vault.file(note), "PDFs/A (B) (2020).pdf");
		expect(vault.notes.get(note)!.fm!.pdf).toBe("[[PDFs/A (B) (2020).pdf]]");
	});

	it("fills a null placeholder", async () => {
		const vault = makeVault({ [note]: { fm: { pdf: null } } });
		await linkPdf(vault.app, vault.file(note), "x.pdf");
		expect(vault.notes.get(note)!.fm!.pdf).toBe("[[x.pdf]]");
	});

	it("leaves an existing link alone, so repeating it changes nothing", async () => {
		const vault = makeVault({ [note]: { fm: { pdf: "[[mine.pdf]]" } } });
		await linkPdf(vault.app, vault.file(note), "x.pdf");
		await linkPdf(vault.app, vault.file(note), "x.pdf");
		expect(vault.notes.get(note)!.fm!.pdf).toBe("[[mine.pdf]]");
	});
});

describe("PDF line in the note body", () => {
	const body = (opts: { arxiv?: boolean; notes?: string } = {}) =>
		scaffold(opts).replace(/^---[\s\S]*?---\n/, "");

	it("labels a vault PDF as a short wikilink", () => {
		expect(pdfBodyLine("[[PDFs/A (B) (2020).pdf]]")).toBe("**PDF**: [[PDFs/A (B) (2020).pdf|Open PDF]]");
		expect(pdfBodyLine("[[a.pdf|old label]]")).toBe("**PDF**: [[a.pdf|Open PDF]]");
	});

	it("labels a file URL as a markdown link that survives spaces", () => {
		expect(pdfBodyLine("file:///z/My%20Paper.pdf")).toBe("**PDF**: [Open PDF](<file:///z/My%20Paper.pdf>)");
	});

	it("goes right below the arXiv line", () => {
		const lines = insertPdfLine(body(), "[[a.pdf]]")!.split("\n");
		const arxiv = lines.findIndex((l) => l.startsWith("**arXiv**"));
		expect(lines[arxiv + 1]).toBe("**PDF**: [[a.pdf|Open PDF]]");
	});

	it("goes below the last metadata line when there is no arXiv ID", () => {
		const lines = insertPdfLine(body({ arxiv: false }), "[[a.pdf]]")!.split("\n");
		const doi = lines.findIndex((l) => l.startsWith("**DOI**"));
		expect(lines[doi + 1]).toBe("**PDF**: [[a.pdf|Open PDF]]");
	});

	it("ignores metadata-looking lines the user wrote under their notes", () => {
		const out = insertPdfLine(body({ notes: "**Year**: mine" }), "[[a.pdf]]")!;
		expect(out.indexOf("**PDF**")).toBeLessThan(out.indexOf("## Notes"));
	});

	it("adds nothing when the note already has a PDF line or no metadata", () => {
		expect(insertPdfLine(insertPdfLine(body(), "[[a.pdf]]")!, "[[b.pdf]]")).toBeNull();
		expect(insertPdfLine("# Title\n\nmy own text", "[[a.pdf]]")).toBeNull();
	});

	it("setPdfLink writes the line, and adds it to a note whose property came first", async () => {
		const fresh = makeNote({ fm: { pdf: null }, body: body() });
		await setPdfLink(fresh.app, fresh.file, "[[x.pdf]]");
		expect(fresh.body()).toContain("**PDF**: [[x.pdf|Open PDF]]");

		const older = makeNote({ fm: { pdf: "[[mine.pdf]]" }, body: body() });
		await setPdfLink(older.app, older.file, "[[x.pdf]]");
		expect(older.body()).toContain("**PDF**: [[mine.pdf|Open PDF]]");
		await setPdfLink(older.app, older.file, "[[x.pdf]]");
		expect(older.body().match(/\*\*PDF\*\*/g)).toHaveLength(1);
	});
});

describe("bodyHasUserContent and the PDF line", () => {
	it("does not count the generated PDF line as notes", () => {
		const withPdf = insertPdfLine(scaffold(), "[[a.pdf]]")!;
		expect(withPdf).toContain("**PDF**");
		expect(bodyHasUserContent(withPdf)).toBe(false);
	});
});

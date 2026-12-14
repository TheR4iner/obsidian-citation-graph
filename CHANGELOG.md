# Changelog

All notable changes to Citation Graph are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Each released version here is also the body of the matching [GitHub release](https://github.com/TheR4iner/obsidian-citation-graph/releases).

## [Unreleased]

### Added

- Your own notes on a canvas can carry a topic status: *to explore*, *exploring*, *understood* or *parked*, stored in the note's `status` property. Each paints the node in its own colour, set under the new *Topic status colors* settings. Set it with *Topics: set topic status* or from the right-click menu of a note that is not a paper; *Refresh reading status* repaints these notes too. Notes without a topic status keep whatever colour you gave them.

## [0.11.1] - 2026-12-02

### Fixed

- *Papers: add by DOI or arXiv* finds a paper given only its arXiv ID or link when Semantic Scholar and the arXiv API are both unavailable: it now asks OpenAlex, which also supplies the paper's references and citing works. Before, such a paper was reported as not found on any source.
- Papers added from OpenAlex now keep their arXiv ID in the note, so *Download* can fetch the preprint.
- arXiv `html/` links, links with a trailing slash, and links with a query or anchor are now accepted when adding a paper, alongside `abs/` and `pdf/` links.
- A Semantic Scholar API key that the service rejects now raises a notice saying so, once per key, instead of every lookup silently reading as "paper not found".

## [0.11.0] - 2026-11-26

### Added

- *Canvas: search papers* finds papers on the open canvas by title or author. Every match glows while the rest of the canvas fades, choosing a result zooms to it, and closing the search with Escape clears the highlights.
- *Papers: add by DOI or arXiv* now zooms to the paper and makes it flash when the canvas already has it, instead of only saying so.
- Each paper in the *Expand paper* and *Recommend papers* lists links to its arXiv page, or its publisher page through its DOI, so you can look a paper up before adding it.

### Changed

- Downloaded PDFs now go in a subfolder named after the canvas, inside the download folder, so each canvas's papers stay together. PDFs already saved directly in the download folder are still found by *Download* and *Write summary*, and are not moved.

### Fixed

- An abstract containing a very long unbroken string (such as raw markup) no longer makes the *Expand paper* and *Recommend papers* lists scroll sideways.

## [0.10.0] - 2026-10-27

### Added

- A *PDF viewer* setting chooses where PDFs open: in Obsidian, as before, or in your system's default PDF app. With *System default app*, clicking a link to a PDF, its canvas card or its name in the file list opens the file in that app instead of an Obsidian tab. PDFs embedded in a note still show inline.

### Fixed

- *PDFs: download* now saves to the *Default download folder* you set, even on a canvas that has downloaded before. Until now a canvas kept using the folder of its last download, so changing the setting had no effect on it. The folder a canvas remembers is still used when the setting is empty.

## [0.9.0] - 2026-10-22

### Added

- *Canvas: update from collection* adds the references you have put in a canvas's Zotero collection since the canvas was created, so a canvas you have rearranged or annotated no longer has to be rebuilt to catch up. Papers already on the canvas are skipped, nothing on it moves, and the new cards arrive in a *New from Zotero* group beside it, with literature notes and citation arrows to the papers already there. *Relayout* and *Group papers by tag* remove that group again when they rearrange the papers. The closing notice says how many papers were added and how many could not be found on Semantic Scholar.
- *Canvas: group papers by tag* rearranges the open canvas into one labelled group per tag, read from the `tags` frontmatter of each paper note. Groups overlap, so a paper with up to three tags sits inside the groups of exactly its tags. A paper with more tags, or one whose combination of tags no arrangement of rectangles can give a region of its own, goes in a separate group and is named in a notice. Untagged papers go in an *Untagged* group, and arrows, reading-status colours and your own nodes are left as they were. New paper notes start with an empty `tags` list, and *Canvas: relayout* removes the tag groups when it returns the canvas to the timeline.
- A paper's PDF stored in Zotero can now be opened from its note. Whenever papers are added to a canvas, each one is looked up in the Zotero desktop app by DOI, and a PDF Zotero holds for it is linked from the note's `pdf` property (a vault link when the file is inside the vault, a `file://` link otherwise). An existing `pdf` value is never replaced. The new command *PDFs: link from Zotero* runs the check again for every paper on the canvas, for instance after starting Zotero; the setting *Link Zotero PDFs* turns the automatic check off.
- Downloading a PDF now links it from the paper's note, in a `pdf` property, so the file opens straight from the note. A link already there is kept, so downloading again adds nothing.
- A linked PDF, downloaded or found in Zotero, also gets an *Open PDF* link in the note body, below the arXiv line, so it can be opened from the paper's card on the canvas. A note whose `pdf` property was set earlier gets the line the next time a PDF is linked for it, for instance by running *PDFs: link from Zotero*.

### Changed

- Downloaded PDFs no longer keep `#`, `^`, `[` or `]` from the paper's title in their filename, since a link to the file could not contain them. A PDF downloaded earlier under such a name is no longer recognised as downloaded.

## [0.8.0] - 2026-10-07

### Added

- The *Expand paper* window can sort its list by citation count, year, title, or the order the paper cites its references, each ascending or descending. The order in the paper comes from Crossref, so it is available for papers with a DOI whose publisher deposited a reference list; for a paper expanded before this version, run *Papers: expand paper (force refresh)* once to fetch it.

### Fixed

- *Expand paper* no longer saves an incomplete reference list when Semantic Scholar cannot be reached, which used to leave the papers only it knows about missing from every later expand of that paper. The window now says the list may be incomplete, and expanding again later fetches the full list. *Resolve missing citation edges* likewise reports such papers and asks again on its next run.
- Sorting the *Expand paper* window by order in the paper puts nearly every reference in its place. References the publisher deposited without a DOI are now placed by title, and so are those whose deposited DOI belongs to a different paper, which used to put the wrong paper in that slot and the right one at the end.
- A reference that two sources list once with a DOI and once without, such as a book or an arXiv preprint, now appears once in the *Expand paper* window instead of twice.

## [0.7.2] - 2026-10-07

### Changed

- The README, which Obsidian shows on the plugin's page, is now a short overview: what the plugin does, how to start, what to set up, and what it sends where. Everything it used to cover in detail is in the [full guide](https://github.com/TheR4iner/obsidian-citation-graph/blob/main/docs/guide.md).

## [0.7.1] - 2026-10-07

### Fixed

- *Write summary* with the Claude CLI now reads the paper's PDF. The PDF's path was passed in a way the CLI ignores, so the model never saw the file and wrote its summary from the title and metadata alone. The path is now part of the prompt, and the summary is based on the paper's content.

### Changed

- The Claude CLI now runs with only the tools a command needs: reading files, limited to the PDF's own folder, for *Write summary*, and web search for *Recommend papers* when *Search the web* is on. It no longer gets a shell, editing tools or MCP servers, and your own Claude Code settings, permission rules and hooks are not applied to these runs. A PDF carrying hidden instructions for the model can no longer make it read other files on your computer.

### Added

- Release files now carry GitHub build attestations, so you can check that the `main.js`, `manifest.json` and `styles.css` you downloaded were built from this repository by its release workflow (`gh attestation verify main.js --repo TheR4iner/obsidian-citation-graph`).

## [0.7.0] - 2026-10-07

### Changed

- PDFs are now kept in a folder inside your vault, and the plugin reads and writes only vault files. *Download* saves to a vault folder (created if it does not exist, with your folders suggested as you type), and *Write summary* reads PDFs back from it. A download folder you set in an earlier version keeps working if it is inside the vault, even when written as an absolute or `~` path. One outside the vault is refused with a message saying what to do: choose a vault folder in the download dialog or in *Default download folder*, and move the PDFs you already have into it. If you do not want the PDFs committed to git or synced, add the folder to your `.gitignore` or to Obsidian Sync's excluded folders; the README shows how.
- Every Citation Graph setting now appears in Obsidian's settings search.
- Citation Graph now needs Obsidian 1.13.0 or later. Older versions of Obsidian keep receiving 0.6.2.
- The Claude CLI is now found by searching `~/.local/bin` first and then `PATH` when *Claude CLI path* is blank, as before, but a configured path is no longer checked for existence ahead of time. A path to a missing file is reported when *Write summary* or *Recommend papers* runs, with the path it tried.

## [0.6.2] - 2026-10-06

### Fixed

- No change in what the plugin does. Obsidian's community directory showed around three hundred code-quality warnings on this plugin's listing; they came from its automated review not finding the type definitions for Node.js, which the plugin uses to read and write PDFs and to talk to Zotero. The code now points to those definitions itself, so the review checks it as written and the warnings are gone.

## [0.6.1] - 2026-10-06

### Fixed

- *Add paper by DOI or arXiv* now accepts an arXiv ID written with its `arXiv:` prefix (`arXiv:2409.00998`), a `doi:` prefix, an arxiv.org PDF link, and a markdown link copied out of a note. Before, any of these was looked up as if it were a DOI and reported as not found, even for a paper every source knows.
- Adding a paper by DOI or arXiv ID, expanding a paper, and resolving missing edges no longer look frozen while Semantic Scholar is rate limiting. Semantic Scholar sometimes refuses requests for a while, and the plugin waits and retries for up to about a minute before giving up. During that wait these commands showed nothing, so a lookup that was about to succeed looked like one that had failed silently, and running it again only queued a second lookup behind the first. They now keep a notice up with an elapsed-time clock and say when they are waiting out a rate limit, and every such wait is written to the log file.

## [0.6.0] - 2026-09-03

### Changed

- The Claude CLI is now given only the environment it needs. A program started by another normally inherits every variable in it, which meant handing the CLI every key you had exported: your Zotero key, your OpenAI key, anything else in the shell Obsidian was launched from. It now receives `PATH`, `HOME`, the temporary directory and its own `ANTHROPIC_*` and `CLAUDE_*` settings, and nothing else. It is still launched without a shell, so nothing in a prompt or a paper title can become a command, and the path you configure now has to be an absolute path to a file that exists, or the bare name `claude`, rather than being passed through as typed.
- Every path the plugin touches outside your vault is now built and checked in one place, and has to resolve inside a folder you named. A filename that would escape its folder is refused before anything is opened. Paper titles, author names and arXiv IDs all arrive from remote services and end up in filenames, so this is checked rather than assumed.
- The README now says what all of the above means for you, alongside the existing note on which services are contacted.

### Fixed

- Expanding a paper no longer trips OpenAlex's, CrossRef's or arXiv's rate limits. Each of those has a minimum gap the plugin is supposed to leave between requests, and the spacing collapsed whenever two requests were started together: both measured the gap from the same moment, waited the same time, and then fired at the same instant. Expanding any paper that has a DOI does exactly that, asking OpenAlex for its references and the works citing it at once, so the gap was never actually left. Requests are now queued one behind the next.
- A malformed reply from OpenAlex, CrossRef, Zotero or a language model now costs the field it was carrying rather than the whole command. A value of an unexpected type reads as missing, so an expansion or a summary finishes with one field blank instead of stopping partway with an unhelpful error.
- A paper whose CrossRef record dates it only by its print or online publication date now shows that year, rather than no year at all.
- The download window's *Download to* box now fills the width of the dialog, so a long path is readable without scrolling inside a narrow field.

## [0.5.0] - 2026-09-01

### Fixed

- Cycling the reading status of a paper that has a summary or notes in it now works. Such a paper was labelled *Read + notes written* whatever its actual status, so cycling it appeared to do nothing, or to flip between two labels at random. Two separate causes: *Read + notes written* was derived from the note's content alone, which meant the plugin's own *Write summary* silently marked papers as read; and the cycle read the current status from Obsidian's metadata cache, which lags behind writes, so a second press could decide from the status before the first press.
- *Read + notes written* now means both halves: a paper reaches it when it is marked *Read* **and** its note has content of its own. A paper you have never opened is no longer labelled as read because something was written into its note.

### Changed

- Reading status is now drawn entirely from the plugin's stylesheet, so a theme or a CSS snippet can restyle any status without the plugin's help. Nothing looks different: the same labels, the same thicker frame on a paper you have started, the same dashed and faded treatment for an abandoned one. The status reaches the canvas as a `citation-graph-status-*` class on the literature note instead of being inferred from the node's colour, which has two visible consequences. Two statuses sharing a colour now read differently, by their labels, where before they were indistinguishable. And a status you left on *No colour* is now labelled correctly, where before it fell back to "To read".

- **Citation Graph now requires Obsidian 1.7.2 or later.** The manifest previously claimed 1.4.0, which was never true: the settings tab has always needed 1.4.10, deleting a paper has needed 1.6.6, and the reference cache and log file need 1.7.2. On an older Obsidian the plugin failed to load rather than saying why. `versions.json` has been corrected for every past release for the same reason.
- The README now sets out, in one place, every remote service the plugin contacts and what is sent to it, why PDFs live outside your vault, that the `claude` binary is the one already on your machine and nothing is ever downloaded or installed for you, and which features bill to your own account. There is no telemetry of any kind.
- A few buttons and labels now read in sentence case: *Download all*, *Skip these*, *Proceed with all*, and the download picker's *Downloaded* and *No ID yet* badges.

## [0.4.0] - 2026-09-01

### Added

- *Download* now searches arXiv before telling you a paper has no source. A paper added by the DOI of its published version usually carries no arXiv ID, because Semantic Scholar files the preprint and the journal article as two unrelated records, and it used to be greyed out in the download window even when the preprint was sitting on arXiv. Such a paper is now shown as `no ID yet` and stays selectable; selecting it makes the download run look it up, through the arXiv-minted DOI, then OpenAlex's record of where the DOI is hosted, then a title search on arXiv itself. An ID found this way is written into the note's frontmatter, so the next run has it already. A title search hit whose title is not the same paper is rejected rather than downloaded.

### Changed

- Downloading a single paper no longer opens a window to ask which paper. Selecting one node and running *PDFs: download* downloads it, as long as a folder is already known from the canvas's last download or the *Default download path* setting. The picker still appears for several papers, or when no folder has been set yet.
- Reading-status colours, frame widths and the fade on abandoned papers are now defined in the plugin's stylesheet rather than generated in JavaScript, so a theme or a CSS snippet can restyle them. What the plugin generates at runtime is only the mapping from your chosen colours to the statuses they stand for.

### Fixed

- Long-running commands no longer discard work done while they ran. *Resolve missing citation edges*, *Expand paper*, *Recommend papers* and *Write summary* can each spend minutes waiting on Semantic Scholar or a language model, and each used to save a copy of the canvas or note taken before that wait: a node you added, moved or deleted in the meantime was silently reverted, and text typed into a note being summarised was overwritten. Every canvas and note write now re-reads the file and applies its change to what is actually there.
- Removing a paper from the banned list in the settings no longer restores bans added elsewhere while the manager was open.
- Building a canvas from a large collection is much faster in a large vault. Matching each paper against existing notes used to walk every note in the vault twice, once per paper.
- The plugin's log file is written through Obsidian rather than directly to disk, and a failure to write it is now reported in the developer console instead of passing unnoticed.

## [0.3.0] - 2026-09-01

### Added

- **Canvas: resolve missing citation edges**: re-checks every paper on the canvas against the citation sources and draws each edge whose two endpoints are both already present. Nodes are never moved, so hand-placed positions survive, and an edge already drawn is left alone, so the command is safe to re-run. It is the way to fill in arrows a canvas is missing between papers that arrived by separate routes, which *Expand paper* cannot do: it lists an already-present paper with its row disabled. **(force refresh)** re-queries every paper instead of reusing cached reference data. The closing notice reports edges added, papers served from the cache, papers no source had citation data for, and papers carrying no identifier to look up; the titles behind the last two go to `citation-graph.log`.

- Paper pickers now unfold a full abstract on request: rows still show the first 200 characters, and a **Show more** link next to the cut opens the rest in place (**Show less** folds it back). Every picker gains this, so the abstracts in *Expand paper*, *Recommend papers* and the rest can be read without leaving the dialog. An unfolded abstract stays open while you type in the search box or mark a paper uninteresting.

### Changed

- *Add paper by DOI or arXiv ID* no longer asks whether to write an LLM summary once the paper is on the canvas, and no longer suggests configuring an LLM when none is set up. Summarising is a paid call on a paper you may not have decided to read yet, so it now happens only when you ask for it: run *Write summary* from the command palette, or from a paper node's right-click menu.

### Fixed

- *Expand paper* now draws the citation edge for a paper whose metadata came from OpenAlex, arXiv or Crossref rather than Semantic Scholar. Such a paper was added to the canvas as a node and a note, but its arrow to the expanded paper was dropped without a word, so the two sat side by side unconnected.
- *Expand paper* now also connects the expanded paper to papers already on the canvas that cite it or that it cites. Previously an expansion only drew edges to the papers it added in that run, so a reference that arrived on an earlier run stayed unlinked with no way to link it: the picker lists it as already present and will not let you tick it again. Re-running *Expand paper* on a node now fills in its missing arrows.
- A citation edge that cannot be matched to a node is recorded in `citation-graph.log` with both of its endpoints instead of vanishing silently.
- Every canvas command now works on a canvas Obsidian has just created. Such a canvas is an empty file on disk, which the plugin could not read: *Add paper by DOI or arXiv ID*, *Send papers to another canvas* and the rest all failed with `Unexpected end of JSON input`. Adding a paper to a blank canvas now simply adds it, and the commands that need papers say so plainly instead of reporting a parse error. A canvas whose contents are genuinely corrupt still reports an error, now naming the file.
- A canvas populated only with *Add paper by DOI or arXiv ID*, never created from a Zotero collection or tag, is now recognised as a citation graph canvas: it takes its name from the file, so *Send papers to another canvas* and *Sync canvas to Zotero* accept it instead of refusing it.

## [0.2.1] - 2026-08-27

### Added

- The README now shows a canvas rather than only describing one: a close-up of six paper nodes, where the metadata, the status colours and the citation edges are all visible, and a wide shot of the same canvas showing the year-ordered layout.
- A contributing guide, `CONTRIBUTING.md`, covering the branch model, the checks a change has to pass, and what a pull request is expected to bring with it.

## [0.2.0] - 2026-08-27

### Added

- Right-clicking a paper node on a canvas now offers its per-paper commands directly: *Expand paper*, *Set paper status*, *Cycle reading status*, *Download*, *Write summary* and *Delete paper*. With several nodes selected the same entries appear, minus *Expand paper*, and each one says how many papers it will act on. Nodes that are not literature notes get no entries, and every command is still in the command palette.
- **Recommend papers**: describes the current canvas to the same LLM used for summaries, asks which further papers belong on it, and offers the answers in the checkbox list *Expand paper* uses. Accepted papers arrive with notes, nodes and citation edges to the rest of the canvas. A prompt box at invocation replaces the default instructions for one run, and *Include abstracts* there sends abstracts as well as titles, off by default.
- Every suggestion is checked against Semantic Scholar, OpenAlex, arXiv and Crossref before it is offered. A paper no source can find is discarded, as is one whose DOI turns out to belong to a different paper; both counts are reported and the titles go to `citation-graph.log`.
- Web search during recommendations, where the provider has it: the Anthropic API, Google Gemini and the Claude CLI. The OpenAI endpoint used here has no search tool, and the prompt box says so rather than implying otherwise.
- Settings for recommendations: how many papers to ask for, whether to search the web, an output-token cap, and a standing prompt.
- Long-running commands now show a clock and, with the Claude CLI, what the model is doing as it happens: thinking, searching the web for a given query, or writing its answer.

### Changed

- Commands are now grouped in the command palette by a second prefix: **Canvas**, **Papers**, **Reading**, **PDFs** and **Maintenance**. Typing the group name narrows the palette to that group. Existing hotkeys are unaffected.
- The thirteen commands that need an open canvas no longer appear in the command palette while none is open, so the palette stays short when you are reading a note. *Create from collection*, *Create from tag* and *Clear Semantic Scholar cache* are always available. Hotkeys are unaffected and every command is still listed under Settings, Hotkeys.
- Semantic Scholar requests are now retried after 5, 15 and 45 seconds when the service throttles them, with the wait shown in the notice, instead of failing on the spot. With an API key configured, requests are spaced 1 second apart rather than 3.
- The default model for the Anthropic API and the Claude CLI is now `claude-sonnet-5`.
- Clearing the **Collections folder** setting now keeps collection directories at the top of the vault instead of snapping back to `collections`. Leading and trailing slashes are stripped, so `/` and an empty value mean the same thing.

### Fixed

- A Semantic Scholar API key entered in settings now takes effect immediately. It was previously read only when the plugin loaded, so a newly added key did nothing until Obsidian restarted, and commands kept hitting the unauthenticated rate limit. The same applies to the contact email used for OpenAlex and Crossref.
- Answers from the Anthropic API and Google Gemini are no longer truncated when they arrive in several pieces, which happens whenever a response carries tool use or search citations. Summaries were affected as well as recommendations.
- Reading status is drawn correctly again when the status colours are Obsidian presets, which is the default. Every paper previously kept the *To read* label whatever its real status, and abandoned papers lost their dashed, dimmed frame. Only custom `#rrggbb` colours were unaffected.

## [0.1.0] - 2026-08-25

First public release.

### Added

- **Create from collection** and **Create from tag**: build a citation graph canvas from a Zotero collection or an intersection of Zotero tags, with papers resolved through Semantic Scholar, citation edges drawn between any two papers both present, and a literature note per paper.
- **Expand paper**: add a paper's references and citing works, filtered by direction, keyword and year, sorted by citation count, with the new papers optionally pushed to Zotero.
- **Add paper by DOI or arXiv**: add one paper from a DOI, an arXiv ID or a URL containing either, falling back to OpenAlex, arXiv and Crossref when Semantic Scholar does not know it.
- Reading status painted as node colour, in five states: *to read*, *reading*, *read*, *read with notes written*, and *abandoned*. Status lives in the note's `status` frontmatter field, so it follows a paper across canvases. **Set paper status**, **Cycle reading status** and **Refresh reading status** drive it.
- **Write summary**: send a paper's PDF to Anthropic, OpenAI, Google Gemini or a local Claude CLI and write a structured summary into the note, with a progress bar, a per-summary output cap and a batch token budget.
- **Download**: fetch PDFs from arXiv into a configurable directory.
- **Sync canvas to Zotero**, **Send papers to canvas**, **Relayout canvas**, **Delete paper**, and **Clear Semantic Scholar cache**.
- Settings for the collections folder, the Zotero and Semantic Scholar API keys, node size, the five status colours, and the full LLM configuration.

[Unreleased]: https://github.com/TheR4iner/obsidian-citation-graph/compare/0.11.1...HEAD
[0.11.1]: https://github.com/TheR4iner/obsidian-citation-graph/compare/0.11.0...0.11.1
[0.11.0]: https://github.com/TheR4iner/obsidian-citation-graph/compare/0.10.0...0.11.0
[0.10.0]: https://github.com/TheR4iner/obsidian-citation-graph/compare/0.9.0...0.10.0
[0.9.0]: https://github.com/TheR4iner/obsidian-citation-graph/compare/0.8.0...0.9.0
[0.8.0]: https://github.com/TheR4iner/obsidian-citation-graph/compare/0.7.2...0.8.0
[0.7.2]: https://github.com/TheR4iner/obsidian-citation-graph/compare/0.7.1...0.7.2
[0.7.1]: https://github.com/TheR4iner/obsidian-citation-graph/compare/0.7.0...0.7.1
[0.7.0]: https://github.com/TheR4iner/obsidian-citation-graph/compare/0.6.2...0.7.0
[0.6.2]: https://github.com/TheR4iner/obsidian-citation-graph/compare/0.6.1...0.6.2
[0.6.1]: https://github.com/TheR4iner/obsidian-citation-graph/compare/0.6.0...0.6.1
[0.6.0]: https://github.com/TheR4iner/obsidian-citation-graph/compare/0.5.0...0.6.0
[0.5.0]: https://github.com/TheR4iner/obsidian-citation-graph/compare/0.4.0...0.5.0
[0.4.0]: https://github.com/TheR4iner/obsidian-citation-graph/compare/0.3.0...0.4.0
[0.3.0]: https://github.com/TheR4iner/obsidian-citation-graph/compare/0.2.1...0.3.0
[0.2.1]: https://github.com/TheR4iner/obsidian-citation-graph/compare/0.2.0...0.2.1
[0.2.0]: https://github.com/TheR4iner/obsidian-citation-graph/compare/0.1.0...0.2.0
[0.1.0]: https://github.com/TheR4iner/obsidian-citation-graph/releases/tag/0.1.0

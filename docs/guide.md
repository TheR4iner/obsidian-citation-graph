# Citation Graph: full guide

Everything about the plugin in detail. For a short overview, see the [README](../README.md).

## Contents

- [What it does](#what-it-does)
- [Requirements](#requirements)
- [What this plugin sends, reads and costs](#what-this-plugin-sends-reads-and-costs)
- [Quick start](#quick-start)
- [Commands](#commands)
- [How the features behave](#how-the-features-behave)
- [Settings](#settings)
- [Literature notes](#literature-notes)
- [How it works](#how-it-works)
- [Limitations](#limitations)
- [Development](#development)

## What it does

**Build a canvas.** *Create from collection* pulls a Zotero collection; *Create from tag* pulls everything carrying one or more tags (several tags means an intersection, and importer-added tags are hidden unless you ask for them). Papers are resolved through Semantic Scholar, citation edges are drawn between any two papers both present, and each paper gets a literature note with structured frontmatter.

![The same canvas zoomed out to fourteen papers, titles only, with citation edges crossing between them.](images/canvas-overview.png)

Zoomed out, the shape of the literature shows: papers are placed left to right by publication year, and an edge appears wherever one paper on the canvas cites another.

**Grow it.** *Expand paper* finds a paper's references and citing works, filtered by direction, keyword and year, and sorted by citation count, year, title or the order the paper cites them, each ascending or descending. Pick what to add, and notes, nodes and edges appear (with the new papers optionally pushed to Zotero). The same run also links the expanded paper to papers already on the canvas that cite it or that it cites. *Resolve missing citation edges* does that for the whole canvas at once: it re-checks every paper and draws every edge the canvas does not yet have, without moving a single node. *Add paper by DOI or arXiv* adds one paper directly; if Semantic Scholar does not know it, the plugin falls back to OpenAlex, arXiv and Crossref so it still lands with whatever metadata exists.

**Prune it.** Any paper you are offered can be marked uninteresting instead of added, and it is then never offered on that canvas again.

**Read through it.** Every paper carries a reading status painted as its node colour, so a canvas doubles as a reading list: *to read*, *reading*, *read*, *read with notes written*, and *abandoned*. Set them one at a time, cycle them from a hotkey, or repaint a whole canvas at once.

**Fill it in.** Papers added to a canvas are looked up in Zotero by DOI, and a PDF Zotero stores is linked from the note's `pdf` property. *Download* fetches PDFs from arXiv. *Write summary* sends a PDF to Anthropic, OpenAI, Google Gemini, or a local Claude CLI and writes a structured summary into the note, with a progress bar and a token budget you can cap.

**Ask for more.** *Recommend papers* describes the whole canvas to the same LLM and asks what else belongs on it, searching the web where the provider supports it. Every suggestion is checked against a citation database before you see it, so invented papers never reach the picker, and the ones that survive are offered in the same checkbox list *Expand paper* uses.

**Keep it tidy.** *Sync canvas to Zotero* pushes new papers back. *Send papers to canvas* copies or moves papers with their edges between canvases. *Relayout canvas* re-sorts by year, and *Group papers by tag* gathers papers into overlapping labelled groups, one per tag, from their notes' `tags`. *Delete paper* removes the node, its edges and the note together, which Obsidian's own delete does not.

## Requirements

- **Obsidian 1.13.0 or later**, on desktop. The plugin reads Zotero over a local connection and can run the Claude CLI, so it does not run on mobile.
- **Zotero**, running, with the local API enabled: Edit, Settings, Advanced, then tick *"Allow other applications on this computer to communicate with Zotero"*.
- **Better BibTeX** (recommended) for the citekeys used in note filenames and matching.
- For *Write summary* and *Recommend papers*: an API key for Anthropic, OpenAI or Google Gemini, or the Claude CLI installed locally.
- For *Sync canvas to Zotero*: a Zotero API key and user ID from [zotero.org/settings/keys](https://www.zotero.org/settings/keys).

## What this plugin sends, reads and costs

Nothing here happens without you running a command, and nothing is collected about you: the plugin has no telemetry, no analytics and no server of its own.

**Remote services.** Each is contacted only by the command that needs it.

| Service | When | What is sent |
| --- | --- | --- |
| Zotero local API, `localhost:23119` | *Create from collection*, *Update from collection*, *Create from tag*; looking up the PDF of each paper added to a canvas (unless *Link Zotero PDFs* is off) and *PDFs: link from Zotero* | Nothing leaves your machine. The PDF lookup sends each paper's DOI to Zotero |
| `api.semanticscholar.org` | Resolving papers and their citation links | DOIs, arXiv IDs, paper titles |
| `api.openalex.org` | Extra references and citing works when expanding a paper or resolving edges; papers Semantic Scholar cannot resolve; finding an arXiv preprint behind a publisher DOI | DOIs, and your contact email if you set one |
| `api.crossref.org` | Reference lists, and their order, when expanding a paper or resolving edges; papers the above cannot resolve | DOIs, and your contact email if you set one |
| `export.arxiv.org`, `arxiv.org` | arXiv metadata, title search, PDF download | arXiv IDs, paper titles |
| `api.zotero.org` | *Sync canvas to Zotero* | Paper metadata, plus your Zotero API key |
| `api.anthropic.com`, `api.openai.com`, `generativelanguage.googleapis.com` | *Write summary*, *Recommend papers* | The paper's PDF, or the canvas's titles, authors, years and identifiers; abstracts only if you tick *Include abstracts* |

**Your files.** The plugin reads and writes files only inside your vault, through Obsidian's own file API. PDFs live in a vault folder you name: *Download* saves them there and *Write summary* reads them back from it to send to a model. Its log and reference cache live in its plugin folder, inside your vault's configuration directory.

A filename that would leave its folder is refused before anything is written. That check exists because the names are not the plugin's to trust: a paper's title, its authors and its arXiv ID all arrive from a remote service and end up in filenames.

**Keeping PDFs out of version control or sync.** PDFs are large, and you may not want them committed or synced along with your notes. If your vault is a git repository, add the download folder to its `.gitignore`, for example a line reading `Papers/PDFs/`. If you use Obsidian Sync, add the folder under *Excluded folders* in Sync's settings. The plugin works the same either way.

Inside your vault, the plugin reads the list of files to find literature notes by their identifiers and to offer you other canvases. It reads and writes the notes and canvases it manages, and leaves the rest alone.

**A local process.** If you choose the *Claude CLI* provider, *Write summary* and *Recommend papers* run the `claude` binary already installed on your machine. Nothing is downloaded or installed for you, ever. It is the only program the plugin runs, it runs only when you start one of those two commands, and it is constrained four ways:

- **No shell.** The binary is launched directly with an argument list, so nothing in a prompt or a paper title can become a command. The configured path must be an absolute path or the bare name `claude`; when it is blank, `~/.local/bin` (where the official installer puts it) is searched before the rest of `PATH`.
- **A curated environment.** A child process normally inherits every variable in the one that started it, which here would hand a third-party binary every secret you have exported: your Zotero key, your OpenAI key, whatever else is in the shell Obsidian was launched from. It is given what it needs to run and find its own configuration (`PATH`, `HOME`, the temporary directory, `ANTHROPIC_*` and `CLAUDE_*`) and nothing else.
- **Only the tools the command needs.** A PDF is text from a stranger and can carry instructions aimed at the model, so the run is given no shell, no editing tools and no MCP servers. *Write summary* gets one tool, reading files, and starts in the PDF's folder; Claude Code refuses reads outside that folder in this mode, which a test with a planted instruction confirmed. *Recommend papers* gets web search and fetch when *Search the web* is on, and nothing otherwise. Your own Claude Code settings, permission rules and hooks are not loaded for these runs.
- **A time limit.** The run is capped, so a hung CLI cannot sit there indefinitely.

The CLI reads the PDF itself, from its path in your vault folder. Obsidian's plugin directory flags any plugin that can run a program as *Shell execution*, and this provider is why Citation Graph carries that flag. It is kept on purpose: it bills summaries and recommendations to your Claude subscription instead of per call to an API key, and it is the only provider that reports what the model is doing while a long recommendation run is in progress. If you would rather the plugin never run a program, pick one of the API providers; the CLI is then never started.

**Costs.** The plugin is free, and so is everything it needs to build a canvas. *Write summary* and *Recommend papers* are the exception: they call Anthropic, OpenAI or Google under your own account, and those providers bill you per call. Without a key there are no summaries and no recommendations; every other feature works without one.

## Quick start

1. Start Zotero and confirm the local API is enabled (see [Requirements](#requirements)).
2. In Obsidian, run **Citation Graph: Canvas: create from collection** from the command palette and pick a collection. The plugin resolves each paper, writes a literature note, and opens a canvas under `collections/<collection name>/`.
3. Select a node and run **Expand paper** to pull in its references and citing works. Tick what you want; press *Add selected & ban rest* to discard the remainder for good.
4. After a few expansions, run **Canvas: resolve missing citation edges** to draw any arrows the canvas is still missing between papers it already holds.
5. Select a node and press your hotkey for **Cycle reading status** to move it through *to read*, *reading*, *read*. The node's border colour changes to match.

A first run over a large collection takes a few minutes, and a [Semantic Scholar API key](#rate-limits) removes most of that wait.

## Commands

All are in the command palette under `Citation Graph:`, grouped by a second prefix so that typing the group narrows the list: **Canvas**, **Papers**, **Reading**, **Topics**, **PDFs**, **Maintenance**. The rest of this page refers to each command by its short name.

Only three of them work without a canvas open: *Create from collection*, *Create from tag* and *Clear Semantic Scholar cache*. The other twenty are hidden from the palette until a canvas is open, so the list stays short while you are reading a note.

| Command | What it does |
|---|---|
| **Canvas: create from collection** | Builds a canvas from a Zotero collection, into `<collections folder>/<collection name>/` |
| **Canvas: update from collection** | Adds the papers that joined the canvas's Zotero collection since it was built, in a new group beside the canvas, without moving anything. See [Updating from the collection](#updating-from-the-collection) |
| **Canvas: create from tag** | Builds a canvas from an intersection of Zotero tags, into a folder named after the tags |
| **Canvas: relayout** | Re-sorts nodes chronologically, discarding manual positions, tag groups and *New from Zotero* groups |
| **Canvas: group papers by tag** | Arranges papers into overlapping labelled groups, one per tag, discarding manual positions. See [Grouping by tag](#grouping-by-tag) |
| **Canvas: resolve missing citation edges** | Re-checks every paper on the canvas and draws the edges it is missing; **(force refresh)** bypasses the local cache |
| **Canvas: sync to Zotero** | Pushes the canvas's papers back to a Zotero collection |
| **Canvas: send papers to another canvas** | Copies or moves papers, with their edges, to another canvas |
| **Canvas: search papers** | Highlights every paper whose title or authors match what you type. See [Searching the canvas](#searching-the-canvas) |
| **Papers: expand paper** | Adds a paper's references and citing works; **(force refresh)** bypasses the local cache |
| **Papers: add by DOI or arXiv** | Adds one paper from a DOI, an arXiv ID, or a URL containing either |
| **Papers: recommend papers** | Asks the LLM which papers would fit this canvas, verifies them, and adds the ones you pick |
| **Papers: delete paper** | Deletes the node, its edges and the literature note together |
| **Reading: set paper status** | Sets the selected papers to *to read*, *reading*, *read*, or *abandoned* |
| **Reading: cycle reading status** | Advances the selection one step through *to read*, *reading*, *read*. Good on a hotkey |
| **Reading: refresh reading status** | Repaints every paper on the canvas from its note, and every note with a topic status |
| **Topics: set topic status** | Sets the selected notes that are not papers to *to explore*, *exploring*, *understood* or *parked*. See [Topic status](#topic-status) |
| **PDFs: download** | Fetches PDFs for papers on the canvas and links each from its paper note |
| **PDFs: link from Zotero** | Looks every paper on the canvas up in Zotero by DOI and links the PDF Zotero stores from its note. See [Zotero PDF links](#zotero-pdf-links) |
| **PDFs: write summary** | Writes an LLM summary into the note under `## Summary` |
| **Maintenance: clear Semantic Scholar cache** | Drops cached reference data if you suspect it is stale |

Commands that act on papers take the current canvas selection, and fall back to a fuzzy picker when nothing is selected. Renaming a command does not change its ID, so any hotkey you had assigned still works; a hotkey for a canvas command does nothing while no canvas is open, and every command stays listed under Settings, Hotkeys either way.

### On the canvas

Right-clicking a paper node offers the per-paper commands directly: *Expand paper*, *Set paper status*, *Cycle reading status*, *Download*, *Write summary* and *Delete paper*. Right-clicking with several nodes selected offers the same entries minus *Expand paper*, which acts on one paper at a time, and each entry names how many papers it will touch. Nodes that are not literature notes get one entry, *Set topic status*. Every command remains in the palette regardless.

## How the features behave

### Reading status

<table>
<tr>
<td align="center"><img src="images/status-to-read.png" alt="A paper node with no border colour, labelled To read" width="200"></td>
<td align="center"><img src="images/status-reading.png" alt="A paper node with a yellow border, labelled Reading" width="200"></td>
<td align="center"><img src="images/status-read.png" alt="A paper node with a cyan border, labelled Read" width="200"></td>
<td align="center"><img src="images/status-abandoned.png" alt="A paper node with a dashed red border, dimmed, labelled Abandoned" width="200"></td>
</tr>
<tr>
<td align="center"><b>To read</b></td>
<td align="center"><b>Reading</b></td>
<td align="center"><b>Read</b></td>
<td align="center"><b>Abandoned</b></td>
</tr>
</table>

The same paper in four of the five states, at the default colours. The fifth, *Read + notes written*, is green and appears once a paper marked *Read* has content of its own in the note.

**Status lives in the note**, in a `status` frontmatter field, so it follows a paper across every canvas it appears on and is queryable from Dataview. Notes predating this feature carry `read: true` and are treated as *read* until their status is next set.

**"Read + notes written" is derived, not stored.** A paper reaches it when it is marked *Read* **and** its note contains anything beyond the generated template: your own prose, an added heading, a checklist, or a summary from *Write summary*. Both halves are required, so a paper you have not read yet is never labelled as read, however much has been written into its note. It is absent from the status picker for the same reason it exists at all, and it is why *Refresh reading status* exists: writing notes into a paper you have already read changes its appearance with no command involved.

### Topic status

**Your own notes can be coloured too.** A note on a canvas that is not a paper (it has no `doi`, `arxiv`, `citekey` or `semantic_scholar_id` field) becomes a topic note once its `status` frontmatter field holds `planned`, `exploring`, `understood` or `parked`, labelled *To explore*, *Exploring*, *Understood* and *Parked*. Set it with *Topics: set topic status*, from the right-click menu, or by typing it into the note's properties. This suits a canvas of topic notes that tracks a learning path rather than a reading list.

**Only the node colour changes.** Topic notes get no label, frame or cssclass, and a note without a topic status is left exactly as it is, including any colour you set on its node by hand. A status typed into the note by hand shows on the canvas the next time *Refresh reading status* runs.

### Updating from the collection

A canvas made with *Create from collection* remembers its collection. After adding references to that collection in Zotero, **Update from collection** brings just the new ones onto the canvas, so a canvas you have rearranged and annotated never has to be rebuilt.

- **Only papers not already on the canvas are added.** A paper counts as present when the canvas has a node for it or a literature note with the same DOI, arXiv ID or Semantic Scholar ID, so a paper you added by DOI or by expanding another one is not added twice. Removing a paper from the canvas and running the command again brings it back.
- **Nothing on the canvas moves.** The new cards go into one group labelled *New from Zotero* with the date, placed to the right of everything else, in a grid ordered by year. Your cards, your own nodes, reading-status colours and tag groups are left exactly as they were; drag the new cards where you want them, or run *Group papers by tag* or *Relayout* if you want the whole canvas rearranged. Both remove the *New from Zotero* group, since its papers move out of it.
- **Citation arrows are drawn** between the new papers and the ones already there, in both directions, and among the new papers themselves.
- **Each new paper gets a literature note** in the canvas's folder, as on creation. A note that already exists for the paper is reused.

The closing notice says how many papers were added and how many arrows drawn, how many could not be found on Semantic Scholar (they are still added, from Zotero's metadata, but without arrows) and how many were skipped for having neither a DOI nor an arXiv ID. A canvas built from tags or by hand has no collection to update from; the command says so and changes nothing. Zotero must be running, as for *Create from collection*.

### Grouping by tag

Paper notes carry ordinary Obsidian tags in their `tags` frontmatter, which new notes get as an empty list ready to fill. *Group papers by tag* reads them and rearranges the canvas into one labelled group per tag. Papers with no tag go in a separate *Untagged* group.

- **A paper with several tags sits where their groups overlap.** Obsidian counts a card as belonging to every group whose rectangle contains it, so a paper tagged `#optics` and `#ml` is placed inside both the *#optics* and the *#ml* rectangle, and outside every group whose tag it does not have. Each paper stays a single card, so its citation arrows are untouched.
- **At most three tags per paper.** A paper with more is not placed by tag: it goes in a *Too many tags* group, and a notice that stays until you dismiss it names it. Trim its tags and run the command again.
- **Not every mix of tags can be drawn with rectangles.** With many tags sharing papers, there may be no way to place the rectangles so that every combination gets a region of its own; the number of regions rectangles can form grows more slowly than the number of three-tag combinations. The command searches for the placement that fits as many papers as it can. A paper whose exact combination still has no region goes in a *Tag combination not drawable* group, and a notice names it. A paper is never placed inside a group whose tag it lacks. Tags that never share a paper are drawn apart from each other, so the search only has to untangle tags that actually overlap.
- **Inside each region**, papers keep the left-to-right order they had, so a canvas laid out by year stays in publication order, filled column by column into a roughly square grid.
- **Arrows, reading-status colours and labels are kept**, because the cards are moved rather than recreated.
- **Your own nodes stay put**: text cards, links, notes that are not papers, and groups you drew yourself. The tag groups start where the papers' top-left corner was, so they can end up over your own nodes.
- **Running it again** replaces the groups it drew last time and gives the same layout for the same tags, so retag papers and re-run freely. *Relayout* goes back to the timeline and removes the tag groups.

Tags are matched without regard to case, as Obsidian does, and only the frontmatter `tags` are read, not inline `#tags` in the note body.

### Reading an abstract in the picker

Each picker row shows the first 200 characters of the paper's abstract, followed by a **Show more** link when there is more to read. It unfolds the full abstract in place, and **Show less** folds it back. Unfolded abstracts stay open while you search, filter by year or ban a row, so deciding on a paper never means closing the dialog.

Each row also links to the paper's page, opened in your browser: its arXiv abstract page when the paper has an arXiv ID, else its DOI (the publisher's page), else its OpenAlex or Semantic Scholar record. Papers that came from OpenAlex or Crossref, because Semantic Scholar was unreachable, carry no arXiv ID, so they link by DOI.

### Marking papers uninteresting

Every row in the *Expand paper* and *Recommend papers* pickers carries a small cross button that marks that paper uninteresting rather than adding it. **Add selected & ban rest** does the same in bulk: it adds what you ticked and marks everything else in the list. Banned papers are filtered out of every later picker for that canvas, so a paper you have already rejected does not keep reappearing each time you expand a neighbour.

The list lives in the canvas file, so it travels with the canvas. Review it, or put a paper back in circulation, under Settings, [Banned papers](#banned-papers).

### Write summary

**Write summary finds the PDF** by looking for `Title (Author) (Year).pdf` in the canvas's subfolder of its last download folder and of the default download folder, and then directly in those folders (where PDFs were saved before per-canvas subfolders), and offers to download it if it is missing, arXiv lookup included. It warns before summarising anything over ten pages, and asks whether to append or replace when a `## Summary` section already exists. It runs only when you ask for it: adding a paper to a canvas never starts a summary on its own.

### Download

**Download** saves as `Title (FirstAuthor) (Year).pdf` in a subfolder named after the canvas, inside the download folder you choose, so each canvas's PDFs stay together. For example, with the folder `Papers/PDFs`, papers from `Transformers.canvas` go in `Papers/PDFs/Transformers`. Both folders are created if they do not exist. With exactly one paper selected and a download folder already known (the *Default download folder* setting, or else the canvas's last one), it downloads straight away; otherwise it opens a picker where you choose the papers and the folder, with your vault's folders suggested as you type. Papers already in the canvas's subfolder, or directly in the download folder, are marked `downloaded` and left unchecked.

**Each downloaded PDF is linked from its paper note**, as a `pdf` frontmatter property holding a wikilink such as `pdf: "[[Papers/PDFs/Title (Author) (Year).pdf]]"`, so the file opens from the note and Obsidian keeps the link current if you move or rename it. A `pdf` value already in the note is left as it is, so downloading again never adds a second link and never replaces one you set yourself. The note body also gets an *Open PDF* link to the same file, which shows on the paper's canvas card. See [Literature notes](#literature-notes). The same happens when *Write summary* downloads a missing PDF. Characters a wikilink cannot carry (`#`, `^`, `[`, `]`) are left out of the filename.

Versions before 0.7.0 saved PDFs anywhere on disk. A stored folder that points inside the vault, even written as an absolute or `~` path, keeps working. One that points outside it is refused with a message: pick a vault folder and move the PDFs you already have into it.

**arXiv is always checked before a paper is called unavailable.** A paper added by the DOI of its published version usually has no arXiv ID recorded, because Semantic Scholar files the preprint and the journal article as two unrelated records; the preprint is on arXiv all the same. Such a paper is marked `no ID yet` and left unticked, so a large canvas does not open with dozens of lookups queued, but it stays selectable. Selecting it makes the download run look the paper up: first through the arXiv-minted DOI, then through OpenAlex's record of where the DOI is hosted, then by searching arXiv for the exact title. Any ID found is written into the note's frontmatter, so the next run needs no lookup.

Only arXiv ships configured, so a paper with no arXiv version cannot be fetched. Adding a source is a code change: see [Adding a PDF download source](#adding-a-pdf-download-source).

### Zotero PDF links

**Each paper added to a canvas is looked up in Zotero by its DOI**, whether it arrives from a collection, a tag, *Expand paper*, *Add paper by DOI or arXiv* or *Recommend papers*. When Zotero holds the paper and its best attachment (the one Zotero itself opens first, a PDF when there is one) is a PDF present on this computer, the note's `pdf` property gets a link to it: a wikilink when Zotero's file sits inside the vault, otherwise a `file://` link that opens in your system's PDF viewer. A `pdf` value already in the note is never replaced, so a link you set yourself, or one an earlier run wrote, stays.

The search covers your personal library and every group library. Only a file on this computer whose name ends in `.pdf` is linked, never one on a network share. Papers without a DOI are skipped, and so is a PDF that Zotero lists but has not downloaded (for instance when file sync downloads on demand). If Zotero is not running, one notice says so and the papers are added all the same; run **PDFs: link from Zotero** later to check the whole canvas again. Turn the automatic check off with *Link Zotero PDFs* under Settings, Zotero; the command still works.

### Recommend papers

**Recommend papers** sends every paper's title, authors, year and identifiers, and nothing else, unless you tick *Include abstracts* in the prompt box. Abstracts cost roughly 250 extra input tokens per paper and, on a large canvas, tend to crowd out the titles, so leave them off unless a run has been giving vague suggestions. The prompt box overrides the *Recommendation prompt* setting for one run; the canvas listing and the required JSON reply format are appended by the plugin either way, so a custom prompt cannot break parsing. Suggestions that no citation source can find are discarded, as are ones whose DOI turns out to belong to a different paper: the count of each is reported, and the titles go to `citation-graph.log`.

**A recommendation run takes minutes, and says so while it works.** The notice carries a running clock, so a long wait is visibly a wait rather than a hang. With the Claude CLI it also names what the model is doing as it happens, reading its event stream: thinking, searching the web for a given query, or writing the answer. The API providers are reached through Obsidian's `requestUrl`, which returns a response whole and cannot stream, so there the clock is all there is.

### Resolving citation edges

**Resolve missing citation edges** walks every paper on the canvas, asks the citation sources for its references and citing works, and draws each edge whose two endpoints are both already on the canvas. Nodes are never moved: only the edge list is rewritten, so hand-placed positions survive. It is the canvas-wide version of what *Expand paper* does for one paper, and the way to fill in edges a canvas is missing, because *Expand paper* cannot reach a pair of papers that arrived by separate routes: it lists an already-present paper with its row disabled.

Reach for it after a stretch of adding papers one at a time, after *Send papers to canvas*, or when two papers you know are connected sit side by side with no arrow between them. It is safe to re-run: an edge already drawn is left alone.

Cached reference data is reused, so a second run over the same canvas is nearly instant. **(force refresh)** ignores the cache and re-queries every paper, which is what to use when the cached answer looks wrong or predates a paper you expect to be cited by. A full refresh is one round of requests per paper, so on a large canvas it is slow without a Semantic Scholar API key. See [Rate limits](#rate-limits).

The closing notice reports how many edges were added, how many papers came from the cache, how many returned no citation data at all, how many came back incomplete because a citation source could not be reached, and how many carry no DOI, arXiv ID or Semantic Scholar ID to look up. Incomplete results are used for this run but not cached, so the next run asks again. The titles behind the last three counts go to `citation-graph.log`.

### Rate limits

**Semantic Scholar rate limits are retried, not swallowed.** Verification is one request per suggestion against a service that allows roughly 100 every 5 minutes without an API key, so ten suggestions take about half a minute and can be throttled anyway. A refused request is retried after 5, 15 and 45 seconds, and the notice says so while it waits. When *Expand paper* still cannot reach Semantic Scholar, it shows the references OpenAlex and Crossref found, says the list may be missing papers, and does not cache it, so expanding again later fetches the full list. If it is still refused, verification stops and reports the remaining suggestions as *never checked* rather than discarding them as nonexistent. An API key raises the ceiling and cuts the spacing between requests from 3 seconds to 1, and takes effect as soon as you enter it.

### Searching the canvas

**Search papers** lists the papers on the open canvas whose title or author names contain every word you type, ignoring case and accents. While you type, the matches glow on the canvas and every other node fades. Choosing a result zooms to it and keeps the highlights; closing the search without choosing (Escape) clears them, so running the search and pressing Escape is how you remove old highlights.

**Adding a paper that is already there.** When *Add by DOI or arXiv* finds the paper on the canvas, it zooms to the existing node and makes it pulse a few times instead of adding a copy.

### Send papers to canvas

**Send papers to canvas** carries an edge over whenever both its endpoints exist on the target. It does not go looking for new ones: run *Resolve missing citation edges* on the target for that.

## Settings

Every setting is indexed by Obsidian's settings search. The settings tab presents these in the order below. Only **Collections folder** sits above the first heading; every other section name here is a heading in the tab.

### General

| Setting | Description | Default |
|---|---|---|
| **Collections folder** | Root folder for canvases. Each canvas gets a subdirectory holding the canvas and its literature notes. Leave empty to use the vault root | `collections` |

### Zotero

| Setting | Description | Default |
|---|---|---|
| **Zotero API key** | Needed only for *Sync canvas to Zotero* | |
| **Zotero user ID** | Numeric ID shown at zotero.org, Settings, Security, Applications | |
| **Link Zotero PDFs** | Look papers added to a canvas up in Zotero by DOI and link the PDF Zotero stores from the note's `pdf` property. See [Zotero PDF links](#zotero-pdf-links) | On |

Reading a collection and linking its PDFs need neither: that goes through Zotero's local API, which is unauthenticated.

### Semantic Scholar

| Setting | Description | Default |
|---|---|---|
| **API key (optional)** | Raises the rate limit and cuts the spacing between requests from 3 seconds to 1. See [Rate limits](#rate-limits) | |
| **Reference cache** | Shows how many papers are cached, with a button to clear them. Same effect as *Clear Semantic Scholar cache* | |

### Supplementary citation sources

Queried alongside Semantic Scholar so a paper it does not know, or references it has not indexed, still turn up.

| Setting | Description | Default |
|---|---|---|
| **OpenAlex** | Query OpenAlex for metadata and citations | On |
| **CrossRef** | Query Crossref for publisher metadata; references only, and only where the publisher deposited them. Also the only source of the order a paper cites its references, which *Expand paper* can sort by | On |
| **Email for polite access** | Sent to OpenAlex and Crossref, which grant better rate limits to identified callers. Recommended | |

### Canvas

| Setting | Description | Default |
|---|---|---|
| **Node width** | Canvas node width in pixels | 600 |
| **Node height** | Canvas node height in pixels | 800 |

### Reading status colours

| Setting | Description | Default |
|---|---|---|
| **To read** | Node colour for papers not started | No colour |
| **Reading** | Node colour for papers in progress | Yellow |
| **Read** | Node colour for papers finished but not written up | Cyan |
| **Read + notes written** | Node colour applied automatically to a paper marked *Read* whose note has content of its own | Green |
| **Abandoned** | Node colour for papers you decided not to finish; also dimmed with a dashed border | Red |

See [How status colours are drawn](#how-status-colours-are-drawn) below.

### Topic status colours

| Setting | Description | Default |
|---|---|---|
| **To explore** | Node colour for topics you mean to study (`planned`) | No colour |
| **Exploring** | Node colour for topics you are studying now (`exploring`) | Yellow |
| **Understood** | Node colour for topics you have worked through (`understood`) | Green |
| **Parked** | Node colour for topics set aside for now (`parked`) | Red |

### Summaries

| Setting | Description | Default |
|---|---|---|
| **Provider** | Anthropic API, OpenAI API, Google Gemini API, or the local Claude CLI | Claude CLI |
| **Claude CLI path** | Claude CLI only. Blank auto-detects `~/.local/bin/claude`, then `claude` on Obsidian's PATH | |
| **API key** | For the selected provider; not needed for Claude CLI | |
| **Model** | Overrides the provider default (`claude-sonnet-5`, `gpt-4o`, `gemini-2.5-flash`) | |
| **Max output tokens** | Cap per summary, controlling length and cost | 1024 |
| **Batch token budget** | Stops a batch once this many tokens are spent; 0 is unlimited. Not tracked for Claude CLI | 0 |
| **Summary prompt** | Replaces the built-in prompt. Supports `{title}`, `{authors}`, `{year}`; the PDF is attached automatically | |

The provider chosen here is also the one *Recommend papers* uses.

### Recommendations

| Setting | Description | Default |
|---|---|---|
| **Papers to suggest** | How many papers *Recommend papers* asks for per run | 10 |
| **Search the web** | Lets the model search while recommending. Supported by the Anthropic API, Gemini and the Claude CLI; the OpenAI endpoint used here has no search tool | On |
| **Max output tokens** | Cap per recommendation reply. A truncated reply cannot be read back, so this is higher than the summary cap | 4096 |
| **Recommendation prompt** | Standing instructions for *Recommend papers*. The command's own prompt box overrides it for a single run | |

### Download

| Setting | Description | Default |
|---|---|---|
| **Default download folder** | Vault folder where PDFs are saved, each canvas's in a subfolder named after it, and where *Write summary* looks for them. To keep PDFs out of git or Obsidian Sync, see [Keeping PDFs out of version control or sync](#what-this-plugin-sends-reads-and-costs). It takes precedence over the folder a canvas remembers from its last download | |
| **PDF viewer** | Where a PDF in the vault opens when you click a link to it, its canvas card or its name in the file list: *Obsidian* or *System default app*, the program your computer opens PDFs with. It applies to every PDF in the vault; PDFs embedded in a note still show inline | Obsidian |

### Banned papers

| Setting | Description | Default |
|---|---|---|
| **Manage banned papers** | Opens a per-canvas list of the papers you marked uninteresting, searchable, with a button to take one off the list so it is offered again | |

### How status colours are drawn

The colour is applied to the node's **border only**, a 3px frame at full strength with Obsidian's tinted interior removed, and the status is spelled out along the bottom edge in the same colour (pictured under [Reading status](#reading-status)). Obsidian's default treatment (a 1px border at 40% opacity plus a 7% wash) is too weak to separate similar colours and tints the note's text for no benefit; at full strength on the border alone, the closest pair of statuses is roughly three times easier to tell apart.

Colour and label are drawn from different places. The colour lives on the canvas node, where Obsidian renders it; the label, the thicker frame and the fade on an abandoned paper come from a `citation-graph-status-*` class the plugin writes into the note, which `styles.css` styles. So two statuses sharing a colour still read differently, by their labels, though the settings tab points the clash out because the colours themselves stop carrying meaning. It also means a CSS snippet can restyle any status without touching the plugin.

Each colour is one of Obsidian's six presets, *No colour*, or a custom `#rrggbb` value. Presets follow your theme's `--color-*` variables; a hex value is fixed and will not adapt between light and dark mode, which is the trade-off for matching a theme that does not define those variables.

Notes on a canvas that are not papers are left alone entirely: they keep your colour, get no label, and the status commands skip them. A note counts as a paper when its frontmatter carries any of `doi`, `arxiv`, `citekey` or `semantic_scholar_id`.

## Literature notes

```yaml
---
title: "Attention Is All You Need"
authors: ["Ashish Vaswani", "Noam Shazeer", "Niki Parmar"]
year: 2017
doi: "10.48550/arXiv.1706.03762"
arxiv: "1706.03762"
citekey: "vaswani2017attention"
semantic_scholar_id: "204e3073870fae3d05bcbc2f6a8e263d9b72e776"
pdf: "[[Papers/PDFs/Attention Is All You Need (Ashish Vaswani) (2017).pdf]]"
status: unread
tags: []
cssclasses:
  - citation-graph-note
  - citation-graph-status-unread
---
```

The body carries a title heading, an author/year/DOI/arXiv block (plus an *Open PDF* link once the PDF is known), a `## Summary` section written by *Write summary*, and a `## Notes` section for you.

`pdf` is added once the paper's PDF is known: when it is downloaded (see [Download](#download)) or found in Zotero (see [Zotero PDF links](#zotero-pdf-links)). The plugin only ever fills it when empty. Whenever it links a PDF, it also adds a `**PDF**: Open PDF` line to the body, below the arXiv line, linking the same file, so the PDF opens from the note and from its card on the canvas, which does not show properties. A note that already has a PDF line, or whose author/year/DOI/arXiv block you removed, is left alone, and the line never makes a paper count as *Read + notes written*.

`status` holds one of `unread`, `reading`, `read` or `abandoned`, which the interface labels *To read*, *Reading*, *Read* and *Abandoned*. *Read + notes written* has no stored value: it is derived, from `read` plus content in the note's body.

`tags` is yours: the plugin never writes to it after creating the note. *Group papers by tag* places each paper in the overlap of its tags' groups, and accepts at most three tags per paper.

`cssclasses` carries `citation-graph-note`, which marks the note as a paper, and one `citation-graph-status-*` class the canvas styling reads. Both are rewritten whenever the plugin paints a canvas, so edit `status` rather than the class; any classes of your own are left where they are.

## How it works

The **Zotero local API** on `localhost:23119` reads collections and items and finds each paper's stored PDF, needing no authentication. **Semantic Scholar** resolves papers by DOI or arXiv ID and supplies citation relationships; **OpenAlex**, **arXiv** and **Crossref** cover papers it does not know. The **Zotero Web API** writes papers back and needs your API key. For summaries, Anthropic and Google take the PDF natively while OpenAI receives it as a file attachment.

## Limitations

- Papers with neither a DOI nor an arXiv ID cannot be resolved, and are skipped.
- Citation edges are drawn only between papers both present on the canvas.
- *Expand paper* and *Add paper by DOI or arXiv* resolve only the edges incident to the paper they act on. An edge between two *other* papers on the canvas needs *Resolve missing citation edges*. See [Resolving citation edges](#resolving-citation-edges).
- A first run over a large collection takes minutes without a Semantic Scholar API key. See [Rate limits](#rate-limits).
- Only arXiv is configured as a PDF source, so *Download* and *Write summary* cannot reach a paper that has no arXiv version. See [Download](#download).
- Finding the arXiv preprint behind a publisher DOI costs a rate-limited request or two per paper, so a batch of papers with no recorded arXiv ID takes noticeably longer than one where the IDs are known.
- Sorting *Expand paper* by order in the paper needs the paper to have a DOI, the **CrossRef** setting on, and a publisher that deposited its reference list. Each Crossref entry is matched to a paper by its title as well as its DOI, so entries without a DOI still get a position, and an entry whose deposited DOI belongs to a different paper is placed on the paper its text names. Entries that give neither a DOI nor a title (some cite only a conference name) leave their paper without a position, and those papers and all citing works go last. Results cached by an earlier version carry no positions; run **Papers: expand paper (force refresh)** once for that paper.
- *Recommend papers* drops any suggestion no citation source can identify, so a genuinely obscure paper the model knows about may still be lost.
- Live progress during a recommendation run needs the Claude CLI; the API providers report elapsed time alone.

## Development

```bash
git clone https://github.com/TheR4iner/obsidian-citation-graph.git
cd obsidian-citation-graph
npm install
npm run build      # type-check, test, bundle
npm run dev        # rebuild on change
npm test           # tests alone
npm run test:watch
```

Copy `main.js`, `manifest.json` and `styles.css` into `.obsidian/plugins/citation-graph/` to try a build in your vault.

Tests run under [vitest](https://vitest.dev) over the plugin's pure logic: reading-status parsing and derivation, canvas colour validation, note-body inspection, canvas node IDs, summary placement, the download path's source selection and failure reporting, LLM request building, recommendation parsing and verification, and progress-notice formatting. `npm run build` runs them before bundling, so a failing test blocks a release. `obsidian` is a types-only dependency, so `vitest.config.mts` aliases it to a stub in `test/` at runtime while type-checking still uses the real declarations.

`npm install` also points `core.hooksPath` at `.githooks/`. Those hooks do nothing in a plain checkout; see `.githooks/README.md`.

### Adding a PDF download source

The download path is written against the `DownloadFallback` interface in `src/api/download-fallback.ts`. A build ships at most one fallback, returned by `getDownloadFallback()` in `src/api/fallback-source.ts`, which returns `null` here. Implement the interface in its own module and return an instance from that function: the picker's row gating, progress reporting and error messages pick it up with no other changes. A fallback runs outside Obsidian, so it is handed the download folder's absolute path and must save directly inside it; the plugin then renames the file to its formatted name through the vault adapter, and refuses one saved anywhere else.

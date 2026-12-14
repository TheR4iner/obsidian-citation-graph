/// <reference types="node" />
import {
  Plugin,
  Notice,
  TFile,
  FileSystemAdapter,
  normalizePath,
  FuzzySuggestModal,
  Modal,
  ButtonComponent,
  moment,
  type WorkspaceLeaf,
} from "obsidian";
import { initLog, logNotice, logOnly } from "./log";
import { ProgressNotice } from "./progress-notice";
import type {
  CitationGraphSettings,
  Paper,
  CitationEdge,
  CitationGraph,
  CanvasData,
  CanvasNode,
  CanvasEdge,
  ZoteroItem,
  S2Paper,
  PaperStatus,
  DisplayStatus,
  TopicStatus,
} from "./types";
import {
  DEFAULT_SETTINGS,
  isLlmConfigured,
  resolveApiKeys,
  statusColor,
  topicStatusColor,
  nextStatusInCycle,
  wasTruncated,
  PAPER_STATUSES,
  STATUS_LABELS,
  TOPIC_STATUSES,
  TOPIC_STATUS_LABELS,
} from "./types";
import { CitationGraphSettingTab } from "./settings";
import { routePdfOpens } from "./pdf-viewer";
import { ZoteroClient, ZoteroUnreachableError } from "./api/zotero";
import { SemanticScholarClient } from "./api/semantic-scholar";
import { OpenAlexClient } from "./api/openalex";
import { CrossRefClient } from "./api/crossref";
import { ArxivMetadataClient } from "./api/arxiv-metadata";
import { resolvePaperWithRefs } from "./api/multi-source";
import { findArxivId, parsePaperIdentifier } from "./api/arxiv-lookup";
import { asNumber, asRecord, asString, asStringArray } from "./api/json";
import { fetchRefsAndCitations } from "./api/multi-source";
import { CollectionPickerModal } from "./modals/collection-picker";
import { TagPickerModal } from "./modals/tag-picker";
import { ExpandPickerModal } from "./modals/expand-picker";
import { DownloadPickerModal, downloadPapers, buildPaperFilename } from "./modals/download-picker";
import type { DownloadOutcome } from "./modals/download-picker";
import { estimatePdfPages, fileInFolder, pdfLinkValue, vaultFolder } from "./paper-files";
import { SendPickerModal } from "./modals/send-picker";
import { RecommendPromptModal } from "./modals/recommend-prompt-modal";
import { RecommendPickerModal } from "./modals/recommend-picker";
import { StatusPickerModal } from "./modals/status-picker";
import { CanvasSearchModal, type CanvasSearchItem } from "./modals/canvas-search";
import { PromiseModal } from "./modals/promise-modal";
import { askChoice } from "./modals/choice-modal";
import type { BannedPaper } from "./types";
import { LiteratureNoteManager, linkPdf, readFrontmatterArxiv, setPdfLink } from "./notes/literature";
import { hasSummarySection, insertSummaryText } from "./notes/summary-text";
import { buildCanvas, expandCanvas, resolveNewEdges } from "./canvas/builder";
import { parseCanvasData } from "./canvas/parse";
import {
  isTagGroup,
  layoutByTag,
  MAX_TAGS_PER_PAPER,
  TOO_MANY_TAGS_LABEL,
  UNDRAWABLE_LABEL,
  type TagLayoutResult,
} from "./canvas/tag-layout";
import { registerCanvasPaperMenu } from "./canvas/node-menu";
import {
  hasPaperNode,
  resolvePaperNodeId,
  layoutPapers,
  layoutNewPapers,
  placeInNewGroup,
  isUpdateGroup,
  UPDATE_GROUP_PREFIX,
} from "./canvas/layout";
import { S2RefCache } from "./api/s2-cache";
import * as path from "path";
import { summarizePaper, effectiveModel, providerSupportsWebSearch } from "./api/llm";
import type { PdfAttachment } from "./api/llm";
import {
  isAlreadyOnCanvas,
  requestRecommendations,
  verifyRecommendations,
} from "./api/recommend";
import type { CanvasPaperSummary, VerifiedRecommendation } from "./api/recommend";
import { SummaryProgressModal } from "./modals/summary-progress-modal";

/**
 * The plugin's own block inside a .canvas file, alongside Obsidian's `nodes`
 * and `edges`. Absent on a canvas the user created by hand, and every field is
 * optional because the block has grown over several versions.
 */
interface CanvasMeta {
  citationGraphMeta?: {
    zoteroCollectionKey?: string;
    collectionName?: string;
    zoteroTags?: string[];
    bannedPapers?: BannedPaper[];
    lastDownloadPath?: string;
  };
}

/**
 * Apply a status color to a canvas node, removing the color entirely when
 * the status maps to none. Canvas JSON omits `color` for default nodes, so
 * an empty string must delete the key rather than be written through.
 */
function applyStatusColor(node: CanvasNode, color: string): void {
  if (color) {
    node.color = color;
  } else {
    delete node.color;
  }
}

/**
 * Paint the nodes a resolved colour map covers and leave every other node
 * exactly as it is.
 *
 * A path missing from the map is not a paper (a canvas holds the user's own
 * notes too) or arrived on the canvas after the colours were resolved. Either
 * way its colour is none of the plugin's business.
 */
function paintStatusColors(nodes: CanvasNode[], colors: Map<string, string>): void {
  for (const node of nodes) {
    if (node.type !== "file" || !node.file) continue;
    const color = colors.get(node.file);
    if (color === undefined) continue;
    applyStatusColor(node, color);
  }
}

/**
 * The parts of Obsidian's canvas view this plugin reads.
 *
 * There is no public API for the canvas, so the open file and the current
 * selection have to be taken off the view object directly. Everything here is
 * optional on purpose: an Obsidian release that renames one of these leaves
 * the selection-aware commands falling back to their picker instead of
 * throwing.
 */
interface CanvasViewInternals {
  file?: unknown;
  canvas?: LiveCanvas;
}

interface LiveCanvas {
  selection?: Iterable<LiveCanvasNode>;
  nodes?: Map<string, LiveCanvasNode>;
  zoomToBbox?(bbox: { minX: number; minY: number; maxX: number; maxY: number }): void;
}

interface LiveCanvasNode {
  id?: string;
  filePath?: string;
  file?: { path?: string };
  nodeEl?: HTMLElement;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}

/** Read a workspace leaf as a canvas view. */
function canvasViewOf(leaf: WorkspaceLeaf): CanvasViewInternals {
  return leaf.view as unknown as CanvasViewInternals;
}

/**
 * Build a Paper from a literature note's frontmatter.
 *
 * Every field is narrowed rather than trusted. Frontmatter is untyped as far
 * as Obsidian is concerned, and the user can edit it by hand on top of that,
 * so a value of the wrong shape reads as absent, which is what the rest of the
 * plugin already expects from a note missing a field.
 *
 * Abstract and citation count are always empty: they are not stored in
 * frontmatter, and every caller either does not need them or fetches them.
 */
function paperFromFrontmatter(
  fm: Record<string, unknown>,
  fallbackId: string,
  notePath: string
): Paper {
  const doi = asString(fm.doi);
  const semanticScholarId = asString(fm.semantic_scholar_id);
  return {
    id: doi ?? semanticScholarId ?? fallbackId,
    title: asString(fm.title) ?? "Untitled",
    authors: asStringArray(fm.authors),
    year: asNumber(fm.year) ?? 0,
    doi,
    arxiv: readFrontmatterArxiv(fm),
    citekey: asString(fm.citekey),
    semanticScholarId,
    abstract: null,
    citationCount: null,
    notePath,
  };
}

/** Papers named by their note's file name, for a notice: the first five, then a count. */
function namePapers(notePaths: string[]): string {
  const names = notePaths.slice(0, 5).map((p) => p.replace(/^.*\//, "").replace(/\.md$/, ""));
  const more = notePaths.length - names.length;
  return names.join(", ") + (more > 0 ? ` and ${more} more` : "");
}

/** The note path behind every paper node on a canvas. */
function notePathsOf(nodes: CanvasNode[]): string[] {
  return nodes
    .filter((n) => n.type === "file" && n.file)
    .map((n) => n.file!);
}

/**
 * Add papers to a canvas's ban list, skipping any already on it.
 *
 * Mutates the canvas it is handed rather than a captured copy, so it can run
 * inside `updateCanvas` against freshly read content: bans added from another
 * window while a picker was open survive instead of being overwritten.
 * Returns how many were genuinely new.
 */
function addBannedPapers(canvas: CanvasMeta, additions: BannedPaper[]): number {
  const meta = (canvas.citationGraphMeta ??= {});
  const existing = meta.bannedPapers ?? [];
  const known = new Set(existing.map((b) => b.id));
  const fresh = additions.filter((b) => b.id && !known.has(b.id));
  meta.bannedPapers = [...existing, ...fresh];
  return fresh.length;
}

export default class CitationGraphPlugin extends Plugin {
  settings: CitationGraphSettings = DEFAULT_SETTINGS;
  s2Cache!: S2RefCache;
  // External-API clients are created once at load so their rate-limit state
  // persists across commands within a session.
  private s2Client!: SemanticScholarClient;
  private openAlexClient!: OpenAlexClient;
  private crossRefClient!: CrossRefClient;
  private arxivClient!: ArxivMetadataClient;

  async onload(): Promise<void> {
    await this.loadSettings();

    initLog(this.app.vault.adapter, this.pluginDir);

    this.s2Cache = new S2RefCache(this.app.vault.adapter, this.pluginDir);
    await this.s2Cache.load();

    // After the cache: Obsidian builds the tab's definitions as soon as it is
    // added, to index them for search, and one row shows the cache's size.
    this.addSettingTab(new CitationGraphSettingTab(this.app, this));

    this.s2Client = new SemanticScholarClient();
    this.s2Client.onRateLimitWait((seconds, context) =>
      logOnly(`Semantic Scholar rate limit while ${context}; retrying in ${seconds}s.`)
    );
    this.openAlexClient = new OpenAlexClient();
    this.crossRefClient = new CrossRefClient();
    this.arxivClient = new ArxivMetadataClient();
    this.applyApiCredentials();

    this.registerCommands();
    this.registerPaperContextMenu();
    this.register(routePdfOpens(this.app, () => this.settings.pdfViewer === "system"));
  }

  /**
   * Register every command in the palette.
   *
   * Two tables rather than eighteen near-identical blocks: the first holds the
   * commands that need a canvas open and so go through `canvasCommand`, the
   * second the ones that work anywhere. Adding a command means adding a row,
   * which is also what stops a new one from quietly missing the canvas guard.
   */
  private registerCommands(): void {
    const canvasCommands: Array<[id: string, name: string, run: () => unknown]> = [
      ["expand-paper", "Papers: expand paper", () => this.expandPaper()],
      [
        "expand-paper-refresh",
        "Papers: expand paper (force refresh)",
        () => this.expandPaper({ forceRefresh: true }),
      ],
      ["relayout-canvas", "Canvas: relayout", () => this.relayoutCanvas()],
      [
        "resolve-missing-edges",
        "Canvas: resolve missing citation edges",
        () => this.resolveMissingEdges(),
      ],
      [
        "resolve-missing-edges-refresh",
        "Canvas: resolve missing citation edges (force refresh)",
        () => this.resolveMissingEdges({ forceRefresh: true }),
      ],
      ["relayout-by-tag", "Canvas: group papers by tag", () => this.relayoutByTag()],
      [
        "update-from-collection",
        "Canvas: update from collection",
        () => this.updateFromCollection(),
      ],
      ["sync-to-zotero", "Canvas: sync to Zotero", () => this.syncToZotero()],
      ["search-canvas", "Canvas: search papers", () => this.searchCanvas()],
      ["download-papers", "PDFs: download", () => this.downloadPapersFromCanvas()],
      ["link-zotero-pdfs", "PDFs: link from Zotero", () => this.linkZoteroPdfsOnCanvas()],
      ["add-paper-by-doi", "Papers: add by DOI or arXiv", () => this.addPaperByDoi()],
      [
        "refresh-reading-status",
        "Reading: refresh reading status",
        () => this.refreshReadingStatus(),
      ],
      ["set-paper-status", "Reading: set paper status", () => this.setPaperStatus()],
      ["toggle-read-status", "Reading: cycle reading status", () => this.cycleReadingStatus()],
      ["set-topic-status", "Topics: set topic status", () => this.setTopicStatus()],
      [
        "send-papers-to-canvas",
        "Canvas: send papers to another canvas",
        () => this.sendPapersToCanvas(),
      ],
      ["write-summary", "PDFs: write summary", () => this.writeSummary()],
      ["recommend-papers", "Papers: recommend papers", () => this.recommendPapers()],
      ["delete-paper", "Papers: delete paper", () => this.deletePaper()],
    ];

    for (const [id, name, run] of canvasCommands) {
      this.addCommand({ id, name, checkCallback: this.canvasCommand(run) });
    }

    const anywhereCommands: Array<[id: string, name: string, run: () => unknown]> = [
      [
        "create-from-collection",
        "Canvas: create from collection",
        () => this.createFromCollection(),
      ],
      ["create-from-tag", "Canvas: create from tag", () => this.createFromTag()],
      [
        "clear-s2-cache",
        "Maintenance: clear Semantic Scholar cache",
        async () => {
          this.s2Cache.clear();
          await this.s2Cache.save();
          new Notice("Semantic Scholar cache cleared.");
        },
      ],
    ];

    for (const [id, name, callback] of anywhereCommands) {
      this.addCommand({ id, name, callback });
    }
  }

  /**
   * Wrap a command that only means anything with a canvas open, so it is
   * absent from the command palette the rest of the time rather than present
   * and guaranteed to fail. Obsidian still lists it in the hotkey settings,
   * and an assigned hotkey simply does nothing while no canvas is open.
   *
   * The availability test is the same lookup the commands themselves use, so
   * a command is offered exactly when it would find a canvas to act on.
   */
  private canvasCommand(run: () => unknown): (checking: boolean) => boolean {
    return (checking: boolean): boolean => {
      if (!this.findActiveCanvas()) return false;
      if (!checking) run();
      return true;
    };
  }

  /**
   * Mirror the per-paper commands onto the canvas right-click menu. Every one
   * of them stays in the command palette: this is a second way in for a paper
   * the user has already pointed at, not a replacement. Actions receive the
   * clicked nodes explicitly, so they do not depend on right-click having
   * moved the canvas selection.
   */
  private registerPaperContextMenu(): void {
    // Built per call so a changed collections folder is picked up without
    // a plugin reload. isPaperNote only reads the metadata cache.
    const paperNoteCheck = (path: string): boolean | null => {
      const file = this.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) return null;
      const noteManager = new LiteratureNoteManager(
        this.app,
        normalizePath(this.settings.collectionsFolder)
      );
      return noteManager.isPaperNote(file);
    };
    const isPaperNote = (path: string): boolean => paperNoteCheck(path) === true;
    const isOwnNote = (path: string): boolean => paperNoteCheck(path) === false;

    const plural = (verb: string, noun: string) => (count: number) =>
      count === 1 ? `${verb} ${noun}` : `${verb} ${count} ${noun}s`;

    registerCanvasPaperMenu(this, isPaperNote, [
      {
        title: "Expand references and citations",
        icon: "git-fork",
        singleOnly: true,
        run: (paths) => this.expandPaper({ notePath: paths[0] }),
      },
      {
        title: plural("Set status of", "paper"),
        icon: "book-open",
        run: (paths) => this.setPaperStatus(paths),
      },
      {
        title: plural("Cycle status of", "paper"),
        icon: "refresh-cw",
        run: (paths) => this.cycleReadingStatus(paths),
      },
      {
        title: plural("Download", "PDF"),
        icon: "download",
        run: (paths) => this.downloadPapersFromCanvas(paths),
      },
      {
        title: plural("Write", "summary"),
        icon: "file-text",
        run: (paths) => this.writeSummary(paths),
      },
      {
        title: plural("Delete", "paper"),
        icon: "trash-2",
        run: (paths) => this.deletePaper(paths),
      },
    ]);

    registerCanvasPaperMenu(this, isOwnNote, [
      {
        title: plural("Set topic status of", "note"),
        icon: "compass",
        run: (paths) => this.setTopicStatus(paths),
      },
    ]);
  }

  /**
   * This plugin's own folder, as a vault-relative path, holding the reference
   * cache and the log file.
   *
   * `manifest.dir` is what Obsidian actually loaded the plugin from and so
   * respects a renamed config directory; the fallback reconstructs the same
   * path for the rare manifest that arrives without it.
   */
  private get pluginDir(): string {
    return (
      this.manifest.dir ??
      normalizePath(`${this.app.vault.configDir}/plugins/${this.manifest.id}`)
    );
  }

  /**
   * The same folder as an absolute filesystem path.
   *
   * Only the download helpers need this: they hand the path to code running
   * outside Obsidian, which cannot resolve a vault-relative one. Everything
   * that stays inside the plugin goes through the vault adapter instead, which
   * takes the relative form. Null when the vault is not backed by a real
   * filesystem, so callers report that rather than building a broken path.
   */
  private absolutePluginDir(): string | null {
    const adapter = this.fileSystemAdapter();
    return adapter ? path.join(adapter.getBasePath(), this.pluginDir) : null;
  }

  /**
   * The vault's adapter when the vault lives on a local filesystem, else null.
   *
   * Downloads and summaries need it: a download fallback and the Claude CLI
   * run outside Obsidian and are handed absolute paths, and a canvas or a
   * setting from an earlier version may carry an absolute folder that has to
   * be checked against the vault's location.
   */
  private fileSystemAdapter(): FileSystemAdapter | null {
    const adapter = this.app.vault.adapter;
    return adapter instanceof FileSystemAdapter ? adapter : null;
  }

  /**
   * Find a paper's arXiv ID when its note does not record one.
   *
   * Wired into the download path so a paper added by the DOI of its published
   * version is looked up rather than written off: the preprint is usually
   * there, and it is only the link between the two that is missing.
   */
  private findArxivId(paper: Paper): Promise<string | null> {
    return findArxivId(paper, {
      arxiv: this.arxivClient,
      openalex: this.openAlexClient,
    });
  }

  /**
   * Write what a download learned back into the paper notes: arXiv IDs a
   * lookup found, so the next run skips the lookup, and a `pdf` link to each
   * saved file. A paper with no note keeps its file and gets no link.
   */
  private async recordDownload(outcome: DownloadOutcome): Promise<void> {
    const edit = async (notePath: string, what: string, write: (file: TFile) => Promise<void>) => {
      const noteFile = this.app.vault.getAbstractFileByPath(notePath);
      if (!(noteFile instanceof TFile)) return;
      try {
        await write(noteFile);
      } catch (e) {
        console.error(`Citation Graph: could not record ${what} on ${notePath}`, e);
      }
    };
    for (const [notePath, arxivId] of outcome.resolvedArxiv) {
      await edit(notePath, "the arXiv ID", (file) =>
        this.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
          if (readFrontmatterArxiv(fm)) return;
          fm.arxiv = arxivId;
        })
      );
    }
    for (const [notePath, pdfPath] of outcome.savedPdfs) {
      await edit(notePath, "the PDF link", (file) => linkPdf(this.app, file, pdfPath));
    }
  }

  /**
   * Read a canvas, let `mutate` rewrite it, and save the result.
   *
   * `Vault.process` re-reads the file under the vault's write lock, so `mutate`
   * sees what is on disk at the moment of writing rather than a snapshot taken
   * before the command started. That distinction is the whole point: these
   * commands routinely spend minutes in Semantic Scholar or an LLM, and a
   * read-then-write pair would silently discard every node the user dragged,
   * added or deleted while they waited.
   *
   * The callback therefore has to derive its result from the canvas it is
   * given, never from one captured earlier. Returning `false` from it leaves
   * the file completely untouched, which matters because re-serialising a
   * canvas reformats JSON the user never asked to have reformatted.
   */
  private async updateCanvas<T = unknown>(
    file: TFile,
    mutate: (canvas: CanvasData & T) => (CanvasData & Partial<T>) | void | false
  ): Promise<void> {
    await this.app.vault.process(file, (raw) => {
      const canvas = parseCanvasData<T>(raw, file.path);
      const updated = mutate(canvas);
      if (updated === false) return raw;
      return JSON.stringify(updated ?? canvas, null, 2);
    });
  }

  async loadSettings(): Promise<void> {
    // loadData is typed `any`; what is on disk is last release's settings file,
    // which the user may also have edited, so it is read as unknown fields.
    const saved: Record<string, unknown> = asRecord(await this.loadData()) ?? {};
    const merged = Object.assign({}, DEFAULT_SETTINGS, saved) as CitationGraphSettings & {
      canvasFolder?: string;
      literatureNotesFolder?: string;
      readColor?: string;
    };

    // One-time migration: fold the old separate folder settings into the
    // unified collectionsFolder, and forget legacy keys we no longer use.
    let changed = false;
    const legacyFolder =
      asString(saved.canvasFolder) ?? asString(saved.literatureNotesFolder);
    if (!asString(saved.collectionsFolder) && legacyFolder) {
      merged.collectionsFolder = legacyFolder;
      changed = true;
    }
    for (const legacy of ["canvasFolder", "literatureNotesFolder", "readColor"] as const) {
      if (legacy in merged) {
        delete merged[legacy];
        changed = true;
      }
    }

    this.settings = merged;
    if (changed) await this.saveSettings();
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
    this.applyApiCredentials();
  }

  /**
   * Push the current keys and contact email into the long-lived API clients.
   *
   * The clients outlive any one command so their rate-limit spacing carries
   * across commands; that also means they never see a credential entered after
   * load unless it is handed to them here.
   */
  private applyApiCredentials(): void {
    const resolved = resolveApiKeys(this.settings);
    this.s2Client.setApiKey(resolved.semanticScholarApiKey);
    this.openAlexClient.setEmail(this.settings.openAlexEmail);
    this.crossRefClient.setEmail(this.settings.openAlexEmail);
  }

  // ─── Create from Collection ─────────────────────────────────

  private async createFromCollection(): Promise<void> {
    try {
      // 1. Pick collection
      const picker = new CollectionPickerModal(this.app);
      const collection = await picker.pickCollection();
      if (!collection) {
        return;
      }

      logNotice(`Fetching items from "${collection.data.name}"...`);

      // 2. Fetch Zotero items
      const zotero = new ZoteroClient(
        resolveApiKeys(this.settings).zoteroApiKey,
        resolveApiKeys(this.settings).zoteroUserId
      );
      const items = await zotero.getCollectionItems(collection.data.key, collection.data.groupId);

      if (items.length === 0) {
        logNotice("No items found in this collection.");
        return;
      }

      await this.buildCanvasFromItems(items, collection.data.name, {
        zoteroCollectionKey: collection.data.key,
      });
    } catch (e) {
      console.error("Citation Graph: Error creating canvas", e);
      logNotice(`Error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // ─── Update from Collection ─────────────────────────────────

  /**
   * Bring the papers added to a canvas's source collection since it was
   * created onto the canvas, without rebuilding it.
   *
   * Nothing already on the canvas moves or changes: the new cards go into one
   * labelled group beside the current bounding box, and the only other change
   * is the citation edges between them and the papers already there. Which
   * papers count as new is decided again at write time, so a paper the user
   * added by hand meanwhile is not placed twice.
   */
  private async updateFromCollection(): Promise<void> {
    const progress = new ProgressNotice("Updating from Zotero");
    try {
      const activeFile = this.findActiveCanvas();
      if (!activeFile) {
        logNotice("Open a citation graph canvas first, then run this command.");
        return;
      }
      const canvasData = await this.readCanvas<CanvasMeta>(activeFile);
      const collectionKey = canvasData.citationGraphMeta?.zoteroCollectionKey;
      if (!collectionKey) {
        logNotice(
          "This canvas was not created from a Zotero collection, so there is no collection to update from."
        );
        return;
      }

      // The canvas records only the collection key. Looking it up again finds
      // the group library it lives in, and its current name.
      progress.setStatus("Reading the Zotero collection");
      const keys = resolveApiKeys(this.settings);
      const zotero = new ZoteroClient(keys.zoteroApiKey, keys.zoteroUserId);
      const collection = (await zotero.getCollections()).find((c) => c.key === collectionKey);
      if (!collection) {
        logNotice(
          "The Zotero collection this canvas was created from was not found. Is Zotero running, and does the collection still exist?"
        );
        return;
      }
      const name = collection.data.name;
      const items = await zotero.getCollectionItems(collectionKey, collection.data.groupId);

      const existing = this.papersOnNodes(canvasData.nodes);
      const existingIds = this.canvasPaperIds(existing);
      const existingArxiv = new Set(existing.map((p) => p.arxiv).filter(Boolean));
      const nodeIds = new Set(canvasData.nodes.map((n) => n.id));
      const onCanvas = (paper: Paper): boolean =>
        hasPaperNode(paper, nodeIds) ||
        (!!paper.doi && existingIds.has(`doi:${paper.doi.toLowerCase()}`)) ||
        (!!paper.arxiv && existingArxiv.has(paper.arxiv)) ||
        (!!paper.semanticScholarId && existingIds.has(paper.semanticScholarId));

      let withoutId = 0;
      const candidates = new Map<string, Paper>();
      for (const item of items) {
        const paper = zoteroItemToPaper(item);
        if (!paper) withoutId++;
        else if (!onCanvas(paper)) candidates.set(paper.id, paper);
      }
      const skippedNote =
        withoutId > 0 ? ` (${withoutId} without a DOI or arXiv ID skipped).` : ".";
      if (candidates.size === 0) {
        logNotice(`The canvas already has every paper in "${name}"${skippedNote}`);
        return;
      }

      // Existing papers go into the same batch so that edges in both
      // directions come out of one response: a new paper's references give
      // new -> existing, an existing paper's give existing -> new.
      progress.setStatus(`Resolving ${candidates.size} new papers on Semantic Scholar`);
      const batchIds = [...candidates.values(), ...existing]
        .map(s2BatchId)
        .filter((id): id is string => id !== null);
      const s2Papers = await this.withS2Progress(progress, () =>
        this.s2Client.getPaperBatch(batchIds, undefined, true)
      );

      let unresolved = 0;
      const newPapers: Paper[] = [];
      for (const paper of candidates.values()) {
        if (!enrichFromBatch(paper, s2Papers)) unresolved++;
        // A preprint and its published version carry different DOIs but are
        // one S2 paper, and one of them may already be on the canvas.
        else if (onCanvas(paper)) continue;
        newPapers.push(paper);
      }
      if (newPapers.length === 0) {
        logNotice(`The canvas already has every paper in "${name}"${skippedNote}`);
        return;
      }

      const s2IdToPaperId = new Map<string, string>();
      for (const paper of existing) {
        const s2 = s2Papers.get(
          paper.doi?.toLowerCase() || paper.arxiv || paper.semanticScholarId || ""
        );
        if (s2) s2IdToPaperId.set(s2.paperId, paper.id);
      }
      for (const paper of newPapers) {
        if (paper.semanticScholarId) s2IdToPaperId.set(paper.semanticScholarId, paper.id);
      }
      const newIds = new Set(newPapers.map((p) => p.id));
      const edges: CitationEdge[] = [];
      for (const e of SemanticScholarClient.buildCitationEdgesFromBatch(s2Papers)) {
        const fromId = s2IdToPaperId.get(e.fromId);
        const toId = s2IdToPaperId.get(e.toId);
        if (fromId && toId && (newIds.has(fromId) || newIds.has(toId))) {
          edges.push({ fromId, toId });
        }
      }

      progress.setStatus(`Creating ${newPapers.length} literature notes`);
      const noteFolder =
        activeFile.parent?.path || normalizePath(this.settings.collectionsFolder);
      await new LiteratureNoteManager(this.app, noteFolder).createNotes(newPapers);
      // Only the new notes: existing nodes keep whatever colour they have.
      const colors = await this.resolveStatusColors(
        newPapers.map((p) => p.notePath).filter((p): p is string => !!p)
      );

      const paperIndex = this.indexPapers([...existing, ...newPapers]);
      let added = 0;
      let edgeCount = 0;
      await this.updateCanvas<CanvasMeta>(activeFile, (canvas) => {
        const ids = new Set(canvas.nodes.map((n) => n.id));
        const toPlace = newPapers.filter((p) => !hasPaperNode(p, ids));
        if (toPlace.length === 0) return false;
        const placed = placeInNewGroup(
          canvas.nodes,
          toPlace,
          {
            id: `${UPDATE_GROUP_PREFIX}${Date.now().toString(36)}`,
            label: `New from Zotero (${moment().format("YYYY-MM-DD")})`,
          },
          { nodeWidth: this.settings.nodeWidth, nodeHeight: this.settings.nodeHeight }
        );
        paintStatusColors(placed, colors);
        const nodes = [...canvas.nodes, ...placed];
        const addedEdges = resolveNewEdges(
          canvas.edges,
          new Set(nodes.map((n) => n.id)),
          edges,
          paperIndex
        );
        added = toPlace.length;
        edgeCount = addedEdges.length;
        return { ...canvas, nodes, edges: [...canvas.edges, ...addedEdges] };
      });

      progress.hide();
      const detail: string[] = [];
      if (unresolved > 0) {
        detail.push(`${unresolved} not found on Semantic Scholar, added without citation edges`);
      }
      if (withoutId > 0) detail.push(`${withoutId} without a DOI or arXiv ID skipped`);
      logNotice(
        `Added ${added} paper${added === 1 ? "" : "s"} from "${name}" with ` +
          `${edgeCount} citation edge${edgeCount === 1 ? "" : "s"}` +
          (detail.length > 0 ? ` (${detail.join("; ")}).` : ".")
      );
    } catch (e) {
      console.error("Citation Graph: Error updating canvas from collection", e);
      logNotice(`Error: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      progress.hide();
    }
  }

  // ─── Create from Tag ────────────────────────────────────────

  private async createFromTag(): Promise<void> {
    try {
      const picker = new TagPickerModal(this.app);
      const result = await picker.pickTags();
      if (!result) {
        return;
      }
      const displayName = result.tags.join(" + ");
      logNotice(
        `Building canvas from ${result.items.length} items tagged ${result.tags.join(" ∩ ")}...`
      );
      await this.buildCanvasFromItems(result.items, displayName, {
        zoteroTags: result.tags,
      });
    } catch (e) {
      console.error("Citation Graph: Error creating canvas from tag", e);
      logNotice(`Error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // ─── Shared canvas builder ──────────────────────────────────

  /**
   * Take a set of Zotero items and a display name, then run the full pipeline:
   * resolve papers on Semantic Scholar, build edges, create literature notes,
   * write the .canvas file, and open it.
   *
   * `metaExtras` distinguishes the source: a `zoteroCollectionKey` lets
   * Sync-to-Zotero push back into the original collection, while
   * `zoteroTags` records which tag intersection produced the canvas (sync
   * will then create a fresh collection on first sync).
   */
  private async buildCanvasFromItems(
    items: ZoteroItem[],
    displayName: string,
    metaExtras: { zoteroCollectionKey?: string; zoteroTags?: string[] }
  ): Promise<void> {
    // 1. Convert to Papers and collect external IDs
    const papers = new Map<string, Paper>();
    const externalIds: string[] = [];

    for (const item of items) {
      const paper = zoteroItemToPaper(item);
      if (!paper) continue;

      papers.set(paper.id, paper);

      const s2Id = s2BatchId(paper);
      if (s2Id) externalIds.push(s2Id);
    }

    if (externalIds.length === 0) {
      logNotice(
        "No papers with DOI or arXiv ID found. Cannot build citation graph."
      );
      return;
    }

    logNotice(`Resolving ${externalIds.length} papers on Semantic Scholar...`);

    // 2. Batch resolve on Semantic Scholar with references included so we
    // can build citation edges from the same response (no second round trip).
    const s2Papers = await this.s2Client.getPaperBatch(
      externalIds,
      (done, total) => logNotice(`Resolving papers: ${done}/${total}`),
      true,
    );

    for (const paper of papers.values()) enrichFromBatch(paper, s2Papers);

    // 3. Build citation edges from the batch response (no extra requests)
    const resolvedPapers = new Map<string, S2Paper>();
    for (const s2Paper of s2Papers.values()) {
      if (s2Paper.paperId) resolvedPapers.set(s2Paper.paperId, s2Paper);
    }

    const rawEdges = SemanticScholarClient.buildCitationEdgesFromBatch(resolvedPapers);

    // Map S2 edges back to our paper IDs
    const s2IdToPaperId = new Map<string, string>();
    for (const paper of papers.values()) {
      if (paper.semanticScholarId) {
        s2IdToPaperId.set(paper.semanticScholarId, paper.id);
      }
    }

    const edges: CitationEdge[] = rawEdges
      .map((e) => ({
        fromId: s2IdToPaperId.get(e.fromId) || e.fromId,
        toId: s2IdToPaperId.get(e.toId) || e.toId,
      }))
      .filter((e) => papers.has(e.fromId) && papers.has(e.toId));

    // 4. Create directory (canvas + notes co-located). Strip characters
    // illegal on Windows or in iCloud-synced vaults, since the display name
    // is user input (collection name or joined tag list) and may contain any
    // of them.
    logNotice("Creating literature notes...");
    const safeFolder = sanitizeVaultFolderName(displayName);
    const collectionDir = normalizePath(
      `${this.settings.collectionsFolder}/${safeFolder}`
    );
    if (!this.app.vault.getAbstractFileByPath(collectionDir)) {
      await this.app.vault.createFolder(collectionDir);
    }

    const noteManager = new LiteratureNoteManager(
      this.app,
      collectionDir
    );
    await noteManager.createNotes(Array.from(papers.values()), (done, total) => {
      logNotice(`Creating notes: ${done}/${total}`);
    });

    // 5. Build canvas
    const graph: CitationGraph = {
      papers,
      edges,
      collectionName: displayName,
      zoteroCollectionKey: metaExtras.zoteroCollectionKey || "",
    };

    const canvasData = buildCanvas(
      graph,
      this.settings.nodeWidth,
      this.settings.nodeHeight
    );

    // 6. Save canvas file inside the directory
    const safeName = displayName.replace(/[^a-zA-Z0-9_-]/g, "_");
    let canvasPath = normalizePath(`${collectionDir}/${safeName}.canvas`);
    let counter = 1;
    while (this.app.vault.getAbstractFileByPath(canvasPath)) {
      canvasPath = normalizePath(
        `${collectionDir}/${safeName}_${counter}.canvas`
      );
      counter++;
    }

    // Paint any notes that already carry a reading status
    paintStatusColors(
      canvasData.nodes,
      await this.resolveStatusColors(notePathsOf(canvasData.nodes))
    );

    // Store metadata in the canvas for later use (expand mode, sync, etc.)
    const canvasWithMeta = {
      ...canvasData,
      citationGraphMeta: {
        zoteroCollectionKey: metaExtras.zoteroCollectionKey || "",
        zoteroTags: metaExtras.zoteroTags,
        collectionName: displayName,
        bannedPapers: [] as BannedPaper[],
      },
    };

    await this.app.vault.create(
      canvasPath,
      JSON.stringify(canvasWithMeta, null, 2)
    );

    // 7. Open the canvas
    const leaf = this.app.workspace.getLeaf(false);
    const file = this.app.vault.getAbstractFileByPath(canvasPath);
    if (file instanceof TFile) {
      await leaf.openFile(file);
    }

    logNotice(
      `Citation graph created: ${papers.size} papers, ${edges.length} edges`
    );
    await this.linkZoteroPdfs(Array.from(papers.values()), false);
  }

  // ─── Expand Paper ───────────────────────────────────────────

  private async expandPaper(opts?: { forceRefresh?: boolean; notePath?: string }): Promise<void> {
    try {
      // 1. Get the active canvas file
      const activeFile = this.findActiveCanvas();
      if (!activeFile) {
        logNotice("Open a citation graph canvas first, then run this command.");
        return;
      }

      // 2. Read canvas data
      const canvasData = await this.readCanvas<CanvasMeta>(activeFile);

      // 3. Ask user which paper to expand (pick from nodes)
      const fileNodes = canvasData.nodes.filter(
        (n) => n.type === "file" && n.file
      );
      if (fileNodes.length === 0) {
        logNotice("No paper nodes found on this canvas.");
        return;
      }

      // Find a paper to expand: the caller's node, else the canvas selection
      let targetNotePath: string | null =
        opts?.notePath && fileNodes.some((n) => n.file === opts.notePath)
          ? opts.notePath
          : null;

      // Check if a node is selected on the canvas
      if (!targetNotePath) {
        for (const leaf of this.app.workspace.getLeavesOfType("canvas")) {
          const selection = canvasViewOf(leaf).canvas?.selection;
          if (!selection) continue;
          const selected = [...selection];
          if (selected.length !== 1) continue;
          const filePath = selected[0]?.filePath || selected[0]?.file?.path;
          if (filePath && fileNodes.some((n) => n.file === filePath)) {
            targetNotePath = filePath;
            break;
          }
        }
      }

      // Fall back to paper picker modal
      if (!targetNotePath) {
        targetNotePath = await new Promise<string | null>((resolve) => {
          let resolved = false;
          const done = (val: string | null) => {
            if (!resolved) { resolved = true; resolve(val); }
          };
          class PaperPicker extends FuzzySuggestModal<{
            file: string;
            display: string;
          }> {
            getItems() {
              return fileNodes.map((n) => ({
                file: n.file!,
                display: n.file!.replace(/.*\//, "").replace(/\.md$/, ""),
              }));
            }
            getItemText(item: { display: string }) {
              return item.display;
            }
            onChooseItem(item: { file: string }) {
              done(item.file);
            }
            onClose() {
              window.setTimeout(() => done(null), 50);
            }
          }
          const picker = new PaperPicker(this.app);
          picker.open();
        });
      }

      if (!targetNotePath) {
        logNotice("No paper selected.");
        return;
      }

      // 4. Read the note's frontmatter to get DOI/S2 ID
      const noteFile = this.app.vault.getAbstractFileByPath(targetNotePath);
      if (!(noteFile instanceof TFile)) {
        logNotice("Could not find the literature note file.");
        return;
      }

      const fm = this.frontmatterOf(targetNotePath);
      if (!fm) {
        logNotice("Literature note has no frontmatter.");
        return;
      }

      const doi = asString(fm.doi);
      const arxivId = readFrontmatterArxiv(fm);
      const s2Id = asString(fm.semantic_scholar_id);
      const externalId = doi ? `DOI:${doi}` : s2Id;

      if (!externalId) {
        logNotice(
          "No DOI or Semantic Scholar ID found in note frontmatter."
        );
        return;
      }

      // 5. Query citation sources (with cache)
      let references: S2Paper[] = [];
      let citations: S2Paper[] = [];
      const cached = opts?.forceRefresh ? null : this.s2Cache.get(externalId);

      if (cached) {
        logNotice("Using cached references...");
        references = cached.references;
        citations = cached.citations;
      } else {
        logOnly("Fetching references and citations...");
        const progress = new ProgressNotice("Fetching references and citations");
        let multiResult;
        try {
          multiResult = await this.withS2Progress(progress, () =>
            fetchRefsAndCitations(
              doi, arxivId, s2Id, this.settings,
              { s2: this.s2Client, openalex: this.openAlexClient, crossref: this.crossRefClient },
            )
          );
        } finally {
          progress.hide();
        }

        if (multiResult) {
          references = multiResult.references;
          citations = multiResult.citations;
          if (multiResult.failed.length > 0) {
            logNotice(
              `Could not reach ${multiResult.failed.join(" and ")}, so this list may be missing papers. ` +
                "It was not cached; expand again later for the full list."
            );
          } else {
            this.s2Cache.setMerged(
              externalId, doi, arxivId,
              references, citations, multiResult.sources,
            );
            await this.s2Cache.save();
          }
        }
      }

      if (references.length === 0 && citations.length === 0) {
        logNotice("No references or citations found for this paper.");
        return;
      }

      // 6. Determine which papers are already on canvas (by S2 ID or DOI)
      const canvasPapers = this.papersOnNodes(canvasData.nodes);
      const existingS2Ids = this.canvasPaperIds(canvasPapers);

      // 7. Show expand picker (filter out banned papers)
      const bannedPapers = canvasData.citationGraphMeta?.bannedPapers || [];
      const bannedIds = new Set(bannedPapers.map((b) => b.id));

      const expandModal = new ExpandPickerModal(
        this.app,
        references,
        citations,
        existingS2Ids,
        bannedIds
      );
      const { selected, banned } = await expandModal.pickPapers();

      // Papers marked uninteresting are never offered on this canvas again.
      const newBans: BannedPaper[] = banned.map((p) => ({
        id: p.paperId,
        title: p.title || "Untitled",
      }));

      if (selected.length === 0) {
        // The ban list is still worth persisting on its own.
        if (newBans.length === 0) {
          logNotice("No papers selected.");
          return;
        }
        let added = 0;
        await this.updateCanvas<CanvasMeta>(activeFile, (canvas) => {
          added = addBannedPapers(canvas, newBans);
        });
        logNotice(
          `No papers selected. ${added} papers marked as uninteresting.`
        );
        return;
      }

      logNotice(`Adding ${selected.length} papers...`);

      // 8. Convert selected S2 papers to our Paper type
      const newPapers: Paper[] = selected.map((s2p) =>
        s2PaperToPaper(s2p)
      );

      // 9. Create literature notes in the same directory as the canvas
      const expandFolder = activeFile.parent?.path || normalizePath(this.settings.collectionsFolder);
      const noteManager = new LiteratureNoteManager(
        this.app,
        expandFolder
      );
      await noteManager.createNotes(newPapers);

      // 10. Build edges between the expanded paper and the canvas.
      // Both endpoints must name a paper by the id `indexPapers` keys on, which
      // is the paper's own id, never the raw S2 paperId: the fallback sources
      // hand back synthetic ids ("doi:…", "openalex:…") that `s2PaperToPaper`
      // deliberately drops, so an edge naming one resolves to no node and is
      // silently discarded.
      const expandedPaper = canvasPapers.find(
        (p) => p.notePath === targetNotePath
      );
      const expandedId: string =
        expandedPaper?.id || s2Id || doi || externalId;

      const referenceIds = new Set(references.map((r) => r.paperId));
      const newEdges: CitationEdge[] = selected.map((s2p, i) =>
        referenceIds.has(s2p.paperId)
          ? // Expanded paper → selected paper (expanded cites selected)
            { fromId: expandedId, toId: newPapers[i].id }
          : // Selected paper → expanded paper (selected cites expanded)
            { fromId: newPapers[i].id, toId: expandedId }
      );

      // Papers already on the canvas need their edge drawn here too. Without
      // this an expansion only ever links the papers it just added, so a
      // reference that landed on the canvas on an earlier run stays unlinked
      // with no way to link it: the picker disables its row as already present.
      if (expandedPaper) {
        newEdges.push(
          ...this.buildCitationEdges(
            expandedPaper,
            references,
            citations,
            canvasPapers
          )
        );
      }

      // Edges between two *other* papers on the canvas are not resolved here:
      // that would mean querying each one's references separately.

      // 11. Build all-papers map for canvas expansion
      const allPapers = this.indexPapers([...canvasPapers, ...newPapers]);

      // 12. Update canvas. Colours are resolved up front because the write
      //     itself is synchronous and cannot read notes.
      const colors = await this.resolveStatusColors([
        ...notePathsOf(canvasData.nodes),
        ...newPapers.map((p) => p.notePath).filter((p): p is string => !!p),
      ]);

      await this.updateCanvas<CanvasMeta>(activeFile, (canvas) => {
        addBannedPapers(canvas, newBans);
        const expanded = expandCanvas(
          canvas,
          newPapers,
          newEdges,
          allPapers,
          this.settings.nodeWidth,
          this.settings.nodeHeight
        );
        paintStatusColors(expanded.nodes, colors);
        return { ...expanded, citationGraphMeta: canvas.citationGraphMeta };
      });

      logNotice(
        `Added ${selected.length} papers to canvas.`
      );
      await this.linkZoteroPdfs(newPapers, false);
    } catch (e) {
      console.error("Citation Graph: Error expanding paper", e);
      logNotice(`Error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  /**
   * Run `fn` while `progress` shows any Semantic Scholar backoff wait. Without
   * it a command stalled on retries, or queued behind another command's
   * request, looks exactly like one that died.
   */
  private async withS2Progress<T>(progress: ProgressNotice, fn: () => Promise<T>): Promise<T> {
    const unsubscribe = this.s2Client.onRateLimitWait((seconds) =>
      progress.setHint(`Semantic Scholar rate limit, retrying in ${seconds}s`)
    );
    try {
      return await fn();
    } finally {
      unsubscribe();
    }
  }

  // ─── Add Paper by DOI or arXiv ──────────────────────────

  private async addPaperByDoi(): Promise<void> {
    try {
      // 1. Find the active canvas
      const activeFile = this.findActiveCanvas();
      if (!activeFile) {
        logNotice("Open a citation graph canvas first, then run this command.");
        return;
      }

      // 2. Prompt for DOI or arxiv ID
      const rawInput = await new DoiInputModal(this.app).askForIdentifier();
      if (!rawInput) return;

      // 3. Parse input: DOI URL, arxiv DOI, arxiv ID, or plain DOI
      const { doi, arxiv } = parsePaperIdentifier(rawInput);
      const s2Query = arxiv ? `ARXIV:${arxiv}` : `DOI:${doi}`;

      logOnly(`Looking up ${s2Query}...`);
      const progress = new ProgressNotice(`Looking up ${s2Query}`);
      let resolved;
      try {
        resolved = await this.withS2Progress(progress, () =>
          resolvePaperWithRefs(
            { doi, arxiv, s2Query },
            {
              s2: this.s2Client,
              openalex: this.openAlexClient,
              crossref: this.crossRefClient,
              arxiv: this.arxivClient,
            }
          )
        );
      } finally {
        progress.hide();
      }

      if (!resolved) {
        logNotice("Paper not found on Semantic Scholar, OpenAlex, arXiv, or CrossRef.");
        return;
      }

      const s2Paper = resolved.paper;
      const paper = s2PaperToPaper(s2Paper);

      // 4. Read canvas data
      const canvasData = await this.readCanvas<CanvasMeta>(activeFile);

      // Check if paper is already on canvas
      const existingNodeIds = new Set(canvasData.nodes.map((n) => n.id));
      if (hasPaperNode(paper, existingNodeIds)) {
        this.revealNode(activeFile, resolvePaperNodeId(paper, existingNodeIds), true);
        logNotice("This paper is already on the canvas.");
        return;
      }

      // 5. Create literature note in the same directory as the canvas
      const noteFolder = activeFile.parent?.path || normalizePath(this.settings.collectionsFolder);
      const noteManager = new LiteratureNoteManager(this.app, noteFolder);
      await noteManager.createNote(paper);

      // 6. Build edges to existing papers via resolved refs/citations.
      // Matches by S2 ID, DOI (case-insensitive), and arXiv ID, since fallback
      // sources (OpenAlex/CrossRef/arXiv) don't always provide an S2 ID.
      const canvasPapers = this.papersOnNodes(canvasData.nodes);
      const newEdges = this.buildCitationEdges(
        paper,
        resolved.references,
        resolved.citations,
        canvasPapers
      );

      // 7. Build allPapers map for layout
      const allPapers = this.indexPapers([...canvasPapers, paper]);

      // 8. Update canvas. Colours are resolved up front because the write
      //    itself is synchronous and cannot read notes.
      const colors = await this.resolveStatusColors([
        ...notePathsOf(canvasData.nodes),
        ...(paper.notePath ? [paper.notePath] : []),
      ]);

      await this.updateCanvas<CanvasMeta>(activeFile, (canvas) => {
        const expanded = expandCanvas(
          canvas,
          [paper],
          newEdges,
          allPapers,
          this.settings.nodeWidth,
          this.settings.nodeHeight
        );
        paintStatusColors(expanded.nodes, colors);
        return {
          ...expanded,
          // A canvas the user created by hand has no metadata block yet. Seed
          // one named after the file, or the commands that key off it (sending
          // papers to another canvas, Zotero sync) would refuse a canvas built
          // entirely this way.
          citationGraphMeta: canvas.citationGraphMeta ?? {
            zoteroCollectionKey: "",
            collectionName: activeFile.basename,
            bannedPapers: [] as BannedPaper[],
          },
        };
      });

      const sourceLabel = resolved.metadataSource === "s2"
        ? ""
        : ` (metadata from ${resolved.metadataSource})`;
      logNotice(`Added "${paper.title}" to canvas${sourceLabel}.`);
      await this.linkZoteroPdfs([paper], false);

      if (resolved.references.length === 0 && resolved.citations.length === 0) {
        logNotice(
          `Warning: No references or citations could be resolved for "${paper.title}". The paper was added without citation edges.`
        );
      }
    } catch (e) {
      console.error("Citation Graph: Error adding paper by DOI", e);
      logNotice(`Error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // ─── Recommend Papers ───────────────────────────────────

  /** A note's frontmatter as an object of unknown values, or null. */
  private frontmatterOf(path: string): Record<string, unknown> | null {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return null;
    return asRecord(this.app.metadataCache.getFileCache(file)?.frontmatter);
  }

  /**
   * Read one canvas node's literature note back as a Paper.
   *
   * Null when the node points at no file, the file is gone, or it has no
   * frontmatter. A canvas holds the user's own notes beside the papers, and
   * those are not papers.
   */
  private paperFromNode(node: CanvasNode): Paper | null {
    if (node.type !== "file" || !node.file) return null;
    const fm = this.frontmatterOf(node.file);
    return fm ? paperFromFrontmatter(fm, node.id, node.file) : null;
  }

  /** Every node in a list that points at a literature note, read back as a Paper. */
  private papersOnNodes(nodes: CanvasNode[]): Paper[] {
    return nodes
      .map((node) => this.paperFromNode(node))
      .filter((paper): paper is Paper => paper !== null);
  }

  /**
   * Index papers by every identifier the layout code might look them up by.
   * Edges name papers by their stable id, but callers also resolve S2 IDs.
   */
  private indexPapers(papers: Paper[]): Map<string, Paper> {
    const index = new Map<string, Paper>();
    for (const paper of papers) {
      index.set(paper.id, paper);
      if (paper.semanticScholarId) index.set(paper.semanticScholarId, paper);
    }
    return index;
  }

  /** The identifiers that mark a paper as already present on a canvas. */
  private canvasPaperIds(papers: Paper[]): Set<string> {
    const ids = new Set<string>();
    for (const paper of papers) {
      if (paper.semanticScholarId) ids.add(paper.semanticScholarId);
      if (paper.doi) ids.add(`doi:${paper.doi.toLowerCase()}`);
    }
    return ids;
  }

  /**
   * Citation edges between one newly resolved paper and papers already known,
   * matching on S2 ID, DOI and arXiv ID because the fallback sources
   * (OpenAlex/CrossRef/arXiv) do not all supply an S2 ID.
   */
  private buildCitationEdges(
    paper: Paper,
    references: S2Paper[],
    citations: S2Paper[],
    others: Paper[],
  ): CitationEdge[] {
    const refIds = collectRefIdentifiers(references);
    const citeIds = collectRefIdentifiers(citations);
    const edges: CitationEdge[] = [];

    for (const other of others) {
      if (other.id === paper.id) continue;
      const s2 = other.semanticScholarId;
      const doi = other.doi?.toLowerCase();
      const arxiv = other.arxiv;

      const isReference =
        (s2 && refIds.s2.has(s2)) ||
        (doi && refIds.doi.has(doi)) ||
        (arxiv && refIds.arxiv.has(arxiv));
      const isCitation =
        (s2 && citeIds.s2.has(s2)) ||
        (doi && citeIds.doi.has(doi)) ||
        (arxiv && citeIds.arxiv.has(arxiv));

      if (isReference) edges.push({ fromId: paper.id, toId: other.id });
      if (isCitation) edges.push({ fromId: other.id, toId: paper.id });
    }

    return edges;
  }

  /**
   * Re-resolve every paper on the canvas against the citation sources and draw
   * the edges the canvas is missing.
   *
   * Expanding papers one at a time does not add up to this. An expansion only
   * resolves edges incident to the paper being expanded, and it cannot bring in
   * a paper that is already present: the picker lists such a row disabled, so a
   * pair that arrived on the canvas by two separate routes has no way to get
   * its arrow. This walks every paper instead and asks for the whole set.
   *
   * Nodes are never touched. Only `edges` is rewritten, so hand-placed
   * positions survive; moving nodes is *Canvas: relayout*'s job and it asks
   * first.
   */
  private async resolveMissingEdges(opts?: { forceRefresh?: boolean }): Promise<void> {
    const progress = new ProgressNotice("Resolving citation edges");
    try {
      const activeFile = this.findActiveCanvas();
      if (!activeFile) {
        logNotice("Open a citation graph canvas first, then run this command.");
        return;
      }

      const canvasData = await this.readCanvas(activeFile);

      const papers = this.papersOnNodes(canvasData.nodes);
      if (papers.length < 2) {
        logNotice(
          "This canvas has fewer than two papers, so there are no edges to resolve."
        );
        return;
      }

      const citationEdges: CitationEdge[] = [];
      const unidentified: string[] = [];
      const unresolved: string[] = [];
      const incomplete: string[] = [];
      let fetched = 0;
      let fromCache = 0;

      for (let i = 0; i < papers.length; i++) {
        const paper = papers[i];
        progress.setStatus(
          `Resolving citation edges: paper ${i + 1} of ${papers.length}`
        );
        progress.setHint(paper.title || paper.id);

        // fetchRefsAndCitations derives its own query IDs; this key is only for
        // the cache, which indexes DOI, arXiv and S2 forms alike.
        const cacheKey = paper.doi
          ? `DOI:${paper.doi}`
          : paper.arxiv
            ? `ARXIV:${paper.arxiv}`
            : paper.semanticScholarId;
        if (!cacheKey) {
          unidentified.push(paper.title || paper.notePath || paper.id);
          continue;
        }

        const cached = opts?.forceRefresh ? null : this.s2Cache.get(cacheKey);
        let references: S2Paper[];
        let citations: S2Paper[];

        if (cached) {
          references = cached.references;
          citations = cached.citations;
          fromCache++;
        } else {
          const result = await this.withS2Progress(progress, () =>
            fetchRefsAndCitations(
              paper.doi, paper.arxiv, paper.semanticScholarId, this.settings,
              { s2: this.s2Client, openalex: this.openAlexClient, crossref: this.crossRefClient },
            )
          );
          if (!result) {
            // Every source answered and none had data: usually the paper is
            // too new or too obscure to be indexed. A source that failed
            // instead comes back as an incomplete result.
            unresolved.push(paper.title || paper.id);
            continue;
          }
          references = result.references;
          citations = result.citations;
          if (result.failed.length > 0) {
            incomplete.push(`${paper.title || paper.id} (${result.failed.join(", ")} failed)`);
          } else {
            this.s2Cache.setMerged(
              cacheKey, paper.doi, paper.arxiv,
              references, citations, result.sources,
            );
            fetched++;
          }
        }

        citationEdges.push(
          ...this.buildCitationEdges(paper, references, citations, papers)
        );
      }

      if (fetched > 0) await this.s2Cache.save();

      // Which edges are missing is decided against the canvas as it stands at
      // write time, not against the snapshot taken before the fetch loop: that
      // loop runs for minutes on a large canvas, and every node the user added,
      // moved or deleted meanwhile has to survive it. The count is taken from
      // the same pass so the notice reports what was actually written.
      const paperIndex = this.indexPapers(papers);
      let addedCount = 0;
      await this.updateCanvas(activeFile, (canvas) => {
        const addedEdges = resolveNewEdges(
          canvas.edges,
          new Set(canvas.nodes.map((n) => n.id)),
          citationEdges,
          paperIndex
        );
        addedCount = addedEdges.length;
        // Nodes are never touched by this command, so a run that finds no
        // missing edge must leave the file byte-for-byte as it was.
        if (addedEdges.length === 0) return false;
        canvas.edges = [...canvas.edges, ...addedEdges];
      });

      progress.hide();

      const detail = [
        `${papers.length} papers checked`,
        `${fromCache} from cache`,
      ];
      if (unresolved.length > 0) {
        detail.push(`${unresolved.length} with no citation data`);
        logOnly(`No citation data resolved for: ${unresolved.join("; ")}`);
      }
      if (incomplete.length > 0) {
        detail.push(`${incomplete.length} incomplete because a source could not be reached`);
        logOnly(`Citation data incomplete, not cached: ${incomplete.join("; ")}`);
      }
      if (unidentified.length > 0) {
        detail.push(`${unidentified.length} without an identifier`);
        logOnly(
          `No DOI, arXiv ID or Semantic Scholar ID for: ${unidentified.join("; ")}`
        );
      }
      logNotice(
        addedCount === 0
          ? `No missing citation edges found (${detail.join(", ")}).`
          : `Added ${addedCount} citation edge${addedCount === 1 ? "" : "s"} (${detail.join(", ")}).`
      );
    } catch (e) {
      console.error("Citation Graph: Error resolving missing edges", e);
      logNotice(`Error: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      progress.hide();
    }
  }

  /**
   * Ask the configured LLM which papers would fit the current canvas, verify
   * every suggestion against the citation sources, and offer the survivors in
   * the same picker the Expand command uses.
   *
   * Verification is not optional: a model will happily invent a plausible
   * title, authors and DOI, and an unverified suggestion cannot become a
   * canvas node anyway because it has no identifier to hang edges off.
   */
  private async recommendPapers(): Promise<void> {
    try {
      if (!isLlmConfigured(this.settings)) {
        logNotice(
          "Configure the LLM settings first: Recommend papers uses the same provider as Write summary."
        );
        return;
      }

      const canvasFile = this.findActiveCanvas();
      if (!canvasFile) {
        logNotice("Open a citation graph canvas first, then run this command.");
        return;
      }

      const canvasData = await this.readCanvas<CanvasMeta>(canvasFile);

      if (!canvasData.nodes.some((n) => n.type === "file" && n.file)) {
        logNotice("No paper nodes found on this canvas.");
        return;
      }

      const existingPapers = this.papersOnNodes(canvasData.nodes);
      if (existingPapers.length === 0) {
        logNotice(
          "The notes behind this canvas have no frontmatter, so there is nothing to describe to the model."
        );
        return;
      }

      const settings = resolveApiKeys(this.settings);
      const model = effectiveModel(settings);
      const canSearch = providerSupportsWebSearch(settings);
      const webSearch = settings.recommendWebSearch && canSearch;
      const searchNote = webSearch
        ? `${model} will search the web as well as drawing on its own knowledge.`
        : canSearch
          ? "Web search is off in the plugin settings, so suggestions come from the model's own knowledge only."
          : "This provider cannot search the web, so suggestions come from the model's own knowledge only.";

      const request = await new RecommendPromptModal(
        this.app,
        existingPapers.length,
        searchNote
      ).pick();
      if (!request) return;

      const summaries: CanvasPaperSummary[] = existingPapers.map((p) => ({
        title: p.title,
        authors: p.authors || [],
        year: p.year || null,
        doi: p.doi,
        arxiv: p.arxiv,
      }));

      if (request.includeAbstracts) {
        await this.attachAbstracts(summaries);
      }

      const progress = new ProgressNotice(
        `Asking ${model} for recommendations`,
        webSearch
          ? "web search takes a few minutes, please wait"
          : "this takes a minute, please wait"
      );
      let recommendations;
      let usage;
      try {
        const result = await requestRecommendations(
          {
            papers: summaries,
            count: settings.recommendCount,
            custom: request.prompt || settings.recommendPrompt,
            webSearch,
            // Web search plus a long list takes the CLI well past the default.
            timeoutMs: 600000,
            onActivity: (activity) => progress.setStatus(activity),
          },
          settings
        );
        recommendations = result.recommendations;
        usage = result.response;
      } finally {
        progress.hide();
      }

      if (recommendations.length === 0) {
        logNotice(
          wasTruncated(usage?.stopReason)
            ? "The model's reply was cut off at the output limit, so no recommendations could be read. " +
              "Raise \"Max output tokens\" under Recommendations, or ask for fewer papers."
            : "The model returned no usable recommendations. Its reply is in citation-graph.log."
        );
        logOnly(
          "Recommendation reply that could not be parsed:\n" +
          (usage?.text ?? "").slice(0, 4000)
        );
        return;
      }

      const fresh = recommendations.filter((rec) => !isAlreadyOnCanvas(rec, summaries));
      const alreadyPresent = recommendations.length - fresh.length;

      if (fresh.length === 0) {
        logNotice(
          `All ${recommendations.length} suggestions are already on this canvas.`
        );
        return;
      }

      const checking = "checking each paper exists";
      const verifyProgress = new ProgressNotice(`Verifying 1/${fresh.length}`, checking);
      let verifyResult;
      try {
        verifyResult = await this.withS2Progress(verifyProgress, () => verifyRecommendations(
          fresh,
          {
            s2: this.s2Client,
            openalex: this.openAlexClient,
            crossref: this.crossRefClient,
            arxiv: this.arxivClient,
          },
          (done, total, title) => {
            verifyProgress.setStatus(`Verifying ${done}/${total}: ${title.slice(0, 60)}`);
            verifyProgress.setHint(checking);
          }
        ));
      } finally {
        verifyProgress.hide();
      }

      const { verified, dropped, unchecked, stoppedReason } = verifyResult;

      const spent =
        usage && usage.inputTokens + usage.outputTokens > 0
          ? `${usage.inputTokens} in / ${usage.outputTokens} out tokens`
          : "";
      const tally = [
        `${verified.length} of ${recommendations.length} suggestions verified`,
        alreadyPresent > 0 ? `${alreadyPresent} already on canvas` : "",
        dropped.length > 0 ? `${dropped.length} discarded as unverifiable` : "",
        unchecked.length > 0 ? `${unchecked.length} never checked` : "",
        spent,
      ].filter(Boolean);
      logNotice(`${tally.join(", ")}.`);

      if (stoppedReason) logNotice(stoppedReason);

      for (const drop of dropped) {
        logOnly(
          `Discarded recommendation (${drop.reason}): "${drop.recommendation.title}"` +
          (drop.recommendation.doi ? ` [DOI ${drop.recommendation.doi}]` : "")
        );
      }

      if (verified.length === 0) return;

      const bannedPapers = canvasData.citationGraphMeta?.bannedPapers || [];
      const bannedIds = new Set(bannedPapers.map((b) => b.id));

      const picker = new RecommendPickerModal(
        this.app,
        verified,
        this.canvasPaperIds(existingPapers),
        bannedIds
      );
      const { selected, banned } = await picker.pickPapers();

      const newBans: BannedPaper[] = banned
        .filter((p) => p.paperId)
        .map((p) => ({ id: p.paperId, title: p.title || "Untitled" }));

      if (selected.length === 0) {
        // The ban list is still worth persisting on its own.
        if (newBans.length === 0) {
          logNotice("No papers selected.");
          return;
        }
        let added = 0;
        await this.updateCanvas<CanvasMeta>(canvasFile, (canvas) => {
          added = addBannedPapers(canvas, newBans);
        });
        logNotice(
          `No papers selected. ${added} papers marked as uninteresting.`
        );
        return;
      }

      await this.addRecommendedPapers(canvasFile, existingPapers, selected, newBans);
    } catch (e) {
      console.error("Citation Graph: Error recommending papers", e);
      logNotice(`Error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /**
   * Fill in abstracts for the papers being described to the model. One batch
   * request covers the whole canvas; papers Semantic Scholar cannot resolve
   * simply keep their title-only entry.
   */
  private async attachAbstracts(summaries: CanvasPaperSummary[]): Promise<void> {
    const ids = summaries
      .map((p) => (p.doi ? `DOI:${p.doi}` : p.arxiv ? `ArXiv:${p.arxiv}` : null))
      .filter((id): id is string => id !== null);
    if (ids.length === 0) return;

    const notice = new Notice("Fetching abstracts...", 0);
    try {
      const papers = await this.s2Client.getPaperBatch(ids);
      for (const summary of summaries) {
        const key = summary.doi?.toLowerCase() || summary.arxiv;
        if (!key) continue;
        const match = papers.get(key);
        if (match?.abstract) summary.abstract = match.abstract;
      }
    } finally {
      notice.hide();
    }
  }

  /** Create notes for accepted recommendations and place them on the canvas. */
  private async addRecommendedPapers(
    canvasFile: TFile,
    existingPapers: Paper[],
    selected: VerifiedRecommendation[],
    newBans: BannedPaper[],
  ): Promise<void> {
    logNotice(`Adding ${selected.length} papers...`);

    const newPapers = selected.map((v) => s2PaperToPaper(v.resolved.paper));

    const noteFolder =
      canvasFile.parent?.path || normalizePath(this.settings.collectionsFolder);
    const noteManager = new LiteratureNoteManager(this.app, noteFolder);
    await noteManager.createNotes(newPapers);

    // Verification already fetched each paper's references and citations, so
    // edges cost nothing extra here — including edges among the new papers.
    const counterparts = [...existingPapers, ...newPapers];
    const newEdges: CitationEdge[] = [];
    for (let i = 0; i < selected.length; i++) {
      newEdges.push(
        ...this.buildCitationEdges(
          newPapers[i],
          selected[i].resolved.references,
          selected[i].resolved.citations,
          counterparts
        )
      );
    }

    const allPapers = this.indexPapers(counterparts);
    // Colours are resolved up front because the write itself is synchronous
    // and cannot read notes.
    const colors = await this.resolveStatusColors([
      ...existingPapers.map((p) => p.notePath),
      ...newPapers.map((p) => p.notePath),
    ].filter((p): p is string => !!p));

    await this.updateCanvas<CanvasMeta>(canvasFile, (canvas) => {
      addBannedPapers(canvas, newBans);
      const expanded = expandCanvas(
        canvas,
        newPapers,
        newEdges,
        allPapers,
        this.settings.nodeWidth,
        this.settings.nodeHeight
      );
      paintStatusColors(expanded.nodes, colors);
      return { ...expanded, citationGraphMeta: canvas.citationGraphMeta };
    });

    const withoutEdges = newPapers.filter(
      (p) => !newEdges.some((e) => e.fromId === p.id || e.toId === p.id)
    ).length;
    logNotice(
      `Added ${newPapers.length} papers to canvas` +
      (withoutEdges > 0 ? ` (${withoutEdges} with no citation link to the canvas).` : ".")
    );
    await this.linkZoteroPdfs(newPapers, false);
  }

  // ─── Zotero PDF links ───────────────────────────────────

  /** The "PDFs: link from Zotero" command: check every paper on the active canvas. */
  private async linkZoteroPdfsOnCanvas(): Promise<void> {
    try {
      const canvasFile = this.findActiveCanvas();
      if (!canvasFile) {
        logNotice("Open a citation graph canvas first, then run this command.");
        return;
      }
      const canvasData = await this.readCanvas<CanvasMeta>(canvasFile);
      await this.linkZoteroPdfs(this.papersOnNodes(canvasData.nodes), true);
    } catch (e) {
      console.error("Citation Graph: Error linking Zotero PDFs", e);
      logNotice(`Error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /**
   * Look each paper up in the local Zotero by DOI and link the PDF Zotero
   * stores for it from the note's `pdf` property, leaving any existing value.
   *
   * Runs after papers are added (when the setting is on) and from the command.
   * Zotero not running is reported once and ends the run without failing the
   * add that triggered it. The automatic run stays quiet when it linked
   * nothing, so adding papers without Zotero open costs one notice at most.
   */
  private async linkZoteroPdfs(papers: Paper[], manual: boolean): Promise<void> {
    if (!manual && !this.settings.linkZoteroPdfs) return;
    const candidates = papers.filter((p) => p.doi && p.notePath);
    if (candidates.length === 0) {
      if (manual) logNotice("No papers with a DOI on this canvas to look up in Zotero.");
      return;
    }

    const zotero = new ZoteroClient("", "");
    const vaultBase = this.fileSystemAdapter()?.getBasePath() ?? null;
    let linked = 0;
    let alreadyLinked = 0;
    let failed = 0;
    for (const paper of candidates) {
      try {
        const url = await zotero.findPdfFileUrl(paper.doi!);
        if (!url) continue;
        const file = this.app.vault.getAbstractFileByPath(paper.notePath!);
        if (!(file instanceof TFile)) continue;
        if (await setPdfLink(this.app, file, pdfLinkValue(url, vaultBase))) linked++;
        else alreadyLinked++;
      } catch (e) {
        if (e instanceof ZoteroUnreachableError) {
          logNotice(`Could not check Zotero for PDFs: ${e.message}`);
          return;
        }
        failed++;
        console.error(`Citation Graph: Zotero PDF lookup failed for ${paper.doi}`, e);
        logOnly(`Zotero PDF lookup failed for ${paper.doi}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    if (!manual && linked === 0 && failed === 0) return;
    const parts = [`Linked ${linked} PDF${linked === 1 ? "" : "s"} from Zotero`];
    if (alreadyLinked > 0) parts.push(`${alreadyLinked} already linked`);
    if (failed > 0) parts.push(`${failed} lookup${failed === 1 ? "" : "s"} failed, see the log`);
    logNotice(`${parts.join(", ")}.`);
  }

  // ─── Download Papers ────────────────────────────────────

  private async downloadPapersFromCanvas(paths?: string[]): Promise<void> {
    try {
      // 1. Find the active canvas
      const activeFile = this.findActiveCanvas();
      if (!activeFile) {
        logNotice("Open a citation graph canvas first, then run this command.");
        return;
      }

      // 2. Read canvas and extract papers
      const canvasData = await this.readCanvas<CanvasMeta>(activeFile);

      const fileNodes = canvasData.nodes.filter(
        (n) => n.type === "file" && n.file
      );
      if (fileNodes.length === 0) {
        logNotice("No paper nodes found on this canvas.");
        return;
      }

      // 3. Build Paper objects from note frontmatter
      const papers = this.papersOnNodes(fileNodes);

      if (papers.length === 0) {
        logNotice("Could not read paper metadata from notes.");
        return;
      }

      // 4. Filter to the targeted papers if any nodes are highlighted
      const selectedPaths = this.resolveTargetPaths(fileNodes, paths);
      const modalPapers = selectedPaths.length > 0
        ? papers.filter((p) => selectedPaths.includes(p.notePath!))
        : papers;

      if (modalPapers.length === 0) {
        logNotice("None of the selected nodes are paper notes.");
        return;
      }

      // 5. Resolve the plugin's own directory, so a download fallback can
      //    locate any helper files bundled alongside the plugin.
      const adapter = this.fileSystemAdapter();
      const pluginDir = this.absolutePluginDir();
      if (!adapter || !pluginDir) {
        logNotice(
          "Downloading needs a vault stored in the local filesystem."
        );
        return;
      }

      // 6. Decide where the PDFs go, and ask which papers only when there is
      //    a question to ask. Picking one paper and running the command is
      //    already an answer; a modal offering that single paper back with a
      //    checkbox beside it adds a click and no information. The setting
      //    beats the folder this canvas remembers, or changing it would never
      //    reach a canvas that has downloaded before.
      const knownPath =
        this.settings.defaultDownloadPath ||
        canvasData.citationGraphMeta?.lastDownloadPath ||
        "";

      let downloadPath: string;
      let chosenPapers: Paper[];
      let knownFolder: string | null = null;
      try {
        knownFolder = knownPath ? vaultFolder(knownPath, adapter.getBasePath()) : null;
      } catch (e) {
        // A folder from before PDFs moved into the vault. The picker shows it
        // and says what is wrong with it when the user tries to use it.
        logOnly(`Stored download folder is not usable: ${e instanceof Error ? e.message : String(e)}`);
      }
      if (modalPapers.length === 1 && knownFolder !== null) {
        downloadPath = knownFolder;
        chosenPapers = modalPapers;
      } else {
        const result = await new DownloadPickerModal(
          this.app,
          modalPapers,
          knownPath,
          activeFile.basename,
          adapter.getBasePath(),
        ).pickPapers();
        if (!result) return;
        downloadPath = result.downloadPath;
        chosenPapers = result.papers;
      }

      // 7. Save the download path to canvas metadata for next time
      await this.updateCanvas<CanvasMeta>(activeFile, (canvas) => {
        (canvas.citationGraphMeta ??= {}).lastDownloadPath = downloadPath;
      });

      // 8. Download papers
      logNotice(
        chosenPapers.length === 1
          ? `Downloading "${chosenPapers[0].title}"...`
          : `Downloading ${chosenPapers.length} papers...`
      );
      const outcome = await downloadPapers(
        chosenPapers,
        fileInFolder(downloadPath, activeFile.basename),
        adapter,
        pluginDir,
        {
          onProgress: (done, total, title) => {
            logNotice(`Downloading ${done + 1}/${total}: ${title}`);
          },
          resolveArxiv: (paper) => this.findArxivId(paper),
        }
      );
      await this.recordDownload(outcome);
      const { downloaded, failed } = outcome;

      // 9. Report results
      if (failed.length === 0) {
        logNotice(
          downloaded === 1
            ? `Downloaded "${chosenPapers[0].title}".`
            : `Downloaded ${downloaded} papers successfully.`
        );
      } else {
        logNotice(
          `Downloaded ${downloaded}/${downloaded + failed.length} papers. Failed: ${failed.join(", ")}`
        );
      }
    } catch (e) {
      console.error("Citation Graph: Error downloading papers", e);
      logNotice(`Error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // ─── Sync to Zotero ──────────────────────────────────────

  private async syncToZotero(): Promise<void> {
    try {
      // 0. Check Zotero Web API credentials (local API is read-only)
      const resolvedForZotero = resolveApiKeys(this.settings);
      if (!resolvedForZotero.zoteroApiKey || !resolvedForZotero.zoteroUserId) {
        logNotice(
          "Zotero API key and user ID are required to sync. Configure them in settings or via ZOTERO_API_KEY / ZOTERO_USER_ID env vars."
        );
        return;
      }

      // 1. Find the active canvas
      const activeFile = this.findActiveCanvas();
      if (!activeFile) {
        logNotice("Open a citation graph canvas first, then run this command.");
        return;
      }

      const canvasData = await this.readCanvas<CanvasMeta>(activeFile);

      // 2. Read paper metadata from all file nodes on canvas
      const fileNodes = canvasData.nodes.filter((n) => n.type === "file" && n.file);
      if (fileNodes.length === 0) {
        logNotice("No paper nodes found on this canvas.");
        return;
      }

      const canvasPapers: Array<{
        title: string;
        authors: string[];
        year: number;
        doi: string | null;
      }> = [];

      for (const paper of this.papersOnNodes(fileNodes)) {
        canvasPapers.push({
          title: paper.title,
          authors: paper.authors,
          year: paper.year,
          doi: paper.doi,
        });
      }

      if (canvasPapers.length === 0) {
        logNotice("Could not read paper metadata from notes.");
        return;
      }

      // 3. Ask user: update existing collection or create new?
      const existingCollectionKey = canvasData.citationGraphMeta?.zoteroCollectionKey;
      const collectionName = canvasData.citationGraphMeta?.collectionName || activeFile.basename;

      const mode = await new Promise<"update" | "create" | null>((resolve) => {
        let resolved = false;
        const done = (val: "update" | "create" | null) => {
          if (!resolved) { resolved = true; resolve(val); }
        };
        class SyncModeModal extends FuzzySuggestModal<{ id: "update" | "create"; label: string }> {
          getItems() {
            const items: Array<{ id: "update" | "create"; label: string }> = [];
            if (existingCollectionKey) {
              items.push({
                id: "update",
                label: `Update existing collection "${collectionName}"`,
              });
            }
            items.push({ id: "create", label: "Create new Zotero collection" });
            return items;
          }
          getItemText(item: { label: string }) {
            return item.label;
          }
          onChooseItem(item: { id: "update" | "create" }) {
            done(item.id);
          }
          onClose() {
            // Delay to let onChooseItem fire first
            window.setTimeout(() => done(null), 50);
          }
        }
        new SyncModeModal(this.app).open();
      });

      if (!mode) return;

      const zotero = new ZoteroClient(
        resolvedForZotero.zoteroApiKey,
        resolvedForZotero.zoteroUserId
      );

      let targetCollectionKey: string;

      if (mode === "update" && existingCollectionKey) {
        targetCollectionKey = existingCollectionKey;

        // Fetch existing items to deduplicate by DOI
        logNotice("Fetching existing Zotero collection items...");
        const existingItems = await zotero.getCollectionItems(targetCollectionKey);
        const existingDois = new Set<string>();
        for (const item of existingItems) {
          const doi = ZoteroClient.extractDOI(item);
          if (doi) existingDois.add(doi.toLowerCase());
        }

        // Filter out papers already in the collection
        const newPapers = canvasPapers.filter((p) => {
          if (!p.doi) return true; // no DOI = can't dedup, add anyway
          return !existingDois.has(p.doi.toLowerCase());
        });

        if (newPapers.length === 0) {
          logNotice("All papers are already in the Zotero collection.");
          return;
        }

        logNotice(`Adding ${newPapers.length} new papers to Zotero (${canvasPapers.length - newPapers.length} already present)...`);
        await zotero.addItems(
          newPapers.map((p) => paperToZoteroItem(p)),
          targetCollectionKey
        );
      } else {
        // Create new collection — prompt for name, check for conflicts
        const existingCollections = await zotero.getCollections();
        const existingNames = new Set(existingCollections.map((c) => c.data.name));
        const suggestedName = `${collectionName} (canvas sync)`;

        const newName = await new Promise<string | null>((resolve) => {
          let resolved = false;
          const modal = new Modal(this.app);
          modal.onOpen = () => {
            const { contentEl } = modal;
            modal.setTitle("New Zotero collection");
            const input = contentEl.createEl("input", {
              type: "text",
              cls: "citation-graph-collection-name-input",
              value: suggestedName,
            });

            const warning = contentEl.createDiv({
              cls: "citation-graph-collection-warning",
            });

            const updateWarning = () => {
              if (existingNames.has(input.value.trim())) {
                warning.setText("A collection with this name already exists.");
              } else {
                warning.setText("");
              }
            };
            updateWarning();
            input.addEventListener("input", updateWarning);

            const footer = contentEl.createDiv({ cls: "citation-graph-footer" });
            new ButtonComponent(footer)
              .setButtonText("Create")
              .setCta()
              .onClick(() => {
                const name = input.value.trim();
                if (!name) return;
                if (existingNames.has(name)) return;
                if (!resolved) { resolved = true; resolve(name); }
                modal.close();
              });
            new ButtonComponent(footer)
              .setButtonText("Cancel")
              .onClick(() => modal.close());

            input.focus();
            input.addEventListener("keydown", (e) => {
              if (e.key === "Enter") {
                const name = input.value.trim();
                if (!name || existingNames.has(name)) return;
                if (!resolved) { resolved = true; resolve(name); }
                modal.close();
              }
            });
          };
          modal.onClose = () => {
            if (!resolved) { resolved = true; resolve(null); }
          };
          modal.open();
        });

        if (!newName) return;

        logNotice(`Creating Zotero collection "${newName}"...`);
        targetCollectionKey = await zotero.createCollection(newName);

        logNotice(`Adding ${canvasPapers.length} papers to new Zotero collection...`);
        await zotero.addItems(
          canvasPapers.map((p) => paperToZoteroItem(p)),
          targetCollectionKey
        );

        // Update canvas metadata with new collection key
        await this.updateCanvas<CanvasMeta>(activeFile, (canvas) => {
          const meta = (canvas.citationGraphMeta ??= {});
          meta.zoteroCollectionKey = targetCollectionKey;
          meta.collectionName = newName;
        });
      }

      logNotice("Zotero sync complete!");
    } catch (e) {
      console.error("Citation Graph: Error syncing to Zotero", e);
      logNotice(`Error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // ─── Reading Status ─────────────────────────────────────────

  /**
   * Repaint every paper on the active canvas from its note.
   *
   * The other commands keep a paper's colour and label current as its status
   * changes, but two things drift without this: "annotated" is derived from
   * the note body, so writing notes changes a paper's appearance with no
   * command involved; and papers whose notes predate the status classes have
   * no label until something writes one.
   */
  private async refreshReadingStatus(): Promise<void> {
    try {
      const canvasFile = this.findActiveCanvas();
      if (!canvasFile) {
        logNotice("Open a citation graph canvas first, then run this command.");
        return;
      }

      const canvasData = await this.readCanvas<CanvasMeta>(canvasFile);
      const colors = await this.resolveStatusColors(notePathsOf(canvasData.nodes));

      await this.updateCanvas<CanvasMeta>(canvasFile, (canvas) => {
        paintStatusColors(canvas.nodes, colors);
      });

      const papers = notePathsOf(canvasData.nodes).length;
      logNotice(`Refreshed reading status for ${papers} node${papers === 1 ? "" : "s"}.`);
    } catch (e) {
      console.error("Citation Graph: Error refreshing reading status", e);
      logNotice(`Error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /**
   * Rearrange the active canvas into one labelled group per paper tag.
   *
   * Tags come from the metadata cache, which is safe here: nothing in this
   * command writes a note before reading it.
   */
  private async relayoutByTag(): Promise<void> {
    try {
      const canvasFile = this.findActiveCanvas();
      if (!canvasFile) {
        logNotice("Open a citation graph canvas first, then run this command.");
        return;
      }

      if (!(await this.confirmPositionReset("Group papers by tag", "Group"))) return;

      const canvasData = await this.readCanvas<CanvasMeta>(canvasFile);
      const noteManager = new LiteratureNoteManager(
        this.app,
        normalizePath(this.settings.collectionsFolder)
      );
      const tagOf = new Map<string, string[]>();
      for (const notePath of notePathsOf(canvasData.nodes)) {
        const noteFile = this.app.vault.getAbstractFileByPath(notePath);
        if (noteFile instanceof TFile && noteManager.isPaperNote(noteFile)) {
          tagOf.set(notePath, noteManager.getTags(noteFile));
        }
      }
      if (tagOf.size === 0) {
        logNotice("No papers on this canvas to group.");
        return;
      }

      // Reported from what was written, not from the snapshot read above.
      const reported: Pick<TagLayoutResult, "tooManyTags" | "undrawable"> = {
        tooManyTags: [],
        undrawable: [],
      };
      await this.updateCanvas<CanvasMeta>(canvasFile, (canvas) => {
        const result = layoutByTag(canvas.nodes, tagOf);
        canvas.nodes = result.nodes;
        reported.tooManyTags = result.tooManyTags;
        reported.undrawable = result.undrawable;
      });
      const { tooManyTags, undrawable } = reported;

      logNotice(`Grouped ${tagOf.size} paper${tagOf.size === 1 ? "" : "s"} by tag.`);
      if (tooManyTags.length > 0) {
        logNotice(
          `${namePapers(tooManyTags)} ${tooManyTags.length === 1 ? "has" : "have"} more than ${MAX_TAGS_PER_PAPER} tags, so ${tooManyTags.length === 1 ? "it was" : "they were"} put in "${TOO_MANY_TAGS_LABEL}" instead of the tag groups.`,
          0
        );
      }
      if (undrawable.length > 0) {
        logNotice(
          `No arrangement of the tag groups could give ${namePapers(undrawable)} a region matching exactly ${undrawable.length === 1 ? "its" : "their"} tags, so ${undrawable.length === 1 ? "it was" : "they were"} put in "${UNDRAWABLE_LABEL}".`,
          0
        );
      }
    } catch (e) {
      console.error("Citation Graph: Error grouping papers by tag", e);
      logNotice(`Error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /**
   * Set an explicit status on the selected papers.
   *
   * "Read + notes written" is not offered here: it is derived from the note
   * body when the canvas is painted, so there is no stored value to set.
   */
  private async setPaperStatus(paths?: string[]): Promise<void> {
    try {
      const targets = await this.resolveCanvasTargets(paths);
      if (!targets) return;

      const count = targets.targetPaths.length;
      const status = await StatusPickerModal.pick(
        this.app,
        PAPER_STATUSES,
        STATUS_LABELS,
        `Set status for ${count} paper${count === 1 ? "" : "s"}`
      );
      if (!status) {
        logNotice("No status selected.");
        return;
      }

      const applied = (await this.applyStatusToPapers(targets, () => status)).length;
      if (applied === 0) return;
      logNotice(
        `Set ${applied} paper${applied === 1 ? "" : "s"} to "${STATUS_LABELS[status]}".`
      );
    } catch (e) {
      console.error("Citation Graph: Error setting paper status", e);
      logNotice(`Error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /**
   * Advance the selected papers through unread -> reading -> read, for
   * marking progress without opening the picker. Abandoned papers re-enter
   * the cycle at the start; annotated is skipped because it is derived.
   */
  private async cycleReadingStatus(paths?: string[]): Promise<void> {
    try {
      const targets = await this.resolveCanvasTargets(paths);
      if (!targets) return;

      const written = await this.applyStatusToPapers(targets, nextStatusInCycle);

      if (written.length === 0) return;
      logNotice(
        written.length === 1
          ? `Status: ${STATUS_LABELS[written[0]]}.`
          : `Advanced reading status for ${written.length} papers.`
      );
    } catch (e) {
      console.error("Citation Graph: Error cycling reading status", e);
      logNotice(`Error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /**
   * Write a new status to each target note and repaint its canvas node,
   * returning the statuses actually written, in the order the notes were
   * visited. The repaint derives the color from the status just written rather
   * than re-reading it, so a paper that already has notes lands on "annotated"
   * immediately without waiting for Obsidian's metadata cache to catch up.
   */
  private async applyStatusToPapers(
    targets: {
      canvasFile: TFile;
      canvasData: CanvasData & CanvasMeta;
      targetPaths: string[];
    },
    nextStatus: (current: PaperStatus) => PaperStatus
  ): Promise<PaperStatus[]> {
    const { canvasFile, targetPaths } = targets;
    const canvasDir = canvasFile.parent?.path || normalizePath(this.settings.collectionsFolder);
    const noteManager = new LiteratureNoteManager(this.app, canvasDir);

    // Every note is written and its new colour worked out before the canvas is
    // touched, because the canvas write below is synchronous.
    const colors = new Map<string, string>();
    const written: PaperStatus[] = [];
    let skipped = 0;
    for (const filePath of targetPaths) {
      const noteFile = this.app.vault.getAbstractFileByPath(filePath);
      if (!(noteFile instanceof TFile)) continue;
      if (!noteManager.isPaperNote(noteFile)) {
        skipped++;
        continue;
      }

      // Decided and written in one pass over the file: reading the current
      // status back out of the metadata cache would see the value from before
      // the previous run of this command, and the cycle would not advance.
      const stored = await noteManager.updateStatus(noteFile, nextStatus);
      written.push(stored);

      const display: DisplayStatus = await noteManager.displayStatusFor(noteFile, stored);
      // setStatus wrote the stored status; this upgrades the class to
      // "annotated" when the note body says so, matching the colour below.
      await noteManager.syncNoteClass(noteFile, display);
      colors.set(filePath, statusColor(this.settings, display));
    }

    if (written.length === 0) {
      logNotice(
        skipped > 0
          ? "Selection contains no papers. Notes that are not papers are left alone."
          : "No literature notes found for the selected papers."
      );
      return written;
    }
    if (skipped > 0) {
      logNotice(`Skipped ${skipped} note${skipped === 1 ? "" : "s"} that ${skipped === 1 ? "is" : "are"} not a paper.`);
    }

    await this.updateCanvas<CanvasMeta>(canvasFile, (canvas) => {
      paintStatusColors(canvas.nodes, colors);
    });
    return written;
  }

  /**
   * Set a topic status on the selected notes that are not papers, and paint
   * their nodes with its colour. Papers in the selection are skipped: they
   * have reading statuses of their own.
   */
  private async setTopicStatus(paths?: string[]): Promise<void> {
    try {
      const targets = await this.resolveCanvasTargets(paths);
      if (!targets) return;

      const noteManager = new LiteratureNoteManager(
        this.app,
        normalizePath(this.settings.collectionsFolder)
      );
      const notes: TFile[] = [];
      for (const filePath of targets.targetPaths) {
        const file = this.app.vault.getAbstractFileByPath(filePath);
        if (file instanceof TFile && !noteManager.isPaperNote(file)) notes.push(file);
      }
      if (notes.length === 0) {
        logNotice("Selection contains only papers. Topic status is for your own notes.");
        return;
      }

      const status: TopicStatus | null = await StatusPickerModal.pick(
        this.app,
        TOPIC_STATUSES,
        TOPIC_STATUS_LABELS,
        `Set topic status for ${notes.length} note${notes.length === 1 ? "" : "s"}`
      );
      if (!status) {
        logNotice("No status selected.");
        return;
      }

      const colors = new Map<string, string>();
      const color = topicStatusColor(this.settings, status);
      for (const file of notes) {
        await noteManager.setTopicStatus(file, status);
        colors.set(file.path, color);
      }
      await this.updateCanvas<CanvasMeta>(targets.canvasFile, (canvas) => {
        paintStatusColors(canvas.nodes, colors);
      });

      const skipped = targets.targetPaths.length - notes.length;
      logNotice(
        `Set ${notes.length} note${notes.length === 1 ? "" : "s"} to "${TOPIC_STATUS_LABELS[status]}".` +
          (skipped > 0 ? ` Skipped ${skipped} paper${skipped === 1 ? "" : "s"}.` : "")
      );
    } catch (e) {
      console.error("Citation Graph: Error setting topic status", e);
      logNotice(`Error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // ─── Delete Paper ───────────────────────────────────────────

  private async deletePaper(paths?: string[]): Promise<void> {
    try {
      // 1. Resolve the canvas and which papers to delete
      const targets = await this.resolveCanvasTargets(paths);
      if (!targets) return;
      const { canvasFile: activeFile, targetPaths } = targets;

      // 2. Confirmation dialog
      const displayNames = targetPaths.map((p) =>
        p.replace(/.*\//, "").replace(/\.md$/, "")
      );
      const confirmed = await new Promise<boolean>((resolve) => {
        let resolved = false;
        const done = (val: boolean) => {
          if (!resolved) { resolved = true; resolve(val); }
        };
        const modal = new Modal(this.app);
        modal.onOpen = () => {
          const { contentEl } = modal;
          modal.setTitle(
            `Delete ${targetPaths.length} paper${targetPaths.length > 1 ? "s" : ""}?`
          );
          contentEl.createEl("p", {
            text: "The canvas node and its citation edges will be removed, and the literature note will be moved to trash.",
          });
          const list = contentEl.createEl("ul");
          for (const name of displayNames.slice(0, 10)) {
            list.createEl("li", { text: name });
          }
          if (displayNames.length > 10) {
            list.createEl("li", { text: `…and ${displayNames.length - 10} more` });
          }
          const footer = contentEl.createDiv({ cls: "citation-graph-footer" });
          new ButtonComponent(footer)
            .setButtonText("Delete")
            .setDestructive()
            .onClick(() => { done(true); modal.close(); });
          new ButtonComponent(footer)
            .setButtonText("Cancel")
            .onClick(() => modal.close());
        };
        modal.onClose = () => done(false);
        modal.open();
      });

      if (!confirmed) return;

      // 3. Collect the notes to trash
      const filesToTrash: TFile[] = [];
      for (const filePath of targetPaths) {
        const noteFile = this.app.vault.getAbstractFileByPath(filePath);
        if (noteFile instanceof TFile) filesToTrash.push(noteFile);
      }

      // 4. Prune nodes and edges, writing the canvas first so no view still
      //    references the files about to be trashed. The nodes are matched by
      //    path against the canvas as it stands now, so a node the user moved
      //    or renumbered while the confirmation was open still goes.
      const doomed = new Set(targetPaths);
      let removedCount = 0;
      await this.updateCanvas(activeFile, (canvas) => {
        const removedNodeIds = new Set(
          canvas.nodes
            .filter((n) => n.type === "file" && n.file && doomed.has(n.file))
            .map((n) => n.id)
        );
        removedCount = removedNodeIds.size;
        canvas.nodes = canvas.nodes.filter((n) => !removedNodeIds.has(n.id));
        canvas.edges = canvas.edges.filter(
          (e) => !removedNodeIds.has(e.fromNode) && !removedNodeIds.has(e.toNode)
        );
      });

      // 5. Trash literature note files
      let trashed = 0;
      for (const file of filesToTrash) {
        try {
          await this.app.fileManager.trashFile(file);
          trashed++;
        } catch (err) {
          console.error(`Citation Graph: failed to trash ${file.path}`, err);
        }
      }

      logNotice(
        `Deleted ${removedCount} paper${removedCount !== 1 ? "s" : ""} (${trashed} note${trashed !== 1 ? "s" : ""} trashed).`
      );
    } catch (e) {
      console.error("Citation Graph: Error deleting paper", e);
      logNotice(`Error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /**
   * Which papers a per-paper command acts on: the caller's explicit list when
   * there is one (the canvas context menu passes the clicked nodes), else the
   * canvas selection. Either way the result is restricted to paths that are
   * actually on this canvas.
   */
  private resolveTargetPaths(
    fileNodes: { file?: string }[],
    overridePaths?: string[]
  ): string[] {
    if (!overridePaths || overridePaths.length === 0) {
      return this.getSelectedCanvasPaths(fileNodes);
    }
    return overridePaths.filter((p) => fileNodes.some((n) => n.file === p));
  }

  /**
   * Get file paths of paper nodes currently selected on any open canvas.
   * Returns an empty array if nothing is selected.
   */
  private getSelectedCanvasPaths(fileNodes: { file?: string }[]): string[] {
    const targetPaths: string[] = [];
    for (const leaf of this.app.workspace.getLeavesOfType("canvas")) {
      const selection = canvasViewOf(leaf).canvas?.selection;
      if (!selection) continue;
      for (const selectedNode of selection) {
        const filePath = selectedNode?.filePath || selectedNode?.file?.path;
        if (filePath && fileNodes.some((n) => n.file === filePath)) {
          targetPaths.push(filePath);
        }
      }
      if (targetPaths.length > 0) break;
    }
    return targetPaths;
  }

  /**
   * Work out the colour each note's canvas node should carry, and bring the
   * note's marker class up to date while the file is open anyway.
   *
   * Reading happens here rather than during the write because `updateCanvas`
   * mutates synchronously, under the vault's write lock: no note can be read
   * once the canvas is open for writing. The map assigns a colour for every
   * status, empty string included, so a node's colour ends up a pure function
   * of its note instead of accumulating stale colours from earlier statuses.
   *
   * Notes that are not papers are left out of the map entirely, which is how
   * `paintStatusColors` knows to leave those nodes alone.
   */
  private async resolveStatusColors(
    notePaths: Iterable<string>
  ): Promise<Map<string, string>> {
    const canvasDir = normalizePath(this.settings.collectionsFolder);
    const noteManager = new LiteratureNoteManager(this.app, canvasDir);
    const colors = new Map<string, string>();

    // Resolve every note concurrently: a large canvas would otherwise
    // serialize one file read per node behind the previous one.
    await Promise.all(
      [...new Set(notePaths)].map(async (notePath) => {
        const noteFile = this.app.vault.getAbstractFileByPath(notePath);
        if (!(noteFile instanceof TFile)) return;
        // Canvases hold the user's own notes too. Those are painted only
        // when they carry a topic status; otherwise any colour set on the
        // node by hand is left alone.
        if (!noteManager.isPaperNote(noteFile)) {
          const topic = noteManager.getTopicStatus(noteFile);
          if (topic) colors.set(notePath, topicStatusColor(this.settings, topic));
          return;
        }
        const display = await noteManager.getDisplayStatus(noteFile);
        colors.set(notePath, statusColor(this.settings, display));
        // The status class rides along with the read this loop is already
        // doing. It is what draws the label and the frame; the colour in the
        // map below is what paints the node. A no-op once a note is clean.
        await noteManager.syncNoteClass(noteFile, display);
      })
    );

    return colors;
  }

  /** The live canvas object of the open view showing this file, if any. */
  private liveCanvasOf(file: TFile): LiveCanvas | null {
    for (const leaf of this.app.workspace.getLeavesOfType("canvas")) {
      const view = canvasViewOf(leaf);
      if (view.file === file) return view.canvas ?? null;
    }
    return null;
  }

  /**
   * Zoom the open canvas to one node, with a node's worth of margin so its
   * neighbours stay in view, and optionally flash it.
   */
  private revealNode(file: TFile, nodeId: string, flash = false): void {
    const canvas = this.liveCanvasOf(file);
    const node = canvas?.nodes?.get(nodeId);
    if (!canvas || !node) return;
    const { x, y, width, height } = node;
    if (x !== undefined && y !== undefined && width !== undefined && height !== undefined) {
      canvas.zoomToBbox?.({
        minX: x - width,
        minY: y - height,
        maxX: x + 2 * width,
        maxY: y + 2 * height,
      });
    }
    const el = node.nodeEl;
    if (flash && el) {
      el.addClass("citation-graph-flash");
      el.addEventListener("animationend", () => el.removeClass("citation-graph-flash"), {
        once: true,
      });
    }
  }

  /** Highlight these nodes and dim every other one; an empty set clears both. */
  private markSearchHits(canvas: LiveCanvas, hitIds: Set<string>): void {
    for (const node of canvas.nodes?.values() ?? []) {
      const hit = node.id !== undefined && hitIds.has(node.id);
      node.nodeEl?.toggleClass("citation-graph-search-hit", hit);
      node.nodeEl?.toggleClass("citation-graph-search-miss", hitIds.size > 0 && !hit);
    }
  }

  // ─── Search Canvas ──────────────────────────────────────

  private searchCanvas(): void {
    const file = this.findActiveCanvas();
    const canvas = file ? this.liveCanvasOf(file) : null;
    if (!file || !canvas?.nodes) {
      logNotice("Open a citation graph canvas first, then run this command.");
      return;
    }
    const items: CanvasSearchItem[] = [];
    for (const node of canvas.nodes.values()) {
      const notePath = node.filePath ?? node.file?.path;
      if (!node.id || !notePath) continue;
      const fm = this.frontmatterOf(notePath);
      if (!fm) continue;
      const paper = paperFromFrontmatter(fm, node.id, notePath);
      items.push({ nodeId: node.id, title: paper.title, authors: paper.authors, year: paper.year });
    }
    new CanvasSearchModal(
      this.app,
      items,
      (ids) => this.markSearchHits(canvas, ids),
      (id) => this.revealNode(file, id)
    ).open();
  }

  /** The canvas the user is working in: the active file, else any open canvas. */
  private findActiveCanvas(): TFile | null {
    const activeFile = this.app.workspace.getActiveFile();
    if (activeFile && activeFile.extension === "canvas") return activeFile;

    for (const leaf of this.app.workspace.getLeavesOfType("canvas")) {
      const file = canvasViewOf(leaf).file;
      if (file instanceof TFile && file.extension === "canvas") return file;
    }
    return null;
  }

  /**
   * Read and parse a canvas file. Goes through `parseCanvasData` so that the
   * empty file Obsidian writes for a brand-new canvas reads as an empty graph
   * instead of throwing "Unexpected end of JSON input".
   */
  private async readCanvas<T = unknown>(file: TFile): Promise<CanvasData & T> {
    return parseCanvasData<T>(await this.app.vault.read(file), file.path);
  }

  /** Ask the user to pick one paper node from a canvas. */
  private pickPaperNode(fileNodes: CanvasNode[]): Promise<string | null> {
    return new Promise((resolve) => {
      let resolved = false;
      const done = (val: string | null) => {
        if (!resolved) { resolved = true; resolve(val); }
      };
      class PaperPicker extends FuzzySuggestModal<{ file: string; display: string }> {
        getItems() {
          return fileNodes.map((n) => ({
            file: n.file!,
            display: n.file!.replace(/.*\//, "").replace(/\.md$/, ""),
          }));
        }
        getItemText(item: { display: string }) {
          return item.display;
        }
        onChooseItem(item: { file: string }) {
          done(item.file);
        }
        onClose() {
          window.setTimeout(() => done(null), 50);
        }
      }
      new PaperPicker(this.app).open();
    });
  }

  /**
   * Resolve which canvas a per-paper command acts on and which papers it
   * targets: the canvas selection when there is one, else a single paper
   * chosen from a picker. Returns null after telling the user why there is
   * nothing to act on.
   */
  private async resolveCanvasTargets(overridePaths?: string[]): Promise<{
    canvasFile: TFile;
    canvasData: CanvasData & CanvasMeta;
    targetPaths: string[];
  } | null> {
    const canvasFile = this.findActiveCanvas();
    if (!canvasFile) {
      logNotice("Open a citation graph canvas first, then run this command.");
      return null;
    }

    const canvasData = await this.readCanvas<CanvasMeta>(canvasFile);

    const fileNodes = canvasData.nodes.filter((n) => n.type === "file" && n.file);
    if (fileNodes.length === 0) {
      logNotice("No paper nodes found on this canvas.");
      return null;
    }

    const targetPaths = this.resolveTargetPaths(fileNodes, overridePaths);
    if (targetPaths.length === 0) {
      const picked = await this.pickPaperNode(fileNodes);
      if (!picked) {
        logNotice("No paper selected.");
        return null;
      }
      targetPaths.push(picked);
    }

    return { canvasFile, canvasData, targetPaths };
  }

  // ─── Relayout Canvas ───────────────────────────────────────

  /** Ask before a command that moves every paper and discards manual positions. */
  private confirmPositionReset(title: string, action: string): Promise<boolean> {
    return askChoice<boolean>(this.app, {
      title,
      question: "This will reset all paper positions. Custom positioning will be lost.",
      choices: [{ text: action, value: true, cta: true }],
      cancelled: false,
    });
  }

  private async relayoutCanvas(): Promise<void> {
    try {
      // Find the canvas file
      const activeFile = this.findActiveCanvas();
      if (!activeFile) {
        logNotice("Open a citation graph canvas first, then run this command.");
        return;
      }

      if (!(await this.confirmPositionReset("Relayout canvas", "Relayout"))) return;

      const canvasData = await this.readCanvas<CanvasMeta>(activeFile);

      const fileNodes = canvasData.nodes.filter((n) => n.type === "file" && n.file);
      if (fileNodes.length === 0) {
        logNotice("No paper nodes found on this canvas.");
        return;
      }

      // Rebuild Paper objects from note frontmatter
      const papers = this.papersOnNodes(fileNodes);

      if (papers.length === 0) {
        logNotice("Could not read paper metadata from notes.");
        return;
      }

      // Ensure all notes have the cssclass for hiding properties in canvas.
      // Done through processFrontMatter rather than a regex splice: the old
      // version appended a second `cssclasses:` key to notes that already had
      // one (duplicate YAML key), missed CRLF files because it anchored on
      // "---\n", and skipped notes whose *body* merely mentioned the class.
      const relayoutNotes = new LiteratureNoteManager(
        this.app,
        activeFile.parent?.path || normalizePath(this.settings.collectionsFolder)
      );
      for (const node of fileNodes) {
        const noteFile = this.app.vault.getAbstractFileByPath(node.file!);
        if (!(noteFile instanceof TFile)) continue;
        await relayoutNotes.ensureNoteClass(noteFile);
      }

      // Relayout with proper sizing
      const newNodes = layoutPapers(papers, {
        nodeWidth: this.settings.nodeWidth,
        nodeHeight: this.settings.nodeHeight,
      });

      // Build a map from node ID → new layout for file nodes
      const newLayoutById = new Map(newNodes.map((n) => [n.id, n]));

      // Colours are resolved before the canvas is opened for writing, which
      // happens synchronously and so cannot read notes.
      const colors = await this.resolveStatusColors(notePathsOf(canvasData.nodes));

      // Move the file nodes onto their new positions and leave every other
      // node where it is.
      await this.updateCanvas<CanvasMeta>(activeFile, (canvas) => {
        // Tag groups from "Group papers by tag" would no longer frame anything.
        canvas.nodes = canvas.nodes
          .filter((node) => !isTagGroup(node) && !isUpdateGroup(node))
          .map((node) => {
            const updated = newLayoutById.get(node.id);
            return updated
              ? { ...node, x: updated.x, y: updated.y, width: updated.width, height: updated.height }
              : node;
          });
        paintStatusColors(canvas.nodes, colors);
      });
      logNotice(`Relayouted ${papers.length} papers chronologically.`);
    } catch (e) {
      console.error("Citation Graph: Error relayouting canvas", e);
      logNotice(`Error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // ─── Send Papers to Canvas ──────────────────────────────────

  private async sendPapersToCanvas(): Promise<void> {
    try {
      // 1. Find active canvas
      const activeFile = this.findActiveCanvas();
      if (!activeFile) {
        logNotice("Open a citation graph canvas first, then run this command.");
        return;
      }

      // 2. Read source canvas
      const sourceData = await this.readCanvas<CanvasMeta>(activeFile);

      if (!sourceData.citationGraphMeta) {
        logNotice("This canvas is not a citation graph canvas.");
        return;
      }

      // 3. Build Paper objects from source canvas file nodes
      const fileNodes = sourceData.nodes.filter(
        (n) => n.type === "file" && n.file
      );
      if (fileNodes.length === 0) {
        logNotice("No paper nodes found on this canvas.");
        return;
      }

      const sourcePapers = this.papersOnNodes(fileNodes);

      if (sourcePapers.length === 0) {
        logNotice("Could not read paper metadata from notes.");
        return;
      }

      // 4. Check canvas selection first; fall back to picker modal
      let picked: { papers: Paper[]; nodeIds: Set<string> } | null = null;

      const selectedPaths = this.getSelectedCanvasPaths(fileNodes);

      if (selectedPaths.length > 0) {
        // Use canvas-selected papers directly
        const selectedSet = new Set(selectedPaths);
        const papers = sourcePapers.filter((p) => p.notePath && selectedSet.has(p.notePath));
        if (papers.length > 0) {
          // Resolved against the source canvas so these are the IDs its own
          // nodes and edges actually use, legacy scheme included.
          const sourceIds = new Set(sourceData.nodes.map((n) => n.id));
          picked = {
            papers,
            nodeIds: new Set(papers.map((p) => resolvePaperNodeId(p, sourceIds))),
          };
        }
      }

      if (!picked) {
        // Fall back to picker modal
        const sendModal = new SendPickerModal(this.app, sourcePapers, sourceData.nodes);
        picked = await sendModal.pickPapers();
      }
      if (!picked || picked.papers.length === 0) return;

      // 5. Show mode picker (copy / move)
      const mode = await new Promise<"copy" | "move" | null>((resolve) => {
        let resolved = false;
        const done = (val: "copy" | "move" | null) => {
          if (!resolved) {
            resolved = true;
            resolve(val);
          }
        };
        class ModePicker extends FuzzySuggestModal<{ id: "copy" | "move"; label: string }> {
          getItems() {
            return [
              { id: "copy" as const, label: "Copy (keep on this canvas)" },
              { id: "move" as const, label: "Move (remove from this canvas)" },
            ];
          }
          getItemText(item: { label: string }) {
            return item.label;
          }
          onChooseItem(item: { id: "copy" | "move" }) {
            done(item.id);
          }
          onClose() {
            window.setTimeout(() => done(null), 50);
          }
        }
        new ModePicker(this.app).open();
      });
      if (!mode) return;

      // 6. Discover target canvases (all .canvas files excluding current)
      const targetCanvases = this.app.vault
        .getFiles()
        .filter((f) => f.extension === "canvas" && f.path !== activeFile.path);

      if (targetCanvases.length === 0) {
        logNotice("No other canvases found in the vault.");
        return;
      }

      // 7. Show target canvas picker
      const targetFile = await new Promise<TFile | null>((resolve) => {
        let resolved = false;
        const done = (val: TFile | null) => {
          if (!resolved) {
            resolved = true;
            resolve(val);
          }
        };
        class CanvasPicker extends FuzzySuggestModal<TFile> {
          getItems() {
            return targetCanvases;
          }
          getItemText(file: TFile) {
            return file.basename;
          }
          onChooseItem(file: TFile) {
            done(file);
          }
          onClose() {
            window.setTimeout(() => done(null), 50);
          }
        }
        new CanvasPicker(this.app).open();
      });
      if (!targetFile) return;

      // 8. Read target canvas
      const targetData = await this.readCanvas<CanvasMeta>(targetFile);

      // 9. Compute edges to carry over.
      // The same paper can sit under different node IDs on the two canvases:
      // whichever was written first may still use the legacy scheme. Carried
      // edges therefore have to be rewritten from source IDs to the IDs the
      // nodes will have on the target, or they would point at nodes that are
      // not there.
      const selectedNodeIds = picked.nodeIds;
      const sourceNodeIds = new Set(sourceData.nodes.map((n) => n.id));
      const targetNodeIds = new Set(targetData.nodes.map((n) => n.id));

      const sourceToTargetId = new Map<string, string>();
      for (const p of picked.papers) {
        sourceToTargetId.set(
          resolvePaperNodeId(p, sourceNodeIds),
          resolvePaperNodeId(p, targetNodeIds)
        );
      }
      const toTargetId = (id: string): string => sourceToTargetId.get(id) ?? id;

      const willExistOnTarget = new Set([
        ...targetNodeIds,
        ...sourceToTargetId.values(),
      ]);

      const targetEdgeKeys = new Set(
        targetData.edges.map((e) => `${e.fromNode}->${e.toNode}`)
      );

      const edgesToAdd: CanvasEdge[] = [];
      for (const edge of sourceData.edges) {
        const fromNode = toTargetId(edge.fromNode);
        const toNode = toTargetId(edge.toNode);
        if (!willExistOnTarget.has(fromNode) || !willExistOnTarget.has(toNode)) continue;
        const key = `${fromNode}->${toNode}`;
        if (targetEdgeKeys.has(key)) continue;
        targetEdgeKeys.add(key);
        // Regenerate the id from the rewritten endpoints, matching how
        // buildCanvas names edges, so a carried edge cannot collide with an
        // unrelated edge id already on the target.
        edgesToAdd.push({ ...edge, id: `edge-${key}`, fromNode, toNode });
      }

      // 10. Layout new papers on target canvas
      const allPapersMap = new Map<string, Paper>();

      // Papers from target canvas
      for (const paper of this.papersOnNodes(targetData.nodes)) {
        allPapersMap.set(paper.id, paper);
      }

      // Add selected papers
      for (const p of picked.papers) {
        allPapersMap.set(p.id, p);
      }

      // Filter to papers not already on target
      const trulyNewPapers = picked.papers.filter(
        (p) => !hasPaperNode(p, targetNodeIds)
      );

      // 11. Colours are resolved before either canvas is opened for writing,
      //     which happens synchronously and so cannot read notes.
      const colors = await this.resolveStatusColors(
        trulyNewPapers.map((p) => p.notePath).filter((p): p is string => !!p)
      );

      // 12. Write updated target canvas. The layout and the duplicate-edge
      //     check both run against the target as it stands at write time, so
      //     anything added to it while the pickers were open survives.
      let added = 0;
      await this.updateCanvas<CanvasMeta>(targetFile, (canvas) => {
        const { updatedExisting, newNodes } = layoutNewPapers(
          canvas.nodes,
          trulyNewPapers,
          allPapersMap,
          {
            nodeWidth: this.settings.nodeWidth,
            nodeHeight: this.settings.nodeHeight,
          }
        );
        paintStatusColors(newNodes, colors);
        added = newNodes.length;

        const present = new Set(
          canvas.edges.map((e) => `${e.fromNode}->${e.toNode}`)
        );
        return {
          ...canvas,
          nodes: [...updatedExisting, ...newNodes],
          edges: [
            ...canvas.edges,
            ...edgesToAdd.filter(
              (e) => !present.has(`${e.fromNode}->${e.toNode}`)
            ),
          ],
        };
      });

      // 13. If move, update source canvas
      if (mode === "move") {
        await this.updateCanvas<CanvasMeta>(activeFile, (canvas) => {
          canvas.nodes = canvas.nodes.filter((n) => !selectedNodeIds.has(n.id));
          canvas.edges = canvas.edges.filter(
            (e) =>
              !selectedNodeIds.has(e.fromNode) && !selectedNodeIds.has(e.toNode)
          );
        });
      }

      // 14. Confirmation notice
      const verb = mode === "move" ? "Moved" : "Copied";
      const skipped = picked.papers.length - added;
      let msg = `${verb} ${added} paper${added !== 1 ? "s" : ""} to ${targetFile.basename}`;
      if (skipped > 0) msg += ` (${skipped} already existed)`;
      if (edgesToAdd.length > 0) msg += `, ${edgesToAdd.length} edge${edgesToAdd.length !== 1 ? "s" : ""} added`;
      logNotice(msg);
    } catch (e) {
      console.error("Citation Graph: Error sending papers to canvas", e);
      logNotice(`Error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // ─── Write Summary ──────────────────────────────────────────

  private async writeSummary(paths?: string[]): Promise<void> {
    try {
      // 1. Find active canvas
      const activeFile = this.findActiveCanvas();
      if (!activeFile) {
        logNotice("Open a citation graph canvas first, then run this command.");
        return;
      }

      const canvasData = await this.readCanvas<CanvasMeta>(activeFile);

      const fileNodes = canvasData.nodes.filter(
        (n) => n.type === "file" && n.file
      );
      if (fileNodes.length === 0) {
        logNotice("No paper nodes found on this canvas.");
        return;
      }

      // 2. Get target nodes (supports multiple)
      const selectedPaths = this.resolveTargetPaths(fileNodes, paths);
      let targetPaths: string[];

      if (selectedPaths.length > 0) {
        targetPaths = selectedPaths;
      } else {
        // Fall back to fuzzy picker if no selection
        const picked = await new Promise<string | null>((resolve) => {
          let resolved = false;
          const done = (val: string | null) => {
            if (!resolved) { resolved = true; resolve(val); }
          };
          class PaperPicker extends FuzzySuggestModal<{ file: string; display: string }> {
            getItems() {
              return fileNodes.map((n) => ({
                file: n.file!,
                display: n.file!.replace(/.*\//, "").replace(/\.md$/, ""),
              }));
            }
            getItemText(item: { display: string }) {
              return item.display;
            }
            onChooseItem(item: { file: string }) {
              done(item.file);
            }
            onClose() {
              window.setTimeout(() => done(null), 50);
            }
          }
          new PaperPicker(this.app).open();
        });
        if (!picked) return;
        targetPaths = [picked];
      }

      // 3. Build Paper objects from frontmatter
      const papers: Paper[] = [];
      for (const notePath of targetPaths) {
        const fm = this.frontmatterOf(notePath);
        if (fm) papers.push(paperFromFrontmatter(fm, "", notePath));
      }

      if (papers.length === 0) {
        logNotice("Could not read paper metadata from selected notes.");
        return;
      }

      const lastDownloadPath = canvasData.citationGraphMeta?.lastDownloadPath || "";
      await this.summarizePapersWithPdfs(papers, lastDownloadPath, activeFile.basename);
    } catch (e) {
      console.error("Citation Graph: Error writing summary", e);
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.includes("ENOENT") && msg.includes("claude")) {
        logNotice("Claude CLI not found. Make sure Claude Code is installed and 'claude' is on your PATH.");
      } else if (msg.includes("TIMEOUT") || msg.includes("timed out")) {
        logNotice("Summary generation timed out.");
      } else {
        logNotice(`Error: ${msg}`);
      }
    }
  }

  /**
   * Core summarization pipeline: resolve PDFs, handle missing ones,
   * warn about long papers, and run the LLM on each.
   */
  private async summarizePapersWithPdfs(
    papers: Paper[],
    downloadPath: string,
    canvasName: string,
  ): Promise<void> {
    const adapter = this.fileSystemAdapter();
    if (!adapter) {
      logNotice("Writing summaries needs a vault stored in the local filesystem.");
      return;
    }

    // 1. Resolve PDF paths for all papers. Both folders are vault folders;
    //    one stored by an earlier version may still name a folder outside the
    //    vault, which is reported and skipped rather than read. Downloads go
    //    in a subfolder named after the canvas; the folder itself is still
    //    searched for PDFs saved before that.
    const searchFolders: string[] = [];
    for (const raw of [downloadPath, this.settings.defaultDownloadPath]) {
      if (raw.trim() === "") continue;
      try {
        const root = vaultFolder(raw, adapter.getBasePath());
        searchFolders.push(fileInFolder(root, canvasName), root);
      } catch (e) {
        logNotice(e instanceof Error ? e.message : String(e), 10000);
      }
    }

    const withPdf: { paper: Paper; pdfPath: string }[] = [];
    const missingPdf: Paper[] = [];

    for (const paper of papers) {
      const pdfFilename = buildPaperFilename(paper, ".pdf");
      let pdfPath: string | null = null;

      for (const folder of searchFolders) {
        const candidate = fileInFolder(folder, pdfFilename);
        if (await adapter.exists(candidate)) {
          pdfPath = candidate;
          break;
        }
      }

      if (pdfPath) {
        withPdf.push({ paper, pdfPath });
      } else {
        missingPdf.push(paper);
      }
    }

    // 2. Handle missing PDFs (batch modal)
    if (missingPdf.length > 0) {
      let downloadDir: string | null = null;
      try {
        downloadDir = this.settings.defaultDownloadPath
          ? fileInFolder(vaultFolder(this.settings.defaultDownloadPath, adapter.getBasePath()), canvasName)
          : null;
      } catch {
        // Already reported while building searchFolders.
      }
      if (downloadDir === null) {
        logNotice(
          `${missingPdf.length} paper${missingPdf.length > 1 ? "s" : ""} missing PDFs ` +
          "and no usable default download folder configured. Skipping those."
        );
      } else {
        const choice = await askChoice<"download" | "skip" | null>(this.app, {
          title: "PDFs not found",
          question: `${missingPdf.length} paper${missingPdf.length > 1 ? "s do" : " does"} not have a downloaded PDF:`,
          items: missingPdf.map((p) => p.title),
          choices: [
            { text: "Download all", value: "download", cta: true },
            { text: "Skip these", value: "skip" },
          ],
          cancelled: null,
        });
        if (choice === null) return;

        if (choice === "download") {
          const pluginDir = this.absolutePluginDir();
          if (!pluginDir) {
            logNotice("Downloading needs a vault stored in the local filesystem.");
            return;
          }

          logNotice(`Downloading ${missingPdf.length} PDF${missingPdf.length > 1 ? "s" : ""}...`);
          const outcome = await downloadPapers(
            missingPdf,
            downloadDir,
            adapter,
            pluginDir,
            {
              onProgress: (done, total, title) => {
                logNotice(`Downloading ${done + 1}/${total}: ${title}`);
              },
              resolveArxiv: (paper) => this.findArxivId(paper),
            },
          );
          await this.recordDownload(outcome);

          // Re-resolve paths for the ones we tried to download
          for (const paper of missingPdf) {
            const candidate = fileInFolder(downloadDir, buildPaperFilename(paper, ".pdf"));
            if (await adapter.exists(candidate)) {
              withPdf.push({ paper, pdfPath: candidate });
            }
          }
        }
        // "skip" falls through: missingPdf papers are simply not in withPdf
      }
    }

    if (withPdf.length === 0) {
      logNotice("No papers with available PDFs to summarize.");
      return;
    }

    // 3. Estimate page counts and warn about long papers.
    const resolved: { paper: Paper; pdf: PdfAttachment; pages: number }[] = [];
    const longPapers: { title: string; pages: number }[] = [];

    for (const { paper, pdfPath } of withPdf) {
      const pdf = pdfAttachment(adapter, pdfPath);
      let pages = 0;
      try {
        const stat = await adapter.stat(pdfPath);
        if (stat && stat.size <= MAX_PAGE_SCAN_BYTES) {
          pages = estimatePdfPages(await adapter.readBinary(pdfPath));
        }
      } catch (e) {
        // An unreadable PDF fails later with a clearer, per-paper message;
        // treat the page count as unknown rather than aborting the batch.
        console.warn(`Citation Graph: could not estimate pages for ${pdfPath}`, e);
      }
      resolved.push({ paper, pdf, pages });
      if (pages > 10) {
        longPapers.push({ title: paper.title, pages });
      }
    }

    if (longPapers.length > 0) {
      const proceed = await askChoice<boolean>(this.app, {
        title: "Long paper warning",
        question:
          "The following papers are long and may take extra time and tokens to summarize:",
        items: longPapers.map(({ title, pages }) => `${title} (~${pages} pages)`),
        choices: [{ text: "Proceed with all", value: true, cta: true }],
        cancelled: false,
      });
      if (!proceed) return;
    }

    // 4. Determine summary mode for papers with existing summaries
    let batchSummaryMode: "new" | "append" | "replace" = "new";
    let withSummaryCount = 0;

    for (const { paper } of resolved) {
      const noteFile = this.app.vault.getAbstractFileByPath(paper.notePath!);
      if (!(noteFile instanceof TFile)) continue;
      const content = await this.app.vault.read(noteFile);
      if (hasSummarySection(content)) withSummaryCount++;
    }

    if (withSummaryCount > 0) {
      const choice = await askChoice<"append" | "replace" | null>(this.app, {
        title: "Existing summaries found",
        question: `${withSummaryCount} of ${resolved.length} selected paper${resolved.length > 1 ? "s" : ""} already have a Summary section. How should existing summaries be handled?`,
        choices: [
          { text: "Append (with separator)", value: "append", cta: true },
          { text: "Replace", value: "replace", warning: true },
        ],
        cancelled: null,
      });
      if (choice === null) return;
      batchSummaryMode = choice;
    }

    // 5. Process each paper with progress modal
    const progressModal = new SummaryProgressModal(
      this.app, resolved.length, this.settings.llmBatchTokenBudget,
    );
    progressModal.open();

    let completed = 0;
    let failed = 0;
    let totalTokens = 0;

    for (let i = 0; i < resolved.length; i++) {
      if (progressModal.isCancelled) {
        logNotice("Batch summarization cancelled by user.");
        break;
      }

      const { paper, pdf } = resolved[i];

      // Check token budget before each call
      if (this.settings.llmBatchTokenBudget > 0 &&
          totalTokens >= this.settings.llmBatchTokenBudget) {
        logNotice(`Token budget reached (${totalTokens.toLocaleString()} tokens). Stopping batch.`);
        break;
      }

      progressModal.update(i + 1, paper.title, totalTokens);
      logNotice(`Summarizing ${i + 1}/${resolved.length}: ${paper.title}`);

      try {
        const result = await summarizePaper(paper, pdf, resolveApiKeys(this.settings));
        totalTokens += result.inputTokens + result.outputTokens;

        if (!result.text) {
          logNotice(`LLM returned an empty response for "${paper.title}".`);
          progressModal.logItem(paper.title, false);
          failed++;
          continue;
        }

        // Insert the summary into the note. The read and the write happen
        // together under the vault's write lock: a single call can take
        // minutes, and anything the user typed into the note meanwhile would
        // otherwise be overwritten by a stale copy.
        const noteFile = this.app.vault.getAbstractFileByPath(paper.notePath!);
        if (!(noteFile instanceof TFile)) {
          progressModal.logItem(paper.title, false);
          failed++;
          continue;
        }
        await this.app.vault.process(noteFile, (noteContent) =>
          insertSummaryText(
            noteContent,
            result.text,
            hasSummarySection(noteContent) ? batchSummaryMode : "new"
          )
        );
        completed++;
        progressModal.logItem(paper.title, true);
      } catch (e) {
        failed++;
        const msg = e instanceof Error ? e.message : String(e);
        logNotice(`Failed to summarize "${paper.title}": ${msg}`);
        progressModal.logItem(paper.title, false);
      }
    }

    progressModal.showComplete(completed, failed, totalTokens);

    // 6. Report results (also logged so they appear in citation-graph.log)
    if (resolved.length === 1 && completed === 1) {
      logNotice(`Summary written for "${resolved[0].paper.title}".`);
    } else if (resolved.length > 1) {
      logNotice(
        `Summaries complete: ${completed} succeeded` +
        (failed > 0 ? `, ${failed} failed` : "") +
        `. Tokens: ${totalTokens.toLocaleString()}.`
      );
    }
  }
}

/**
 * Above this size, skip the page estimate entirely. The scan needs the whole
 * file in memory as a latin1 string on top of the bytes it was read from --
 * roughly 2x the file size in the renderer -- for a number that only decides
 * whether to show a "this paper is long" warning.
 */
const MAX_PAGE_SCAN_BYTES = 64 * 1024 * 1024;

/** A vault PDF in the form the LLM providers take it. */
function pdfAttachment(adapter: FileSystemAdapter, vaultPath: string): PdfAttachment {
  return {
    name: path.posix.basename(vaultPath),
    fullPath: adapter.getFullPath(vaultPath),
    size: async () => (await adapter.stat(vaultPath))?.size ?? 0,
    read: () => adapter.readBinary(vaultPath),
  };
}

// ─── DOI Input Modal ────────────────────────────────────────

class DoiInputModal extends PromiseModal<string | null> {
  protected cancelledValue(): string | null {
    return null;
  }

  /** Open the modal and resolve with the entered identifier, or null. */
  askForIdentifier(): Promise<string | null> {
    return this.openAndWait();
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    this.setTitle("Add paper");

    const input = contentEl.createEl("input", {
      type: "text",
      placeholder: "DOI, arxiv ID, or URL",
      cls: "citation-graph-doi-input",
    });

    const footer = contentEl.createDiv({ cls: "citation-graph-footer" });
    new ButtonComponent(footer)
      .setButtonText("Add")
      .setCta()
      .onClick(() => {
        const doi = input.value.trim();
        if (!doi) {
          logNotice("Please enter a DOI.");
          return;
        }
        this.settle(doi);
      });
    new ButtonComponent(footer)
      .setButtonText("Cancel")
      .onClick(() => this.close());

    // Submit on Enter
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        const doi = input.value.trim();
        if (doi) this.settle(doi);
      }
    });

    window.setTimeout(() => input.focus(), 50);
  }
}

// ─── Helpers ────────────────────────────────────────────────

function zoteroItemToPaper(item: ZoteroItem): Paper | null {
  const doi = ZoteroClient.extractDOI(item);
  const arxiv = ZoteroClient.extractArXiv(item);
  const citekey = ZoteroClient.extractCitekey(item);

  // Need at least a DOI or arXiv to query Semantic Scholar
  if (!doi && !arxiv) return null;

  const id = doi || arxiv || item.data.key;
  const authors = item.data.creators
    .filter((c) => c.creatorType === "author")
    .map((c) => {
      if (c.name) return c.name;
      return `${c.firstName || ""} ${c.lastName || ""}`.trim();
    });

  // Parse year from date field
  let year = 0;
  if (item.data.date) {
    const match = item.data.date.match(/(\d{4})/);
    if (match) year = parseInt(match[1], 10);
  }

  return {
    id,
    title: item.data.title || "Untitled",
    authors,
    year,
    doi,
    arxiv,
    citekey,
    semanticScholarId: null,
    abstract: null,
    citationCount: null,
    notePath: null,
  };
}

/**
 * Fill a Zotero-derived paper in from a `getPaperBatch` response, which is
 * indexed by lowercased DOI and by arXiv ID. Returns whether S2 knew it.
 */
function enrichFromBatch(paper: Paper, s2Papers: Map<string, S2Paper>): boolean {
  const s2Paper = s2Papers.get(paper.doi ? paper.doi.toLowerCase() : paper.arxiv || "");
  if (!s2Paper) return false;
  paper.semanticScholarId = s2Paper.paperId;
  if (!paper.arxiv && s2Paper.externalIds?.ArXiv) paper.arxiv = s2Paper.externalIds.ArXiv;
  if (!paper.doi && s2Paper.externalIds?.DOI) paper.doi = s2Paper.externalIds.DOI;
  if (!paper.year && s2Paper.year) paper.year = s2Paper.year;
  if (s2Paper.citationCount != null) paper.citationCount = s2Paper.citationCount;
  if (s2Paper.abstract) paper.abstract = s2Paper.abstract;
  return true;
}

/** The identifier `getPaperBatch` accepts for a paper, or null without one. */
function s2BatchId(paper: Paper): string | null {
  if (paper.doi) return `DOI:${paper.doi}`;
  if (paper.arxiv) return `ArXiv:${paper.arxiv}`;
  return paper.semanticScholarId;
}

function paperToZoteroItem(p: {
  title: string;
  authors: string[];
  year: number;
  doi: string | null;
}) {
  return {
    title: p.title,
    creators: p.authors.map((name) => {
      const parts = name.split(" ");
      const lastName = parts.pop() || "";
      const firstName = parts.join(" ");
      return { creatorType: "author" as const, firstName, lastName };
    }),
    date: String(p.year || ""),
    DOI: p.doi || undefined,
  };
}

/**
 * Sanitize a user-supplied name (e.g. Zotero collection name) for use as a
 * vault folder. Strips characters illegal on Windows or iCloud-synced vaults
 * and trims trailing dots/spaces, which Windows also rejects.
 */
function sanitizeVaultFolderName(name: string): string {
  const trimmed = name
    // eslint-disable-next-line no-control-regex -- illegal in filenames, matched on purpose
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, "")
    .replace(/\s+/g, " ")
    .replace(/[. ]+$/g, "")
    .trim();
  return trimmed || "untitled";
}

function s2PaperToPaper(s2: S2Paper): Paper {
  const doi = s2.externalIds?.DOI || null;
  const arxiv = s2.externalIds?.ArXiv || null;
  const id = doi || arxiv || s2.paperId;

  // Synthetic paperIds (from OpenAlex/CrossRef/arXiv fallbacks) are not real
  // Semantic Scholar IDs and shouldn't be persisted as such — they'd never
  // line up with future S2 lookups in the vault.
  const isSyntheticId =
    s2.paperId.startsWith("doi:") ||
    s2.paperId.startsWith("openalex:") ||
    s2.paperId.startsWith("arxiv:") ||
    s2.paperId.startsWith("crossref:");

  return {
    id,
    title: s2.title || "Untitled",
    authors: (s2.authors || []).map((a) => a.name),
    year: s2.year || 0,
    doi,
    arxiv,
    citekey: null,
    semanticScholarId: isSyntheticId ? null : s2.paperId,
    abstract: s2.abstract || null,
    citationCount: s2.citationCount ?? null,
    notePath: null,
  };
}

/** Build identifier sets (S2 / DOI / arXiv) from a list of related papers
 *  so we can match against existing canvas notes by any available ID. */
function collectRefIdentifiers(papers: S2Paper[]): {
  s2: Set<string>;
  doi: Set<string>;
  arxiv: Set<string>;
} {
  const s2 = new Set<string>();
  const doi = new Set<string>();
  const arxiv = new Set<string>();
  for (const p of papers) {
    if (!p) continue;
    // Skip synthetic paperIds — they would never match a real S2 ID stored
    // in a literature note's frontmatter
    if (
      p.paperId &&
      !p.paperId.startsWith("doi:") &&
      !p.paperId.startsWith("openalex:") &&
      !p.paperId.startsWith("arxiv:") &&
      !p.paperId.startsWith("crossref:")
    ) {
      s2.add(p.paperId);
    }
    if (p.externalIds?.DOI) doi.add(p.externalIds.DOI.toLowerCase());
    if (p.externalIds?.ArXiv) arxiv.add(p.externalIds.ArXiv);
  }
  return { s2, doi, arxiv };
}

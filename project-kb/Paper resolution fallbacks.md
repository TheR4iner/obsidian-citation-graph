# Paper resolution fallbacks

## Overview

`resolvePaperWithRefs` in `src/api/multi-source.ts` turns what the user typed into *Papers: add by DOI or arXiv* into metadata plus references and citations. Semantic Scholar is tried first because one request returns everything; OpenAlex, the arXiv API and Crossref are fallbacks. `fetchRefsAndCitations` in the same file does the reference and citation half for *Expand paper*.

## Current solution

**An arXiv-only input reaches OpenAlex through arXiv's DataCite DOI.** Every arXiv preprint has the DOI `10.48550/arXiv.<id>` (no version suffix), and OpenAlex resolves it to the merged work, which usually carries the journal DOI. That journal DOI is then used for OpenAlex and Crossref references and citations. `arxivDoi()` builds it and drops any `vN` suffix, since the DataCite DOI names the paper, not a version.

**OpenAlex works carry their arXiv ID.** Every OpenAlex `select` asks for `ids`, and `mapOpenAlexToS2Paper` maps `ids.arxiv` to `externalIds.ArXiv`, so a paper resolved through OpenAlex keeps its arXiv ID in the note and canvas edges can match on it.

**Crossref cannot answer for arXiv DOIs.** They are registered with DataCite, so Crossref only helps once a journal DOI is known.

**A rejected Semantic Scholar key is reported once per key.** Every S2 failure goes through `SemanticScholarClient.logFailure`, which shows a notice on HTTP 401 or 403 when a key is set. Without it, a bad key (for example text pasted into the key field by mistake) made every lookup fall through to the fallbacks and read as "paper not found".

## Open questions

- The arXiv export API (`export.arxiv.org/api/query`) can refuse a whole network with HTTP 403 while `arxiv.org/abs/` pages still load. A different User-Agent does not help, so the plugin cannot work around it; the OpenAlex route covers metadata in that case.

## History

**2026-12-02, arXiv-only lookups via OpenAlex.** arXiv 2111.09079 failed four times with "Paper not found on Semantic Scholar, OpenAlex, arXiv, or CrossRef". Causes: the configured S2 key was placeholder text (403 on every call), the arXiv API returned 403 for the user's network, and OpenAlex and Crossref were only tried with a DOI. Fixed the OpenAlex route, mapped arXiv IDs from OpenAlex, added the rejected-key notice, and widened arXiv link parsing to `html/` links, trailing slashes, queries and anchors.

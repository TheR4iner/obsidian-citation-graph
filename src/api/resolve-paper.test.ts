import { describe, expect, it } from "vitest";
import { resolvePaperWithRefs } from "./multi-source";
import type { ResolverClients } from "./multi-source";
import type { S2Paper } from "../types";

/**
 * arXiv 2111.09079 as OpenAlex really holds it: one work under the journal
 * DOI, reachable through arXiv's DataCite DOI, while Semantic Scholar and the
 * arXiv API both refuse the request.
 */
const dequantizing: S2Paper = {
  paperId: "doi:10.1137/22m1513721",
  externalIds: { DOI: "10.1137/22m1513721", ArXiv: "2111.09079" },
  title: "Dequantizing the Quantum Singular Value Transformation",
  year: 2023,
  authors: [{ name: "Sevag Gharibian" }, { name: "François Le Gall" }],
  abstract: null,
  citationCount: 40,
};

const reference: S2Paper = {
  paperId: "doi:10.1145/3313276.3316366",
  externalIds: { DOI: "10.1145/3313276.3316366" },
  title: "Quantum singular value transformation and beyond",
  year: 2019,
  authors: [],
  abstract: null,
  citationCount: null,
};

const clientsWithOpenAlexOnly = () => {
  const openAlexLookups: string[] = [];
  const referenceLookups: string[] = [];
  const clients = {
    s2: { getPaperWithRefs: async () => null },
    openalex: {
      getMetadataForDoi: async (doi: string) => {
        openAlexLookups.push(doi);
        return doi.toLowerCase() === "10.48550/arxiv.2111.09079" ? dequantizing : null;
      },
      getReferencesForDoi: async (doi: string) => {
        referenceLookups.push(doi);
        return [reference];
      },
      getCitationsForDoi: async () => [],
    },
    crossref: { getMetadataForDoi: async () => null, getReferenceList: async () => [] },
    arxiv: { getMetadata: async () => null },
  };
  return { clients: clients as unknown as ResolverClients, openAlexLookups, referenceLookups };
};

describe("resolvePaperWithRefs for an arXiv ID alone", () => {
  it.each(["2111.09079", "2111.09079v2"])(
    "finds %s on OpenAlex when Semantic Scholar and arXiv fail",
    async (arxiv) => {
      const { clients, openAlexLookups, referenceLookups } = clientsWithOpenAlexOnly();
      const resolved = await resolvePaperWithRefs(
        { doi: null, arxiv, s2Query: `ARXIV:${arxiv}` },
        clients
      );
      expect(openAlexLookups).toEqual(["10.48550/arXiv.2111.09079"]);
      expect(resolved?.metadataSource).toBe("openalex");
      expect(resolved?.paper.externalIds).toEqual({ DOI: "10.1137/22m1513721", ArXiv: "2111.09079" });
      expect(referenceLookups).toEqual(["10.1137/22m1513721"]);
      expect(resolved?.references.map((p) => p.title)).toEqual([reference.title]);
    }
  );

  it("still reports an unknown arXiv ID as not found", async () => {
    const { clients } = clientsWithOpenAlexOnly();
    const resolved = await resolvePaperWithRefs(
      { doi: null, arxiv: "9999.99999", s2Query: "ARXIV:9999.99999" },
      clients
    );
    expect(resolved).toBeNull();
  });
});

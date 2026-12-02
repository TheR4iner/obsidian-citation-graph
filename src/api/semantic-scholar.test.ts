import { afterEach, describe, expect, it, vi } from "vitest";

const requestUrl = vi.fn<(...args: unknown[]) => Promise<unknown>>();
const notices: string[] = [];
vi.mock("obsidian", async (importOriginal) => ({
	...(await importOriginal<object>()),
	requestUrl: (...args: unknown[]) => requestUrl(...args),
	Notice: class {
		constructor(message: string) {
			notices.push(message);
		}
	},
}));

const { SemanticScholarClient } = await import("./semantic-scholar");

describe("SemanticScholarClient rate-limit listeners", () => {
	afterEach(() => {
		vi.useRealTimers();
		requestUrl.mockReset();
	});

	it("keeps one command's listener when an overlapping command unsubscribes", async () => {
		vi.useFakeTimers();
		requestUrl
			.mockRejectedValueOnce({ status: 429 })
			.mockResolvedValueOnce({ json: { paperId: "p1" } });

		const client = new SemanticScholarClient();
		const first: number[] = [];
		const second: number[] = [];
		client.onRateLimitWait((seconds) => first.push(seconds));
		const unsubscribeSecond = client.onRateLimitWait((seconds) => second.push(seconds));
		unsubscribeSecond();

		const lookup = client.getPaper("DOI:10.1/x");
		await vi.runAllTimersAsync();

		await expect(lookup).resolves.toMatchObject({ paperId: "p1" });
		expect(first).toEqual([5]);
		expect(second).toEqual([]);
	});
});

describe("SemanticScholarClient with a rejected API key", () => {
	afterEach(() => {
		requestUrl.mockReset();
		notices.length = 0;
	});

	it("tells the user once per key instead of reporting the paper as missing", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		requestUrl.mockRejectedValue({ status: 403 });
		const client = new SemanticScholarClient("not a real key");
		// Zero spacing so the test does not wait out the request interval.
		Object.defineProperty(client, "minInterval", { get: () => 0 });

		expect(await client.getPaper("ARXIV:2111.09079")).toBeNull();
		expect(await client.getPaperWithRefs("ARXIV:2111.09079")).toBeNull();
		expect(notices).toHaveLength(1);
		expect(notices[0]).toContain("rejected the API key");

		client.setApiKey("another bad key");
		await client.getPaper("ARXIV:2111.09079");
		expect(notices).toHaveLength(2);
	});

	it("stays quiet about a 403 when no key is set", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		requestUrl.mockRejectedValue({ status: 403 });
		const client = new SemanticScholarClient();
		Object.defineProperty(client, "minInterval", { get: () => 0 });

		await client.getPaper("ARXIV:2111.09079");
		expect(notices).toHaveLength(0);
	});
});

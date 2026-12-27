import { describe, expect, it } from "vitest";
import { APIResponseValidationError, type Batch, InolaClient, InolaError, noul } from "../src";
import { json, mockFetch, type RecordedRequest } from "./helpers";

const FILE = { id: "file_1", object: "file", bytes: 120, filename: "in.jsonl", purpose: "batch" };
const BATCH: Batch = {
  id: "batch_1",
  object: "batch",
  status: "completed",
  input_file_id: "file_1",
  output_file_id: "file_out",
  error_file_id: "file_err",
  request_counts: { total: 2, completed: 1, failed: 1 },
  usage: { tokens: 16 },
  metadata: { source: "test" },
};
const OUTPUT = {
  id: "batch_1:1",
  custom_id: "doc-1",
  response: {
    status_code: 200,
    body: {
      id: "batch_1:1",
      model: "decider-mini",
      version: "1.4.0",
      output_schema_id: "decision.v1",
      output: { answers: { billing: { type: "noul", noul: 0.9 } } },
      usage: { input_tokens: 16, output_tokens: 0, tokens: 16, latency_ms: 23 },
    },
  },
  error: null,
};
const FAILED = {
  id: "batch_1:2",
  custom_id: "doc-2",
  response: null,
  error: { code: "too_long", message: "The text is too long." },
};

const text = (body: string, headers: Record<string, string> = {}): Response =>
  new Response(body, { headers: { "content-type": "application/octet-stream", ...headers } });

const route = (req: RecordedRequest): Response => {
  const url = new URL(req.url);
  const method = req.init?.method;
  if (url.pathname.endsWith("/content")) {
    const row = url.pathname.includes("file_out") ? OUTPUT : FAILED;
    return text(`${JSON.stringify(row)}\n`, { "x-expires-at": "99" });
  }
  if (url.pathname === "/v1/batches" && method === "GET") {
    return json({
      object: "list",
      data: [BATCH],
      first_id: "batch_1",
      last_id: "batch_1",
      has_more: false,
    });
  }
  if (url.pathname === "/v1/files" && method === "GET")
    return json({ object: "list", data: [FILE] });
  if (method === "DELETE") return json({ id: "file_1", object: "file", deleted: true });
  if (url.pathname.startsWith("/v1/files")) return json(FILE);
  return json(BATCH);
};

const client = (respond: (req: RecordedRequest) => Response = route) => {
  const mock = mockFetch(respond);
  return {
    ...mock,
    client: new InolaClient({ apiKey: "k", defaultModel: "test-model", fetch: mock.fetch }),
  };
};

describe("files", () => {
  it("uploads lines as JSONL, purpose first", async () => {
    const { client: c, requests } = client();
    const line = c.batches.line("doc-1", {
      state: "I was charged twice.",
      questions: { billing: noul("Billing?") },
      threshold: 0.5,
    });
    expect(line).toEqual({
      custom_id: "doc-1",
      url: "/v1/infer",
      body: {
        model: "test-model",
        input: {
          state: "I was charged twice.",
          questions: { billing: { type: "noul", instructions: "Billing?" } },
        },
        options: { threshold: 0.5 },
      },
    });
    const file = await c.files.create([line, line]);
    expect(file.id).toBe("file_1");
    const req = requests[0];
    expect(req?.url).toBe("https://api.inola.ai/v1/files");
    expect(req?.init?.method).toBe("POST");
    expect(new Headers(req?.init?.headers).get("content-type")).toBeNull();
    const form = req?.body as FormData;
    expect([...form.keys()]).toEqual(["purpose", "file"]);
    expect(form.get("purpose")).toBe("batch");
    const sent = form.get("file") as File;
    expect(sent.name).toBe("batch_input.jsonl");
    expect(
      (await sent.text())
        .trim()
        .split("\n")
        .map((row) => JSON.parse(row)),
    ).toEqual([line, line]);
  });

  it("uploads text and bytes under a given name", async () => {
    const { client: c, requests } = client();
    await c.files.create('{"custom_id":"a","body":{}}\n', { filename: "mine.jsonl" });
    await c.files.create(new TextEncoder().encode('{"custom_id":"b","body":{}}\n'));
    const first = (requests[0]?.body as FormData | undefined)?.get("file") as File;
    expect(first.name).toBe("mine.jsonl");
    expect(await first.text()).toBe('{"custom_id":"a","body":{}}\n');
    const second = (requests[1]?.body as FormData | undefined)?.get("file") as File;
    expect(await second.text()).toBe('{"custom_id":"b","body":{}}\n');
  });

  it("refuses bad input before sending", async () => {
    const { client: c, requests } = client();
    expect(() => c.batches.line("", { state: "x" })).toThrow(InolaError);
    await expect(c.files.create([])).rejects.toThrow("at least one line");
    await expect(c.files.retrieve("")).rejects.toThrow("File id is required");
    await expect(c.batches.list({ limit: 0 })).rejects.toThrow("limit");
    await expect(c.batches.create("")).rejects.toThrow("input_file_id");
    expect(requests).toHaveLength(0);
  });

  it("lists, retrieves, downloads and deletes", async () => {
    const { client: c, requests } = client();
    expect((await c.files.list()).data.map((f) => f.id)).toEqual(["file_1"]);
    expect((await c.files.retrieve("file_1")).filename).toBe("in.jsonl");
    const content = await c.files.content("file_out");
    expect(content.expires_at).toBe(99);
    expect(JSON.parse(content.content).custom_id).toBe("doc-1");
    expect((await c.files.delete("file_1")).deleted).toBe(true);
    expect(requests.at(-1)?.init?.method).toBe("DELETE");
    expect(requests.at(-1)?.url).toBe("https://api.inola.ai/v1/files/file_1");
  });
});

describe("batches", () => {
  it("creates, lists, retrieves and cancels", async () => {
    const { client: c, requests } = client();
    const batch = await c.batches.create("file_1", { metadata: { source: "test" } });
    expect(requests[0]?.url).toBe("https://api.inola.ai/v1/batches");
    expect(requests[0]?.body).toEqual({
      input_file_id: "file_1",
      completion_window: "24h",
      metadata: { source: "test" },
    });
    expect(batch.request_counts?.failed).toBe(1);
    const listed = await c.batches.list({ limit: 10, after: "batch_0" });
    expect(requests[1]?.url).toBe("https://api.inola.ai/v1/batches?limit=10&after=batch_0");
    expect(listed.last_id).toBe("batch_1");
    await c.batches.retrieve("batch_1");
    expect(requests[2]?.url).toBe("https://api.inola.ai/v1/batches/batch_1");
    await c.batches.cancel("batch_1");
    expect(requests[3]?.url).toBe("https://api.inola.ai/v1/batches/batch_1/cancel");
    expect(requests[3]?.init?.method).toBe("POST");
  });

  it("reads results and failed items", async () => {
    const { client: c } = client();
    const questions = { billing: noul("Billing?") };
    const results = await c.batches.results<typeof questions>("batch_1");
    expect(results.map((r) => r.custom_id)).toEqual(["doc-1", "doc-2"]);
    expect(results[0]?.status_code).toBe(200);
    expect(results[0]?.response?.answers.billing.noul).toBe(0.9);
    expect(results[0]?.response?.version).toBe("1.4.0");
    expect(results[1]?.response).toBeNull();
    expect(results[1]?.error?.code).toBe("too_long");
  });

  it("skips files a batch does not have yet", async () => {
    const { client: c, requests } = client();
    const running = { id: "b", status: "in_progress", input_file_id: "f" } as const;
    expect(await c.batches.results(running)).toEqual([]);
    expect(requests).toHaveLength(0);
  });

  it("an unreadable answer costs only its own item", async () => {
    const broken = {
      ...OUTPUT,
      custom_id: "doc-2",
      response: { status_code: 200, body: { model: "decider-mini" } },
    };
    const lines = [OUTPUT, broken, { ...OUTPUT, custom_id: "doc-3" }];
    const { client: c } = client(() => text(lines.map((line) => JSON.stringify(line)).join("\n")));
    const results = await c.batches.results({ ...BATCH, error_file_id: null });
    expect(results.map((r) => r.custom_id)).toEqual(["doc-1", "doc-2", "doc-3"]);
    expect(results.map((r) => r.response !== null)).toEqual([true, false, true]);
    expect(results[1]?.status_code).toBe(200);
    expect(results[1]?.error).toEqual({
      code: "invalid_response",
      message: "Line 2 of the batch file has a response without `output.answers`.",
    });
  });

  it("rejects a line that is not a batch result", async () => {
    const { client: c } = client(() => text("not json\n"));
    const batch = { ...BATCH, error_file_id: null };
    await expect(c.batches.results(batch)).rejects.toBeInstanceOf(APIResponseValidationError);
  });
});

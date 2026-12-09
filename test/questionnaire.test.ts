import { describe, expect, expectTypeOf, it } from "vitest";
import { choice, InolaClient, InolaError, noul, questionnaire } from "../src";
import { json, mockFetch, type RecordedRequest } from "./helpers";

const FILE = { id: "file_1", object: "file", bytes: 1, filename: "in.jsonl", purpose: "batch" };
const BATCH = {
  id: "batch_1",
  object: "batch",
  status: "validating",
  input_file_id: "file_1",
  request_counts: { total: 2, completed: 0, failed: 0 },
};
const INFER = {
  id: "r1",
  model: "test-model",
  version: "1.0",
  output_schema_id: "decision.v1",
  output: { answers: { billing: { type: "noul", noul: 0.9 } } },
  usage: { input_tokens: 1, output_tokens: 0, tokens: 1, latency_ms: 1 },
};

const review = questionnaire({
  billing: noul("Billing?"),
  tone: choice("Tone?", { calm: null, angry: null }),
});

const setup = (respond: (req: RecordedRequest) => Response) => {
  const mock = mockFetch(respond);
  return {
    ...mock,
    client: new InolaClient({ apiKey: "k", defaultModel: "test-model", fetch: mock.fetch }),
  };
};

describe("questionnaire", () => {
  it("validates and freezes", () => {
    expect(Object.isFrozen(review)).toBe(true);
    expect(() => questionnaire({})).toThrow(InolaError);
    expect(() => questionnaire({ t: choice("?", {}) })).toThrow(/no criteria/);
    expect(JSON.parse(JSON.stringify(review)).billing).toEqual({
      type: "noul",
      instructions: "Billing?",
    });
  });

  it("infer takes a questionnaire or a lone question", async () => {
    const { client, requests } = setup(() => json(INFER));
    await client.infer({ state: "t", questions: review });
    const lone = await client.infer({ state: "t", questions: noul("Billing?") });
    expect(requests[0]?.body).toEqual((await Promise.resolve(requests[0]?.body)) as object);
    expect(requests[1]?.body).toMatchObject({
      input: { questions: { question: { type: "noul", instructions: "Billing?" } } },
    });
    expectTypeOf(lone.answers).toHaveProperty("question");
  });
});

describe("inferMany", () => {
  it("online: a list answers as a list, an object as an object", async () => {
    const { client, requests } = setup(() => json(INFER));
    const list = await client.inferMany({ states: ["a", "b"], questions: review });
    const named = await client.inferMany({ states: { x: "a", y: "b" }, questions: review });
    expect(list).toHaveLength(2);
    expect(Object.keys(named)).toEqual(["x", "y"]);
    expect(requests).toHaveLength(4);
    expectTypeOf(list).toBeArray();
  });

  it("batch: uploads the lines, then creates the batch", async () => {
    const { client, requests } = setup((req) =>
      new URL(req.url).pathname === "/v1/files" ? json(FILE) : json(BATCH),
    );
    const batch = await client.inferMany({
      states: { "doc-1": "a", "doc-2": "b" },
      questions: review,
      mode: "batch",
      threshold: 0.5,
    });
    expect(batch.id).toBe("batch_1");
    expect(requests.map((r) => new URL(r.url).pathname)).toEqual(["/v1/files", "/v1/batches"]);
    const file = (requests[0]?.body as FormData | undefined)?.get("file") as Blob;
    const rows = (await file.text())
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(rows.map((r) => r.custom_id)).toEqual(["doc-1", "doc-2"]);
    expect(rows[0].body.options).toEqual({ threshold: 0.5 });
    expect(rows[0].body.input.questions).toEqual(JSON.parse(JSON.stringify(review)));
    expect(requests[1]?.body).toMatchObject({ input_file_id: "file_1" });
  });

  it("numbers a list in batches.lines", () => {
    const { client } = setup(() => {
      throw new Error("nothing may be sent");
    });
    const lines = client.batches.lines({ states: ["a", "b"], questions: review });
    expect(lines.map((l) => l.custom_id)).toEqual(["0", "1"]);
  });

  it("rejects bad input before sending", async () => {
    const { client } = setup(() => {
      throw new Error("nothing may be sent");
    });
    await expect(client.inferMany({ states: [], questions: review })).rejects.toThrow(
      /At least one input/,
    );
    await expect(
      client.inferMany({ states: "one text" as unknown as string[], questions: review }),
    ).rejects.toThrow(/states must be/);
    await expect(
      client.inferMany({
        states: ["a"],
        questions: review,
        mode: "soon" as unknown as "online",
      }),
    ).rejects.toThrow(/mode/);
  });
});

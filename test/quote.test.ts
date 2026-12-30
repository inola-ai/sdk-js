import { describe, expect, expectTypeOf, it } from "vitest";
import {
  choice,
  InolaClient,
  InolaError,
  noul,
  type Questions,
  type QuoteResponse,
  questionnaire,
  quote,
  score,
  type UnsupportedResponse,
} from "../src";
import { json, mockFetch, type RecordedRequest } from "./helpers";

const STATE = "😀 The weight is 5 kg.";
const ALL = questionnaire({
  weight: quote("What is the weight?", "quantity"),
  heavy: noul("Is it heavy?"),
  unit: choice("Which unit?", { kg: null, lb: null }),
  size: score("How big?", ["small", "big"]),
  injection: noul("ipi"),
});
const SPAN = {
  text: "5 kg",
  start: 16,
  end: 20,
  confidence: 0.93,
  value: { text: "5", start: 16, end: 17 },
  unit: { text: "kg", start: 18, end: 20 },
};
const WEIGHT = { type: "quote", format: "quantity", spans: [SPAN], unsure: 0.02, rest: 0.04 };

const infer = (model: string, answers: object) => ({
  id: "r1",
  model,
  version: "1.0.1",
  output_schema_id: "decision.v1",
  output: { answers },
  usage: { input_tokens: 5, output_tokens: 0, tokens: 5, latency_ms: 3 },
});

const setup = (respond: (req: RecordedRequest) => Response) => {
  const mock = mockFetch(respond);
  return { ...mock, client: new InolaClient({ apiKey: "k", fetch: mock.fetch }) };
};

const sentQuestions = (req?: RecordedRequest): Questions =>
  (req?.body as { input: { questions: Questions } } | undefined)?.input.questions ?? {};

describe("quote", () => {
  it("sends the question and types the answer", async () => {
    const { client, requests } = setup(() => json(infer("resolver-mini", { weight: WEIGHT })));
    const { answers } = await client.infer({
      model: "resolver-mini",
      state: STATE,
      questions: { weight: quote("What is the weight?", "quantity") },
    });
    expect(sentQuestions(requests[0])).toEqual({
      weight: { type: "quote", instructions: "What is the weight?", format: "quantity" },
    });
    expect(quote("?")).toEqual({ type: "quote", instructions: "?" });
    expectTypeOf(answers.weight).toEqualTypeOf<QuoteResponse | UnsupportedResponse>();
    const span = answers.weight.spans?.[0];
    expect(span?.unit?.text).toBe("kg");
    expect([...STATE].slice(span?.start, span?.end).join("")).toBe("5 kg");
  });

  it("rejects a question without text", () => {
    expect(() => questionnaire({ q: quote(" ") })).toThrow(/"q" instructions must be/);
    // @ts-expect-error not a format
    quote("?", "currency");
  });
});

describe("any questions for any model", () => {
  it.each([
    ["cordon-mini", ["injection"]],
    ["decider-mini", ["heavy", "unit", "size"]],
    ["decider", ["heavy", "unit", "size"]],
    ["resolver-mini-1.0.1", ["weight", "heavy", "unit", "size"]],
    ["some-new-model", Object.keys(ALL)],
  ])("%s", async (model, asked) => {
    const { client, requests } = setup((req) =>
      json(
        infer(
          model,
          Object.fromEntries(
            Object.keys(sentQuestions(req))
              .reverse()
              .map((name) => [name, { type: "noul", noul: 0.5 }]),
          ),
        ),
      ),
    );
    const { answers } = await client.infer({ model, state: STATE, questions: ALL });
    expect(Object.keys(sentQuestions(requests[0]))).toEqual(asked);
    expect(Object.keys(answers)).toEqual(Object.keys(ALL));
    for (const [name, answer] of Object.entries(answers)) {
      expect(answer.type).toBe(asked.includes(name) ? "noul" : "unsupported");
    }
    expectTypeOf(answers.heavy.noul).toEqualTypeOf<number | undefined>();
    expectTypeOf(answers.unit.choice).toEqualTypeOf<"kg" | "lb" | undefined>();
  });

  it("makes no request when the model answers none", async () => {
    const { client, requests } = setup(() => json({}));
    const request = { model: "decider-mini", questions: quote("What is the weight?") };
    const expected = {
      model: "decider-mini",
      answers: { question: { type: "unsupported", question_type: "quote" } },
      usage: { input_tokens: 0, output_tokens: 0, tokens: 0 },
    };
    expect(await client.infer({ ...request, state: STATE })).toEqual(expected);
    expect(await client.inferMany({ ...request, states: [STATE] })).toEqual([expected]);
    const { requestId } = await client.infer({ ...request, state: STATE }).withResponse();
    expect(requestId).toBeUndefined();
    expect(() => client.batches.line("a", { ...request, state: STATE })).toThrow(InolaError);
    await expect(client.inferMany({ ...request, states: [] })).rejects.toThrow(/At least one/);
    expect(requests).toHaveLength(0);
  });

  it("leaves them out of a batch and reports them in its results", async () => {
    const line = JSON.stringify({
      id: "b:1",
      custom_id: "a",
      response: {
        status_code: 200,
        body: infer("decider-mini", { heavy: { type: "noul", noul: 0.1 } }),
      },
      error: null,
    });
    const { client } = setup(() => new Response(line));
    const questions = { weight: quote("?"), heavy: noul("?") };
    const built = client.batches.line("a", { model: "decider-mini", state: STATE, questions });
    expect(built.body).toMatchObject({ input: { questions: { heavy: { type: "noul" } } } });
    expect(built.body).not.toHaveProperty("input.questions.weight");

    const batch = {
      id: "b",
      status: "completed",
      input_file_id: "f",
      output_file_id: "o",
    } as const;
    const [marked] = await client.batches.results(batch, { questions });
    expect(Object.keys(marked?.response?.answers ?? {})).toEqual(["weight", "heavy"]);
    expect(marked?.response?.answers.weight.type).toBe("unsupported");
    expect(marked?.response?.answers.heavy.noul).toBe(0.1);
    const [plain] = await client.batches.results(batch);
    expect(Object.keys(plain?.response?.answers ?? {})).toEqual(["heavy"]);
  });
});

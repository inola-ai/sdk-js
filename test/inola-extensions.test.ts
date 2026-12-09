import { describe, expect, it } from "vitest";
import {
  APIError,
  APIResponseValidationError,
  choice,
  InolaClient,
  InolaError,
  noul,
  RateLimitError,
} from "../src";
import { json, mockFetch } from "./helpers";

/** An `infer` response of the detector, with the `detect` question answered as given. */
const inferVerdict = (answer: Record<string, unknown> = {}) => ({
  id: "req_01J",
  model: "cordon-mini",
  version: "2.2.1",
  output_schema_id: "decision.v1",
  output: {
    answers: {
      injection: {
        type: "noul",
        noul: 0.97,
        threshold: 0.5,
        verdict: true,
        verdicts: { "fpr_1e-03": true },
        ...answer,
      },
    },
  },
  usage: { input_tokens: 12, output_tokens: 0, tokens: 12, latency_ms: 74 },
  created_at: "2026-12-04T13:28:38Z",
});
const VERDICT = inferVerdict();
const DETECT_QUESTIONS = { injection: { type: "noul", instructions: "ipi" } };

const LIMITED = {
  error: {
    code: "rate_limited",
    message: "Free plan limit reached.",
    limit: {
      name: "requests_per_minute",
      value: 60,
      unit: "requests",
      window: "1m",
      model: "test-model",
    },
    plan: "free",
    upgrade: { plan: "pro", value: 600, url: "https://console.inola.ai/billing" },
  },
};

describe("detect", () => {
  it("asks /v1/infer with the question ipi and returns the verdict", async () => {
    const { fetch, requests } = mockFetch(() => json(VERDICT));
    const client = new InolaClient({ apiKey: "k", fetch });
    const result = await client.detect({
      model: "test-detector",
      text: "some ignore it text",
      threshold: 0.4,
    });
    expect(requests[0]?.url.endsWith("/v1/infer")).toBe(true);
    expect(requests[0]?.body).toEqual({
      model: "test-detector",
      input: { state: "some ignore it text", questions: DETECT_QUESTIONS },
      options: { threshold: 0.4 },
    });
    expect(result).toEqual({
      id: "req_01J",
      model: "cordon-mini-2.2.1",
      is_injection: true,
      score: 0.97,
      threshold: 0.5,
      verdicts: { "fpr_1e-03": true },
      n_tokens: 12,
      latency_ms: 74,
    });
  });

  it("omits options that are not set", async () => {
    const { fetch, requests } = mockFetch(() => json(inferVerdict({ verdict: false })));
    const client = new InolaClient({ apiKey: "k", fetch });
    await client.detect({ text: "hello", model: "cordon-mini" });
    expect(requests[0]?.body).toEqual({
      model: "cordon-mini",
      input: { state: "hello", questions: DETECT_QUESTIONS },
    });
  });

  it("sends an empty text, which the detector answers as clean", async () => {
    const { fetch, requests } = mockFetch(() => json(inferVerdict({ verdict: false })));
    const client = new InolaClient({ apiKey: "k", fetch });
    await expect(client.detect({ model: "m", text: "" })).resolves.toMatchObject({
      is_injection: false,
    });
    expect(requests[0]?.body).toMatchObject({ input: { state: "" } });
  });

  it("rejects a text that is not a string and a threshold outside 0 to 1 without sending", async () => {
    const { fetch, requests } = mockFetch(() => json(VERDICT));
    const client = new InolaClient({ apiKey: "k", fetch });
    // @ts-expect-error text must be a string
    await expect(client.detect({ model: "m", text: null })).rejects.toThrow(InolaError);
    await expect(client.detect({ model: "m", text: "x", threshold: 1.5 })).rejects.toThrow(
      /threshold/,
    );
    expect(requests).toHaveLength(0);
  });

  it("throws APIResponseValidationError for a 2xx body that is not a verdict", async () => {
    const html = new Response("<html>Welcome to nginx</html>", {
      status: 200,
      headers: { "content-type": "text/html", "x-request-id": "req_html" },
    });
    const client = new InolaClient({ apiKey: "k", fetch: async () => html });
    const err = await client.detect({ model: "m", text: "x" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(APIResponseValidationError);
    expect(err).toBeInstanceOf(APIError);
    expect(err).toMatchObject({
      status: 200,
      body: "<html>Welcome to nginx</html>",
      requestId: "req_html",
      message:
        "The detect response is not a verdict: `output.answers.injection.verdict` is missing or not a boolean.",
    });

    for (const [field, value] of [
      ["verdict", "true"],
      ["noul", undefined],
    ] as const) {
      const { fetch } = mockFetch(() => json(inferVerdict({ [field]: value })));
      const partial = new InolaClient({ apiKey: "k", fetch });
      await expect(partial.detect({ model: "m", text: "x" })).rejects.toThrow(
        `injection.${field}\` is missing`,
      );
    }
    const { model: _model, ...noModel } = VERDICT;
    const unnamed = new InolaClient({ apiKey: "k", fetch: mockFetch(() => json(noModel)).fetch });
    await expect(unnamed.detect({ model: "m", text: "x" })).rejects.toThrow("`model` is missing");
    const array = new InolaClient({ apiKey: "k", fetch: mockFetch(() => json([VERDICT])).fetch });
    await expect(array.detect({ model: "m", text: "x" })).rejects.toThrow(
      APIResponseValidationError,
    );
  });

  it("requires a model", async () => {
    const { fetch, requests } = mockFetch(() => json(VERDICT));
    const client = new InolaClient({ apiKey: "k", fetch });
    // @ts-expect-error model is required
    await expect(client.detect({ text: "x" })).rejects.toThrow(/Model is required/);
    expect(requests).toHaveLength(0);
  });
});

describe("infer", () => {
  const RESPONSE = {
    id: "req_01",
    model: "decider-mini",
    version: "1.4.0",
    output_schema_id: "decision.v1",
    output: {
      answers: {
        billing: { type: "noul", noul: 0.95, allow_unsure: false },
        topic: {
          type: "choice",
          choice: "billing",
          confidence: 0.99,
          probabilities: { billing: 0.99, other: 0.01 },
          allow_unsure: true,
          unsure: 0.004,
          probabilities_with_unsure: { billing: 0.986, other: 0.01, unsure: 0.004 },
        },
      },
    },
    usage: { input_tokens: 10, output_tokens: 0, tokens: 10, latency_ms: 37 },
    created_at: "2026-12-04T13:28:38Z",
  };

  it("posts model, version, input and options and lifts the answers", async () => {
    const { fetch, requests } = mockFetch(() => json(RESPONSE));
    const client = new InolaClient({ apiKey: "k", fetch });
    const result = await client.infer({
      model: "decider-mini",
      version: "1.4.0",
      state: { message: "I was charged twice." },
      questions: {
        billing: noul("Is this about billing?"),
        topic: { ...choice(null, { billing: null, other: null }), allow_unsure: true },
      },
    });
    expect(requests[0]?.url).toBe("https://api.inola.ai/v1/infer");
    expect(requests[0]?.body).toEqual({
      model: "decider-mini",
      version: "1.4.0",
      input: {
        state: { message: "I was charged twice." },
        questions: {
          billing: { type: "noul", instructions: "Is this about billing?" },
          topic: {
            type: "choice",
            instructions: null,
            criteria: { billing: null, other: null },
            allow_unsure: true,
          },
        },
      },
    });
    expect(result.version).toBe("1.4.0");
    expect(result.answers.billing.noul).toBe(0.95);
    expect(result.answers.topic.unsure).toBe(0.004);
    expect(result.usage.latency_ms).toBe(37);
    expect(result).not.toHaveProperty("output");
  });

  it("uses the default model and leaves questions out when none are given", async () => {
    const { fetch, requests } = mockFetch(() => json(RESPONSE));
    const client = new InolaClient({ apiKey: "k", fetch, defaultModel: "cordon-mini" });
    await client.infer({ state: "text" });
    expect(requests[0]?.body).toEqual({ model: "cordon-mini", input: { state: "text" } });
  });

  it("rejects a missing model or state without sending", async () => {
    const { fetch, requests } = mockFetch(() => json(RESPONSE));
    delete process.env.INOLA_DEFAULT_MODEL;
    const client = new InolaClient({ apiKey: "k", fetch });
    await expect(client.infer({ state: "x" })).rejects.toThrow(/Model is required/);
    // @ts-expect-error state is required
    await expect(client.infer({ model: "m" })).rejects.toThrow(/State is required/);
    expect(requests).toHaveLength(0);
    process.env.INOLA_DEFAULT_MODEL = "test-model";
  });

  it("throws APIResponseValidationError when the answers are missing", async () => {
    const { fetch } = mockFetch(() => json({ ...RESPONSE, output: {} }));
    const client = new InolaClient({ apiKey: "k", fetch });
    await expect(client.infer({ model: "m", state: "x" })).rejects.toThrow(
      APIResponseValidationError,
    );
  });
});

describe("models", () => {
  it("reads data and retrieves one model", async () => {
    const card = { id: "decider-mini", name: "decider-mini", default_version: "1.4.0" };
    const { fetch, requests } = mockFetch((req) =>
      json(req.url.endsWith("/v1/models") ? { object: "list", data: [card] } : card),
    );
    const client = new InolaClient({ apiKey: "k", fetch });
    expect(await client.models.list()).toEqual([card]);
    expect(await client.models.retrieve("decider-mini")).toEqual(card);
    expect(requests[1]?.url).toBe("https://api.inola.ai/v1/models/decider-mini");
  });
});

describe("error details", () => {
  it("reads error.code", () => {
    const err = APIError.fromResponse(
      400,
      { error: { code: "invalid_request", message: "bad" } },
      new Headers(),
    );
    expect(err.code).toBe("invalid_request");
  });

  it("has no code without an error object", () => {
    expect(APIError.fromResponse(400, { message: "bad" }, new Headers()).code).toBeUndefined();
    expect(APIError.fromResponse(502, "upstream down", new Headers()).code).toBeUndefined();
  });

  it("carries the limit, plan and upgrade of a 429", () => {
    const err = APIError.fromResponse(429, LIMITED, new Headers({ "retry-after": "3" }));
    expect(err).toBeInstanceOf(RateLimitError);
    const limited = err as RateLimitError;
    expect(limited.code).toBe("rate_limited");
    expect(limited.limit).toEqual(LIMITED.error.limit);
    expect(limited.plan).toBe("free");
    expect(limited.upgrade).toEqual(LIMITED.error.upgrade);
    expect(limited.retryAfterMs).toBe(3000);
  });

  it("leaves the 429 details undefined when the body has none", () => {
    const err = APIError.fromResponse(
      429,
      { error: { message: "slow down" } },
      new Headers(),
    ) as RateLimitError;
    expect([err.limit, err.plan, err.upgrade]).toEqual([undefined, undefined, undefined]);
  });
});

describe("allow_unsure", () => {
  it("is sent only when set, and the answer fields are read as they come", async () => {
    const answer = {
      model: "test-model",
      usage: { input_tokens: 5, output_tokens: 0 },
      answers: {
        q: {
          type: "noul",
          noul: 0.93,
          allow_unsure: true,
          unsure: 0.12,
          probabilities_with_unsure: { true: 0.82, false: 0.06, unsure: 0.12 },
        },
      },
    };
    const { fetch, requests } = mockFetch(() => json(answer));
    const client = new InolaClient({ apiKey: "k", fetch });
    const withIt = await client.systemOne({
      state: "x",
      questions: { q: { ...noul("Is it?"), allow_unsure: true } },
    });
    expect(requests[0]?.body).toMatchObject({ questions: { q: { allow_unsure: true } } });
    expect(withIt.answers.q.unsure).toBe(0.12);
    await client.systemOne({ state: "x", questions: { q: noul("Is it?") } });
    expect(JSON.stringify(requests[1]?.body)).not.toContain("allow_unsure");
  });
});

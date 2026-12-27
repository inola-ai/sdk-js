import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  APIConnectionError,
  APIUserAbortError,
  choice,
  ENV,
  InolaClient,
  type InolaClientConfig,
  InolaError,
  noul,
  type Questions,
  score,
  VERSION,
} from "../src";
import { DEFAULT_BASE_URL } from "../src/client";
import { MIN_COMPRESSED_BODY_BYTES } from "../src/compression";
import { DEFAULT_LOG_LEVEL, LOG_LEVELS } from "../src/logging";
import { DEFAULT_RETRY_POLICY, DEFAULT_TIMEOUT_MS } from "../src/retry";
import { describeRuntime } from "../src/runtime";
import { json, mockFetch } from "./helpers";

/** Read the API key from an outgoing request. */
const sentApiKey = async (config: InolaClientConfig = {}): Promise<string | undefined> => {
  const { fetch, requests } = mockFetch(() => json({ models: [] }));
  await new InolaClient({ ...config, fetch }).models.list();
  const headers = requests[0]?.init?.headers as Record<string, string> | undefined;
  return headers?.Authorization?.replace(/^Bearer /, "");
};

const DEFAULT_MODEL = "test-model";

const SYSTEM_ONE_RESPONSE = {
  model: "m",
  answers: { q1: { type: "noul", noul: 0.5 } },
  usage: { input_tokens: 1, output_tokens: 1 },
};

describe("InolaClient configuration", () => {
  const savedEnv = { ...process.env };
  beforeEach(() => {
    for (const name of Object.values(ENV)) delete process.env[name];
  });
  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it("falls back to defaults when neither config nor env is set", () => {
    const client = new InolaClient({ apiKey: "k" });
    expect(client.baseURL).toBe(DEFAULT_BASE_URL);
    expect(client.defaultModel).toBeUndefined();
    expect(client.logLevel).toBe(DEFAULT_LOG_LEVEL);
    expect(client.retry).toEqual(DEFAULT_RETRY_POLICY);
    expect(client.timeout).toBe(DEFAULT_TIMEOUT_MS);
  });

  it("reads every setting from the environment", async () => {
    process.env[ENV.apiKey] = "env-key";
    process.env[ENV.baseURL] = "https://env.test";
    process.env[ENV.defaultModel] = "env-model";
    process.env[ENV.logLevel] = "debug";
    const client = new InolaClient();
    await expect(sentApiKey()).resolves.toBe("env-key");
    expect(client.baseURL).toBe("https://env.test");
    expect(client.defaultModel).toBe("env-model");
    expect(client.logLevel).toBe("debug");
  });

  it("prefers config over the environment", async () => {
    process.env[ENV.apiKey] = "env-key";
    process.env[ENV.baseURL] = "https://env.test";
    process.env[ENV.defaultModel] = "env-model";
    process.env[ENV.logLevel] = "debug";
    const client = new InolaClient({
      apiKey: "code-key",
      baseURL: "https://code.test",
      defaultModel: "code-model",
      logLevel: "error",
    });
    await expect(sentApiKey({ apiKey: "code-key" })).resolves.toBe("code-key");
    expect(client.baseURL).toBe("https://code.test");
    expect(client.defaultModel).toBe("code-model");
    expect(client.logLevel).toBe("error");
  });

  it("keeps the API key off the instance so logging the client cannot leak it", () => {
    const client = new InolaClient({ apiKey: "super-secret" });
    expect("apiKey" in client).toBe(false);
    expect(Object.values(client)).not.toContain("super-secret");
    expect(JSON.stringify(client)).not.toContain("super-secret");
  });

  it("rejects an API key that fetch would refuse as a header, without repeating it", () => {
    for (const apiKey of ["sk-first\nsk-second", "sk with space", "sk-ключ"]) {
      expect(() => new InolaClient({ apiKey })).toThrow(InolaError);
      expect(() => new InolaClient({ apiKey })).not.toThrow(apiKey);
    }
    expect(() => new InolaClient({ apiKey: "sk-live_AZaz09.~+/=" })).not.toThrow();
  });

  it("treats empty and whitespace-only env values as unset", () => {
    process.env[ENV.apiKey] = "k";
    process.env[ENV.baseURL] = "   ";
    process.env[ENV.defaultModel] = "";
    process.env[ENV.logLevel] = "";
    const client = new InolaClient();
    expect(client.baseURL).toBe(DEFAULT_BASE_URL);
    expect(client.defaultModel).toBeUndefined();
    expect(client.logLevel).toBe(DEFAULT_LOG_LEVEL);
  });

  it("throws a InolaError naming the env var when no API key is available", () => {
    expect(() => new InolaClient()).toThrow(InolaError);
    expect(() => new InolaClient()).toThrow(ENV.apiKey);
  });

  it("rejects systemOne without sending when no model is given or set", async () => {
    const { fetch, requests } = mockFetch(() => json(SYSTEM_ONE_RESPONSE));
    const client = new InolaClient({ apiKey: "k", fetch });
    await expect(
      client.systemOne({ state: "s", questions: { q: noul("Is it?") } }),
    ).rejects.toThrow(/Model is required/);
    expect(requests).toHaveLength(0);
  });

  it("strips trailing slashes from baseURL from either source", () => {
    process.env[ENV.baseURL] = "https://example.test///";
    expect(new InolaClient({ apiKey: "k" }).baseURL).toBe("https://example.test");
    expect(new InolaClient({ apiKey: "k", baseURL: "https://x.test/" }).baseURL).toBe(
      "https://x.test",
    );
  });

  it.each(LOG_LEVELS)("accepts log level %s", (level) => {
    expect(new InolaClient({ apiKey: "k", logLevel: level }).logLevel).toBe(level);
    process.env[ENV.logLevel] = level;
    expect(new InolaClient({ apiKey: "k" }).logLevel).toBe(level);
  });

  it("rejects an invalid log level and names where it came from", () => {
    process.env[ENV.logLevel] = "loud";
    expect(() => new InolaClient({ apiKey: "k" })).toThrow(InolaError);
    expect(() => new InolaClient({ apiKey: "k" })).toThrow(`"loud" from ${ENV.logLevel}`);
    expect(() => new InolaClient({ apiKey: "k" })).toThrow(LOG_LEVELS.join(", "));
    // biome-ignore lint/suspicious/noExplicitAny: deliberately bypassing the type to mimic a JS caller
    expect(() => new InolaClient({ apiKey: "k", logLevel: "loud" as any })).toThrow(
      "the `logLevel` option",
    );
  });
});

describe("requests", () => {
  it("sends auth and identifying headers", async () => {
    const { fetch, requests } = mockFetch(() => json({ models: [] }));
    const client = new InolaClient({ apiKey: "secret", baseURL: "https://x.test", fetch });
    await client.models.list();

    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe("https://x.test/v1/models");
    expect(requests[0]?.init?.method).toBe("GET");
    const headers = requests[0]?.init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer secret");
    expect(headers["User-Agent"]).toBe(`inola-sdk-js/${VERSION} ${describeRuntime()}`);
    expect(headers["X-Inola-SDK"]).toBe(`inola-sdk/${VERSION}`);
    expect(headers["X-Inola-Runtime"]).toBe(describeRuntime());
    expect(headers["X-Inola-Runtime"]).toMatch(/^node\/\d+\.\d+\.\d+ \(\w+; \w+\)$/);
    expect(headers["Content-Type"]).toBeUndefined();
  });

  it("merges defaultHeaders and per-call headers, per-call winning, never clobbering auth", async () => {
    const { fetch, requests } = mockFetch(() => json({ models: [] }));
    const client = new InolaClient({
      apiKey: "secret",
      fetch,
      defaultHeaders: { "X-Trace": "client", "X-Only-Default": "yes", Authorization: "nope" },
    });
    await client.models.list({ headers: { "X-Trace": "call", "X-Only-Call": "yes" } });
    const headers = requests[0]?.init?.headers as Record<string, string>;
    expect(headers["X-Trace"]).toBe("call");
    expect(headers["X-Only-Default"]).toBe("yes");
    expect(headers["X-Only-Call"]).toBe("yes");
    expect(headers.Authorization).toBe("Bearer secret");
  });

  it.each([{ cards: [] }, { cards: [{ name: "m", description: "d", release_date: "2026" }] }])(
    "models.list() unwraps the documented response: %j",
    async ({ cards }) => {
      const { fetch } = mockFetch(() => json({ models: cards }));
      const client = new InolaClient({ apiKey: "k", fetch });
      expect(await client.models.list()).toEqual(cards);
      const { data, response } = await client.models.list().withResponse();
      expect(data).toEqual(cards);
      expect(response.status).toBe(200);
    },
  );

  it.each(
    [null, [], { models: { models: [] } }, { models: null }, { models: "bad" }, { ok: true }].map(
      (wire) => ({ wire }),
    ),
  )("models.list() fails clearly on an unrecognized shape: %j", async ({ wire }) => {
    const { fetch } = mockFetch(() => json(wire));
    await expect(new InolaClient({ apiKey: "k", fetch }).models.list()).rejects.toThrow(
      "Unexpected response shape from GET /v1/models",
    );
  });

  it("preserves employee-only model fields through raw access", async () => {
    const wire = {
      models: [{ name: "m", description: "d", release_date: "2026", tags: ["internal"] }],
    };
    const { fetch } = mockFetch(() => json(wire));
    const raw = await new InolaClient({ apiKey: "k", fetch }).models.list().asResponse();
    expect(raw.bodyUsed).toBe(false);
    expect(await raw.json()).toEqual(wire);
  });

  it("posts the systemOne payload with the default model", async () => {
    const { fetch, requests } = mockFetch(() => json(SYSTEM_ONE_RESPONSE));
    const client = new InolaClient({ apiKey: "k", baseURL: "https://x.test", fetch });
    const result = await client.systemOne({ state: { a: 1 }, questions: { q1: noul("x") } });

    expect(requests[0]?.url).toBe("https://x.test/v1/systemone");
    expect(requests[0]?.init?.method).toBe("POST");
    expect(requests[0]?.body).toEqual({
      state: { a: 1 },
      model: DEFAULT_MODEL,
      questions: { q1: { type: "noul", instructions: "x", criteria: undefined } },
    });
    expect(result.answers.q1.noul).toBe(0.5);
  });

  it("sends the request object as the payload, filling in the default model", async () => {
    const { fetch, requests } = mockFetch(() => json(SYSTEM_ONE_RESPONSE));
    const client = new InolaClient({ apiKey: "k", fetch });
    const request = { state: { a: 1 }, questions: { q1: noul("x") } };
    await client.systemOne(request);
    expect(requests[0]?.body).toEqual({ ...request, model: DEFAULT_MODEL });
    // Passing the same object with `model` set sends it byte-for-byte.
    await client.systemOne({ ...request, model: "explicit" });
    expect(requests[1]?.body).toEqual({ ...request, model: "explicit" });
  });

  it("sends NaN and infinities as strings", async () => {
    const { fetch, requests } = mockFetch(() => json(SYSTEM_ONE_RESPONSE));
    const client = new InolaClient({ apiKey: "k", fetch });
    await client.systemOne({
      state: { value: Number.NaN, values: [1, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY] },
      questions: { q1: noul("x") },
    });
    expect(requests[0]?.body).toMatchObject({
      state: { value: "NaN", values: [1, "Infinity", "-Infinity"] },
    });
  });

  it("sends the request as it was when systemOne was called", async () => {
    const state = { note: "before", tags: ["a"] };
    const questions = { q1: noul("Is it clear?") };
    const { fetch, requests } = mockFetch(() => json(SYSTEM_ONE_RESPONSE));
    const pending = new InolaClient({ apiKey: "k", fetch }).systemOne({ state, questions });
    state.note = "after";
    state.tags.push("b");
    questions.q1.instructions = "changed";
    await pending;
    expect(requests[0]?.body).toMatchObject({
      state: { note: "before", tags: ["a"] },
      questions: { q1: { instructions: "Is it clear?" } },
    });
  });

  it("rejects with a TypeError before sending when the request holds a cycle", async () => {
    const state: Record<string, unknown> = { note: "s" };
    state.self = state;
    const { fetch, requests } = mockFetch(() => json(SYSTEM_ONE_RESPONSE));
    await expect(
      new InolaClient({ apiKey: "k", fetch }).systemOne({
        state: state as Record<string, string>, // a cycle has no JSON type
        questions: { q1: noul("?") },
      }),
    ).rejects.toThrow(TypeError);
    expect(requests).toHaveLength(0);
  });

  it("honors per-call model and client defaultModel", async () => {
    const { fetch, requests } = mockFetch(() => json(SYSTEM_ONE_RESPONSE));
    const client = new InolaClient({ apiKey: "k", fetch, defaultModel: "client-default" });
    await client.systemOne({ state: "s", questions: { q: choice("c", { a: null }) } });
    await client.systemOne({
      state: "s",
      questions: { q: choice("c", { a: null }) },
      model: "per-call",
    });
    expect(requests[0]?.body).toMatchObject({ model: "client-default" });
    expect(requests[1]?.body).toMatchObject({ model: "per-call" });
  });

  it("aborting the caller's signal aborts the signal handed to fetch, and wraps the error", async () => {
    const ac = new AbortController();
    const { fetch, requests } = mockFetch(() => {
      ac.abort();
      throw new DOMException("aborted", "AbortError");
    });
    const client = new InolaClient({ apiKey: "k", fetch });
    await expect(client.models.list({ signal: ac.signal })).rejects.toBeInstanceOf(
      APIUserAbortError,
    );
    expect(requests[0]?.init?.signal?.aborted).toBe(true);
  });

  it("wraps network failures in APIConnectionError with the cause", async () => {
    const boom = new TypeError("fetch failed");
    const { fetch } = mockFetch(() => {
      throw boom;
    });
    const client = new InolaClient({ apiKey: "k", fetch, retry: { maxRetries: 0 } });
    const err = await client.models.list().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(APIConnectionError);
    expect((err as APIConnectionError).cause).toBe(boom);
    expect((err as Error).message).toContain("fetch failed");
  });
});

describe("request compression", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const state = "x".repeat(MIN_COMPRESSED_BODY_BYTES);

  const send = async (
    config: InolaClientConfig = {},
    headers?: Record<string, string>,
    body: { state: string } = { state },
  ) => {
    const { fetch, requests } = mockFetch((req) =>
      json(req.init?.method === "GET" ? { models: [] } : SYSTEM_ONE_RESPONSE),
    );
    const client = new InolaClient({ apiKey: "k", fetch, ...config });
    await client.systemOne({ ...body, questions: { q1: noul("?") } }, { headers });
    await client.models.list();
    const [post, get] = requests.map((r) => new Headers(r.init?.headers));
    return { client, requests, post, get };
  };

  it("compression zstd sends bodies as zstd", async () => {
    const { client, requests, post, get } = await send({ compression: "zstd" });
    expect(client.compression).toBe("zstd");
    expect(post?.get("content-encoding")).toBe("zstd");
    expect(requests[0]?.init?.body).toBeInstanceOf(Uint8Array);
    expect(requests[0]?.body).toMatchObject({ state });
    expect(get?.has("content-encoding")).toBe(false);
  });

  it("sends bodies uncompressed by default, even where zstd is available", async () => {
    const { client, requests, post } = await send();
    expect(client.compression).toBe(false);
    expect(post?.has("content-encoding")).toBe(false);
    expect(typeof requests[0]?.init?.body).toBe("string");
    expect(requests[0]?.body).toMatchObject({ state });
  });

  it("sends bodies under 1 KiB uncompressed", async () => {
    const { client, requests, post } = await send({ compression: "zstd" }, undefined, {
      state: "x",
    });
    expect(client.compression).toBe("zstd");
    expect(post?.has("content-encoding")).toBe(false);
    expect(typeof requests[0]?.init?.body).toBe("string");
    expect(requests[0]?.body).toMatchObject({ state: "x" });
  });

  it("measures the body in UTF-8 bytes", async () => {
    // Each "é" is one UTF-16 code unit and two UTF-8 bytes.
    const accented = "é".repeat(MIN_COMPRESSED_BODY_BYTES / 2);
    const { post } = await send({ compression: "zstd" }, undefined, { state: accented });
    expect(post?.get("content-encoding")).toBe("zstd");
  });

  it("compression false sends bodies uncompressed and drops a caller's Content-Encoding", async () => {
    const { requests, post } = await send({ compression: false }, { "content-encoding": "br" });
    expect(post?.has("content-encoding")).toBe(false);
    expect(typeof requests[0]?.init?.body).toBe("string");
    expect(requests[0]?.body).toMatchObject({ state });
  });

  it("replaces a caller's Content-Encoding with the one the body is compressed with", async () => {
    const { post } = await send({ compression: "zstd" }, { "Content-Encoding": "br" });
    expect(post?.get("content-encoding")).toBe("zstd");
  });

  it("sends bodies uncompressed without zstd and rejects an explicit zstd", async () => {
    vi.spyOn(process, "getBuiltinModule").mockReturnValue({});
    const { client, requests, post } = await send();
    expect(client.compression).toBe(false);
    expect(post?.has("content-encoding")).toBe(false);
    expect(typeof requests[0]?.init?.body).toBe("string");
    expect(() => new InolaClient({ apiKey: "k", compression: "zstd" })).toThrow(
      "zstd compression requires Node.js 22.15 or newer. Pass `compression: false` instead.",
    );
  });

  it.each(["gzip", "br"])("rejects compression %s", (compression) => {
    expect(
      () =>
        new InolaClient({
          apiKey: "k",
          compression: compression as unknown as InolaClientConfig["compression"],
        }),
    ).toThrow(`\`compression\` must be "zstd" or false, got "${compression}".`);
  });

  it("aborts while compressing the body", async () => {
    const controller = new AbortController();
    const { fetch, requests } = mockFetch(() => json(SYSTEM_ONE_RESPONSE));
    // zstdCompress aborts the request and never calls back.
    vi.spyOn(process, "getBuiltinModule").mockReturnValue({
      zstdCompress: () => controller.abort(),
    });
    const client = new InolaClient({ apiKey: "k", fetch, compression: "zstd" });
    const err = await client
      .systemOne({ state, questions: { q1: noul("?") } }, { signal: controller.signal })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(APIUserAbortError);
    expect(requests).toHaveLength(0);
  });

  it("compresses the body of a request sent with a signal that doesn't abort", async () => {
    const { fetch, requests } = mockFetch(() => json(SYSTEM_ONE_RESPONSE));
    const client = new InolaClient({ apiKey: "k", fetch, compression: "zstd" });
    await client.systemOne(
      { state, questions: { q1: noul("?") } },
      { signal: new AbortController().signal },
    );
    expect(new Headers(requests[0]?.init?.headers).get("content-encoding")).toBe("zstd");
    expect(requests[0]?.body).toMatchObject({ state });
  });

  it("rejects with the compression error, without sending, when zstd fails", async () => {
    const failure = new Error("zstd failed");
    const { fetch, requests } = mockFetch(() => json(SYSTEM_ONE_RESPONSE));
    vi.spyOn(process, "getBuiltinModule").mockReturnValue({
      zstdCompress: (_data: Uint8Array, callback: (err: Error | null) => void) => callback(failure),
    });
    const client = new InolaClient({ apiKey: "k", fetch, compression: "zstd" });
    await expect(
      client.systemOne(
        { state, questions: { q1: noul("?") } },
        { signal: new AbortController().signal },
      ),
    ).rejects.toBe(failure);
    expect(requests).toHaveLength(0);
  });
});

describe("question builders", () => {
  it("choice accepts a criteria object as-is", () => {
    expect(choice("q", { a: "desc", b: null })).toEqual({
      type: "choice",
      instructions: "q",
      criteria: { a: "desc", b: null },
    });
  });

  it("choice rejects the removed label-list shorthand in JavaScript too", () => {
    expect(() => {
      // @ts-expect-error exercise plain JavaScript input
      choice("q", ["a", "b"]);
    }).toThrow(InolaError);
  });

  it("noul allows describing one side, both, or neither", () => {
    expect(noul("q")).toEqual({ type: "noul", instructions: "q", criteria: undefined });
    expect(noul("q", { true: "yes means this" })).toEqual({
      type: "noul",
      instructions: "q",
      criteria: { true: "yes means this" },
    });
    expect(noul("q", { false: "no means this" }).criteria).toEqual({ false: "no means this" });
    expect(noul("q", { true: "a", false: "b" }).criteria).toEqual({ true: "a", false: "b" });
  });

  it("descriptions can be JSON objects, not only strings", () => {
    const rich = { summary: "warm", examples: ["hi!", "welcome"] };
    expect(choice("q", { friendly: rich, hostile: null }).criteria.friendly).toEqual(rich);
    expect(score("q", [rich, "meh"]).criteria[0]).toEqual(rich);
    expect(noul("q", { true: rich }).criteria?.true).toEqual(rich);
  });

  it("choice answers carry the winning label", async () => {
    const { fetch } = mockFetch(() =>
      json({
        model: "m",
        answers: {
          q: { type: "choice", choice: "b", confidence: 0.9, probabilities: { a: 0.1, b: 0.9 } },
        },
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    );
    const r = await new InolaClient({ apiKey: "k", fetch }).systemOne({
      state: "s",
      questions: {
        q: choice("q", { a: null, b: null }),
      },
    });
    expect(r.answers.q.choice).toBe("b");
  });

  it("score keeps the list it was given and rejects maps", () => {
    expect(score("q", ["bad", "good"]).criteria).toEqual(["bad", "good"]);
    // biome-ignore lint/suspicious/noExplicitAny: deliberately malformed, as a JS caller might send
    expect(() => score("q", { 0: "bad", 1: "good" } as any)).toThrow(
      "Score criteria must be a list of descriptions indexed by score from zero, not a map.",
    );
  });
});

describe("wire format", () => {
  it("preserves null instructions and criteria values", async () => {
    const { fetch, requests } = mockFetch(() => json(SYSTEM_ONE_RESPONSE));
    const questions = {
      noul: noul(null, { true: "yes", false: null }),
      noCriteria: noul("q", null),
      choice: choice(null, { yes: null, no: null }),
      score: score(null, [null, "high"]),
    };
    await new InolaClient({ apiKey: "k", fetch }).systemOne({ state: "s", questions });
    expect(requests[0]?.body).toEqual({ model: DEFAULT_MODEL, state: "s", questions });
  });

  it("allows omitted instructions and preserves JSON arrays", async () => {
    const { fetch, requests } = mockFetch(() => json(SYSTEM_ONE_RESPONSE));
    const questions = {
      noul: { type: "noul", criteria: { true: "yes" } },
      choice: { type: "choice", criteria: { yes: [null, { example: true }] } },
      score: { type: "score", criteria: [[null, "low"], null] },
      arrayInstructions: noul([null, { examples: [1, false] }], { true: ["yes", null] }),
      defaultInstructions: noul(undefined, { false: "no" }),
    } satisfies Questions;
    const state = [null, { messages: ["hello"] }];
    await new InolaClient({ apiKey: "k", fetch }).systemOne({ state, questions });
    expect(requests[0]?.body).toEqual({
      model: DEFAULT_MODEL,
      state,
      questions: {
        ...questions,
        defaultInstructions: { type: "noul", instructions: null, criteria: { false: "no" } },
      },
    });
  });

  const send = async (questions: Questions) => {
    const { fetch, requests } = mockFetch(() => json(SYSTEM_ONE_RESPONSE));
    await new InolaClient({ apiKey: "k", fetch }).systemOne({ state: "s", questions });
    const body = requests[0]?.body as
      | { questions: Record<string, { criteria: unknown }> }
      | undefined;
    return body?.questions ?? {};
  };

  it("sends choice criteria without rewriting", async () => {
    const wire = await send({ q: choice("which?", { a: null, b: null }) });
    expect(wire.q?.criteria).toEqual({ a: null, b: null });
  });

  it("sends a score list untouched", async () => {
    const wire = await send({ q: score("q", ["bad", "ok", "great"]) });
    expect(wire.q?.criteria).toEqual(["bad", "ok", "great"]);
  });

  it("rejects non-list or empty score criteria and empty question sets before sending", async () => {
    const { fetch, requests } = mockFetch(() => json(SYSTEM_ONE_RESPONSE));
    const client = new InolaClient({ apiKey: "k", fetch });
    // biome-ignore lint/suspicious/noExplicitAny: deliberately malformed, as a JS caller might send
    const bad = (criteria: any) =>
      client.systemOne({ state: "s", questions: { q: { type: "score", criteria } } });
    await expect(bad({ 0: "bad", 1: "ok" })).rejects.toThrow(InolaError);
    await expect(bad({ 0: "bad", 1: "ok" })).rejects.toThrow(
      'Score question "q" has criteria that are not a list',
    );
    await expect(bad([])).rejects.toThrow(
      'Score question "q" has no criteria; at least one score is required.',
    );
    await expect(client.systemOne({ state: "s", questions: {} })).rejects.toThrow(
      "At least one question is required",
    );
    expect(requests).toHaveLength(0);
  });

  it("sends a one-level rubric, which the API answers without inference", async () => {
    const { fetch, requests } = mockFetch(() => json(SYSTEM_ONE_RESPONSE));
    const client = new InolaClient({ apiKey: "k", fetch });
    await client.systemOne({ state: "s", questions: { q: score("How good?", ["fine"]) } });
    expect(requests[0]?.body).toMatchObject({
      questions: { q: { type: "score", criteria: ["fine"] } },
    });
  });

  it("rejects empty or non-map choice criteria before sending", async () => {
    const { fetch, requests } = mockFetch(() => json(SYSTEM_ONE_RESPONSE));
    const client = new InolaClient({ apiKey: "k", fetch });
    // biome-ignore lint/suspicious/noExplicitAny: deliberately malformed, as a JS caller might send
    const bad = (criteria: any) =>
      client.systemOne({ state: "s", questions: { q: { type: "choice", criteria } } });
    await expect(bad({})).rejects.toThrow(
      'Choice question "q" has no criteria; at least one choice is required.',
    );
    for (const criteria of [undefined, null, ["a", "b"], "a"]) {
      await expect(bad(criteria)).rejects.toThrow(
        'Choice question "q" has criteria that are not a map',
      );
    }
    expect(requests).toHaveLength(0);
  });

  it("rejects noul questions without instructions or a described outcome before sending", async () => {
    const { fetch, requests } = mockFetch(() => json(SYSTEM_ONE_RESPONSE));
    const client = new InolaClient({ apiKey: "k", fetch });
    // biome-ignore lint/suspicious/noExplicitAny: deliberately malformed, as a JS caller might send
    const bad = (question: any) => client.systemOne({ state: "s", questions: { spam: question } });
    for (const question of [
      { type: "noul" },
      { type: "noul", instructions: null, criteria: {} },
      { type: "noul", criteria: { true: null, false: null } },
      { type: "noul", criteria: { true: undefined } },
    ]) {
      await expect(bad(question)).rejects.toThrow(
        'Noul question "spam" has neither instructions nor criteria; at least one is required.',
      );
    }
    await expect(bad({ type: "noul", criteria: "spam" })).rejects.toThrow(
      'Noul question "spam" criteria must be an object.',
    );
    await expect(bad({ type: "noul", instructions: "Spam?", criteria: ["spam"] })).rejects.toThrow(
      'Noul question "spam" criteria must be an object.',
    );
    expect(requests).toHaveLength(0);
  });

  it("rejects null or omitted state before sending", async () => {
    const { fetch, requests } = mockFetch(() => json(SYSTEM_ONE_RESPONSE));
    const client = new InolaClient({ apiKey: "k", fetch });
    const questions = { spam: noul("Spam?") };
    // biome-ignore lint/suspicious/noExplicitAny: deliberately malformed, as a JS caller might send
    await expect(client.systemOne({ state: null, questions } as any)).rejects.toThrow(
      "State is required.",
    );
    // biome-ignore lint/suspicious/noExplicitAny: deliberately malformed, as a JS caller might send
    await expect(client.systemOne({ questions } as any)).rejects.toThrow("State is required.");
    expect(requests).toHaveLength(0);
  });

  it("returns a rejected promise instead of throwing when the request or options are invalid", async () => {
    const { fetch, requests } = mockFetch(() => json(SYSTEM_ONE_RESPONSE));
    const client = new InolaClient({ apiKey: "k", fetch });
    const calls = [
      () => client.systemOne({ state: "s", questions: {} }),
      () => client.systemOne({ state: "s", questions: { q1: noul("?") } }, { timeout: -1 }),
      () => client.models.list({ retry: { maxRetries: -1 } }),
    ];
    for (const call of calls) {
      let promise: Promise<unknown> | undefined;
      expect(() => {
        promise = call();
      }).not.toThrow();
      const caught = await promise?.catch((err: unknown) => err);
      expect(caught).toBeInstanceOf(InolaError);
    }
    const invalid = client.systemOne({ state: "s", questions: {} });
    await expect(invalid.asResponse()).rejects.toThrow(InolaError);
    await expect(invalid.withResponse()).rejects.toThrow(InolaError);
    expect(requests).toHaveLength(0);
  });
});

describe("1.0 primitive contract", () => {
  it("uses a ten-second default and keeps raw metadata access", async () => {
    const { fetch, requests } = mockFetch(() =>
      json(SYSTEM_ONE_RESPONSE, { headers: { "x-request-id": "req_1" } }),
    );
    const client = new InolaClient({ apiKey: "k", fetch });
    expect(client.timeout).toBe(10000);
    const result = await client
      .systemOne({ state: "s", questions: { q1: noul("?") } })
      .withResponse();
    expect(result.data).toEqual(SYSTEM_ONE_RESPONSE);
    expect(result.requestId).toBe("req_1");
    expect(requests).toHaveLength(1);
  });

  it("forwards extra fields and null", async () => {
    const { fetch, requests } = mockFetch(() => json(SYSTEM_ONE_RESPONSE));
    const client = new InolaClient({ apiKey: "k", fetch });
    const request = {
      state: "s",
      questions: { q: score("?", ["low", "high"]) },
      future_option: null,
      nested: { enabled: true },
    };
    await client.systemOne(request);
    expect(requests[0]?.body).toEqual({ ...request, model: "test-model" });
    await client.systemOne({ state: "s", questions: { q: noul("?") } });
    expect(requests[1]?.body).not.toHaveProperty("future_option");
  });
});

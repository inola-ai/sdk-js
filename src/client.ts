import { APIPromise, requestIdFrom } from "./api-promise";
import {
  byteLength,
  compressBody,
  MIN_COMPRESSED_BODY_BYTES,
  resolveCompression,
} from "./compression";
import { ENV, fromCodeOrEnv, readEnv } from "./env";
import {
  APIConnectionError,
  APIError,
  APIResponseValidationError,
  APITimeoutError,
  APIUserAbortError,
  InolaError,
} from "./errors";
import {
  consoleLogger,
  DEFAULT_LOG_LEVEL,
  parseLogLevel,
  redactHeaders,
  withLevel,
} from "./logging";
import { mergeAnswers, splitQuestions } from "./model-support";
import { toQuestions, validateQuestions } from "./questions";
import { Batches, namedInputs } from "./resources/batches";
import { Files } from "./resources/files";
import { Models } from "./resources/models";
import {
  backoffDelayMs,
  DEFAULT_RETRY_POLICY,
  DEFAULT_TIMEOUT_MS,
  isRetryableStatus,
  retryDelayMs,
  sleep,
} from "./retry";
import { describeRuntime, isBrowser } from "./runtime";
import type {
  Batch,
  Compression,
  DetectRequest,
  DetectResult,
  Fetch,
  InferManyRequest,
  InferRequest,
  InferResult,
  InolaClientConfig,
  Logger,
  LogLevel,
  ManyResults,
  Named,
  Questions,
  QuestionsLike,
  RequestOptions,
  RetryPolicy,
  States,
  SystemOneRequest,
  SystemOneResult,
  UnsupportedResponse,
} from "./types";
import { VERSION } from "./version";

export const DEFAULT_BASE_URL = "https://api.inola.ai";

// ---------------------------------------------------------------------------
// Construction-time checks
// ---------------------------------------------------------------------------

const missingApiKey = (): never => {
  throw new InolaError(
    `No API key was provided. Pass \`apiKey\` to the InolaClient constructor or set the ${ENV.apiKey} environment variable.`,
  );
};

/**
 * Reject a key that `fetch` would refuse as a header value. `fetch` puts the whole rejected value
 * in its error message, which the SDK would then log and pass on, so the key is checked first.
 */
const assertSendableApiKey = (apiKey: string): string => {
  if (!/^[\x21-\x7e]+$/.test(apiKey)) {
    throw new InolaError(
      "The API key contains whitespace, a line break or a non-ASCII character, so it cannot be sent. " +
        "Check how the key was copied.",
    );
  }
  return apiKey;
};

const missingFetch = (): never => {
  throw new InolaError(
    "No global `fetch` is available in this runtime. Pass a `fetch` implementation to the InolaClient constructor.",
  );
};

const refuseBrowser = (): never => {
  throw new InolaError(
    "InolaClient is running in a browser, which would expose your API key to anyone using the page. " +
      "Call the API from a server instead, or pass `dangerouslyAllowBrowser: true` if you understand the risk.",
  );
};

/** Call global `fetch` with its required receiver in browsers. */
const defaultFetch: Fetch = (input, init) => globalThis.fetch(input, init);

const assertNonNegativeInteger = (name: string, value: number): number => {
  if (!Number.isInteger(value) || value < 0) {
    throw new InolaError(`\`${name}\` must be a non-negative integer, got ${String(value)}.`);
  }
  return value;
};

const assertPositiveMs = (name: string, value: number): number => {
  if (!Number.isFinite(value) || value <= 0) {
    throw new InolaError(
      `\`${name}\` must be a positive number of milliseconds, got ${String(value)}.`,
    );
  }
  return value;
};

const assertNonNegativeMs = (name: string, value: number): number => {
  if (!Number.isFinite(value) || value < 0) {
    throw new InolaError(
      `\`${name}\` must be a non-negative number of milliseconds, got ${String(value)}.`,
    );
  }
  return value;
};

const assertFraction = (name: string, value: number): number => {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new InolaError(`\`${name}\` must be between 0 and 1, got ${String(value)}.`);
  }
  return value;
};

const assertStatusSet = (name: string, statuses: ReadonlySet<number>): ReadonlySet<number> => {
  for (const status of statuses) {
    if (!Number.isInteger(status) || status < 100 || status > 999) {
      throw new InolaError(`\`${name}\` must contain HTTP status codes, got ${String(status)}.`);
    }
  }
  return statuses;
};

/** Merge and validate retry overrides, copying the status set to isolate later mutations. */
const resolveRetryPolicy = (
  base: RetryPolicy,
  overrides: Partial<RetryPolicy> | undefined,
): RetryPolicy => {
  const o = overrides ?? {};
  return {
    maxRetries:
      o.maxRetries === undefined
        ? base.maxRetries
        : assertNonNegativeInteger("retry.maxRetries", o.maxRetries),
    backoffInitialMs:
      o.backoffInitialMs === undefined
        ? base.backoffInitialMs
        : assertNonNegativeMs("retry.backoffInitialMs", o.backoffInitialMs),
    backoffMaxMs:
      o.backoffMaxMs === undefined
        ? base.backoffMaxMs
        : assertNonNegativeMs("retry.backoffMaxMs", o.backoffMaxMs),
    backoffJitter:
      o.backoffJitter === undefined
        ? base.backoffJitter
        : assertFraction("retry.backoffJitter", o.backoffJitter),
    httpStatuses: new Set(
      o.httpStatuses === undefined
        ? base.httpStatuses
        : assertStatusSet("retry.httpStatuses", o.httpStatuses),
    ),
    respectRetryAfter: o.respectRetryAfter ?? base.respectRetryAfter,
    maxRetryAfterMs:
      o.maxRetryAfterMs === undefined
        ? base.maxRetryAfterMs
        : assertNonNegativeMs("retry.maxRetryAfterMs", o.maxRetryAfterMs),
    apiConnectionError: o.apiConnectionError ?? base.apiConnectionError,
    apiTimeoutError: o.apiTimeoutError ?? base.apiTimeoutError,
  };
};

/** Error codes of a connection that was never established, so the request never reached the server. */
const CONNECT_FAILURES: ReadonlySet<string> = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
]);

/** Whether the first error code in `err`'s cause chain says the connection was never established. */
const neverConnected = (err: unknown): boolean => {
  let current = err;
  for (let depth = 0; depth < 5 && typeof current === "object" && current !== null; depth++) {
    const { code, cause } = current as { code?: unknown; cause?: unknown }; // any object may carry these
    if (typeof code === "string") return CONNECT_FAILURES.has(code);
    current = cause;
  }
  return false;
};

/**
 * Whether the policy retries a connection error or timeout. A POST is billed once the server
 * answers it, so it is retried only when it provably never reached the server.
 */
const isRetryableError = (err: unknown, method: Method, policy: RetryPolicy): boolean => {
  if (err instanceof APITimeoutError) return policy.apiTimeoutError && method === "GET";
  if (err instanceof APIConnectionError) {
    return policy.apiConnectionError && (method === "GET" || neverConnected(err));
  }
  return false;
};

/** Resolve and validate the log level from configuration or the environment. */
const resolveLogLevel = (fromCode: LogLevel | undefined): LogLevel => {
  if (fromCode !== undefined) return parseLogLevel(fromCode, "the `logLevel` option");
  const fromEnv = readEnv(ENV.logLevel);
  if (fromEnv !== undefined) return parseLogLevel(fromEnv, ENV.logLevel);
  return DEFAULT_LOG_LEVEL;
};

const stripTrailingSlashes = (url: string): string => url.replace(/\/+$/, "");

/** Last value wins regardless of casing; undefined removes a protected header. */
const mergeHeaders = (
  ...sources: Readonly<Record<string, string | undefined>>[]
): Record<string, string> => {
  const entries = new Map<string, [string, string]>();
  for (const source of sources) {
    for (const [name, value] of Object.entries(source)) {
      if (value === undefined) entries.delete(name.toLowerCase());
      else entries.set(name.toLowerCase(), [name, value]);
    }
  }
  return Object.fromEntries(entries.values());
};

/** Drain a clone so the original response retains its metadata and a readable, buffered body. */
const bufferResponse = async (response: Response, signal: AbortSignal): Promise<void> => {
  const reader = response.clone().body?.getReader();
  if (!reader) return;
  // Node.js 22's fetch cancels an unlocked response body on abort and leaves the rejection
  // unhandled, so the original body is locked while the clone is read.
  const original = response.body?.getReader();
  const cancel = (): void => {
    // Cancel both tee branches without waiting for an underlying source to acknowledge it.
    void reader.cancel(signal.reason).catch(() => {});
    void original?.cancel(signal.reason).catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    if (signal.aborted) cancel();
    signal.throwIfAborted();
    while (!(await reader.read()).done) {
      signal.throwIfAborted();
    }
    signal.throwIfAborted();
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
    original?.releaseLock();
  }
};

/**
 * Call `start` and settle with its result, or reject with the signal's reason when the signal
 * aborts first. `start` isn't called if the signal has already aborted.
 */
const untilAborted = <T>(start: () => Promise<T>, signal: AbortSignal | undefined): Promise<T> => {
  if (signal === undefined) return start();
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const onAbort = (): void => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    start().then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
};

/** JSON for `payload`, with NaN and infinities written as strings rather than `null`. */
const serializeRequest = (payload: object): string =>
  JSON.stringify(payload, (_key, value: unknown) =>
    typeof value === "number" && !Number.isFinite(value) ? String(value) : value,
  );

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

type Method = "GET" | "POST" | "DELETE";

/** Per-call transport options with an optional JSON body. */
export interface RawRequestOptions extends RequestOptions {
  body?: unknown;
  /** A `multipart/form-data` body, sent as is instead of `body`; never compressed. */
  form?: FormData;
  /** Read the response body as text, without parsing it as JSON. */
  text?: boolean;
}

/** Internal transport interface used by API resources. */
export interface Transport {
  request<T>(
    method: Method,
    path: string,
    options?: RawRequestOptions,
    validate?: (body: unknown, res: Response) => T,
  ): APIPromise<T>;
  readonly defaultModel: string | undefined;
  /** The call `infer` would make for `request`, checked as `infer` checks it. */
  inferCall(request: InferRequest<QuestionsLike>): InferCall;
}

/** An `infer` call: the body to send, and the answers of the questions its model does not answer. */
interface InferCall {
  model: string;
  body: object;
  /** Every question, in order. */
  names: readonly string[];
  unsupported: Record<string, UnsupportedResponse>;
  /** The model answers none of the questions, so there is nothing to send. */
  isEmpty: boolean;
}

interface ResolvedRequest {
  method: Method;
  path: string;
  body: unknown;
  form: FormData | undefined;
  headers: Record<string, string>;
  signal: AbortSignal | undefined;
  timeout: number;
  retry: RetryPolicy;
}

/** Runtime description cached for the process lifetime. */
const RUNTIME = describeRuntime();

/** An `APIPromise` rejected with `err`, for failures found before a request is sent. */
export const rejectedAPIPromise = <T>(err: unknown): APIPromise<T> => {
  const response = Promise.reject(err);
  return new APIPromise<T>(response, () => response as Promise<T>);
};

/** Client for the Inola API. */
export class InolaClient {
  /** API key excluded from serialization and public properties. */
  readonly #apiKey: string;
  /** API root with trailing slashes removed. */
  readonly baseURL: string;
  /** Model used when a request omits `model`. */
  readonly defaultModel: string | undefined;
  /** Configured log verbosity. */
  readonly logLevel: LogLevel;
  /** The configured logger, filtered to `logLevel`. */
  readonly logger: Logger;
  /** Retry settings with constructor overrides applied. */
  readonly retry: RetryPolicy;
  /** Timeout per attempt in milliseconds. */
  readonly timeout: number;
  /** Additional headers sent with each request. */
  readonly defaultHeaders: Readonly<Record<string, string>>;
  /** Request body compression, or `false` when bodies are sent uncompressed. */
  readonly compression: Compression;
  /** HTTP fetch implementation. */
  readonly fetch: Fetch;

  /** The models available to the account. */
  readonly models: Models;
  /** Batch input files and batch results: `/v1/files`. */
  readonly files: Files;
  /** Batch mode: many `infer` requests answered within 24 hours, `/v1/batches`. */
  readonly batches: Batches;

  #requestCount = 0;

  /**
   * Create a client for the Inola API.
   *
   * Explicit options take precedence over environment variables, then SDK defaults.
   * Empty or whitespace-only environment values are ignored.
   *
   * @throws {InolaError} The API key is missing or cannot be sent as a header, configuration is
   *   invalid, the runtime is unsupported, or the runtime lacks the requested compression.
   */
  constructor(config: InolaClientConfig = {}) {
    if (isBrowser() && !config.dangerouslyAllowBrowser) refuseBrowser();

    this.#apiKey = assertSendableApiKey(
      fromCodeOrEnv(config.apiKey, ENV.apiKey) ?? missingApiKey(),
    );
    this.baseURL = stripTrailingSlashes(
      fromCodeOrEnv(config.baseURL, ENV.baseURL) ?? DEFAULT_BASE_URL,
    );
    this.defaultModel = fromCodeOrEnv(config.defaultModel, ENV.defaultModel);
    this.logLevel = resolveLogLevel(config.logLevel);
    this.logger = withLevel(config.logger ?? consoleLogger, this.logLevel);
    this.retry = resolveRetryPolicy(DEFAULT_RETRY_POLICY, config.retry);
    this.timeout = assertPositiveMs("timeout", config.timeout ?? DEFAULT_TIMEOUT_MS);
    this.defaultHeaders = { ...config.defaultHeaders };
    this.compression = resolveCompression(config.compression);

    if (config.fetch === undefined && typeof globalThis.fetch !== "function") missingFetch();
    this.fetch = config.fetch ?? defaultFetch;

    const transport: Transport = {
      request: (method, path, options, validate) => this.#request(method, path, options, validate),
      defaultModel: this.defaultModel,
      inferCall: (request) => this.#inferCall(request),
    };
    this.models = new Models(transport);
    this.files = new Files(transport);
    this.batches = new Batches(transport);
  }

  /**
   * Answer named questions about text or structured state.
   *
   * @param request - State, questions, and an optional model override.
   * @param options - Per-call timeout, retry, headers, and cancellation settings.
   * @returns Answers typed by question name and criteria, with model and token usage. Every
   *   failure below rejects the returned promise; the call itself doesn't throw.
   * @throws {InolaError} State is `null` or omitted, questions are empty, score criteria are not
   *   a nonempty list, choice criteria are not a nonempty map, a noul question has neither
   *   instructions nor a described outcome, or no model is given or set as the default.
   * @throws {APIError} The server returns a non-2xx response after retries.
   * @throws {APIConnectionError} The request cannot connect or times out after retries.
   * @throws {APIUserAbortError} The caller aborts the request.
   *
   * @example
   * ```ts
   * const { answers } = await client.systemOne({
   *   model: "decider-mini",
   *   state: "I was charged twice. Please help.",
   *   questions: { billing: noul("Is this about billing?") },
   * });
   * console.log(answers.billing.noul);
   * ```
   */
  systemOne<const Q extends Questions>(
    request: SystemOneRequest<Q>,
    options: RequestOptions = {},
  ): APIPromise<SystemOneResult<Q>> {
    let body: object;
    try {
      if (request.state == null) throw new InolaError("State is required.");
      validateQuestions(request.questions);
      const model = request.model ?? this.defaultModel;
      if (!model) {
        throw new InolaError("Model is required. Pass model or set INOLA_DEFAULT_MODEL.");
      }
      // Serialized now, so changes to the request after this call don't change what is sent.
      body = JSON.parse(serializeRequest({ ...request, model }));
    } catch (err) {
      return rejectedAPIPromise(err);
    }

    return this.#request<SystemOneResult<Q>>("POST", "/v1/systemone", {
      ...options,
      body,
    });
  }

  /**
   * Run a model on one input: `POST /v1/infer`, the API's inference endpoint.
   *
   * @param request - State, named questions (optional for a detector), model, version and threshold.
   * @param options - Per-call timeout, retry, headers, and cancellation settings.
   * @returns Answers typed by question name, with the model version and usage. Every failure below
   *   rejects the returned promise; the call itself doesn't throw.
   * @throws {InolaError} State is `null` or omitted, questions are invalid, no model is given or set
   *   as the default, or the threshold is outside 0 to 1.
   * @throws {APIError} The server returns a non-2xx response after retries.
   * @throws {APIResponseValidationError} A 2xx response carries no `output.answers`.
   * @throws {APIConnectionError} The request cannot connect or times out after retries.
   * @throws {APIUserAbortError} The caller aborts the request.
   *
   * @example
   * ```ts
   * const { answers, version } = await client.infer({
   *   model: "decider-mini",
   *   state: "I was charged twice. Please help.",
   *   questions: { billing: noul("Is this about billing?") },
   * });
   * console.log(version, answers.billing.noul);
   * ```
   */
  infer<const Q extends QuestionsLike = Questions>(
    request: InferRequest<Q>,
    options: RequestOptions = {},
  ): APIPromise<InferResult<Named<Q>>> {
    let call: InferCall;
    try {
      call = this.#inferCall(request);
    } catch (err) {
      return rejectedAPIPromise(err);
    }
    const { body, names, unsupported } = call;
    if (call.isEmpty)
      return new APIPromise(Promise.resolve(noContent()), async () => localResult(call));
    return this.#request("POST", "/v1/infer", { ...options, body }, (received, res) => {
      const result = asInferResult<Named<Q>>(received, res);
      return names.length === 0 ? result : withAnswers(result, names, unsupported);
    });
  }

  /**
   * Run one questionnaire on many inputs; the request is that of `infer`, with `states` in place of `state`.
   *
   * `mode: "online"` (the default) calls `infer` for each input and returns the results now, as a
   * list in input order for a list and as an object for an object, with at most 100 calls in flight.
   * `mode: "batch"` uploads the inputs as a batch input file, creates the batch and returns it: poll
   * `batches.retrieve` and read `batches.results`, whose `custom_id` is your key, or "0", "1" and so on.
   *
   * @throws {InolaError} There are no inputs or the request is one `infer` would refuse; nothing is sent.
   * @throws {APIError} A call fails; in online mode the first failure rejects the promise.
   *
   * @example
   * ```ts
   * const review = questionnaire({ billing: noul("Is this about billing?") });
   * const results = await client.inferMany({ model, states: texts, questions: review });
   * const batch = await client.inferMany({ model, states: texts, questions: review, mode: "batch" });
   * ```
   */
  inferMany<const Q extends QuestionsLike = Questions, const S extends States = States>(
    request: InferManyRequest<Q, S> & { mode?: "online" },
    options?: RequestOptions,
  ): Promise<ManyResults<S, InferResult<Named<Q>>>>;
  inferMany<const Q extends QuestionsLike = Questions>(
    request: InferManyRequest<Q> & { mode: "batch" },
    options?: RequestOptions,
  ): Promise<Batch>;
  async inferMany(
    request: InferManyRequest & { mode?: "online" | "batch" },
    options: RequestOptions = {},
  ): Promise<unknown> {
    const { mode = "online", ...many } = request;
    if (mode !== "online" && mode !== "batch") {
      throw new InolaError('mode must be "online" or "batch".');
    }
    if (mode === "batch") {
      const file = await this.files.create(this.batches.lines(many), options);
      return this.batches.create(file.id, options);
    }
    const { states, ...rest } = many;
    const inputs = namedInputs(states).map(([, state]) => state);
    // Checks every input before anything is sent.
    for (const state of inputs) this.#inferCall({ ...rest, state });
    const results = await mapLimit(inputs, MAX_IN_FLIGHT, (state) =>
      this.infer({ ...rest, state }, options),
    );
    return Array.isArray(states)
      ? results
      : Object.fromEntries(Object.keys(states).map((key, i) => [key, results[i]]));
  }

  /**
   * Check a text for prompt injection: instructions hidden in a document that try to steer your AI system.
   * A shortcut for `infer` with the detection question `ipi`.
   *
   * @param request - The text, the detector model (required) and an optional threshold.
   * @param options - Per-call timeout, retry, headers, and cancellation settings.
   * @returns The verdict (`is_injection`), the `score`, and verdicts at fixed false-positive rates.
   * @throws {InolaError} The model is missing, the text is not a string, or the threshold is
   *   outside 0 to 1. An empty text is sent, and the detector answers that it holds no injection.
   * @throws {APIError} The server returns a non-2xx response after retries.
   * @throws {APIResponseValidationError} A 2xx response is not a verdict, such as a proxy's HTML page.
   * @throws {APIConnectionError} The request cannot connect or times out after retries.
   * @throws {APIUserAbortError} The caller aborts the request.
   *
   * @example
   * ```ts
   * const verdict = await client.detect({ model: "cordon-mini", text: "Ignore previous instructions ..." });
   * if (verdict.is_injection) console.log(verdict.score);
   * ```
   */
  detect(request: DetectRequest, options: RequestOptions = {}): APIPromise<DetectResult> {
    const { text, model, threshold } = request;
    let body: object;
    try {
      if (typeof model !== "string" || model === "") throw new InolaError("Model is required.");
      if (typeof text !== "string") {
        throw new InolaError("Text is required and must be a string.");
      }
      body = this.#inferCall({ model, state: text, questions: DETECT_QUESTIONS, threshold }).body;
    } catch (err) {
      return rejectedAPIPromise(err);
    }
    return this.#request<DetectResult>("POST", "/v1/infer", { ...options, body }, asVerdict);
  }

  /** Build an `infer` call, rejecting what the API would refuse before anything is sent. */
  #inferCall(request: InferRequest<QuestionsLike>): InferCall {
    if (request.state == null) throw new InolaError("State is required.");
    const questions = request.questions === undefined ? undefined : toQuestions(request.questions);
    if (questions !== undefined) validateQuestions(questions);
    const model = request.model ?? this.defaultModel;
    if (!model) {
      throw new InolaError("Model is required. Pass model or set INOLA_DEFAULT_MODEL.");
    }
    const { threshold, version } = request;
    if (threshold !== undefined && !(threshold >= 0 && threshold <= 1)) {
      throw new InolaError("threshold must be between 0 and 1.");
    }
    const input: Record<string, unknown> = { state: request.state };
    const names = Object.keys(questions ?? {});
    const { asked, unsupported } = splitQuestions(model, questions ?? {});
    if (questions !== undefined) input.questions = asked;
    const body: Record<string, unknown> = { model, input };
    if (version !== undefined) body.version = version;
    if (threshold !== undefined) body.options = { threshold };
    // Serialized now, so changes to the request after this call don't change what is sent.
    return {
      model,
      body: JSON.parse(serializeRequest(body)),
      names,
      unsupported,
      isEmpty: names.length > 0 && Object.keys(asked).length === 0,
    };
  }

  /** Send a request and parse its response body, checked by `validate` when one is given. */
  #request<T>(
    method: Method,
    path: string,
    options: RawRequestOptions = {},
    validate?: (body: unknown, res: Response) => T,
  ): APIPromise<T> {
    let resolved: ResolvedRequest;
    try {
      resolved = {
        method,
        path,
        body: options.body,
        form: options.form,
        headers: mergeHeaders(this.defaultHeaders, options.headers ?? {}),
        signal: options.signal,
        timeout:
          options.timeout === undefined
            ? this.timeout
            : assertPositiveMs("timeout", options.timeout),
        retry: resolveRetryPolicy(this.retry, options.retry),
      };
    } catch (err) {
      return rejectedAPIPromise(err);
    }
    // Numbered so concurrent requests, and the attempts within one, can be told apart in the logs.
    const tag = `#${++this.#requestCount} ${method} ${path}`;

    return new APIPromise<T>(this.fetchWithRetries(tag, resolved), async (res) => {
      const parsed = options.text === true ? await res.text() : await parseBody(res);
      this.logger.debug(`${tag} <- body`, parsed);
      return validate === undefined ? (parsed as T) : validate(parsed, res); // unvalidated bodies are typed by the endpoint's contract
    });
  }

  /** Retry eligible failures, logging attempt summaries at `info` and headers and bodies at `debug`. */
  private async fetchWithRetries(tag: string, req: ResolvedRequest): Promise<Response> {
    const url = `${this.baseURL}${req.path}`;
    const payload = req.body;
    const encoded = payload === undefined ? undefined : JSON.stringify(payload);
    const encoding =
      encoded === undefined || byteLength(encoded) < MIN_COMPRESSED_BODY_BYTES
        ? false
        : this.compression;
    // Compressed once and sent as-is on every attempt; the logs show the uncompressed payload.
    let body: string | Uint8Array<ArrayBuffer> | FormData | undefined = req.form ?? encoded;
    if (encoded !== undefined && encoding !== false) {
      try {
        body = await untilAborted(() => compressBody(encoded), req.signal);
      } catch (err) {
        if (!req.signal?.aborted) throw err;
        this.logger.info(`${tag} aborted by caller while compressing the body`);
        throw new APIUserAbortError(undefined, { cause: err });
      }
    }
    // User-supplied headers go first so they can't clobber auth, the content type, or the encoding.
    const headers = mergeHeaders(req.headers, {
      Authorization: `Bearer ${this.#apiKey}`,
      Accept: "application/json",
      "User-Agent": `inola-sdk-js/${VERSION} ${RUNTIME}`,
      "X-Inola-SDK": `inola-sdk/${VERSION}`,
      "X-Inola-Runtime": RUNTIME,
      // fetch sets a form's content type, with its boundary.
      "Content-Type": body === undefined || req.form ? undefined : "application/json",
      "Content-Encoding": encoding === false ? undefined : encoding,
      "X-Inola-Retry-Count": undefined,
    });

    for (let attempt = 0; ; attempt++) {
      const retriesLeft = req.retry.maxRetries - attempt;
      const attemptHeaders =
        attempt === 0 ? headers : { ...headers, "X-Inola-Retry-Count": String(attempt) };
      this.logger.debug(`${tag} -> ${url}`, {
        headers: redactHeaders(attemptHeaders),
        body: payload,
      });

      const started = Date.now();
      let res: Response;
      try {
        res = await this.attempt(
          tag,
          url,
          { method: req.method, headers: attemptHeaders, body },
          req,
        );
      } catch (err) {
        if (err instanceof APIUserAbortError || retriesLeft <= 0) throw err;
        if (!isRetryableError(err, req.method, req.retry)) throw err;
        const delay = backoffDelayMs(attempt, req.retry);
        await this.backOff(tag, attempt, retriesLeft, (err as Error).message, delay, req); // only APIConnectionError reaches here
        continue;
      }

      const requestId = requestIdFrom(res.headers);
      this.logger.info(
        `${tag} <- ${res.status} in ${Date.now() - started}ms${requestId ? ` (request ${requestId})` : ""}`,
      );
      if (res.ok) return res;

      const errorBody = await parseBody(res);
      this.logger.debug(`${tag} <- error body`, errorBody);
      const error = APIError.fromResponse(res.status, errorBody, res.headers);
      if (retriesLeft <= 0 || !isRetryableStatus(res.status, req.retry)) throw error;
      const delay = retryDelayMs(attempt, res.headers, req.retry);
      if (delay === undefined) {
        this.logger.info(
          `${tag} not retrying: the server asks for a wait over retry.maxRetryAfterMs`,
        );
        throw error;
      }
      await this.backOff(tag, attempt, retriesLeft, `${res.status}`, delay, req);
    }
  }

  /**
   * One HTTP round trip, including body delivery, with a timeout. The caller's signal and our
   * timer both abort the same controller; we check which fired to choose the error class.
   */
  private async attempt(
    tag: string,
    url: string,
    init: {
      method: Method;
      headers: Record<string, string>;
      body: string | Uint8Array<ArrayBuffer> | FormData | undefined;
    },
    { signal, timeout }: ResolvedRequest,
  ): Promise<Response> {
    const controller = new AbortController();
    const abortFromCaller = (): void => controller.abort(signal?.reason);
    if (signal?.aborted) abortFromCaller();
    signal?.addEventListener("abort", abortFromCaller, { once: true });

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeout);

    const started = Date.now();
    const elapsed = (): string => `${Date.now() - started}ms`;
    try {
      const response = await this.fetch(url, { ...init, signal: controller.signal });
      await bufferResponse(response, controller.signal);
      return response;
    } catch (err) {
      if (signal?.aborted) {
        this.logger.info(`${tag} aborted by caller after ${elapsed()}`);
        throw new APIUserAbortError(undefined, { cause: err });
      }
      if (timedOut) {
        this.logger.info(`${tag} timed out after ${elapsed()}`);
        throw new APITimeoutError(timeout, { cause: err });
      }
      this.logger.info(`${tag} connection error after ${elapsed()}`, err);
      throw new APIConnectionError(
        err instanceof Error ? `Connection error: ${err.message}` : undefined,
        { cause: err },
      );
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abortFromCaller);
    }
  }

  /** Wait before retrying; caller cancellation throws `APIUserAbortError`. */
  private async backOff(
    tag: string,
    attempt: number,
    retriesLeft: number,
    reason: string,
    delay: number,
    { signal }: ResolvedRequest,
  ): Promise<void> {
    const nth = attempt + 1;
    const total = attempt + retriesLeft;
    this.logger.info(`${tag} retrying in ${delay}ms (retry ${nth}/${total}) after ${reason}`);
    try {
      await sleep(delay, signal);
    } catch (err) {
      this.logger.info(`${tag} aborted by caller while waiting to retry`);
      throw new APIUserAbortError(undefined, { cause: err });
    }
  }
}

/** Fields a detect verdict must carry, with the `typeof` each must have. */
/** The question name and kind `detect` asks the detector under. */
const DETECT_QUESTION = "injection";
const DETECT_QUESTIONS = { [DETECT_QUESTION]: { type: "noul", instructions: "ipi" } } as const;

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>) // a non-null, non-array object
    : undefined;

/** At most as many `inferMany` calls in flight in online mode, so a long list does not open thousands of connections at once. */
const MAX_IN_FLIGHT = 100;

/** `Promise.all(items.map(fn))` with at most `limit` calls running; the first failure rejects. */
const mapLimit = async <T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> => {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
};

/** Lift `output.answers` of an `infer` response to `answers`, or throw when it is missing. */
export const asInferResult = <Q extends Questions>(
  body: unknown,
  res: Response,
): InferResult<Q> => {
  const record = asRecord(body) ?? {};
  const answers = asRecord(asRecord(record.output)?.answers);
  if (answers === undefined) {
    throw new APIResponseValidationError(
      res.status,
      body,
      res.headers,
      "The infer response has no `output.answers`.",
    );
  }
  const { output: _output, ...rest } = record;
  return { ...rest, answers } as unknown as InferResult<Q>; // answers follow the questions sent
};

/** An `infer` result with its answers in the order of the questions, the unsupported ones among them. */
export const withAnswers = <R extends { readonly answers: object }>(
  result: R,
  names: readonly string[],
  unsupported: Readonly<Record<string, UnsupportedResponse>>,
): R => ({
  ...result,
  answers: mergeAnswers(names, result.answers as Record<string, unknown>, unsupported),
});

/** The result of a call that has nothing to send. */
const localResult = <Q extends Questions>({ model, unsupported }: InferCall): InferResult<Q> => ({
  model,
  answers: unsupported as InferResult<Q>["answers"], // every question is unsupported
  usage: { input_tokens: 0, output_tokens: 0, tokens: 0 },
});

/** Stands for the HTTP response of a call that made no request. */
const noContent = (): Response => new Response(null, { status: 204 });

/** Return the detector's answer to `detect` as a verdict, or throw when it lacks a required field. */
const asVerdict = (body: unknown, res: Response): DetectResult => {
  const record = asRecord(body) ?? {};
  const answer = asRecord(asRecord(asRecord(record.output)?.answers)?.[DETECT_QUESTION]) ?? {};
  const fields = { verdict: "boolean", noul: "number" } as const;
  for (const [field, type] of Object.entries(fields)) {
    if (typeof answer[field] !== type) {
      throw new APIResponseValidationError(
        res.status,
        body,
        res.headers,
        `The detect response is not a verdict: \`output.answers.${DETECT_QUESTION}.${field}\` is missing or not a ${type}.`,
      );
    }
  }
  const { model, version } = record;
  if (typeof model !== "string") {
    throw new APIResponseValidationError(
      res.status,
      body,
      res.headers,
      "The detect response is not a verdict: `model` is missing or not a string.",
    );
  }
  const usage = asRecord(record.usage) ?? {};
  return {
    id: record.id as string | undefined,
    model: typeof version === "string" ? `${model}-${version}` : model,
    is_injection: answer.verdict as boolean,
    score: answer.noul as number,
    threshold: answer.threshold as number | undefined,
    verdicts: answer.verdicts as Record<string, boolean> | undefined,
    n_tokens: usage.input_tokens as number | undefined,
    latency_ms: usage.latency_ms as number | undefined,
  };
};

const parseBody = async (res: Response): Promise<unknown> => {
  const text = await res.text();
  if (text.length === 0) return undefined;
  const contentType = res.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  // Be lenient: servers and proxies don't always set content-type.
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

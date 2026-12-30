/** A JSON-compatible value. */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

/** Text, a JSON object or array, or `null` for instructions and criteria. */
export type EntryType = string | { [key: string]: JsonValue } | JsonValue[] | null;

// ---------------------------------------------------------------------------
// Questions
// ---------------------------------------------------------------------------

/** A criterion description; `null` leaves the label undescribed. */
export type Description = EntryType;

/** A yes/no question with optional descriptions for either outcome. */
export interface NoulQuestion {
  type: "noul";
  /** The question as text, a JSON object, or an array; optional when `criteria` describes an outcome. */
  instructions?: EntryType;
  /** Descriptions of the yes and no outcomes; at least one is required when `instructions` is omitted or `null`. */
  criteria?: {
    /** Description of the yes outcome. */
    true?: EntryType;
    /** Description of the no outcome. */
    false?: EntryType;
  } | null;
  /** Also return `unsure` and `probabilities_with_unsure`; `noul` keeps its meaning. Off when omitted. */
  allow_unsure?: boolean;
}

/** Labels mapped to descriptions, or `null` for undescribed labels. */
export type ChoiceCriteria = {
  [label: string]: Description;
};

/** A question that selects between named alternatives. */
export interface ChoiceQuestion<T extends ChoiceCriteria = ChoiceCriteria> {
  type: "choice";
  /** The question as text, a JSON object, or an array; optional or `null`. */
  instructions?: EntryType;
  /** Descriptions of the available outcomes; at least one label is required. */
  criteria: T;
  /** Also return `unsure` and `probabilities_with_unsure`; the main fields keep their meaning. Off when omitted. */
  allow_unsure?: boolean;
}

/** Descriptions indexed by score from zero, at least one; `null` leaves a score undescribed. */
export type ScoreCriteria = readonly [EntryType, ...EntryType[]];

/** A question that assigns a score using an ordered rubric. */
export interface ScoreQuestion<T extends ScoreCriteria = ScoreCriteria> {
  type: "score";
  /** The question as text, a JSON object, or an array; optional or `null`. */
  instructions?: EntryType;
  /** Descriptions of the available outcomes. */
  criteria: T;
  /** Also return `unsure` and `probabilities_with_unsure`; the main fields keep their meaning. Off when omitted. */
  allow_unsure?: boolean;
}

/**
 * The kind of value a quote question looks for.
 *
 * `text` is any text, as when no format is named; `short_text` and `id` stay within one short run;
 * `number` leaves the unit out; `quantity` is a number with its unit; the others are a whole value
 * of that kind.
 */
export type QuoteFormat =
  | "text"
  | "short_text"
  | "id"
  | "number"
  | "quantity"
  | "percent"
  | "date"
  | "url"
  | "email"
  | "phone";

/** An open question, answered with the pieces of the text that hold the answer, copied word for word. */
export interface QuoteQuestion {
  type: "quote";
  /** The question to answer with pieces of the text. */
  instructions: string;
  /** The kind of value each piece must be; any text when omitted. */
  format?: QuoteFormat;
}

/** A question identified by its `type` field. */
export type Question = NoulQuestion | ScoreQuestion | ChoiceQuestion | QuoteQuestion;

/** Questions keyed by the names used to identify their answers: a questionnaire. */
export interface Questions {
  [name: string]: Question;
}

/** What `questions` accepts: a questionnaire, or a lone question, which is a questionnaire of one. */
export type QuestionsLike = Questions | Question;

/** The questionnaire a `QuestionsLike` stands for: a lone question is named `question`. */
export type Named<Q extends QuestionsLike> = Q extends Question
  ? { question: Q }
  : Q extends Questions
    ? Q
    : never;

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

/** A yes/no answer. */
export interface NoulResponse {
  readonly type: "noul";
  /** Probability of a yes answer, from zero to one. */
  readonly noul: number;
  /** Whether the service applied `allow_unsure` to this answer; `false` when it was off or not available. */
  readonly allow_unsure?: boolean;
  /** Probability that the model is unsure; present when `allow_unsure` was applied. */
  readonly unsure?: number;
  /** Probabilities of `true`, `false` and `unsure`, summing to one; present when `allow_unsure` was applied. */
  readonly probabilities_with_unsure?: Readonly<Record<string, number>>;
  /** Detector answers: the threshold the verdict was made at. */
  readonly threshold?: number;
  /** Detector answers: the verdict at `threshold`. */
  readonly verdict?: boolean;
  /** Detector answers: verdicts at fixed false-positive rates, such as `fpr_1e-03`. */
  readonly verdicts?: Readonly<Record<string, boolean>>;
}

/** A selected label and its probabilities. */
export interface ChoiceResponse<T extends ChoiceCriteria = ChoiceCriteria> {
  readonly type: "choice";
  /** The selected label; a numeric label comes back as its string form. */
  readonly choice: `${Extract<keyof T, string | number>}`;
  /** Reported confidence in the selected label. */
  readonly confidence: number;
  /** Probabilities keyed by label. */
  readonly probabilities: {
    readonly [label in keyof T]: number;
  };
  /** Whether the service applied `allow_unsure` to this answer. */
  readonly allow_unsure?: boolean;
  /** Probability that the model is unsure; present when `allow_unsure` was applied. */
  readonly unsure?: number;
  /** Probabilities including `unsure`, summing to one; present when `allow_unsure` was applied. */
  readonly probabilities_with_unsure?: Readonly<Record<string, number>>;
}

/** Score keys inferred from the rubric; a fixed-length tuple yields its indices, otherwise `number`. */
export type ScoreOf<T extends ScoreCriteria> = number extends T["length"]
  ? number
  : Extract<keyof T, `${number}`>;

/**
 * The text the API returns for one rubric description `D` at `key`: a text description as sent,
 * the key itself for `null` or an empty text, and JSON text for an object or array.
 */
export type LegendText<D, K extends string | number> = D extends "" | null
  ? `${K}`
  : D extends string
    ? D
    : string;

/** Rubric descriptions keyed by score, as text. */
export type ScoreLegend<T extends ScoreCriteria> = {
  readonly [score in ScoreOf<T>]: LegendText<T[score], score>;
};

/** An expected score with its rubric and probabilities. */
export interface ScoreResponse<T extends ScoreCriteria = ScoreCriteria> {
  readonly type: "score";
  /** Expected score, which may fall between integer rubric levels. */
  readonly score: number;
  /** Reported confidence in the score. */
  readonly confidence: number;
  /** Rubric descriptions keyed by score, as text; an undescribed score is its own key. */
  readonly legend: ScoreLegend<T>;
  /** Probabilities keyed by score. */
  readonly probabilities: {
    readonly [score in ScoreOf<T>]: number;
  };
  /** Whether the service applied `allow_unsure` to this answer. */
  readonly allow_unsure?: boolean;
  /** Probability that the model is unsure; present when `allow_unsure` was applied. */
  readonly unsure?: number;
  /** Probabilities including `unsure`, summing to one; present when `allow_unsure` was applied. */
  readonly probabilities_with_unsure?: Readonly<Record<string, number>>;
}

/**
 * A piece of the text and where it stands. `start` and `end` count characters as Unicode code
 * points, not the UTF-16 units of `String.slice`: for a text `state` the piece is
 * `[...state].slice(start, end).join("")`.
 */
export interface QuotePart {
  /** The piece, exactly as it stands in the text. */
  readonly text: string;
  readonly start: number;
  /** After the last character. */
  readonly end: number;
}

/** A piece of the text that answers a quote question. */
export interface QuoteSpan extends QuotePart {
  /** Probability that the piece is an answer, from zero to one. */
  readonly confidence: number;
  /** Format `quantity`: the number. */
  readonly value?: QuotePart | null;
  /** Format `quantity`: the unit, or `null` when there is none. */
  readonly unit?: QuotePart | null;
}

/** The pieces of the text that answer a quote question. */
export interface QuoteResponse {
  readonly type: "quote";
  /** The pieces, the most confident first; empty when the text holds no answer. */
  readonly spans: readonly QuoteSpan[];
  /** Probability that the text does not say, from zero to one; independent of the pieces. */
  readonly unsure: number;
  /** Probability that the answer lies outside the pieces, or `null` when there are none. */
  readonly rest: number | null;
  /** The format the question named. */
  readonly format?: string;
}

type AnswerField = Exclude<
  keyof NoulResponse | keyof ChoiceResponse | keyof ScoreResponse | keyof QuoteResponse,
  "type"
>;

/**
 * Stands for an answer when the model does not answer questions of this kind. Set by the SDK: the
 * question was not sent, and the other questions were answered as usual. The fields of the other
 * answers are declared absent, so `answers.billing.noul` can be read without checking `type` first.
 */
export interface UnsupportedResponse extends Readonly<Partial<Record<AnswerField, undefined>>> {
  readonly type: "unsupported";
  /** The `type` of the question. */
  readonly question_type: string;
}

/** The answer type for a question, preserving its criteria keys. */
export type ResultFor<T extends Question> = T extends NoulQuestion
  ? NoulResponse
  : T extends ScoreQuestion<infer S>
    ? ScoreResponse<S>
    : T extends ChoiceQuestion<infer E>
      ? ChoiceResponse<E>
      : T extends QuoteQuestion
        ? QuoteResponse
        : never;

/** An answer of `infer`: that of the question, or `unsupported` when the model does not answer its kind. */
export type InferAnswerFor<T extends Question> = ResultFor<T> | UnsupportedResponse;

/** Token usage for a request. */
export interface Usage {
  /** Number of input tokens used, or `null` when the API did not report it. */
  readonly input_tokens: number | null;
  /** Number of output tokens used, or `null` when the API did not report it. */
  readonly output_tokens: number | null;
}

/** Answers keyed by question name, with model and usage metadata. */
export interface SystemOneResult<Q extends Questions> {
  /** The model used to answer the request. */
  readonly model: string;
  /** Answers with types inferred from the supplied questions. */
  readonly answers: { readonly [K in keyof Q]: ResultFor<Q[K]> };
  /** Token usage for the request. */
  readonly usage: Usage;
}

/** A model available to the account. */
export interface ModelCard {
  /** Model name accepted by a request's `model` field. */
  readonly name: string;
  /** Model id; the same as `name` for current models. */
  readonly id?: string;
  /** What the model does. */
  readonly description?: string;
  /** Release date of the default version, formatted as YYYY-MM-DD. */
  readonly release_date?: string;
  /** The version a request gets when it names no version. */
  readonly default_version?: string;
  /** Whether the model answers now: `online`, `batch` or `none`. */
  readonly availability?: string;
}

/** Token usage and latency of an `infer` call. */
export interface InferUsage extends Usage {
  /** Billable tokens. */
  readonly tokens?: number;
  /** Time the service spent on the request, in milliseconds. */
  readonly latency_ms?: number;
}

/** The result of `infer`: answers keyed by question name, with the model version that gave them. */
export interface InferResult<Q extends Questions = Questions> {
  /** Request id; like the other optional fields, absent when the model answers none of the questions and no request was made. */
  readonly id?: string;
  readonly model: string;
  /** The model version that answered. */
  readonly version?: string;
  /** The schema of the output, such as `decision.v1`. */
  readonly output_schema_id?: string;
  /** Answers with types inferred from the supplied questions (`output.answers` in the API). */
  readonly answers: { readonly [K in keyof Q]: InferAnswerFor<Q[K]> };
  readonly usage: InferUsage;
  /** When the response was made, as an ISO 8601 time. */
  readonly created_at?: string;
}

// ---------------------------------------------------------------------------
// Batch mode
// ---------------------------------------------------------------------------

/** An uploaded batch input file, or a batch's result or error file. */
export interface FileObject {
  /** The file id; an input file's id is the `input_file_id` of a batch. */
  readonly id: string;
  readonly object?: "file";
  readonly bytes?: number;
  /** Unix time of the upload. */
  readonly created_at?: number;
  readonly filename?: string;
  /** `batch` for an input file; result files may carry another purpose. */
  readonly purpose?: string;
  readonly status?: string;
  /** Unix time when the file is deleted. */
  readonly expires_at?: number | null;
}

/** The files of the organization. */
export interface FileList {
  readonly object?: "list";
  readonly data: readonly FileObject[];
  readonly has_more?: boolean;
}

/** The result of `files.delete`. */
export interface FileDeleted {
  readonly id: string;
  readonly object?: "file";
  readonly deleted: boolean;
}

/** The text of a file, as `files.content` returns it. */
export interface FileContent {
  /** The file, JSONL for batch files. */
  readonly content: string;
  /** Unix time when the file is deleted, from the `X-Expires-At` header. */
  readonly expires_at?: number;
}

/** One line of a batch input file: the body `infer` would send, under your `custom_id`. */
export interface BatchLine {
  readonly custom_id: string;
  readonly url?: "/v1/infer";
  readonly body: object;
}

/** A batch input file: its lines, its JSONL text or bytes. */
export type BatchFile = readonly BatchLine[] | string | Uint8Array | Blob;

/** Options of `files.create`. */
export interface FileCreateOptions extends RequestOptions {
  /** The use of the file; `batch`. */
  purpose?: "batch";
  /** The name sent with the file; `batch_input.jsonl` by default. */
  filename?: string;
}

/** Counts of a batch's items. */
export interface BatchRequestCounts {
  readonly total?: number;
  readonly completed?: number;
  readonly failed?: number;
}

/** A batch: its status, counts and files. */
export interface Batch {
  readonly id: string;
  readonly object?: "batch";
  readonly status:
    | "validating"
    | "in_progress"
    | "finalizing"
    | "completed"
    | "failed"
    | "cancelling"
    | "cancelled"
    | (string & {});
  readonly input_file_id: string;
  /** The results; appears with the first result. */
  readonly output_file_id?: string | null;
  /** The failed items. */
  readonly error_file_id?: string | null;
  readonly endpoint?: string;
  readonly request_counts?: BatchRequestCounts;
  /** `tokens`: tokens billed so far. */
  readonly usage?: { readonly tokens?: number };
  readonly completion_window?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly created_at?: number | null;
  readonly in_progress_at?: number | null;
  readonly started_at?: number | null;
  readonly completed_at?: number | null;
  /** When the batch is expected to be done; updated as it runs. */
  readonly estimated_completion_at?: number | null;
  /** When the results are deleted. */
  readonly expires_at?: number | null;
  /** On a deferred cancellation, when the batch is cancelled. */
  readonly cancel_at?: number;
  readonly cancel_in_s?: number;
  readonly cancel_note?: string;
}

/** The batches of the organization. */
export interface BatchList {
  readonly object?: "list";
  readonly data: readonly Batch[];
  readonly first_id?: string | null;
  readonly last_id?: string | null;
  readonly has_more?: boolean;
}

/** Options of `batches.create`. */
export interface BatchCreateOptions extends RequestOptions {
  /** Your data, returned in the batch object. */
  metadata?: Record<string, unknown>;
}

/** Options of `batches.list`. */
export interface BatchListOptions extends RequestOptions {
  /** How many batches to return, 1 to 100. */
  limit?: number;
  /** Return the batches after this batch id, such as the previous page's `last_id`. */
  after?: string;
}

/** Options of `batches.results`. */
export interface BatchResultsOptions<Q extends QuestionsLike = Questions> extends RequestOptions {
  /**
   * The questions the batch was built from. With them, answers are typed, and a question the model
   * does not answer comes back as `unsupported`, as `infer` returns it; without them it is missing.
   */
  questions?: Q;
}

/** Why one item of a batch failed. */
export interface BatchItemError {
  /**
   * `invalid_request`, `too_long`, `item_failed` or `service_refused`. `invalid_response` is set by
   * the SDK: the item was answered, but the answer could not be read.
   */
  readonly code: string;
  readonly message: string;
  readonly param?: string;
}

/** One item of a batch: its `infer` result, or why it failed. */
export interface BatchResult<Q extends Questions = Questions> {
  /** The item id: the batch id and the item number. */
  readonly id: string;
  /** The `custom_id` of the input line. */
  readonly custom_id: string;
  /** The HTTP status the item would have had as a real-time request. */
  readonly status_code?: number;
  /** The `infer` result, as `infer` returns it; `null` when the item failed. */
  readonly response: Omit<InferResult<Q>, "created_at"> | null;
  readonly error: BatchItemError | null;
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

/**
 * State and named questions for `systemOne`.
 *
 * Additional properties on a request variable are forwarded, including `null` values.
 */
export interface SystemOneRequest<Q extends Questions = Questions> {
  /** Text, a JSON object, or an array to evaluate. */
  state: NonNullable<EntryType>;
  /** Nonempty questions keyed by the names used to identify their answers. */
  questions: Q;
  /** Model override; omitted values inherit `defaultModel`. */
  model?: string;
}

/** Input and options for `infer` (`POST /v1/infer`). */
export interface InferRequest<Q extends QuestionsLike = Questions> {
  /** The text, JSON object or array the questions are about. */
  state: NonNullable<EntryType>;
  /**
   * Named questions, or a lone question (answered as `question`); for a detector, the kind of
   * detection, such as `{ injection: noul("ipi") }`. Optional for a detector. Any set can go to any
   * model: a question the model does not answer, such as a `quote` for `decider-mini`, is not sent
   * and comes back with `type: "unsupported"`. When it answers none, no request is made.
   */
  questions?: Q;
  /** Model name; omitted values inherit `defaultModel`. */
  model?: string;
  /** Model version; the model's default version when omitted. */
  version?: string;
  /** Detector threshold from 0 to 1; the model's own point when omitted. */
  threshold?: number;
}

/**
 * Retry configuration. Partial overrides inherit unset fields from the client or SDK defaults.
 *
 * The API bills an `infer`, `detect` or `systemOne` request once it has answered, and has no idempotency
 * key, so these POST requests are retried only when the server's answer is known: an error
 * status, or a connection that was never established. A POST that times out or loses its
 * connection after it was sent is not retried, whatever this policy says, because it may already
 * have been billed. `GET` requests, such as listing models, are retried as configured.
 */
export interface RetryPolicy {
  /** Maximum retries after the initial attempt; `0` disables retries. Default: 2. */
  readonly maxRetries: number;
  /** First backoff delay in milliseconds, doubled up to `backoffMaxMs`. Default: 500. */
  readonly backoffInitialMs: number;
  /** Maximum backoff delay in milliseconds. Default: 5000. */
  readonly backoffMaxMs: number;
  /** Fraction of each backoff delay randomly subtracted, from 0 to 1. Default: 0.25. */
  readonly backoffJitter: number;
  /** HTTP status codes to retry. Default: 408, 429, and 500–599. */
  readonly httpStatuses: ReadonlySet<number>;
  /** Wait as long as `Retry-After` or `retry-after-ms` asks, up to `maxRetryAfterMs`. Default: true. */
  readonly respectRetryAfter: boolean;
  /**
   * Longest server retry delay in milliseconds to wait for. A response asking for a longer wait,
   * such as a monthly limit, is thrown without retrying. Default: 60000.
   */
  readonly maxRetryAfterMs: number;
  /**
   * Retry connection failures (`APIConnectionError`), including interrupted response bodies. A POST
   * is retried only when the connection was never established. Default: true.
   */
  readonly apiConnectionError: boolean;
  /** Retry `GET` requests that time out (`APITimeoutError`); a POST that times out is not retried. Default: true. */
  readonly apiTimeoutError: boolean;
}

/** Per-call options that override client settings. */
export interface RequestOptions {
  /** Cancellation signal for the request and pending retries. */
  signal?: AbortSignal;
  /** Timeout per attempt in milliseconds; there is no total retry budget. */
  timeout?: number;
  /** Retry overrides for this call; omitted fields inherit client settings. */
  retry?: Partial<RetryPolicy>;
  /** Additional headers, merged over `defaultHeaders`. */
  headers?: Record<string, string>;
}

/** A request to the injection detector. */
export interface DetectRequest {
  /** The document to check; an empty one holds no injection. */
  text: string;
  /** Detector model name, optionally with a version; required. */
  model: string;
  /** Probability above which the verdict is an injection, from 0 to 1; the model's own point when omitted. */
  threshold?: number;
}

/** The detector's verdict for one text. */
export interface DetectResult {
  readonly id?: string;
  /** The exact version that answered. */
  readonly model: string;
  /** The verdict at `threshold`. */
  readonly is_injection: boolean;
  /** Probability that the text contains an injection, from 0 to 1. */
  readonly score: number;
  readonly threshold?: number;
  /** Verdicts at fixed false-positive rates, such as `fpr_1e-03`. */
  readonly verdicts?: Readonly<Record<string, boolean>>;
  /** Length of the text in tokens, the basis of billing. */
  readonly n_tokens?: number;
  readonly latency_ms?: number;
}

/** HTTP fetch implementation compatible with the global `fetch`. */
export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** Request body compression: `"zstd"`, or `false` to send bodies uncompressed. */
export type Compression = "zstd" | false;

/** Log verbosity; `off` disables logging. */
export type LogLevel = "debug" | "info" | "warn" | "error" | "off";

/** Log methods accepting a message and structured values; compatible with `console`. */
export interface Logger {
  debug(message: string, ...args: unknown[]): void;
  info(message: string, ...args: unknown[]): void;
  warn(message: string, ...args: unknown[]): void;
  error(message: string, ...args: unknown[]): void;
}

/** Client options. Explicit values take precedence over environment variables, then SDK defaults. */
export interface InolaClientConfig {
  /** Required API key; falls back to `INOLA_API_KEY`. */
  apiKey?: string;
  /** API root; falls back to `INOLA_BASE_URL`, then `https://api.inola.ai`. */
  baseURL?: string;
  /** Model for calls that name none; falls back to `INOLA_DEFAULT_MODEL`. There is no built-in default. */
  defaultModel?: string;
  /**
   * Log level; falls back to `INOLA_LOG_LEVEL`, then `warn`.
   * `info` logs request summaries; `debug` adds headers and bodies.
   * Known credential headers are redacted; bodies are not.
   */
  logLevel?: LogLevel;
  /** Logger filtered to `logLevel` and above. Default: prefixed `console`. */
  logger?: Logger;
  /** Retry overrides; omitted fields use the defaults in `RetryPolicy`. */
  retry?: Partial<RetryPolicy>;
  /** Timeout per attempt in milliseconds, without a total retry budget. Default: 10000. */
  timeout?: number;
  /** Additional request headers; per-call headers take precedence. */
  defaultHeaders?: Record<string, string>;
  /**
   * Request body compression, sent as `Content-Encoding`. Default: `false`, because the Inola
   * API does not accept compressed request bodies yet. `"zstd"` needs Node.js 22.15 or newer
   * and an API that decompresses requests; bodies under 1 KiB are always sent uncompressed.
   */
  compression?: Compression;
  /** Allow browser use, exposing the API key to page users. Default: false. */
  dangerouslyAllowBrowser?: boolean;
  /** Custom HTTP fetch implementation for transport configuration or tests. Default: global `fetch`. */
  fetch?: Fetch;
}

/** The inputs of `inferMany`: your ids mapped to inputs, or a list whose items are numbered from 0. */
export type States =
  | readonly NonNullable<EntryType>[]
  | Readonly<Record<string, NonNullable<EntryType>>>;

/** Inputs and options for `inferMany` and `batches.lines`: those of `infer`, with many inputs. */
export interface InferManyRequest<Q extends QuestionsLike = Questions, S extends States = States>
  extends Omit<InferRequest<Q>, "state"> {
  /** The inputs the questions are about. A list is numbered "0", "1", and so on in `custom_id`. */
  states: S;
}

/** The results of `inferMany`: a list for a list of inputs, an object for an object. */
export type ManyResults<S extends States, R> = S extends readonly unknown[]
  ? R[]
  : { [K in keyof S]: R };

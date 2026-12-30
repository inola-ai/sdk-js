import type { APIPromise } from "../api-promise";
import { asInferResult, type Transport, withAnswers } from "../client";
import { APIResponseValidationError, InolaError } from "../errors";
import { splitQuestions } from "../model-support";
import { toQuestions, validateQuestions } from "../questions";
import type {
  Batch,
  BatchCreateOptions,
  BatchLine,
  BatchList,
  BatchListOptions,
  BatchResult,
  BatchResultsOptions,
  InferManyRequest,
  InferRequest,
  Named,
  Questions,
  QuestionsLike,
  RequestOptions,
  States,
} from "../types";
import { isId, reject } from "./files";

/**
 * Batch mode: many `infer` requests answered within 24 hours.
 *
 * @example
 * ```ts
 * const questions = { billing: noul("Is this ticket about billing?") };
 * const lines = tickets.map((state, i) => client.batches.line(String(i), { model, state, questions }));
 * let batch = await client.batches.create((await client.files.create(lines)).id);
 * // later
 * batch = await client.batches.retrieve(batch.id);
 * if (["completed", "failed", "cancelled"].includes(batch.status)) {
 *   for (const r of await client.batches.results(batch, { questions })) {
 *     console.log(r.custom_id, r.response?.answers.billing.noul ?? r.error);
 *   }
 * }
 * ```
 */
export class Batches {
  readonly #transport: Transport;

  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /**
   * Build one line of a batch input file: the body `infer` would send for `request`, under your
   * `customId`. Nothing is sent; `model` falls back to `defaultModel`. Questions the model does not
   * answer are left out, as the API would refuse the line for them.
   *
   * @throws {InolaError} `customId` is empty, `request` is one `infer` would refuse, or the model
   *   answers none of its questions.
   */
  line(customId: string, request: InferRequest<QuestionsLike>): BatchLine {
    if (!isId(customId)) {
      throw new InolaError("custom_id is required and must be a nonempty string.");
    }
    const call = this.#transport.inferCall(request);
    if (call.isEmpty) {
      throw new InolaError(
        `The model "${call.model}" answers none of the questions, so the line would ask nothing.`,
      );
    }
    return { custom_id: customId, url: "/v1/infer", body: call.body };
  }

  /**
   * Build the lines of a batch input file: one questionnaire applied to many inputs. Nothing is
   * sent. The request is that of `infer` with `states`: your ids mapped to inputs, or a list whose
   * items get the ids "0", "1", and so on. The result goes to `files.create`.
   *
   * @throws {InolaError} There are no inputs, `states` is a bare string, or the request is one `infer` would refuse.
   */
  lines(request: InferManyRequest<QuestionsLike>): BatchLine[] {
    const { states, ...rest } = request;
    return namedInputs(states).map(([customId, state]) => this.line(customId, { ...rest, state }));
  }

  /**
   * Create a batch from an uploaded file: `POST /v1/batches`. A request that times out after it
   * was sent is not retried and may still have created the batch; check `list()` first.
   */
  create(inputFileId: string, options: BatchCreateOptions = {}): APIPromise<Batch> {
    if (!isId(inputFileId)) return reject("input_file_id is required.");
    const { metadata, ...rest } = options;
    const body: Record<string, unknown> = { input_file_id: inputFileId, completion_window: "24h" };
    if (metadata !== undefined) body.metadata = metadata;
    return this.#transport.request<Batch>("POST", "/v1/batches", { ...rest, body });
  }

  /** List the batches of the organization: `GET /v1/batches`. */
  list(options: BatchListOptions = {}): APIPromise<BatchList> {
    const { limit, after, ...rest } = options;
    const query = new URLSearchParams();
    if (limit !== undefined) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        return reject("limit must be an integer from 1 to 100.");
      }
      query.set("limit", String(limit));
    }
    if (after !== undefined) query.set("after", after);
    const search = query.size > 0 ? `?${query}` : "";
    return this.#transport.request<BatchList>("GET", `/v1/batches${search}`, rest);
  }

  /** Get one batch: `GET /v1/batches/{id}`. */
  retrieve(id: string, options: RequestOptions = {}): APIPromise<Batch> {
    if (!isId(id)) return reject("Batch id is required.");
    return this.#transport.request<Batch>("GET", batchPath(id), options);
  }

  /**
   * Cancel a batch: `POST /v1/batches/{id}/cancel`. A batch whose processing has not started is
   * cancelled at once. A running batch is cancelled no sooner than 15 minutes after its creation:
   * until then it shows `status: "cancelling"` with `cancel_at`. Items answered until then are billed.
   */
  cancel(id: string, options: RequestOptions = {}): APIPromise<Batch> {
    if (!isId(id)) return reject("Batch id is required.");
    return this.#transport.request<Batch>("POST", `${batchPath(id)}/cancel`, options);
  }

  /**
   * Download the answered and the failed items of a batch, so far.
   *
   * @param batch - A batch, or its id to retrieve it first.
   * @param options - The questions the batch was built from, to type the answers and to mark those the
   *   model does not answer, and per-call request settings.
   * @returns One result per item: `response` as `infer` returns it, or `error`.
   * @throws {APIResponseValidationError} A line of a result file is not a batch result.
   */
  async results<const Q extends QuestionsLike = Questions>(
    batch: Batch | string,
    { questions, ...options }: BatchResultsOptions<Q> = {},
  ): Promise<BatchResult<Named<Q>>[]> {
    const named = questions === undefined ? undefined : toQuestions(questions);
    if (named !== undefined) validateQuestions(named);
    const found = typeof batch === "string" ? await this.retrieve(batch, options) : batch;
    const results: BatchResult<Named<Q>>[] = [];
    for (const fileId of [found.output_file_id, found.error_file_id]) {
      if (!fileId) continue;
      const { data, response } = await this.#transport
        .request<string>("GET", `/v1/files/${encodeURIComponent(fileId)}/content`, {
          ...options,
          text: true,
        })
        .withResponse();
      results.push(...parseResults<Named<Q>>(data, response, named));
    }
    return results;
  }
}

/** The inputs of `states` under their ids; a list is numbered from 0. */
export const namedInputs = (states: States): [string, InferRequest["state"]][] => {
  if (typeof states !== "object" || states === null) {
    throw new InolaError("states must be a list of inputs or an object of ids to inputs.");
  }
  const entries: [string, InferRequest["state"]][] = Array.isArray(states)
    ? states.map((state, i) => [String(i), state])
    : Object.entries(states);
  if (entries.length === 0) throw new InolaError("At least one input is required.");
  return entries;
};

const batchPath = (id: string): string => `/v1/batches/${encodeURIComponent(id)}`;

const asObject = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>) // a non-null, non-array object
    : undefined;

/**
 * Parse the JSONL of a batch result or error file. An answer that cannot be read becomes that
 * item's `error`, so it does not cost the other items their results.
 */
const parseResults = <Q extends Questions>(
  text: string,
  res: Response,
  questions: Questions | undefined,
): BatchResult<Q>[] =>
  text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line, index) => {
      const invalid = (): APIResponseValidationError =>
        new APIResponseValidationError(
          res.status,
          line,
          res.headers,
          `Line ${index + 1} of the batch file is not a batch result.`,
        );
      let item: Record<string, unknown> | undefined;
      try {
        item = asObject(JSON.parse(line));
      } catch {
        throw invalid();
      }
      if (item === undefined || typeof item.id !== "string" || typeof item.custom_id !== "string") {
        throw invalid();
      }
      const wrapped = asObject(item.response);
      const body = asObject(wrapped?.body);
      const status = typeof wrapped?.status_code === "number" ? wrapped.status_code : undefined;
      let response: BatchResult<Q>["response"] = null;
      let error = (asObject(item.error) ?? null) as BatchResult<Q>["error"];
      if (body !== undefined) {
        try {
          // Each body is an `infer` response, lifted the same way as one sent in real time.
          const result = asInferResult<Q>(body, res);
          response =
            questions === undefined
              ? result
              : withAnswers(
                  result,
                  Object.keys(questions),
                  splitQuestions(String(result.model), questions).unsupported,
                );
        } catch (cause) {
          if (!(cause instanceof APIResponseValidationError)) throw cause;
          error ??= {
            code: "invalid_response",
            message: `Line ${index + 1} of the batch file has a response without \`output.answers\`.`,
          };
        }
      }
      return {
        id: item.id,
        custom_id: item.custom_id,
        ...(status === undefined ? {} : { status_code: status }),
        response,
        error,
      };
    });

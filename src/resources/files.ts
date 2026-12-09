import type { APIPromise } from "../api-promise";
import { rejectedAPIPromise, type Transport } from "../client";
import { InolaError } from "../errors";
import type {
  BatchFile,
  FileContent,
  FileCreateOptions,
  FileDeleted,
  FileList,
  FileObject,
  RequestOptions,
} from "../types";

/** Batch input files and batch results: `/v1/files`. */
export class Files {
  readonly #transport: Transport;

  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /**
   * Upload a batch input file: `POST /v1/files`.
   *
   * @param file - Its lines, such as `batches.line` builds, or its JSONL text or bytes. Up to 50 000
   *   lines and 256 MB; all lines name one model and version, and each `custom_id` is unique.
   * @returns The file; its `id` is the `input_file_id` of `batches.create`.
   */
  create(file: BatchFile, options: FileCreateOptions = {}): APIPromise<FileObject> {
    const { purpose = "batch", filename = "batch_input.jsonl", ...rest } = options;
    let blob: Blob;
    if (typeof file === "string") {
      blob = new Blob([file]);
    } else if (file instanceof Uint8Array) {
      blob = new Blob([new Uint8Array(file)]); // a copy, backed by a plain ArrayBuffer
    } else if (file instanceof Blob) {
      blob = file;
    } else if (Array.isArray(file)) {
      if (file.length === 0) {
        return reject("A batch input file needs at least one line.");
      }
      blob = new Blob([`${file.map((line) => JSON.stringify(line)).join("\n")}\n`]);
    } else {
      return reject("Pass the lines as an array, or the file as text, bytes or a Blob.");
    }
    // The API reads `purpose` before `file`.
    const form = new FormData();
    form.append("purpose", purpose);
    form.append("file", blob, filename);
    return this.#transport.request<FileObject>("POST", "/v1/files", { ...rest, form });
  }

  /** List the files of the organization: `GET /v1/files`. */
  list(options: RequestOptions = {}): APIPromise<FileList> {
    return this.#transport.request<FileList>("GET", "/v1/files", options);
  }

  /** Get one file: `GET /v1/files/{id}`. */
  retrieve(id: string, options: RequestOptions = {}): APIPromise<FileObject> {
    if (!isId(id)) return reject("File id is required.");
    return this.#transport.request<FileObject>("GET", filePath(id), options);
  }

  /** Delete a file at once: `DELETE /v1/files/{id}`. */
  delete(id: string, options: RequestOptions = {}): APIPromise<FileDeleted> {
    if (!isId(id)) return reject("File id is required.");
    return this.#transport.request<FileDeleted>("DELETE", filePath(id), options);
  }

  /** Download a file: `GET /v1/files/{id}/content`; `batches.results` parses result files. */
  content(id: string, options: RequestOptions = {}): APIPromise<FileContent> {
    if (!isId(id)) return reject("File id is required.");
    return this.#transport.request<FileContent>(
      "GET",
      `${filePath(id)}/content`,
      { ...options, text: true },
      (body, res) => {
        const expires = Number(res.headers.get("x-expires-at") ?? Number.NaN);
        const content = typeof body === "string" ? body : "";
        return Number.isInteger(expires) ? { content, expires_at: expires } : { content };
      },
    );
  }
}

const filePath = (id: string): string => `/v1/files/${encodeURIComponent(id)}`;

/** Whether `id` is a nonempty string. */
export const isId = (id: unknown): id is string => typeof id === "string" && id !== "";

/** A rejected request for input refused before anything is sent. */
export const reject = <T>(message: string): APIPromise<T> =>
  rejectedAPIPromise(new InolaError(message));

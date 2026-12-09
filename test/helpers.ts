import { zstdDecompressSync } from "node:zlib";
import type { Fetch } from "../src";

const DECOMPRESSORS: Record<string, (data: Uint8Array) => Buffer> = {
  zstd: zstdDecompressSync,
};

/** The request body as text, as it was before compression. */
export const decompressedBody = (init: RequestInit | undefined): string | undefined => {
  const headers = new Headers(init?.headers);
  const encoding = headers.get("content-encoding");
  if (encoding === null) return init?.body as string | undefined; // the SDK sends text when it doesn't compress
  const decompress = DECOMPRESSORS[encoding];
  if (decompress === undefined) throw new Error(`Unexpected Content-Encoding: ${encoding}`);
  return decompress(init?.body as Uint8Array).toString("utf8"); // compressed bodies are bytes
};

export interface RecordedRequest {
  url: string;
  init: RequestInit | undefined;
  /** The body as it was before compression. */
  raw: string | undefined;
  /** The parsed JSON body. */
  body: unknown;
}

/** Create a fetch mock that records requests and returns supplied responses. */
export const mockFetch = (
  respond: (req: RecordedRequest) => Response | Promise<Response>,
): { fetch: Fetch; requests: RecordedRequest[] } => {
  const requests: RecordedRequest[] = [];
  const fetch: Fetch = async (url, init) => {
    if (init?.body instanceof FormData) {
      // A multipart body is recorded as its form.
      const req = { url, init, raw: undefined, body: init.body };
      requests.push(req);
      return respond(req);
    }
    const raw = decompressedBody(init);
    const body = raw === undefined ? undefined : JSON.parse(raw);
    const req = { url, init, raw, body };
    requests.push(req);
    return respond(req);
  };
  return { fetch, requests };
};

export const json = (data: unknown, init: ResponseInit = {}): Response =>
  new Response(JSON.stringify(data), {
    ...init,
    headers: { "content-type": "application/json", ...init.headers },
  });

import { InolaError } from "./errors";
import type { Compression } from "./types";

/** Bodies below this many bytes fit in a single TCP segment, so they are sent uncompressed. */
export const MIN_COMPRESSED_BODY_BYTES = 1024;

interface Zlib {
  zstdCompress?: (
    data: Uint8Array,
    callback: (err: Error | null, result: Uint8Array) => void,
  ) => void;
}

interface CompressionGlobals {
  process?: { getBuiltinModule?: (id: string) => unknown };
}

const g = globalThis as CompressionGlobals;

/** `node:zlib`, read without an import so the SDK still loads where Node modules don't exist. */
const zlib = (): Zlib | undefined => {
  try {
    return g.process?.getBuiltinModule?.("node:zlib") as Zlib | undefined;
  } catch {
    return undefined;
  }
};

const hasZstd = (): boolean => typeof zlib()?.zstdCompress === "function";

/**
 * Resolve the `compression` option to the `Content-Encoding` request bodies are sent with.
 * Off unless asked for: the Inola API does not accept compressed request bodies yet.
 *
 * @throws {InolaError} The value isn't a supported option, or the runtime lacks it.
 */
export const resolveCompression = (compression: Compression | undefined): Compression => {
  if (compression === undefined || compression === false) return false;
  if (compression === "zstd") {
    if (!hasZstd()) {
      throw new InolaError(
        "zstd compression requires Node.js 22.15 or newer. Pass `compression: false` instead.",
      );
    }
    return compression;
  }
  throw new InolaError(
    `\`compression\` must be "zstd" or false, got ${JSON.stringify(compression)}.`,
  );
};

/** The size of a request body in bytes, measured as UTF-8. */
export const byteLength = (body: string): number => new TextEncoder().encode(body).byteLength;

/** Compress a request body, encoded as UTF-8, with zstd. */
export const compressBody = async (body: string): Promise<Uint8Array<ArrayBuffer>> => {
  const data = new TextEncoder().encode(body);
  const compressed = await new Promise<Uint8Array>((resolve, reject) => {
    zlib()?.zstdCompress?.(data, (err, result) => (err ? reject(err) : resolve(result)));
  });
  return new Uint8Array(compressed);
};

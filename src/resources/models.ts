import type { APIPromise } from "../api-promise";
import type { Transport } from "../client";
import { InolaError } from "../errors";
import type { ModelCard, RequestOptions } from "../types";

/** Access to the Models API resource. */
export class Models {
  readonly #transport: Transport;

  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /** List the models available to the account. */
  list(options: RequestOptions = {}): APIPromise<ModelCard[]> {
    return this.#transport.request<ModelsWire>("GET", "/v1/models", options).map(unwrapModels);
  }

  /** Get one model: `GET /v1/models/{id}`; rejects with `NotFoundError` when the account has no such model. */
  retrieve(id: string, options: RequestOptions = {}): APIPromise<ModelCard> {
    return this.#transport.request<ModelCard>(
      "GET",
      `/v1/models/${encodeURIComponent(id)}`,
      options,
    );
  }
}

/** Model list response from `GET /v1/models`: `data`, or `models` in older responses. */
type ModelsWire = { data?: ModelCard[]; models?: ModelCard[] };

const unwrapModels = (wire: ModelsWire): ModelCard[] => {
  if (Array.isArray(wire?.data)) return wire.data;
  if (Array.isArray(wire?.models)) return wire.models;
  throw new InolaError("Unexpected response shape from GET /v1/models; expected { data: [...] }.");
};

// The public types against the types generated from the Inola OpenAPI document (src/generated/api.ts).
// `npm run codegen` regenerates them; a field the API adds or drops then fails here until the public type follows.
import { describe, expectTypeOf, it } from "vitest";
import type {
  ChoiceQuestion,
  ChoiceResponse,
  InferResult,
  InferUsage,
  ModelCard,
  NoulQuestion,
  NoulResponse,
  ScoreQuestion,
  ScoreResponse,
} from "../src";
import type * as api from "../src/generated/api";

describe("schema drift", () => {
  it("questions have the spec's fields", () => {
    expectTypeOf<keyof NoulQuestion>().toEqualTypeOf<keyof api.NoulQuestion>();
    expectTypeOf<keyof ChoiceQuestion>().toEqualTypeOf<keyof api.ChoiceQuestion>();
    expectTypeOf<keyof ScoreQuestion>().toEqualTypeOf<keyof api.ScoreQuestion>();
  });

  it("answers cover the spec's answer", () => {
    expectTypeOf<keyof NoulResponse | keyof ChoiceResponse | keyof ScoreResponse>().toEqualTypeOf<
      keyof api.Answer
    >();
  });

  it("infer results follow the spec, with output.answers lifted to answers", () => {
    expectTypeOf<keyof InferResult>().toEqualTypeOf<
      Exclude<keyof api.InferResponse, "output"> | "answers"
    >();
    expectTypeOf<keyof InferUsage>().toEqualTypeOf<keyof api.Usage>();
  });

  it("model cards keep fields of the spec's model", () => {
    expectTypeOf<keyof ModelCard>().toExtend<keyof api.Model>();
  });
});

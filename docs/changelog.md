# Changelog

Release by renaming `## Unreleased` to `## vX.Y.Z (YYYY-MM-DD)`, matching the version in `package.json`.

## v1.1.0 (2026-12-30)

- `quote(instructions, format?)`: an open question to `resolver-mini`, answered with the pieces of the text
  (`answers[name].spans`), each with its place, its confidence and, with the format `quantity`, its number and unit;
- `infer`, `inferMany` and `batches.line`/`lines` take any set of questions for any model: a question the model does not
  answer is not sent and comes back with `type: "unsupported"`, so the fields of an `infer` answer can be `undefined`
  in the types. So does the detector question `ipi` asked of another model. `batches.results` takes `questions` to type
  the results and add the unsupported ones;
- `id`, `version`, `output_schema_id` and `created_at` of an `infer` result are optional: they are absent when no request
  was made.

## v1.0.1 (2026-12-27)

- a batch answer that cannot be read becomes that item's `error` with the code `invalid_response`; the other items keep
  their results;
- `User-Agent` names the SDK language and runtime: `inola-sdk-js/1.0.1 node/22.23.4 (linux; x64)`.

## v1.0.0 (2026-12-09)

First version of the Inola SDK. It starts from typesafe-sdk-js 0.7.0 (MIT, see `LICENSE`) and adds:

- the package, client and environment names of Inola (`@inola-ai/sdk`, `InolaClient`, `INOLA_*`);
- no built-in default model: pass `model` or set `INOLA_DEFAULT_MODEL`; `detect` requires `model`;
- `infer({ state, questions, model, version, threshold })`: `POST /v1/infer`, the API's inference endpoint;
- `allow_unsure` on noul, choice and score questions and the `allow_unsure`, `unsure`, `probabilities_with_unsure`
  answer fields;
- `detect({ text, model, threshold })`: the injection detector, asked through `/v1/infer` with the question `ipi`.
  An empty text is sent and comes back with no injection, and a 2xx body that is not a verdict throws
  `APIResponseValidationError`;
- `models.list()` reads the `data` list; `models.retrieve(id)`;
- batch mode: `files` (`create`, `list`, `retrieve`, `content`, `delete`) and `batches` (`line`, `create`, `list`,
  `retrieve`, `cancel`, `results`), with each result's `infer` response lifted as in real time;
- `questionnaire(questions)`: questions defined once, validated and frozen, kept in code or as JSON; a lone question is a
  questionnaire of one, answered as `question`;
- `inferMany({ states, questions, mode: "online" | "batch" })` and `batches.lines({ states, questions })`: one questionnaire
  for many inputs, answered now or as a batch;
- types generated from the Inola OpenAPI document (`npm run codegen`), and type tests check the public types against them;
- errors carry `code`, and `RateLimitError` carries `limit`, `plan` and `upgrade` from the gateway's 429 body;
- request body compression is opt-in (`compression: "zstd"`): the Inola API does not accept compressed bodies yet.

Changed from typesafe-sdk-js:

- `infer`, `detect` and `systemOne` are billed once the API answers, so they are no longer retried after a timeout or a
  connection lost after the request was sent; they are still retried after an error status or a failure to connect;
- a `Retry-After` longer than `retry.maxRetryAfterMs`, such as a monthly limit's, ends retries instead of retrying
  sooner;
- an API key with whitespace, a line break or a non-ASCII character is rejected by the constructor, before `fetch`
  could put it into an error message;
- `legend` is typed as the text the API returns: a text description as sent, the score for an undescribed level,
  JSON text for an object;
- a numeric choice label is typed as the string the API returns, and a score rubric may have a single level.

Removed from typesafe-sdk-js, because the Inola API does not accept them:

- image assets (`image`, `Image`, `withAssets`, the `assets` request field) and `multipart/form-data` requests;
- `box` questions and their answers.

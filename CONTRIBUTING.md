# Contributing

## Generated types

`src/generated/api.ts` is generated from `openapi/openapi.yaml`, a copy of the published Inola OpenAPI document.
After an API change, run `npm run codegen` to fetch the spec and regenerate; `test/schema-drift.test-d.ts` then
shows which public types must follow. CI regenerates from the committed spec and fails on any difference
(`npm run check:codegen`).

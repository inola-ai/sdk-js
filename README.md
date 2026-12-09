# Inola JavaScript SDK

JavaScript and TypeScript client for the [Inola API](https://inola.ai): typed decisions in the System One format,
with retries, typed errors and no runtime dependencies.

> Not published yet. Until the first release, install from the repository, which builds the package on
> install: `npm install github:inola-ai/sdk-js`.

## Usage

Requires Node.js 22 or newer. Set `INOLA_API_KEY`, then:

```ts
import { choice, InolaClient, noul } from "@inola-ai/sdk";

const client = new InolaClient();
const { answers, version } = await client.infer({
  model: "MODEL", // a name from client.models.list()
  state: { document: "I was charged twice. Please fix this ASAP." },
  questions: {
    billing: noul("Is this ticket about billing?"),
    category: choice("What is this ticket about?", { billing: null, technical: null, other: null }),
  },
});

console.log(version, answers.billing.noul);
console.log(answers.category.choice);
```

`infer` calls `POST /v1/infer`. `systemOne` sends the same questions in the System One form (`POST /v1/systemone`),
and `detect` asks a detector for a verdict.

There is no default model: pass `model` on each call, or set `INOLA_DEFAULT_MODEL` (or `defaultModel`) to use one for every call that names none. `client.models.list()` shows the available names. `detect` always takes `model`. Answer types are inferred
from your questions. The package ships ESM, CommonJS and TypeScript declarations.

### Unsure

A question of any type can ask for the probability that the model is unsure. It is off unless you set it, and the
main fields keep their usual meaning either way:

```ts
noul("Is this ticket about billing?"); // add { ...question, allow_unsure: true } to ask for it
// answers.billing.unsure, answers.billing.probabilities_with_unsure
```

### Detecting injections

```ts
const verdict = await client.detect({ model: "cordon-mini", text: documentText });
if (verdict.is_injection) console.log(verdict.score, verdict.verdicts);
```

### Batches

Many `infer` requests answered within 24 hours: build the lines, upload them as a file, create a batch, and read
the results once it is done.

```ts
const questions = { billing: noul("Is this ticket about billing?") };
const lines = tickets.map((state, i) => client.batches.line(String(i), { model: "MODEL", state, questions }));
let batch = await client.batches.create((await client.files.create(lines)).id);

batch = await client.batches.retrieve(batch.id); // later
if (batch.status === "completed") {
  for (const r of await client.batches.results<typeof questions>(batch)) {
    console.log(r.custom_id, r.response?.answers.billing.noul ?? r.error);
  }
}
```

`files.create` also takes the JSONL as text, bytes or a `Blob`. `batches.list`, `batches.cancel`, `files.list`,
`files.retrieve`, `files.content` and `files.delete` cover the rest of `/v1/files` and `/v1/batches`.

## Settings

| environment variable | meaning |
|---|---|
| `INOLA_API_KEY` | API key |
| `INOLA_BASE_URL` | API address, `https://api.inola.ai` by default |
| `INOLA_DEFAULT_MODEL` | model used by `infer` and `systemOne` calls that name none; unset by default |
| `INOLA_LOG_LEVEL` | logging level |

## License

MIT. Portions derive from typesafe-sdk-js (MIT); see `LICENSE` and `NOTICE`.

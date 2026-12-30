// Which questions a model line answers, so one questionnaire can go to any model.
//
// The API refuses a whole request for one question its model does not answer. The SDK leaves such
// questions out and answers them itself with `UnsupportedResponse`. A model of a line not listed here
// is sent every question.
import type { Question, Questions, UnsupportedResponse } from "./types";

/** Question types each model line does not answer; a type missing here is left to the API. */
const UNANSWERED = new Map<string, ReadonlySet<string>>([
  ["cordon", new Set(["choice", "score", "quote", "box"])],
  ["decider", new Set(["quote", "box"])],
  ["resolver", new Set(["box"])],
]);

/** A detector's yes/no question names a kind of detection, such as `ipi`; a sentence is a question for another model. */
const DETECTION_KIND = /^[\p{L}\p{N}_.-]+$/u;

/** Kinds of detection; a model that is not a detector would answer their names as if they were questions. */
const KNOWN_KINDS: ReadonlySet<unknown> = new Set(["ipi"]);

const isAnswered = (line: string, question: Question): boolean => {
  const unanswered = UNANSWERED.get(line);
  if (unanswered === undefined) return true;
  if (unanswered.has(question.type)) return false;
  if (question.type !== "noul") return true;
  if (line !== "cordon") return !KNOWN_KINDS.has(question.instructions);
  return typeof question.instructions === "string" && DETECTION_KIND.test(question.instructions);
};

/** The questions to send to `model`, and the answers of those it does not answer. */
export const splitQuestions = (
  model: string,
  questions: Questions,
): { asked: Questions; unsupported: Record<string, UnsupportedResponse> } => {
  const line = model.split("-", 1)[0] ?? "";
  const asked: [string, Question][] = [];
  const unsupported: [string, UnsupportedResponse][] = [];
  for (const [name, question] of Object.entries(questions)) {
    if (isAnswered(line, question)) asked.push([name, question]);
    else unsupported.push([name, { type: "unsupported", question_type: question.type }]);
  }
  // fromEntries, unlike assignment, keeps a question named `__proto__`.
  return { asked: Object.fromEntries(asked), unsupported: Object.fromEntries(unsupported) };
};

/** All answers in the order of the questions, `names`; an answer the API gave wins. */
export const mergeAnswers = (
  names: readonly string[],
  answers: Readonly<Record<string, unknown>>,
  unsupported: Readonly<Record<string, UnsupportedResponse>>,
): Record<string, unknown> => {
  const found = new Map<string, unknown>([
    ...Object.entries(unsupported),
    ...Object.entries(answers),
  ]);
  const ordered = names.filter((name) => found.has(name));
  return Object.fromEntries(
    [...new Set([...ordered, ...found.keys()])].map((name) => [name, found.get(name)]),
  );
};

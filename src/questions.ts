import { InolaError } from "./errors";
import type {
  ChoiceCriteria,
  ChoiceQuestion,
  EntryType,
  NoulQuestion,
  Question,
  Questions,
  QuestionsLike,
  QuoteFormat,
  QuoteQuestion,
  ScoreCriteria,
  ScoreQuestion,
} from "./types";

// ---------------------------------------------------------------------------
// Builders
// ---------------------------------------------------------------------------

/**
 * Create a yes/no question with optional descriptions for either outcome.
 *
 * @param instructions - The question as text, a JSON object or array; `null` or omitted
 * requires `criteria` to describe at least one outcome.
 * @param criteria - Descriptions of the yes and no outcomes.
 */
export const noul: {
  (instructions: NonNullable<EntryType>, criteria?: NoulQuestion["criteria"]): NoulQuestion;
  (
    instructions: EntryType | undefined,
    criteria:
      | { true: NonNullable<EntryType>; false?: EntryType }
      | { true?: EntryType; false: NonNullable<EntryType> },
  ): NoulQuestion;
} = (instructions: EntryType = null, criteria?: NoulQuestion["criteria"]): NoulQuestion => ({
  type: "noul",
  instructions,
  criteria,
});

/**
 * Create a score question using an ordered rubric.
 *
 * @param instructions - The question as text, a JSON object or array, or `null`.
 * @param criteria - Descriptions indexed by score from zero, at least one; entries may be `null`.
 *   A list built at runtime, such as a `string[]`, is accepted, and `systemOne` rejects it when
 *   it is empty. A one-level rubric is answered with that score and no inference.
 */
export const score: {
  <const T extends ScoreCriteria>(instructions: EntryType, criteria: T): ScoreQuestion<T>;
  <const T extends readonly EntryType[]>(
    instructions: EntryType,
    // A literal list's length is known, so an empty one matches no overload.
    criteria: T & (number extends T["length"] ? unknown : never),
  ): ScoreQuestion<readonly [T[number], ...T[number][]]>;
} = (instructions: EntryType, criteria: readonly EntryType[]): ScoreQuestion => {
  // `systemOne` rejects empty lists.
  const rubric = criteria as ScoreCriteria;
  if (!Array.isArray(criteria)) {
    throw new InolaError(
      "Score criteria must be a list of descriptions indexed by score from zero, not a map.",
    );
  }
  return { type: "score", instructions, criteria: rubric };
};

/**
 * Create a question that selects between named alternatives.
 *
 * @param instructions - The question as text, a JSON object or array, or `null`.
 * @param criteria - Labels mapped to descriptions, or `null` for undescribed labels.
 */
export const choice = <const T extends ChoiceCriteria>(
  instructions: EntryType,
  criteria: T,
): ChoiceQuestion<T> => {
  if (Array.isArray(criteria)) {
    throw new InolaError("Choice criteria must be a map of labels to descriptions, not a list.");
  }
  return { type: "choice", instructions, criteria };
};

/**
 * Create an open question, answered with the pieces of the text that hold the answer, copied word
 * for word. `resolver-mini` answers it.
 *
 * @param instructions - The question as text.
 * @param format - The kind of value each piece must be, such as `"quantity"`; any text when omitted.
 */
export const quote = (instructions: string, format?: QuoteFormat): QuoteQuestion => ({
  type: "quote",
  instructions,
  ...(format === undefined ? {} : { format }),
});

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const validateChoice = (name: string, { criteria }: ChoiceQuestion): void => {
  if (!isObject(criteria)) {
    throw new InolaError(
      `Choice question "${name}" has criteria that are not a map; ` +
        "choice criteria must be a map of labels to descriptions.",
    );
  }
  if (Object.keys(criteria).length === 0) {
    throw new InolaError(
      `Choice question "${name}" has no criteria; at least one choice is required.`,
    );
  }
};

const validateNoul = (name: string, { instructions, criteria }: NoulQuestion): void => {
  if (criteria != null && !isObject(criteria)) {
    throw new InolaError(`Noul question "${name}" criteria must be an object.`);
  }
  if (instructions == null && !Object.values(criteria ?? {}).some((value) => value != null)) {
    throw new InolaError(
      `Noul question "${name}" has neither instructions nor criteria; at least one is required.`,
    );
  }
};

const validateQuote = (name: string, { instructions }: QuoteQuestion): void => {
  if (typeof instructions !== "string" || instructions.trim() === "") {
    throw new InolaError(`Quote question "${name}" instructions must be a nonempty string.`);
  }
};

/** The name a lone question gets as a questionnaire of one. */
export const SINGLE_QUESTION_NAME = "question";

/** A question: an object whose `type` is a string. A questionnaire's `type` entry would be a question. */
export const isQuestion = (value: unknown): value is Question =>
  isObject(value) && typeof value.type === "string";

/** A questionnaire from `QuestionsLike`: a lone question is named `SINGLE_QUESTION_NAME`. */
export const toQuestions = (questions: QuestionsLike): Questions =>
  isQuestion(questions) ? { [SINGLE_QUESTION_NAME]: questions } : questions;

/**
 * Check a questionnaire once and use it for any number of requests. It is a plain object, so it
 * can also be kept as JSON: `JSON.stringify(review)`. Returns it frozen.
 *
 * @throws {InolaError} The questions are invalid, as `infer` would refuse them.
 */
export const questionnaire = <const Q extends Questions>(questions: Q): Readonly<Q> => {
  validateQuestions(questions);
  return Object.freeze({ ...questions });
};

/**
 * Reject empty question sets, score questions without a nonempty list of criteria, choice
 * questions without a nonempty map of criteria, noul questions with non-object criteria or with
 * neither instructions nor a described outcome, and quote questions without text to ask.
 */
export const validateQuestions = (questions: Questions): void => {
  if (Object.keys(questions).length === 0) {
    throw new InolaError("At least one question is required.");
  }
  for (const [name, question] of Object.entries(questions)) {
    if (question.type === "choice") validateChoice(name, question);
    if (question.type === "noul") validateNoul(name, question);
    if (question.type === "quote") validateQuote(name, question);
    if (question.type !== "score") continue;
    if (!Array.isArray(question.criteria)) {
      throw new InolaError(
        `Score question "${name}" has criteria that are not a list; ` +
          "score criteria must be a list of descriptions indexed by score from zero.",
      );
    }
    if (question.criteria.length === 0) {
      throw new InolaError(
        `Score question "${name}" has no criteria; at least one score is required.`,
      );
    }
  }
};

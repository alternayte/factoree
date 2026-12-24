import type { ValidationCriterion } from "~/domain/validation/validation-contract-builder.js";

const plain = (text: string): string => text.toLowerCase().replace(/\s+/g, " ").replace(/^[-* ]+|[. ]+$/g, "");

/**
 * DI-21.602. A check that Factoree ran itself becomes a criterion. It takes the place of each criterion
 * that the refiner made from `line`, the sentence of the issue that stands for the check.
 */
export const withFrozenCriterion = (accepted: readonly ValidationCriterion[], quotes: ReadonlyArray<string | null>, sentence: string, criterion: ValidationCriterion): ValidationCriterion[] => {
  const line = plain(sentence);
  const fromLine = new Set(quotes.flatMap((quote, index) => (quote !== null && plain(quote) !== "" && (line.includes(plain(quote)) || plain(quote).includes(line)) ? [`AC-R${String(index + 1)}`] : [])));
  return [...accepted.filter((entry) => !fromLine.has(entry.id) && plain(entry.statement) !== line), criterion];
};

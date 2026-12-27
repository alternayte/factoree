const normalize = (text: string): string => text.toLowerCase().replace(/\s+/g, " ").trim();

/** docs/specs/missing-facts.md. A fact only a person has, with the ticket sentence that needs it. */
export interface MissingFact {
  question: string;
  quote: string;
}

/** docs/specs/missing-facts.md. A person's answer to one missing fact. */
export interface FactAnswer {
  question: string;
  answer: string;
}

/**
 * docs/specs/missing-facts.md. Splits the open questions: a missing fact whose quote the ticket
 * holds goes to a person, and Factoree takes its own proposal for every other one.
 */
export const splitMissingFacts = <Question extends { question: string; missingFact?: string | null }>(
  questions: readonly Question[],
  ticketText: string,
): { facts: MissingFact[]; questions: Question[] } => {
  const ticket = normalize(ticketText);
  const facts: MissingFact[] = [];
  const rest: Question[] = [];
  for (const question of questions) {
    const quote = question.missingFact?.trim() ?? "";
    if (quote !== "" && ticket.includes(normalize(quote))) facts.push({ question: question.question.trim(), quote });
    else rest.push(question);
  }
  return { facts, questions: rest };
};

/** docs/specs/missing-facts.md. The ticket with the answers, so a criterion can quote an answer. */
export const withFactAnswers = (ticketText: string, answers: readonly FactAnswer[]): string =>
  answers.length === 0
    ? ticketText
    : [ticketText, "### Answers from a person", ...answers.map(({ question, answer }) => `Question: ${question}\nAnswer: ${answer}`)].join("\n\n");

/** docs/specs/missing-facts.md. The Linear question for one missing fact. */
export const missingFactPost = ({ question, quote }: MissingFact): string =>
  `${question}\n\nThe ticket says: "${quote}"\n\nFactoree does not invent this fact. Reply with the value, and the same run continues. It waits at most 24 hours.`;

/** docs/specs/missing-facts.md. An answer as a requirement for the implementer and the reviewer. */
export const factAnswerRequirement = ({ question, answer }: FactAnswer): string => `A person answered "${question}" with "${answer}".`;

import { describeStep } from "~/domain/validation/step-words.js";
import { isCommandSetupStep, type HttpPlanRequest, type ValidationPlanEntry } from "~/domain/validation/validation-plan.js";

const requestWords = (request: HttpPlanRequest): string =>
  `Send \`${request.method} ${request.path}\`${request.body === null || request.body === "" ? "" : ` with the body \`${request.body}\``}`;

const answerWords = (request: HttpPlanRequest): string =>
  `expect the status ${String(request.expectStatus)}${request.expectBodyContains === null ? "" : ` and a body that holds "${request.expectBodyContains}"`}`;

/**
 * docs/specs/pr-proof.md. What a person does to repeat one check, from the plan entry that Factoree
 * ran. The caller redacts the text, because the plan can hold a test secret.
 */
export const repeatSteps = (entry: ValidationPlanEntry): string[] => {
  const signIn = (entry.kind === "http" || entry.kind === "browser") && entry.as !== undefined ? [`Sign in as the account "${entry.as}"`] : [];
  if (entry.kind === "http") return [...signIn, ...(entry.setup ?? []).map(requestWords), `${requestWords(entry.request)}, and ${answerWords(entry.request)}`];
  if (entry.kind === "browser") return [...signIn, ...entry.steps.map((step) => describeStep(step, { values: true })).filter((step): step is string => step !== null)];
  const setup = (entry.setup ?? []).map((step) => (isCommandSetupStep(step) ? `Run \`${step.command}\`` : requestWords(step)));
  if (entry.kind === "probe") return [...setup, `Run the probe "${entry.probe}" with the input \`${entry.input}\`, and expect "${entry.expectOutputContains}"`];
  const expected = entry.command.expectOutputContains;
  return [...setup, `Run \`${entry.command.run}\`, and expect the exit code ${String(entry.command.expectExitCode)}${expected === undefined ? "" : ` and "${expected}" in the output`}`];
};

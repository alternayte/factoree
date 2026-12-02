import { Button } from "@/components/button";
import { Section } from "@/components/layout";
import { Actions, StepFrame } from "./step-frame";
import { useSetup } from "./setup-context";

/**
 * The first step states what Factoree needs before the first change to the install
 * (docs/specs/linear-first.md, DI-21.380). It counts as done once the GitHub App exists.
 */
export function RequirementsStep({ onContinue }: { onContinue: () => void }) {
  const { status } = useSetup();
  return (
    <StepFrame step="requirements" title="Requirements" done={status.githubApp.done}>
      <Section title="Before you start">
        <div className="flex flex-col gap-3.5">
          <p className="text-body">
            Factoree needs a Linear workspace and a GitHub organisation or user account. You delegate work and
            answer Factoree&apos;s questions in Linear. GitHub holds the code and the pull requests. Factoree does
            not support other work sources.
          </p>
          <Actions>
            <Button variant="primary" onClick={onContinue}>
              Continue to the GitHub App
            </Button>
          </Actions>
        </div>
      </Section>
    </StepFrame>
  );
}

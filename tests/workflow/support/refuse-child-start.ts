import { ApplicationFailure, type WorkflowInterceptors } from "@temporalio/workflow";

/** Refuses the start of each child workflow whose id ends with `refused`, as Temporal can refuse one. */
export const interceptors = (): WorkflowInterceptors => ({
  outbound: [
    {
      startChildWorkflowExecution: (input, next) =>
        input.options.workflowId.endsWith("refused") ? Promise.reject(ApplicationFailure.nonRetryable("the namespace is not found")) : next(input),
    },
  ],
});

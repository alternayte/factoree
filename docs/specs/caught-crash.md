# Caught crash

Amends `docs/specs/qa-sweep.md` ("Prove") and DI-21.616.

## What it does
An app can catch its own crash and show an error page, such as "Something went wrong!". The browser then reports no uncaught error, so a QA sweep calls the finding "Not reproduced". With this change, Factoree calls it a proven fault when the browser console holds an error and the same step fails in all 3 sandboxes. The fix run then starts as it does for each other proven fault.

## Decisions
- A caught crash needs both signs in one run of a reproduction: an error in the console and a failed step. — A logged error alone does not mean a broken page, and a failed step alone can be a wrong step of the explorer.
- The rule applies to a `fault` only. — An `expectation` already counts a failed step.
- The error counts only when a page of the preview writes it at the level `error` and it holds an error with a stack. — React, Vue and Angular write a caught error this way, and a plain message or a failed request is no crash.
- An uncaught error, a response of 500 or more and a stop of the app come first, as today. — They need no second sign.
- The signature is the route, the message of the error without its values, and the failed step. All 3 runs must share it. — A page that breaks in another way each time proves nothing.
- A finding with failed steps and no error in the console stays unproven, and its reason names the step that failed. "Not reproduced" stays for a finding whose steps all passed. — "None of the 3 sandboxes showed it" is wrong when each one failed.
- The fix run uses the same reproduction. It passes when each step passes, also when the console still holds an error. — The page works then, and other code can log an error.
- The refuter, the daily issue cap and the risk cap stay as they are. — A caught crash is a normal proven fault.
- The explorer learns that a caught crash is a `fault`, and that its last step must look for what the working page shows. — A step that looks for the error page passes while the app is broken.
- The rule names no framework. — The console is the same for each one.

## Out
- An app that turns off the console output of its caught errors.
- A list of known error page texts.
- A setting for this rule.
- The checks of a run that no QA finding started.

## How I know it works
- A sweep of anthology shows the crash of `/library/not-a-uuid` as a proven fault, with the error message in its reason.
- The fix run of that finding shows the same check failing on the base and passing on the change.
- A planted page that logs an error and works correctly gives no proven fault.
- A finding whose steps failed 3 times with no error in the console names the failed step in its reason.

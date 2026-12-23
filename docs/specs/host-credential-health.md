# Host credential health

Amends `docs/specs/host-credentials.md` (the decision "A `header` credential gets no check on save", and the outcome of a refused restore), `docs/specs/run-recovery.md` and `docs/specs/unattended-runs.md` (the reasons that start no recovery run) and `docs/specs/repository-setup-and-services.md` (the outcome of a setup). Closes GitHub issue 238.

## What it does
A host that refuses a host credential is named as the cause. A run or a setup whose log shows the refusal ends as a credential fault, names the host, and asks for a new secret on the product page. Factoree tests each header credential on save, and tests each header credential and registry login every 6 hours. A refused credential shows on the product page and in Install settings until a test or a new secret succeeds.

## Decisions
- A refusal in the log of a bootstrap, a compose stack or a setup proof ends the run with the reason `HOST_CREDENTIAL_REFUSED` and the category `CREDENTIAL`, not with `CONFIGURATION_INVALID` — the repository configuration is correct, and a setup run cannot fix an expired token.
- A refusal counts only when its line names a host and a path that a credential of the product covers. A line that also names another host does not count. Three texts count without a host in the line: the GitHub Packages text, the NuGet status 401 line and the Yarn text "Invalid authentication", each with the host from the lines next to it — a 401 from another host is a different fault.
- A line needs a 401 or the error form of a client. The word "unauthorized" in a URL, a path or a package name does not count — a page can have that name.
- A refused PUT, POST, PATCH or DELETE does not count — the sandbox provider adds these credentials to GET and HEAD only.
- Factoree reads the refusal from the full output of the command. The run event keeps the output, redacted — the message quotes one line only, and a person must see the rest.
- The rule covers new runs, follow-up runs, PR follow-up runs, bring-current runs and setups, on each sandbox provider — all of them prepare a sandbox through one path.
- Such a fault starts no recovery run and no setup run — a second try meets the same refusal.
- A setup with a refused proof part fails, and opens no pull request — a proposal that lacks a part because of a token is wrong after the token is replaced.
- On save, Factoree sends one GET with the header to the credential host. A 401 refuses the save. Each other answer, a network fault and a timeout do not refuse it — only a 401 says that the host read the credential and refused it.
- The GET goes to the path prefix. On a GitHub Packages host it goes to a path that Factoree knows — the prefix alone answers the same to a good and a bad token there.
- On every other host with no path prefix, a 401 is undecided, on save and in the scheduled test. The page says that a path prefix lets Factoree test the credential — a host can answer 401 at `/` to every request.
- The GET follows no redirect, and connects only to a public address that Factoree checked — the header must reach no other host, and an operator must not reach the network of the install through a test.
- A save tests each credential. A credential that the save does not change never blocks the save — one expired token often serves two hosts, and the operator replaces its secrets one after the other.
- A Temporal schedule tests each header credential and registry login every 6 hours — a token expires with no event.
- A 401 sets the refusal. A 2xx or a 404 clears it, and a new secret clears it. Each other result keeps what was there — a host that is down says nothing about the token.
- The product page names each refused credential at the top and in its list. Install settings has the section "Host credential health", below "Webhook health". An operator admin sees each product there, and each other person sees the products of their workspaces.
- Factoree logs and returns the host and the status of a test, and never the secret.

## Out
- A test of GitHub git access. Factoree mints that token itself.
- A message in Linear or by mail when a scheduled test finds a refusal.
- A test from inside a sandbox. The test runs from the API and the worker, so a feed that only a sandbox reaches stays undecided.
- A stop of new runs while a credential is refused.
- A read of the expiry date of a token.

## How I know it works
- A `header` credential for `nuget.pkg.github.com/<org>/` with an expired token answers 422 on save, and the product keeps its old list.
- On Kiln, a run whose stored NuGet token expired ends as a credential fault, and the Linear post names `nuget.pkg.github.com` and links the product page. No recovery run and no setup run starts.
- The same run on E2B ends the same way.
- A PR follow-up run and a bring-current run with that token end the same way.
- A setup run with that token fails, names the host, and opens no pull request.
- At most 6 hours after a token is revoked, the product page and Install settings show the credential as refused. A new secret clears both.

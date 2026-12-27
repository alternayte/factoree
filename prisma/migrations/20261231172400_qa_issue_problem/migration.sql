-- DI-21.709. Why Factoree could not create the issue of a QA finding.
ALTER TABLE "qa_finding" ADD COLUMN "issue_problem" TEXT;

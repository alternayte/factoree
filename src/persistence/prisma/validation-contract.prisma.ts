import type { OpenSpecChange } from "~/domain/openspec/spec-change.js";
import type { Prisma, PrismaClient } from "@prisma/client";
import { isFrozenCheck } from "~/domain/validation/frozen-check.js";
import type { Logger } from "~/telemetry/logger.js";
import type {
  SaveValidationContractInput,
  StoredValidationAssertion,
  StoredValidationContract,
  ValidationContractStore,
  ValidationPlanStore,
} from "~/domain/validation/validation-contract-store.js";
import type {
  ValidationEvidenceKind,
  ValidationMethod,
} from "~/domain/validation/validation-contract.js";
import {
  isValidationEvidenceKind,
  isValidationMethod,
} from "~/domain/validation/validation-contract.js";

/** The store throws this error when a column holds a value no domain list allows. */
export class ValidationContractRowInvalidError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationContractRowInvalidError";
  }
}

const toMethod = (value: string, key: string): ValidationMethod => {
  if (!isValidationMethod(value)) {
    throw new ValidationContractRowInvalidError(
      `Validation assertion "${key}" holds the unknown method "${value}".`,
    );
  }
  return value;
};

const toEvidence = (values: string[], key: string): ValidationEvidenceKind[] =>
  values.map((value) => {
    if (!isValidationEvidenceKind(value)) {
      throw new ValidationContractRowInvalidError(
        `Validation assertion "${key}" holds the unknown evidence kind "${value}".`,
      );
    }
    return value;
  });

interface AssertionRow {
  id: string;
  assertionKey: string;
  requirement: string;
  statement: string;
  method: string;
  evidence: string[];
  preconditions: string[];
  onBase?: string | null;
  testPath?: string | null;
  decisions?: string[];
  frozenCheck?: unknown;
}

interface ContractRow {
  id: string;
  tenantId: string;
  runId: string;
  version: number;
  sha256: string;
  workItem: string;
  goal: string;
  document: string;
  openSpec?: unknown;
  createdAt: Date;
  assertions: AssertionRow[];
}

const toAssertion = (row: AssertionRow): StoredValidationAssertion => ({
  rowId: row.id,
  id: row.assertionKey,
  requirement: row.requirement,
  statement: row.statement,
  method: toMethod(row.method, row.assertionKey),
  evidence: toEvidence(row.evidence, row.assertionKey),
  preconditions: row.preconditions,
  // docs/specs/proof-without-a-page.md. A contract from before the base run holds neither field.
  ...(row.onBase === "fails" || row.onBase === "passes" ? { onBase: row.onBase } : {}),
  ...(row.testPath === null || row.testPath === undefined ? {} : { testPath: row.testPath }),
  // docs/specs/pr-comments.md, DI-21.454. An assertion that proves no human decision holds no key.
  ...(row.decisions === undefined || row.decisions.length === 0 ? {} : { decisions: row.decisions }),
  ...(isFrozenCheck(row.frozenCheck) ? { check: row.frozenCheck } : {}),
});

const toStored = (row: ContractRow): StoredValidationContract => ({
  id: row.id,
  tenantId: row.tenantId,
  runId: row.runId,
  version: row.version,
  sha256: row.sha256,
  workItem: row.workItem,
  goal: row.goal,
  document: row.document,
  assertions: row.assertions.map(toAssertion),
  // docs/specs/openspec.md. The column holds what the builder froze, or null for a run with none.
  ...(Array.isArray(row.openSpec) && row.openSpec.length > 0 ? { openSpec: row.openSpec as OpenSpecChange[] } : {}),
  createdAt: row.createdAt,
});

export class PrismaValidationContractStore implements ValidationContractStore, ValidationPlanStore {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly logger?: Logger,
  ) {}

  /**
   * SDD section 25. The contract is immutable, so an existing contract wins and the store writes
   * nothing. A Temporal activity retry therefore cannot produce a second version. Prisma writes
   * the contract and every assertion in one nested create, which runs in one transaction.
   */
  async save(input: SaveValidationContractInput): Promise<StoredValidationContract> {
    const existing = await this.findByRun(input.tenantId, input.runId);
    if (existing !== null) {
      if (existing.sha256 !== input.sha256) {
        // SDD section 25 forbids a change to the active contract, so the stored contract stands.
        // The message names only the hashes and the Run, never the contract document, because SDD
        // section 60 forbids logging contract text.
        this.logger?.warn(
          "a divergent freeze attempt did not change the active Validation Contract",
          {
            run_id: input.runId,
            stored_sha256: existing.sha256,
            rejected_sha256: input.sha256,
          },
        );
      }
      return existing;
    }

    try {
      const row = await this.prisma.validationContract.create({
        data: {
          tenantId: input.tenantId,
          runId: input.runId,
          version: input.contract.version,
          sha256: input.sha256,
          workItem: input.contract.workItem,
          goal: input.contract.goal,
          document: input.document,
          ...(input.contract.openSpec === undefined ? {} : { openSpec: input.contract.openSpec as unknown as Prisma.InputJsonValue }),
          assertions: {
            create: input.contract.assertions.map((assertion) => ({
              tenantId: input.tenantId,
              assertionKey: assertion.id,
              requirement: assertion.requirement,
              statement: assertion.statement,
              method: assertion.method,
              evidence: assertion.evidence,
              preconditions: assertion.preconditions,
              onBase: assertion.onBase ?? null,
              testPath: assertion.testPath ?? null,
              decisions: assertion.decisions ?? [],
              ...(assertion.check === undefined ? {} : { frozenCheck: assertion.check as unknown as Prisma.InputJsonValue }),
            })),
          },
        },
        include: { assertions: true },
      });
      return toStored(row);
    } catch (error) {
      // Two concurrent attempts can both miss the read above. The unique index on `runId` decides
      // the race. The loser reads the contract the winner wrote, and does not fail the Run.
      const row = await this.findByRun(input.tenantId, input.runId);
      if (row !== null) return row;
      throw error;
    }
  }

  async savePassingPlan(tenantId: string, runId: string, plan: unknown): Promise<void> {
    const updated = await this.prisma.validationContract.updateMany({
      where: { tenantId, runId },
      data: { passingPlan: plan as Prisma.InputJsonValue },
    });
    if (updated.count === 0) throw new Error(`no Validation Contract of run "${runId}" holds the passing plan`);
  }

  async passingPlan(tenantId: string, runId: string): Promise<unknown> {
    const row = await this.prisma.validationContract.findFirst({ where: { tenantId, runId }, select: { passingPlan: true } });
    return row?.passingPlan ?? null;
  }

  async adopt(
    tenantId: string,
    fromRunId: string,
    toRunId: string,
  ): Promise<{ contract: StoredValidationContract; hasPlan: boolean } | null> {
    const source = await this.prisma.validationContract.findFirst({ where: { tenantId, runId: fromRunId }, include: { assertions: true } });
    if (source === null) return null;
    const hasPlan = source.passingPlan !== null;
    const existing = await this.findByRun(tenantId, toRunId);
    if (existing !== null) return { contract: existing, hasPlan };
    try {
      const row = await this.prisma.validationContract.create({
        data: {
          tenantId,
          runId: toRunId,
          version: source.version,
          sha256: source.sha256,
          workItem: source.workItem,
          goal: source.goal,
          document: source.document,
          ...(source.passingPlan === null ? {} : { passingPlan: source.passingPlan }),
          ...(source.openSpec === null ? {} : { openSpec: source.openSpec }),
          assertions: {
            create: source.assertions.map((assertion) => ({
              tenantId,
              assertionKey: assertion.assertionKey,
              requirement: assertion.requirement,
              statement: assertion.statement,
              method: assertion.method,
              evidence: assertion.evidence,
              preconditions: assertion.preconditions,
              onBase: assertion.onBase ?? null,
              testPath: assertion.testPath ?? null,
              decisions: assertion.decisions ?? [],
              ...(assertion.frozenCheck === null ? {} : { frozenCheck: assertion.frozenCheck }),
            })),
          },
        },
        include: { assertions: true },
      });
      return { contract: toStored(row), hasPlan };
    } catch (error) {
      // The unique index on `runId` decides a race of two attempts.
      const row = await this.findByRun(tenantId, toRunId);
      if (row !== null) return { contract: row, hasPlan };
      throw error;
    }
  }

  async findByRun(tenantId: string, runId: string): Promise<StoredValidationContract | null> {
    const row = await this.prisma.validationContract.findUnique({
      where: { runId },
      include: { assertions: true },
    });
    // SDD section 52. The read applies the tenant boundary as well as the write.
    if (row === null || row.tenantId !== tenantId) return null;
    return toStored(row);
  }
}

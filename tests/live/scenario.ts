/**
 * docs/specs/live-matrix.md. The shape of one `just live <scenario>`. A scenario names the matrix
 * rows it checks, the fixtures it resets and cleans, and the items it needs beyond the common
 * ones. Its body records one verdict per row, and the runner prints the rows.
 */
import type { LiveContext } from "./context.js";
import type { LiveRequirement } from "./required-credentials.js";

/** One row of docs/build/live-matrix.md: a spec slug and the position of its line. */
export interface RowRef {
  slug: string;
  line: number;
}

export interface ScenarioRecorder {
  /**
   * The verdict of one matrix row the scenario names. `atStart` marks a row seen on the release
   * the install ran at the start, which drain-upgrade needs before it moves to the candidate.
   */
  row(ref: RowRef, holds: boolean, detail: string, options?: { atStart?: boolean }): void;
  /** A fact the scenario needs that is no matrix row, such as an SDD section 67 live fact. */
  fact(name: string, holds: boolean, detail: string): void;
  /** A run, an issue or a pull request that a passed row names as its evidence. */
  evidence(text: string): void;
}

export interface Scenario {
  name: string;
  /** The matrix rows of the scenario. The matrix marks each of them `auto` with this scenario. */
  rows: RowRef[];
  /** The fixtures the scenario resets at start and cleans at the end. */
  repositories: string[];
  /** Credentials beyond the driver credentials. */
  credentials: LiveRequirement[];
  /** Items beyond the common pre-check that are missing. Each item names what to create. */
  precheck(context: LiveContext): Promise<string[]>;
  run(context: LiveContext, record: ScenarioRecorder): Promise<void>;
  /** Runs after the cleanup, with whether every verdict so far held. */
  afterCleanUp?(context: LiveContext, record: ScenarioRecorder, heldSoFar: boolean): Promise<void>;
}

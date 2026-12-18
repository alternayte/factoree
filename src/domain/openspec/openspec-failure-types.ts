/**
 * docs/specs/openspec.md. The failure types of OpenSpec across the Temporal boundary. They import
 * nothing, so a workflow can read them.
 */

/** The implementer changed `openspec/`. The attempt repairs. */
export const OPENSPEC_EDIT_TYPE = "OPENSPEC_EDIT";

/** Factoree's own render, archive or validation failed. A Factoree defect: it spends no repair. */
export const OPENSPEC_DEFECT_TYPE = "OPENSPEC_DEFECT";

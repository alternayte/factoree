import { z } from "zod";
import { HOST_NAME } from "~/domain/products/factoree-config.js";
import { code, readRepositoryFile } from "./markdown.js";

/** docs/specs/docs-site.md. The keys, types, defaults and limits of a zod schema, in the paths of `KeyPath`. */

type Scalar = string | number | boolean | null;

interface JsonSchema {
  type?: string | string[];
  const?: Scalar;
  enum?: Scalar[];
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  properties?: Record<string, JsonSchema>;
  additionalProperties?: JsonSchema | boolean;
  propertyNames?: JsonSchema;
  items?: JsonSchema;
  required?: string[];
  default?: unknown;
  format?: string;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
}

export interface Field {
  path: string;
  type: string;
  limits: string;
  required: boolean;
  /** The default that the schema gives, or undefined. */
  fallback: unknown;
  /** True for a key that only holds more keys. */
  block: boolean;
}

const values = (items: readonly Scalar[]): string => items.map((item) => code(String(item))).join(", ");

/** The words for a pattern that is too long to read. */
const PATTERNS = new Map<string, string>([[HOST_NAME.source, "a host name, or `*.` and a host name"]]);
const LONGEST_PATTERN = 60;

const nonNull = (schema: JsonSchema): JsonSchema => {
  if (Array.isArray(schema.type)) return { ...schema, type: schema.type.filter((type) => type !== "null")[0] ?? "null" };
  const options = schema.anyOf?.filter((option) => option.type !== "null");
  const [only] = options ?? [];
  if (only === undefined) return schema;
  if (options?.length !== 1) throw new Error(`a union that the reference page cannot show: ${JSON.stringify(schema)}`);
  return only;
};

const typeOf = (schema: JsonSchema): string => {
  if (schema.const !== undefined) return code(String(schema.const));
  if (schema.enum !== undefined) return values(schema.enum);
  if (schema.oneOf !== undefined) return "step";
  switch (schema.type) {
    case "string":
      return schema.format === "uri" ? "URL" : "text";
    case "integer":
      return "whole number";
    case "number":
      return "number";
    case "boolean":
      return "`true` or `false`";
    case "array": {
      const item = nonNull(schema.items ?? {});
      return item.properties !== undefined ? "list of blocks" : `list of ${item.oneOf !== undefined ? "steps" : typeOf(item)}`;
    }
    case "object":
      return schema.properties === undefined ? "map" : "block";
    default:
      throw new Error(`a type that the reference page cannot show: ${JSON.stringify(schema)}`);
  }
};

const rangeOf = (schema: JsonSchema): string | null => {
  const max = schema.maximum === Number.MAX_SAFE_INTEGER ? undefined : schema.maximum;
  if (schema.exclusiveMinimum !== undefined && schema.type === "number") {
    return `more than ${String(schema.exclusiveMinimum)}${max === undefined ? "" : `, at most ${String(max)}`}`;
  }
  const min = schema.minimum ?? (schema.exclusiveMinimum === undefined ? undefined : schema.exclusiveMinimum + 1);
  if (min !== undefined && max !== undefined) return `${String(min)} to ${String(max)}`;
  if (min !== undefined) return `at least ${String(min)}`;
  return max === undefined ? null : `at most ${String(max)}`;
};

const limitsOf = (schema: JsonSchema): string => {
  const limits: Array<string | null> = [];
  if (schema.type === "integer" || schema.type === "number") limits.push(rangeOf(schema));
  if (schema.type === "array") {
    if (schema.minItems !== undefined && schema.minItems > 0) limits.push(`at least ${String(schema.minItems)}`);
    if (schema.maxItems !== undefined) limits.push(`at most ${String(schema.maxItems)}`);
    const item = limitsOf(nonNull(schema.items ?? {}));
    if (item !== "") limits.push(`each: ${item}`);
  }
  if (schema.type === "string") {
    if (schema.maxLength !== undefined) limits.push(`at most ${String(schema.maxLength)} characters`);
    if (schema.format === "email") limits.push("an email address");
    else if (schema.pattern !== undefined) {
      const words = PATTERNS.get(schema.pattern);
      if (words === undefined && schema.pattern.length > LONGEST_PATTERN) throw new Error(`the pattern ${schema.pattern} needs words in tools/docs/fields.ts`);
      limits.push(words ?? `matches ${code(schema.pattern.replaceAll("\\/", "/"))}`);
    }
  }
  if (schema.propertyNames?.enum !== undefined) limits.push(`keys: ${values(schema.propertyNames.enum)}`);
  if (schema.additionalProperties !== undefined && typeof schema.additionalProperties === "object" && schema.type === "object") {
    const entry = nonNull(schema.additionalProperties);
    const limit = entry.properties === undefined && entry.type !== undefined ? limitsOf(entry) : "";
    if (entry.enum !== undefined) limits.push(`each: ${values(entry.enum)}`);
    else if (limit !== "") limits.push(`each: ${limit}`);
  }
  return limits.filter((limit) => limit !== null).join("; ");
};

const walk = (schema: JsonSchema, prefix: string): Field[] =>
  Object.entries(schema.properties ?? {}).flatMap(([name, raw]) => {
    const path = prefix === "" ? name : `${prefix}.${name}`;
    const value = nonNull(raw);
    const item = value.type === "array" ? nonNull(value.items ?? {}) : null;
    const entry = value.type === "object" && typeof value.additionalProperties === "object" ? nonNull(value.additionalProperties) : null;
    return [
      {
        path,
        type: typeOf(value),
        limits: limitsOf(value),
        required: (schema.required ?? []).includes(name),
        fallback: raw.default,
        block: value.properties !== undefined || item?.properties !== undefined || entry?.properties !== undefined,
      },
      ...walk(value, path),
      ...(item === null ? [] : walk(item, `${path}[]`)),
      ...(entry === null ? [] : walk(entry, `${path}.<name>`)),
    ];
  });

export const fieldsOf = (schema: z.ZodType): Field[] => walk(z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as JsonSchema, "");

export const showDefault = (value: unknown): string => {
  if (value === undefined || value === null) return "Not set";
  if (Array.isArray(value)) return value.length === 0 ? "Empty" : values(value as Scalar[]);
  if (typeof value === "object") return Object.keys(value).length === 0 ? "Empty" : "";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return code(String(value));
  throw new Error(`a default that the reference page cannot show: ${typeof value}`);
};

/** The columns of one Prisma model with their default: a value, null for a nullable column, undefined for none. */
export const columnDefaults = (model: string): Map<string, unknown> => {
  const schema = readRepositoryFile("prisma/schema.prisma");
  const body = new RegExp(`^model ${model} \\{\\n([\\s\\S]*?)^\\}`, "m").exec(schema)?.[1];
  if (body === undefined) throw new Error(`prisma/schema.prisma has no model ${model}`);
  const defaults = new Map<string, unknown>();
  for (const line of body.split("\n")) {
    const column = /^\s+(\w+)\s+(\w+)(\[\]|\?)?/.exec(line);
    if (column === null) continue;
    const literal = /@default\(("[^"]*"|-?[\d.]+|true|false|\[\])\)/.exec(line)?.[1];
    defaults.set(column[1]!, literal === undefined ? (column[3] === "?" ? null : undefined) : (JSON.parse(literal) as unknown));
  }
  return defaults;
};

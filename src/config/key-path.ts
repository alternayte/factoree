type Scalar = string | number | boolean | null | undefined;
type Dot<P extends string> = P extends "" ? "" : `${P}.`;

/**
 * docs/specs/docs-site.md. Every key of a parsed setting, as a dotted path: `verify.commands[].name`
 * for an item of a list, and `probes.<name>.run` for an entry of a map. A `Record` over it describes
 * each key of a zod schema, so a new key without a description fails the type check.
 */
export type KeyPath<T, P extends string = ""> = T extends Scalar
  ? never
  : T extends readonly (infer Item)[]
    ? KeyPath<Item, `${P}[]`>
    : string extends keyof T
      ? KeyPath<T[keyof T], `${P}.<name>`>
      : { [K in keyof T & string]: `${Dot<P>}${K}` | KeyPath<T[K], `${Dot<P>}${K}`> }[keyof T & string];

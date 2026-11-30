import {
  Kind,
  parse,
  print,
  type ConstDirectiveNode,
  type DefinitionNode,
  type DocumentNode,
  type TypeNode,
} from "graphql";
import type { Violation } from "./report.js";

/**
 * The public contract: a second supergraph that shows outsiders only what is tagged
 * `@tag(name: "public")`. The rule and the reasons are in docs/decisions/0011-public-contract.md.
 *
 *  - A field of an object or interface type is public if, and only if, it carries the tag.
 *  - An object or interface type is public if it has at least one public field.
 *  - An enum, input, union or scalar is public if a public field returns it or takes it as an
 *    argument (inputs bring the types of their own fields with them).
 *  - Everything else gets `@inaccessible`, which is how the router and composition tools hide
 *    an element from the schema clients see while keeping it in the supergraph.
 *
 * Untagged means private, so forgetting a tag hides a field and never leaks one.
 */

const PUBLIC_TAG = "public";

const INACCESSIBLE_SPEC_URL = "https://specs.apollo.dev/inaccessible/v0.2";
const INACCESSIBLE_DEFINITION =
  "directive @inaccessible on FIELD_DEFINITION | OBJECT | INTERFACE | UNION | ARGUMENT_DEFINITION | SCALAR | ENUM | ENUM_VALUE | INPUT_OBJECT | INPUT_FIELD_DEFINITION";

type Named = Extract<
  DefinitionNode,
  {
    kind:
      | Kind.OBJECT_TYPE_DEFINITION
      | Kind.INTERFACE_TYPE_DEFINITION
      | Kind.INPUT_OBJECT_TYPE_DEFINITION
      | Kind.ENUM_TYPE_DEFINITION
      | Kind.UNION_TYPE_DEFINITION
      | Kind.SCALAR_TYPE_DEFINITION;
  }
>;

const NAMED_KINDS: ReadonlySet<string> = new Set([
  Kind.OBJECT_TYPE_DEFINITION,
  Kind.INTERFACE_TYPE_DEFINITION,
  Kind.INPUT_OBJECT_TYPE_DEFINITION,
  Kind.ENUM_TYPE_DEFINITION,
  Kind.UNION_TYPE_DEFINITION,
  Kind.SCALAR_TYPE_DEFINITION,
]);

function namedTypeOf(type: TypeNode): string {
  return type.kind === Kind.NAMED_TYPE ? type.name.value : namedTypeOf(type.type);
}

/** `join__Graph`, `link__Import`, `requiresScopes__Scope`: the supergraph's own machinery, never ours to hide. */
function isFederationInternal(name: string): boolean {
  return name.includes("__");
}

function isNamedDefinition(definition: DefinitionNode): definition is Named {
  return NAMED_KINDS.has(definition.kind) && !isFederationInternal((definition as Named).name.value);
}

function hasPublicTag(directives: readonly ConstDirectiveNode[] | undefined): boolean {
  return (directives ?? []).some(
    (directive) =>
      directive.name.value === "tag" &&
      directive.arguments?.some(
        (argument) =>
          argument.name.value === "name" && argument.value.kind === Kind.STRING && argument.value.value === PUBLIC_TAG,
      ),
  );
}

interface Analysis {
  document: DocumentNode;
  /** Object and interface types: the names of their public fields. */
  publicFields: Map<string, Set<string>>;
  /** Types that stay visible. */
  publicTypes: Set<string>;
  definitions: Map<string, Named>;
}

function analyse(supergraphSdl: string): Analysis {
  const document = parse(supergraphSdl);
  const definitions = new Map<string, Named>();
  for (const definition of document.definitions) {
    if (isNamedDefinition(definition)) definitions.set(definition.name.value, definition);
  }

  const publicFields = new Map<string, Set<string>>();
  const publicTypes = new Set<string>();
  const referenced = new Set<string>();
  const reference = (type: TypeNode) => referenced.add(namedTypeOf(type));

  for (const definition of definitions.values()) {
    if (definition.kind !== Kind.OBJECT_TYPE_DEFINITION && definition.kind !== Kind.INTERFACE_TYPE_DEFINITION) continue;
    const names = new Set<string>();
    for (const field of definition.fields ?? []) {
      if (!hasPublicTag(field.directives)) continue;
      names.add(field.name.value);
      reference(field.type);
      for (const argument of field.arguments ?? []) reference(argument.type);
    }
    publicFields.set(definition.name.value, names);
    if (names.size > 0) publicTypes.add(definition.name.value);
  }

  // An input type that is visible brings the types of all its fields with it.
  let grew = true;
  while (grew) {
    grew = false;
    for (const name of [...referenced]) {
      const definition = definitions.get(name);
      if (definition?.kind !== Kind.INPUT_OBJECT_TYPE_DEFINITION) continue;
      for (const field of definition.fields ?? []) {
        const inner = namedTypeOf(field.type);
        if (!referenced.has(inner)) {
          referenced.add(inner);
          grew = true;
        }
      }
    }
  }

  for (const name of referenced) {
    const definition = definitions.get(name);
    if (definition && definition.kind !== Kind.OBJECT_TYPE_DEFINITION && definition.kind !== Kind.INTERFACE_TYPE_DEFINITION) {
      publicTypes.add(name);
    }
  }
  return { document, publicFields, publicTypes, definitions };
}

function withInaccessible<T extends { directives?: readonly ConstDirectiveNode[] }>(node: T): T {
  const inaccessible: ConstDirectiveNode = { kind: Kind.DIRECTIVE, name: { kind: Kind.NAME, value: "inaccessible" } };
  return { ...node, directives: [...(node.directives ?? []), inaccessible] };
}

/** The full supergraph with everything that is not public marked `@inaccessible`. */
export function buildPublicSupergraph(supergraphSdl: string): string {
  const { document, publicFields, publicTypes } = analyse(supergraphSdl);

  const definitions: DefinitionNode[] = document.definitions.map((definition) => {
    if (definition.kind === Kind.SCHEMA_DEFINITION) {
      const link: ConstDirectiveNode = {
        kind: Kind.DIRECTIVE,
        name: { kind: Kind.NAME, value: "link" },
        arguments: [
          { kind: Kind.ARGUMENT, name: { kind: Kind.NAME, value: "url" }, value: { kind: Kind.STRING, value: INACCESSIBLE_SPEC_URL } },
          { kind: Kind.ARGUMENT, name: { kind: Kind.NAME, value: "for" }, value: { kind: Kind.ENUM, value: "SECURITY" } },
        ],
      };
      return { ...definition, directives: [...(definition.directives ?? []), link] };
    }
    if (!isNamedDefinition(definition)) return definition;

    const typeName = definition.name.value;
    if (!publicTypes.has(typeName)) return withInaccessible(definition);
    if (definition.kind !== Kind.OBJECT_TYPE_DEFINITION && definition.kind !== Kind.INTERFACE_TYPE_DEFINITION) {
      return definition;
    }
    const fields = definition.fields?.map((field) =>
      publicFields.get(typeName)?.has(field.name.value) ? field : withInaccessible(field),
    );
    return { ...definition, fields };
  });

  const rebuilt: DocumentNode = { ...document, definitions: [...definitions, ...parse(INACCESSIBLE_DEFINITION).definitions] };
  return `${print(rebuilt)}\n`;
}

/**
 * Rules the tags must obey. A tag is a promise that a field is safe for anyone to read, so the
 * check refuses tags that contradict something else the schema says.
 */
export function checkPublicContract(supergraphSdl: string): Violation[] {
  const { document, publicFields, definitions } = analyse(supergraphSdl);
  const violations: Violation[] = [];

  const writeRoots = new Set(
    document.definitions.flatMap((definition) =>
      definition.kind === Kind.SCHEMA_DEFINITION
        ? definition.operationTypes.filter((operation) => operation.operation !== "query").map((operation) => operation.type.name.value)
        : [],
    ),
  );

  for (const definition of definitions.values()) {
    if (definition.kind !== Kind.OBJECT_TYPE_DEFINITION && definition.kind !== Kind.INTERFACE_TYPE_DEFINITION) continue;
    const typeName = definition.name.value;
    for (const field of definition.fields ?? []) {
      if (!hasPublicTag(field.directives)) continue;
      const location = `${typeName}.${field.name.value}`;

      if (writeRoots.has(typeName)) {
        violations.push({
          rule: "public/read-only",
          location,
          message: `${location} is tagged public but ${typeName} is a write root. The public contract only exposes reads.`,
        });
      }
      if (field.directives?.some((directive) => directive.name.value === "requiresScopes")) {
        violations.push({
          rule: "public/protected-field",
          location,
          message: `${location} is tagged public but needs scopes (@requiresScopes). Protected data must not be in the public contract: drop the tag or drop the scope requirement.`,
        });
      }
      const returned = namedTypeOf(field.type);
      if (publicFields.get(returned)?.size === 0) {
        violations.push({
          rule: "public/empty-type",
          location,
          message: `${location} is tagged public but returns ${returned}, which has no public fields, so nothing on it could be selected. Tag at least one field of ${returned}, or untag ${location}.`,
        });
      }
    }
  }
  return violations;
}

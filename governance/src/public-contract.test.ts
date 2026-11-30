import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isObjectType, parse, validate, type GraphQLSchema } from "graphql";
import { describe, expect, it } from "vitest";
import { apiSchemaFromSupergraph } from "./api-schema.js";
import { composeSupergraph } from "./composition.js";
import { buildPublicSupergraph, checkPublicContract } from "./public-contract.js";
import { readRepoFile } from "./repo.js";

const fixtures = fileURLToPath(new URL("../fixtures/public-contract/", import.meta.url));

function composeFixture(name: string): string {
  const result = composeSupergraph([
    { name: "shop", url: "http://shop/graphql", sdl: readFileSync(`${fixtures}${name}.graphql`, "utf8") },
  ]);
  if (!result.ok) throw new Error(`fixture ${name} does not compose:\n${result.errors.join("\n")}`);
  return result.supergraphSdl;
}

const publicSchemaOf = (supergraphSdl: string) => apiSchemaFromSupergraph(buildPublicSupergraph(supergraphSdl));
const problems = (schema: GraphQLSchema, query: string) => validate(schema, parse(query)).map((error) => error.message);

/** type name -> sorted field names, for every object type a client can see. */
function surface(schema: GraphQLSchema): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  for (const type of Object.values(schema.getTypeMap())) {
    if (!isObjectType(type) || type.name.startsWith("__")) continue;
    result[type.name] = Object.keys(type.getFields()).sort();
  }
  return Object.fromEntries(Object.entries(result).sort(([left], [right]) => left.localeCompare(right)));
}

describe("public contract: what it includes", () => {
  it("keeps the tagged fields and hides the stray untagged ones", () => {
    const schema = publicSchemaOf(composeFixture("valid"));
    expect(surface(schema)).toEqual({ Item: ["id", "name"], Query: ["items"] });
  });

  it("rejects a query for a stray field", () => {
    const schema = publicSchemaOf(composeFixture("valid"));
    expect(problems(schema, "{ items { secretNote } }")).toEqual(['Cannot query field "secretNote" on type "Item".']);
    expect(problems(schema, "{ audit { id } }")).toEqual(['Cannot query field "audit" on type "Query".']);
  });

  it("accepts a query for what is tagged", () => {
    expect(problems(publicSchemaOf(composeFixture("valid")), "{ items { id name } }")).toEqual([]);
  });

  it("is the contract that hides the stray field: the full supergraph still has it", () => {
    const full = apiSchemaFromSupergraph(composeFixture("valid"));
    expect(surface(full).Item).toEqual(["id", "name", "secretNote"]);
  });

  it("brings the types of a public argument with it, and hides the unused ones", () => {
    const schema = publicSchemaOf(composeFixture("input-argument"));
    expect(problems(schema, "{ items(filter: { sort: NEWEST }) { id } }")).toEqual([]);
    expect(schema.getType("ItemFilter")).toBeDefined();
    expect(schema.getType("Sort")).toBeDefined();
    expect(schema.getType("UnusedFilter")).toBeUndefined();
    expect(schema.getType("UnusedKind")).toBeUndefined();
  });

  it("matches the tag name exactly", () => {
    const schema = publicSchemaOf(composeFixture("wrong-tag-name"));
    expect(surface(schema).Item).toEqual(["id"]);
  });
});

describe("public contract: what the check refuses", () => {
  it("accepts a schema whose tags follow the rules", () => {
    expect(checkPublicContract(composeFixture("valid"))).toEqual([]);
  });

  it.each([
    ["protected-field-tagged-public", "public/protected-field", "Item.cost", "@requiresScopes"],
    ["mutation-tagged-public", "public/read-only", "Mutation.addItem", "write root"],
    ["empty-type", "public/empty-type", "Query.thing", "no public fields"],
  ])("rejects %s with %s at %s", (fixture, rule, location, text) => {
    const violations = checkPublicContract(composeFixture(fixture));
    expect(violations.find((violation) => violation.rule === rule && violation.location === location)?.message).toContain(text);
  });
});

describe("the committed public contract", () => {
  const fullSupergraph = readRepoFile("supergraph/supergraph.graphql");
  const schema = publicSchemaOf(fullSupergraph);

  it("passes the check", () => {
    expect(checkPublicContract(fullSupergraph)).toEqual([]);
  });

  // The whole public surface, written out. A new public field changes this list, so it cannot
  // become public without someone updating it on purpose in the same change.
  it("exposes exactly the intended fields", () => {
    expect(surface(schema)).toEqual({
      PageInfo: ["endCursor", "hasNextPage", "hasPreviousPage", "startCursor"],
      Product: ["id", "name", "price", "reviews"],
      Query: ["products"],
      QueryProductsConnection: ["edges", "pageInfo"],
      QueryProductsConnectionEdge: ["cursor", "node"],
      Review: ["body", "id", "product", "rating"],
    });
  });

  it("rejects the protected fields and the node query", () => {
    expect(problems(schema, "{ products(first: 1) { edges { node { internalCost } } } }")).toHaveLength(1);
    expect(problems(schema, "{ products(first: 1) { edges { node { reviews { authorEmail } } } } }")).toHaveLength(1);
    expect(problems(schema, '{ node(id: "x") { id } }')).toHaveLength(1);
  });

  it("has no way to write", () => {
    // validate() says nothing about a missing root type, so ask the schema itself.
    expect(schema.getMutationType()).toBeUndefined();
    expect(schema.getType("AddReviewInput")).toBeUndefined();
  });

  it("is up to date with the supergraph it comes from", () => {
    expect(readRepoFile("supergraph/public.graphql")).toBe(buildPublicSupergraph(fullSupergraph));
  });
});

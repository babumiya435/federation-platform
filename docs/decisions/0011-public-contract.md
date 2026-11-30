# 0011 - Public contract

Status: accepted. Extends [0007](0007-schema-governance.md) with a seventh check.

## Context

The supergraph holds everything, including fields that are only meant for people with a scope
(`Product.internalCost`, `Review.authorEmail`) and a mutation. `@requiresScopes` stops an
unauthorised caller from *reading* them, but an outsider still sees them in the schema. We want a
second, smaller schema that is safe to hand to the public, and a rule that makes it hard to
widen by accident.

## Decision

**A second supergraph, `supergraph/public.graphql`, built from `@tag(name: "public")`.** It is
generated from `supergraph/supergraph.graphql` by `pnpm graph:update` (never edited by hand) and
checked for drift with the supergraph.

**The rule is an allowlist: untagged means private.**

- A field of an object or interface type is public if, and only if, it carries `@tag(name: "public")`
  (the name is matched exactly).
- An object or interface type is public if it has at least one public field.
- An enum, input, union or scalar is public if a public field returns it or takes it as an
  argument; an input brings the types of its own fields with it.
- Everything else is marked `@inaccessible` in `public.graphql`. That keeps it in the supergraph
  (so a router can still plan) and hides it from the schema clients see.

Forgetting a tag hides a field. It cannot leak one.

**What is public today** (tagged in the subgraphs that own the field):

| Public | Not public, and why |
|---|---|
| `Query.products`, its connection, edge and `PageInfo` | `Product.internalCost`, `Review.authorEmail`: they need scopes |
| `Product.id`, `name`, `price`, `reviews` | `Mutation.addReview` and its types: the public contract only reads |
| `Review.id`, `rating`, `body`, `product` | `Query.node` and `Node`: see the trade-offs |

**A new check, `public-contract`** (`governance/src/public-contract.ts`), refuses a tag that
contradicts something else the schema says:

| Rule | Refuses |
|---|---|
| `public/protected-field` | a public field that also has `@requiresScopes`: a tag is a promise that anyone may read it |
| `public/read-only` | a public field on a write root (`Mutation`, `Subscription`) |
| `public/empty-type` | a public field that returns a type with no public fields, so nothing on it could be selected |

Every rule has a failing fixture in `governance/fixtures/public-contract/`. The tests also run
queries against the public schema: a stray field (one that is not tagged) is rejected, and the whole
public surface is written out in a test, so a new public field fails it until someone updates the
list in the same change.

## Trade-offs

- **`node(id)` is not in the public contract.** `Query.node` lives in `subgraphs/node`, which
  must never change (ADR 0010), so it cannot be tagged. Making it public later needs a
  different mechanism (for example a list of extra public coordinates in `governance/`).
- **Tagging is per subgraph, so any subgraph can widen the contract.** The tests and the
  `public-contract` check are the guard, and the change shows up as a diff in `public.graphql`.
- **It is not authorisation.** `@requiresScopes` is still enforced by the router. The contract only
  controls what the schema shows.
- **The `@rateLimit` directive definition still appears in the public schema's directive list**
  (the same as in the full API schema). Its uses on fields do not.
- **Not served yet.** Nothing in `docker-compose.yml` runs a router against `public.graphql`. I
  checked that the public API schema hides the `@inaccessible` elements using the composition
  library's `transformSupergraphToPublicSchema`; I have **not** run a router against the file.
  To serve it, point a router's `supergraph.path` at it.

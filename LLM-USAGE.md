# LLM usage

Tool: **Claude Code** (Anthropic's CLI coding agent), used interactively in a terminal.

## The short version

**An agent produced the whole repository.** Every source file, test, script, workflow,
fixture and document here was written by Claude Code from my prompts, in batches: scaffold,
product subgraph, node subgraph, composition and router, rate-limit plugin, governance,
CI integration, docs, and a later change that split Review into its own subgraph. I did not hand-write code. Commits are authored under my git
identity, contain no co-author trailer, and were made by the agent at my direction.

## By part

| Part | Category | Notes |
|------|----------|-------|
| Plugin (Rust): `router/` | **fully generated** (prompted, not edited by hand) | `rate_limit` (rules, counting, limiter, plugin) and `request_id`, 23 unit tests, ADR 0006, the stack scripts. My Rust is reading-level: the design is mine to defend, the code is the agent's. |
| Subgraphs: `subgraphs/product`, `subgraphs/reviews`, `subgraphs/node`, `packages/global-id`, `packages/owner-check`, `packages/rate-limit-directive` | **fully generated** | Product (owns `Product`) and reviews (owns `Review`, extends `Product`, owns `addReview`) as Pothos + Yoga schemas from code; node: a static interface object with a supergraph-driven owner probe; the entity-interface resolvers in the owners; the shared packages; 60 tests; ADRs 0002, 0009 and 0010 (0004 was superseded). |
| Governance: `governance/`, `clients/` | **fully generated** | Composition, operation and breaking-change checks, policy lint, decision checks, a failing fixture per rule (including the Node rules), 45 tests, ADR 0007. |
| Public contract: `governance/src/public-contract.ts`, `supergraph/public.graphql`, the `public-contract` check, its fixtures and tests, `tag` options on the subgraph fields | **fully generated**, in a later session | A second supergraph built from `@tag(name: "public")`, an allowlist rule (untagged means private), ADR 0011. The allowlist rule and the choice of public fields were the agent's recommendation. It has been checked by running the tests and `pnpm governance`, including a deliberate mistake (a protected field tagged public) that the check caught. I had **not** run a router against `public.graphql` when this was written, and the change has not yet been reviewed by me. |
| CI: `.github/`, `docker-compose.yml`, `docker/`, `e2e/` | **fully generated** | Nine jobs, image build with cache, the add-a-Node-type scenario. |
| Docs: README, ADRs, `docs/`, `AGENTS.md`, this file | **fully generated** | The design choices in the ADRs were proposed by the agent and written up as they were made; I merged them and I am the one who defends them. |

## What I did

- Set the goal and the batch plan, and the working rules (human-style commit messages, no
  tool trailer, no backdated history, decisions recorded in `docs/decisions/`, this
  declaration kept accurate).
- Left review comments on the first pull request (listed below) and merged every pull
  request.
- Created the GitHub repository and credentials, and own branch protection settings.

## Corrections I made to generated work

1. Seed ids were generated as `p1`, `r1`, ... I asked for meaningful ids (PR #1 review
   comments); they are now slugs (`trail-backpack`, `trail-backpack-review-1`) and new
   reviews follow the same format.
2. Generated code used one-letter callback parameters (`p`, `r`, `t`, `e`, `ctx`). I asked
   for descriptive names across the codebase (PR #1) and the agent renamed them.
3. Running the stack by hand, I found that after restoring the supergraph with `git checkout`
   the router kept serving the *old, renamed* schema: queries failed with `Cannot query field
   "name" on type "Product"` and never recovered. The automated checks had not caught it.
   The agent's first explanation (a stale file copy in the container) was wrong. The real
   cause: the single-file Docker bind mount showed the container the restored content with
   the old modified-time on Docker Desktop for Mac, and the router decides whether to reload
   from the modified-time. The fix mounts the `supergraph/` folder instead, and
   `scripts/rate-limit-reload.mjs` now also covers a replaced file (ADR 0005, branch
   `fix/supergraph-reload`).

## How the output was validated

Automated, and run by CI on every pull request: 128 unit tests (13 global-id, 2 rate-limit-directive,
7 owner-check, 22 node, 4 product, 12 reviews, 45 governance, 23 Rust), a failing fixture for every governance and Node rule,
and scripts against the real stack (smoke, rate-limit cases, limit reload without restart,
request-id forwarding, the subgraph boundary check, the add-a-Node-type scenario). All nine CI jobs passed on GitHub.

My own manual run-through of every requirement ([docs/verify.md](docs/verify.md)) found one defect
that CI had missed: the supergraph reload described in correction 3. The reload script only
ever rewrote the file in place, which works; replacing the file was the untested case.

Running the real stack also found defects in the agent's own work, which the agent then
fixed. These were found by testing, not by review:

- `node(id)` returned a stub for a well-formed id of a missing product, because the router
  never asks the owner when only `__typename id` is selected. The node subgraph now checks
  with the owner (ADR 0004).
- A forwarded request id differed from the id the router logged; the plugin now forwards
  the router's own id (ADR 0005).
- A test expected a fragment spread six times to cost six units; GraphQL merges identical
  fields, so it costs one. The test and ADR 0006 were corrected.
- While splitting Review out, the generated `owners.json` showed that a subgraph which only
  adds fields to `Product` would count as its owner, so `node(id)` would have answered "exists"
  for every product id. The definition was tightened (ADR 0009).
- A spike of the `@interfaceObject` pattern against the real router showed that, for an unknown id,
  the router returns a stub typed `Node` (an interface name, not a real type) instead of `null`.
  `node(id)` therefore asks the owners first (ADR 0010). That design replaced the generated-schema
  one entirely after the brief asked for no change to shared code.
- An unfinished placeholder in the limiter's eviction function, an incorrect test fixture
  for base64 padding, and three Docker build failures for the router.

## What this declaration does not claim

It does not claim a line-by-line human review of the generated code, and it does not claim
that anything was verified beyond what is listed above.

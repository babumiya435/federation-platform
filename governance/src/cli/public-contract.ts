import { checkPublicContract } from "../public-contract.js";
import { finishCheck } from "../report.js";
import { readRepoFile } from "../repo.js";

finishCheck(
  "public-contract",
  checkPublicContract(readRepoFile("supergraph/supergraph.graphql")),
  "everything tagged public is safe to expose",
);

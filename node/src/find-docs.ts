/** Find ClickUp Docs by name (Search for Docs has no text filter, so names are matched here). */

import {
  HttpError,
  NetworkError,
  ValueError,
  err,
  flagOption,
  info,
  parseCli,
  printMissingTokenHelp,
  processOutput,
  reportHttpError,
  stringOption,
  type CliSpec,
  type Output,
} from "./common.js";
import { MAX_DOC_PAGES, buildDocUrl, parentTypeLabel, searchDocs } from "./docs.js";
import { getApiToken, getEnvValue } from "./env.js";

export const PROG = "clickup-find-docs";

const USAGE = "usage: clickup-find-docs [-h] [--team-id ID] [--archived] [NAME]\n";

export const CLI: CliSpec = {
  prog: PROG,
  usage: USAGE,
  help: `${USAGE}
List ClickUp Docs whose name contains NAME (all Docs when NAME is omitted),
one per line: Doc URL, then name, then where the Doc lives. Pass a Doc URL to
clickup-pull-page to list, pull or save its pages.

positional arguments:
  NAME           Text the Doc name must contain (case-insensitive)

options:
  -h, --help     show this help message and exit
  --team-id ID   ClickUp team/workspace ID (defaults to CLICKUP_TEAM_ID)
  --archived     Include archived Docs

examples:
  clickup-find-docs handbook
  clickup-find-docs 'release notes' --archived
`,
  maxPositionals: 1,
  options: {
    help: { type: "boolean", short: "h" },
    "team-id": { type: "string" },
    archived: { type: "boolean" },
  },
};

/** Run the CLI and return a process exit code. */
export async function run(argv: readonly string[], io: Output = processOutput): Promise<number> {
  const parsed = parseCli(CLI, argv, io);
  if (typeof parsed === "number") return parsed;

  const apiToken = getApiToken();
  if (!apiToken) {
    printMissingTokenHelp(io);
    return 1;
  }

  try {
    const workspaceId = stringOption(parsed, "team-id").trim() || getEnvValue("CLICKUP_TEAM_ID").trim();
    if (!workspaceId) throw new ValueError("CLICKUP_TEAM_ID is required to search Docs. Add it to .env or pass --team-id.");
    const name = parsed.positionals[0] ?? "";
    const { docs, truncated } = await searchDocs(workspaceId, name, apiToken, { includeArchived: flagOption(parsed, "archived") });
    for (const doc of docs) {
      const where = parentTypeLabel(doc.parentType);
      const parts = [buildDocUrl(workspaceId, doc.id), doc.name, where ? `${where} ${doc.parentId}`.trim() : ""];
      io.stdout(`${parts.filter(Boolean).join("\t")}${doc.archived ? "\t(archived)" : ""}\n`);
    }
    if (!docs.length) info(io, name ? `No Docs named like ${JSON.stringify(name)}` : "No Docs found");
    if (truncated) err(io, `Stopped after ${MAX_DOC_PAGES} result pages; narrow the name to see everything.`);
    return 0;
  } catch (error) {
    if (error instanceof ValueError) {
      err(io, error.message);
      return 1;
    }
    if (error instanceof HttpError) return reportHttpError(error, io);
    if (error instanceof NetworkError) {
      err(io, `Network error: ${error.reason}`);
      return 1;
    }
    throw error;
  }
}

/** CLI entry point. */
export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  process.exitCode = await run(argv);
}

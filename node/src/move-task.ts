/** Move a ClickUp task to a new home List (API v3), keeping its status when the new List has it. */

import {
  HttpError,
  NetworkError,
  ValueError,
  err,
  flagOption,
  httpRequest,
  info,
  isDict,
  ok,
  parseCli,
  parseJson,
  printMissingTokenHelp,
  processOutput,
  pyRepr,
  reportHttpError,
  stringOption,
  type CliSpec,
  type Output,
} from "./common.js";
import { getApiToken, getEnvValue } from "./env.js";
import { resolveDestination } from "./read-task.js";
import { buildTaskUrl, getTask, parseListId } from "./update-task.js";

type Json = Record<string, unknown>;

/** A status a List offers. */
export interface ListStatus {
  id: string;
  status: string;
}

/** The parts of a List that a move needs. */
export interface ListInfo {
  id: string;
  name: string;
  statuses: ListStatus[];
}

function text(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number") return String(value);
  return "";
}

/** Fetch a List's name and statuses (Get List). */
export async function getList(listId: string, apiToken: string): Promise<ListInfo> {
  const body = await httpRequest(`https://api.clickup.com/api/v2/list/${encodeURIComponent(listId)}`, {
    headers: { Authorization: apiToken, Accept: "application/json" },
    timeoutMs: 15_000,
  });
  const list = parseJson(body);
  const record: Json = isDict(list) ? list : {};
  const statuses = (Array.isArray(record.statuses) ? record.statuses.filter(isDict) : [])
    .map((status) => ({ id: text(status.id), status: text(status.status) }))
    .filter((status) => status.id && status.status);
  return { id: text(record.id) || listId, name: text(record.name), statuses };
}

/**
 * Pick the destination status: the one named by `wanted`, else the one with the
 * task's current status name. Returns null when the List reports no statuses.
 * Throws ValueError when no status matches, so a move never changes the status
 * without being asked.
 */
export function pickDestinationStatus(list: ListInfo, currentStatus: string, wanted = ""): ListStatus | null {
  if (!list.statuses.length) return null;
  const name = (wanted || currentStatus).trim().toLowerCase();
  const match = list.statuses.find((status) => status.status.toLowerCase() === name);
  if (match) return match;
  const available = list.statuses.map((status) => status.status).join(", ");
  if (wanted) throw new ValueError(`List ${list.name || list.id} has no status ${pyRepr(wanted)}. Available: ${available}`);
  throw new ValueError(
    `List ${list.name || list.id} has no ${pyRepr(currentStatus)} status. Pass --status with one of: ${available}`,
  );
}

/** Move a task to a new home List (Move a task to a new List, API v3). */
export async function moveTask(
  workspaceId: string,
  taskId: string,
  listId: string,
  apiToken: string,
  { statusMapping = null, moveCustomFields = false }: { statusMapping?: { from: string; to: string } | null; moveCustomFields?: boolean } = {},
): Promise<void> {
  const payload: Json = {};
  if (statusMapping) payload.status_mappings = [{ source_status_id: statusMapping.from, destination_status_id: statusMapping.to }];
  if (moveCustomFields) payload.move_custom_fields = true;
  await httpRequest(
    `https://api.clickup.com/api/v3/workspaces/${encodeURIComponent(workspaceId)}/tasks/${encodeURIComponent(taskId)}/home_list/${encodeURIComponent(listId)}`,
    {
      method: "PUT",
      headers: { Authorization: apiToken, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(payload),
    },
  );
}

export const PROG = "clickup-move-task";

const USAGE = "usage: clickup-move-task [-h] [--team-id ID] [--status NAME] [--move-custom-fields] TASK_OR_URL LIST\n";

export const CLI: CliSpec = {
  prog: PROG,
  usage: USAGE,
  help: `${USAGE}
Move a ClickUp task to a new home List. The task keeps its status when the new
List has a status with the same name; otherwise pass --status.

positional arguments:
  TASK_OR_URL           ClickUp task ID, custom task ID, or task URL
  LIST                  Destination List ID or List URL

options:
  -h, --help            show this help message and exit
  --team-id ID          ClickUp team/workspace ID for custom task IDs
  --status NAME         Status to use in the new List
  --move-custom-fields  Add the task's Custom Fields to the new List

examples:
  clickup-move-task IIHF-523 901234567
  clickup-move-task IIHF-523 'https://app.clickup.com/9018/v/li/901234567' --status 'to do'
`,
  maxPositionals: 2,
  options: {
    help: { type: "boolean", short: "h" },
    "team-id": { type: "string" },
    status: { type: "string" },
    "move-custom-fields": { type: "boolean" },
  },
};

/** Run the CLI and return a process exit code. */
export async function run(argv: readonly string[], io: Output = processOutput): Promise<number> {
  const parsed = parseCli(CLI, argv, io);
  if (typeof parsed === "number") return parsed;
  const [taskValue, listValue] = parsed.positionals;
  if (!taskValue) {
    io.stdout(CLI.help);
    return 0;
  }
  if (!listValue) {
    io.stderr(`${USAGE}${PROG}: error: the following arguments are required: LIST\n`);
    return 2;
  }

  const apiToken = getApiToken();
  if (!apiToken) {
    printMissingTokenHelp(io);
    return 1;
  }

  try {
    const destination = resolveDestination(taskValue, { teamId: stringOption(parsed, "team-id") });
    const listId = parseListId(listValue);
    const task = await getTask(destination, apiToken);
    const record: Json = isDict(task) ? task : {};
    const taskId = text(record.id) || destination.taskId;
    const workspaceId = text(record.team_id) || destination.teamId || getEnvValue("CLICKUP_TEAM_ID").trim();
    if (!workspaceId) throw new ValueError("CLICKUP_TEAM_ID is required to move a task (ClickUp did not report the task's Workspace).");
    const label = text(record.custom_id) || taskId;
    const fromList = isDict(record.list) ? { id: text(record.list.id), name: text(record.list.name) } : { id: "", name: "" };
    if (fromList.id === listId) {
      ok(io, `Task ${label} is already in List ${fromList.name || listId}; nothing to move`);
      return 0;
    }

    const status = isDict(record.status) ? { id: text(record.status.id), status: text(record.status.status) } : { id: "", status: "" };
    const list = await getList(listId, apiToken);
    const target = pickDestinationStatus(list, status.status, stringOption(parsed, "status"));
    const statusMapping = target && status.id ? { from: status.id, to: target.id } : null;

    info(io, `Task   : ${label}${fromList.id ? `  (List ${fromList.name || fromList.id})` : ""}`);
    info(io, `To     : List ${list.name || listId} (${listId})`);
    if (target) info(io, `Status : ${status.status || "?"} -> ${target.status}`);
    await moveTask(workspaceId, taskId, listId, apiToken, { statusMapping, moveCustomFields: flagOption(parsed, "move-custom-fields") });
    ok(io, `Task ${label} moved to List ${list.name || listId}`);
    ok(io, `URL: ${buildTaskUrl(destination.taskId, destination.teamId)}`);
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

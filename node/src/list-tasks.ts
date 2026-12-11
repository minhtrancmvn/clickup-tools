/** List the tasks in a ClickUp List, Folder or Space, subtasks included. */

import {
  HttpError,
  NetworkError,
  ValueError,
  err,
  flagOption,
  httpRequest,
  info,
  isDict,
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
import { LOCATION_URL_PATTERNS } from "./docs.js";
import { getApiToken, getEnvValue } from "./env.js";
import { extractEntryUser, extractStatus, formatEpochMs, parseEpochMs, stringValue } from "./read-task.js";
import { buildTaskUrl } from "./update-task.js";

type Json = Record<string, unknown>;

export type ScopeKind = "list" | "folder" | "space";

/** Where to list tasks from. The Workspace ID is "" for a List given by ID without CLICKUP_TEAM_ID. */
export interface TaskScope {
  kind: ScopeKind;
  id: string;
  workspaceId: string;
}

const SCOPE_LABELS: Record<ScopeKind, string> = { list: "List", folder: "Folder", space: "Space" };

/** A default view URL (/v/l/6-<id>-1): the first number is the parent type, as in Doc parents. */
const VIEW_URL_RE = /app\.clickup\.com\/(\d+)\/v\/l\/([456])-(\d+)-\d+/;
const VIEW_PARENT_KINDS: Record<string, ScopeKind> = { "4": "space", "5": "folder", "6": "list" };

/**
 * Parse a List, Folder or Space URL, a bare List ID, or `list:ID`,
 * `folder:ID`, `space:ID`. Folders and Spaces are listed through the
 * Workspace, so their Workspace ID must come from the URL or
 * `defaultWorkspaceId`. Throws ValueError.
 */
export function parseTaskScope(value: string, defaultWorkspaceId: string): TaskScope {
  const raw = value.trim();
  const view = VIEW_URL_RE.exec(raw);
  let scope: TaskScope | null = view ? { kind: VIEW_PARENT_KINDS[view[2]!]!, id: view[3]!, workspaceId: view[1]! } : null;
  if (!scope) {
    for (const [pattern, kind] of LOCATION_URL_PATTERNS) {
      const match = pattern.exec(raw);
      if (match && kind !== "workspace") {
        scope = { kind, id: match[2]!, workspaceId: match[1]! };
        break;
      }
    }
  }
  if (!scope) {
    const explicit = /^(list|folder|space)\s*:\s*(\d+)$/i.exec(raw);
    const listUrl = /\/li\/(\d+)/.exec(raw);
    if (explicit) scope = { kind: explicit[1]!.toLowerCase() as ScopeKind, id: explicit[2]!, workspaceId: defaultWorkspaceId };
    else if (/^\d+$/.test(raw)) scope = { kind: "list", id: raw, workspaceId: defaultWorkspaceId };
    else if (listUrl) scope = { kind: "list", id: listUrl[1]!, workspaceId: /app\.clickup\.com\/(\d+)\//.exec(raw)?.[1] ?? defaultWorkspaceId };
  }
  if (!scope) {
    throw new ValueError(
      `Cannot parse ClickUp location: ${pyRepr(value)}\nUse a List, Folder or Space URL, a List ID, or list:ID, folder:ID, space:ID.`,
    );
  }
  if (scope.kind !== "list" && !scope.workspaceId) {
    throw new ValueError(
      `CLICKUP_TEAM_ID is required to list a ${SCOPE_LABELS[scope.kind]} by ID. Add it to .env, pass --team-id, or use the ${SCOPE_LABELS[scope.kind]} URL.`,
    );
  }
  return scope;
}

/** A task as listed: enough to find it and see where it sits; read_clickup_task has the rest. */
export interface ListedTask {
  id: string;
  customId: string;
  name: string;
  status: string;
  /** Internal ID of the parent task, "" for a top-level task. */
  parent: string;
  list: { id: string; name: string } | null;
  assignees: string[];
  dueDateMs: number | null;
  url: string;
}

function toListedTask(record: Json): ListedTask {
  const id = stringValue(record.id);
  return {
    id,
    customId: stringValue(record.custom_id),
    name: stringValue(record.name) || "Untitled",
    status: extractStatus(record),
    parent: stringValue(record.parent),
    list: isDict(record.list) ? { id: stringValue(record.list.id), name: stringValue(record.list.name) } : null,
    assignees: Array.isArray(record.assignees) ? record.assignees.filter(isDict).map(extractEntryUser) : [],
    dueDateMs: parseEpochMs(record.due_date),
    url: stringValue(record.url) || buildTaskUrl(id),
  };
}

/** Most result pages (100 tasks each) read by listTasks, so a huge Space cannot loop for ever. */
export const MAX_TASK_PAGES = 50;

export interface ListTasksOptions {
  subtasks?: boolean;
  closed?: boolean;
}

/** The Get Tasks (List) or Get Filtered Team Tasks (Folder, Space) URL for one result page. */
export function taskPageUrl(scope: TaskScope, page: number, { subtasks = true, closed = false }: ListTasksOptions = {}): string {
  const params = [`page=${page}`];
  if (subtasks) params.push("subtasks=true");
  if (closed) params.push("include_closed=true");
  const id = encodeURIComponent(scope.id);
  if (scope.kind === "list") {
    // Tasks added to this List from another home List show in ClickUp's List view, so include them.
    params.push("include_timl=true");
    return `https://api.clickup.com/api/v2/list/${id}/task?${params.join("&")}`;
  }
  params.push(`${scope.kind === "folder" ? "project_ids" : "space_ids"}[]=${id}`);
  return `https://api.clickup.com/api/v2/team/${encodeURIComponent(scope.workspaceId)}/task?${params.join("&")}`;
}

/**
 * Fetch every task in the scope, page by page. Paging stops at `last_page`,
 * or at an empty page when the response has no `last_page` (the Workspace
 * endpoint does not document one). Returns the tasks in ClickUp's order and
 * whether the page cap stopped the listing early.
 */
export async function listTasks(
  scope: TaskScope,
  apiToken: string,
  options: ListTasksOptions = {},
): Promise<{ tasks: ListedTask[]; truncated: boolean }> {
  const tasks: ListedTask[] = [];
  const seen = new Set<string>();
  for (let page = 0; page < MAX_TASK_PAGES; page++) {
    const body = await httpRequest(taskPageUrl(scope, page, options), {
      headers: { Authorization: apiToken, Accept: "application/json" },
      timeoutMs: 30_000,
    });
    const payload = parseJson(body);
    const record: Json = isDict(payload) ? payload : {};
    const items = Array.isArray(record.tasks) ? record.tasks.filter(isDict) : [];
    for (const item of items) {
      const task = toListedTask(item);
      // A task can move between pages while they are read; keep its first copy.
      if (!task.id || seen.has(task.id)) continue;
      seen.add(task.id);
      tasks.push(task);
    }
    if (!items.length || record.last_page === true) return { tasks, truncated: false };
  }
  return { tasks, truncated: true };
}

/**
 * Order tasks as a tree: each task followed by its subtasks, one level deeper.
 * A subtask whose parent is not in the list (closed, or in another List) stays
 * at the top level.
 */
export function orderAsTree(tasks: ListedTask[]): Array<{ task: ListedTask; depth: number }> {
  const ids = new Set(tasks.map((task) => task.id));
  const children = new Map<string, ListedTask[]>();
  const roots: ListedTask[] = [];
  for (const task of tasks) {
    if (task.parent && task.parent !== task.id && ids.has(task.parent)) {
      children.set(task.parent, [...(children.get(task.parent) ?? []), task]);
    } else {
      roots.push(task);
    }
  }
  const ordered: Array<{ task: ListedTask; depth: number }> = [];
  const placed = new Set<string>();
  const visit = (task: ListedTask, depth: number): void => {
    if (placed.has(task.id)) return;
    placed.add(task.id);
    ordered.push({ task, depth });
    for (const child of children.get(task.id) ?? []) visit(child, depth + 1);
  };
  for (const root of roots) visit(root, 0);
  // Tasks in a parent loop are reachable from no root; list them rather than drop them.
  for (const task of tasks) visit(task, 0);
  return ordered;
}

/** One output line: indent, ID, status, name and URL, tab-separated. */
export function formatTaskLine(task: ListedTask, depth: number, labels: Map<string, string>): string {
  const parts = [task.customId || task.id, task.status, task.name, task.url];
  if (depth === 0 && task.parent) parts.push(`subtask of ${labels.get(task.parent) ?? task.parent}`);
  return `${"  ".repeat(depth)}${parts.join("\t")}`;
}

/** The JSON document --json prints. */
export function tasksToDict(scope: TaskScope, tasks: ListedTask[], truncated: boolean, options: Required<ListTasksOptions>): Json {
  const customIds = new Map(tasks.map((task) => [task.id, task.customId]));
  return {
    location: { type: scope.kind, id: scope.id, workspace_id: scope.workspaceId || null },
    include_subtasks: options.subtasks,
    include_closed: options.closed,
    count: tasks.length,
    truncated,
    tasks: tasks.map((task) => ({
      id: task.id,
      custom_id: task.customId || null,
      name: task.name,
      status: task.status,
      parent: task.parent || null,
      parent_custom_id: (task.parent && customIds.get(task.parent)) || null,
      list: task.list,
      assignees: task.assignees,
      due_date: task.dueDateMs === null ? null : formatEpochMs(task.dueDateMs),
      url: task.url,
    })),
  };
}

export const PROG = "clickup-list-tasks";

const USAGE = "usage: clickup-list-tasks [-h] [--team-id ID] [--closed] [--no-subtasks] [--json] LOCATION\n";

export const CLI: CliSpec = {
  prog: PROG,
  usage: USAGE,
  help: `${USAGE}
List every task in a ClickUp List, Folder or Space, subtasks included, one per
line: task ID (custom ID when set), status, name and URL, tab-separated.
Subtasks are indented under their parent task. Closed tasks are left out
unless you pass --closed.

positional arguments:
  LOCATION        List, Folder or Space URL; a List ID; or list:ID,
                  folder:ID, space:ID

options:
  -h, --help      show this help message and exit
  --team-id ID    ClickUp team/workspace ID for folder:ID and space:ID
                  (defaults to CLICKUP_TEAM_ID)
  --closed        Include closed tasks
  --no-subtasks   Leave subtasks out
  --json          Print JSON with each task's parent, home List, assignees
                  and due date

examples:
  clickup-list-tasks 901234567
  clickup-list-tasks 'https://app.clickup.com/9018/v/li/901234567' --closed
  clickup-list-tasks space:90123 --json
`,
  maxPositionals: 1,
  options: {
    help: { type: "boolean", short: "h" },
    "team-id": { type: "string" },
    closed: { type: "boolean" },
    "no-subtasks": { type: "boolean" },
    json: { type: "boolean" },
  },
};

/** Run the CLI and return a process exit code. */
export async function run(argv: readonly string[], io: Output = processOutput): Promise<number> {
  const parsed = parseCli(CLI, argv, io);
  if (typeof parsed === "number") return parsed;
  const location = parsed.positionals[0];
  if (!location) {
    io.stdout(CLI.help);
    return 0;
  }

  const apiToken = getApiToken();
  if (!apiToken) {
    printMissingTokenHelp(io);
    return 1;
  }

  try {
    const defaultWorkspaceId = stringOption(parsed, "team-id").trim() || getEnvValue("CLICKUP_TEAM_ID").trim();
    const scope = parseTaskScope(location, defaultWorkspaceId);
    const options = { subtasks: !flagOption(parsed, "no-subtasks"), closed: flagOption(parsed, "closed") };
    const { tasks, truncated } = await listTasks(scope, apiToken, options);

    if (flagOption(parsed, "json")) {
      io.stdout(`${JSON.stringify(tasksToDict(scope, tasks, truncated, options), null, 2)}\n`);
      return 0;
    }

    const labels = new Map(tasks.map((task) => [task.id, task.customId || task.id]));
    for (const { task, depth } of orderAsTree(tasks)) io.stdout(`${formatTaskLine(task, depth, labels)}\n`);
    const where = `${SCOPE_LABELS[scope.kind]} ${scope.id}`;
    const subtaskCount = tasks.filter((task) => task.parent).length;
    const counted = tasks.length
      ? `${tasks.length} task${tasks.length === 1 ? "" : "s"}${subtaskCount ? ` (${subtaskCount} subtask${subtaskCount === 1 ? "" : "s"})` : ""} in ${where}`
      : `No tasks in ${where}`;
    info(io, options.closed ? counted : `${counted}; closed tasks not included`);
    if (truncated) err(io, `Stopped after ${MAX_TASK_PAGES} result pages; list a smaller Folder or List to see everything.`);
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

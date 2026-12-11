/** MCP server that exposes ClickUp Tools as agent-callable tools over stdio. */

import fs from "node:fs";
import path from "node:path";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import { BufferedOutput, expandUser, parseCli, processOutput, stringOption, type CliSpec, type Output } from "./common.js";
import { run as runComment } from "./comment.js";
import { ENV_FILE_ENV_VAR } from "./env.js";
import { run as runFindDocs } from "./find-docs.js";
import { run as runListTasks } from "./list-tasks.js";
import { run as runMoveTask } from "./move-task.js";
import { runPullPage, runPullTask } from "./pull.js";
import { run as runReadTask } from "./read-task.js";
import { run as runPage } from "./update-page.js";
import { run as runTask } from "./update-task.js";

type Runner = (argv: readonly string[], io: Output) => Promise<number>;

export interface ToolRunners {
  updatePage: Runner;
  updateTask: Runner;
  readTask: Runner;
  pullPage: Runner;
  pullTask: Runner;
  comment: Runner;
  moveTask: Runner;
  findDocs: Runner;
  listTasks: Runner;
}

const defaultRunners: ToolRunners = {
  updatePage: runPage,
  updateTask: runTask,
  readTask: runReadTask,
  pullPage: runPullPage,
  pullTask: runPullTask,
  comment: runComment,
  moveTask: runMoveTask,
  findDocs: runFindDocs,
  listTasks: runListTasks,
};

export function moveTaskArgv({
  task_id,
  list,
  team_id = "",
  status = "",
  move_custom_fields = false,
}: {
  task_id: string;
  list: string;
  team_id?: string;
  status?: string;
  move_custom_fields?: boolean;
}): string[] {
  const argv: string[] = [];
  if (team_id) argv.push("--team-id", team_id);
  if (status) argv.push(`--status=${status}`);
  if (move_custom_fields) argv.push("--move-custom-fields");
  // `--` keeps IDs that start with a dash from being read as options.
  argv.push("--", task_id, list);
  return argv;
}

export function commentArgv({
  task_id = "",
  team_id = "",
  text = "",
  file_path = "",
  notify_all = false,
  assignee = "",
}: {
  task_id?: string;
  team_id?: string;
  text?: string;
  file_path?: string;
  notify_all?: boolean;
  assignee?: string;
}): string[] {
  const argv: string[] = [];
  if (task_id) argv.push(task_id);
  if (team_id) argv.push("--team-id", team_id);
  if (file_path) argv.push("--file", file_path);
  if (text) argv.push(`--text=${text}`);
  if (notify_all) argv.push("--notify-all");
  if (assignee) argv.push(`--assignee=${assignee}`);
  return argv;
}

export function editCommentArgv({
  comment_id,
  text = "",
  file_path = "",
  resolved,
  assignee = "",
}: {
  comment_id: string;
  text?: string;
  file_path?: string;
  resolved?: boolean;
  assignee?: string;
}): string[] {
  const argv = [`--edit=${comment_id}`];
  if (file_path) argv.push("--file", file_path);
  if (text) argv.push(`--text=${text}`);
  if (resolved !== undefined) argv.push(resolved ? "--resolve" : "--unresolve");
  if (assignee) argv.push(`--assignee=${assignee}`);
  return argv;
}

export function pullPageArgv({
  page_url,
  file_path = "",
  overwrite = false,
  page_name = "",
  dir_path = "",
}: {
  page_url: string;
  file_path?: string;
  overwrite?: boolean;
  page_name?: string;
  dir_path?: string;
}): string[] {
  const argv = [page_url];
  if (file_path) argv.push("--output", file_path);
  if (overwrite) argv.push("--force");
  if (page_name) argv.push(`--page=${page_name}`);
  if (dir_path) argv.push("--dir", dir_path);
  return argv;
}

export function findDocsArgv({ name = "", team_id = "", include_archived = false }: { name?: string; team_id?: string; include_archived?: boolean }): string[] {
  const argv: string[] = [];
  if (team_id) argv.push("--team-id", team_id);
  if (include_archived) argv.push("--archived");
  if (name) argv.push("--", name);
  return argv;
}

export function listTasksArgv({
  location,
  team_id = "",
  include_closed = false,
  include_subtasks = true,
  json = false,
}: {
  location: string;
  team_id?: string;
  include_closed?: boolean;
  include_subtasks?: boolean;
  json?: boolean;
}): string[] {
  const argv: string[] = [];
  if (team_id) argv.push("--team-id", team_id);
  if (include_closed) argv.push("--closed");
  if (!include_subtasks) argv.push("--no-subtasks");
  if (json) argv.push("--json");
  argv.push("--", location);
  return argv;
}

export function pullTaskArgv({
  task_id = "",
  team_id = "",
  file_path = "",
  overwrite = false,
}: {
  task_id?: string;
  team_id?: string;
  file_path?: string;
  overwrite?: boolean;
}): string[] {
  const argv: string[] = [];
  if (task_id) argv.push(task_id);
  if (team_id) argv.push("--team-id", team_id);
  if (file_path) argv.push("--output", file_path);
  if (overwrite) argv.push("--force");
  return argv;
}

export function packageVersion(): string {
  const manifest = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    version?: string;
  };
  return manifest.version ?? "0.0.0";
}

const ANSI_ESCAPE_RE = /\x1b\[[0-9;]*m/g;

/** Format captured CLI output for MCP clients. */
export function formatToolResult(exitCode: number, stdout: string, stderr: string): string {
  const combined = (stdout.replace(ANSI_ESCAPE_RE, "") + stderr.replace(ANSI_ESCAPE_RE, "")).trim();
  return exitCode === 0 ? `Success.\n${combined}` : `Error (exit code ${exitCode}).\n${combined}`;
}

export function updatePageArgv({
  file_path,
  no_open = true,
  allow_local_media = false,
}: {
  file_path: string;
  no_open?: boolean;
  allow_local_media?: boolean;
}): string[] {
  const argv = [file_path];
  if (no_open) argv.push("--no-open");
  if (allow_local_media) argv.push("--allow-local-media");
  return argv;
}

export function updateTaskArgv({
  file_path,
  task_id = "",
  team_id = "",
  no_rich_links = false,
}: {
  file_path: string;
  task_id?: string;
  team_id?: string;
  no_rich_links?: boolean;
}): string[] {
  const argv = [file_path];
  if (task_id) argv.push("--task-id", task_id);
  if (team_id) argv.push("--team-id", team_id);
  if (no_rich_links) argv.push("--no-rich-links");
  return argv;
}

export function readTaskArgv({
  task_id = "",
  team_id = "",
  include_comments = false,
  include_replies = false,
  comment_limit = 20,
}: {
  task_id?: string;
  team_id?: string;
  include_comments?: boolean;
  include_replies?: boolean;
  comment_limit?: number;
}): string[] {
  const argv = ["--json"];
  if (task_id) argv.push("--task-id", task_id);
  if (team_id) argv.push("--team-id", team_id);
  if (include_comments || include_replies) {
    argv.push("--include-comments", "--comment-limit", String(comment_limit));
    if (include_replies) argv.push("--include-replies");
  }
  return argv;
}

async function callRunner(runner: Runner, argv: string[]) {
  const io = new BufferedOutput();
  const exitCode = await runner(argv, io);
  return { content: [{ type: "text" as const, text: formatToolResult(exitCode, io.out, io.err) }] };
}

const UPDATE_PAGE_DESCRIPTION = `Update a ClickUp Doc page from a Markdown file.

The markdown file must contain a frontmatter entry pointing at the page:

    ---
    clickup-page: https://app.clickup.com/<workspace>/v/dc/<doc>/<page>
    ---

To create a new page instead, use clickup-doc: <Doc URL> (and optionally clickup-parent-page: <page ID or URL>) without clickup-page; the first # heading becomes the page name, and the new clickup-page URL is written back into the file. To create a new Doc, use clickup-location: <Space, Folder or List URL> (or space:<ID>, folder:<ID>, list:<ID>, workspace) without clickup-doc or clickup-page; the # heading names the Doc and its first page, and both clickup-doc and clickup-page are written back. A subtitle front matter field sets the page subtitle. A status front matter field archives the page (status: archived) or unarchives it (status: active or enabled), and an unarchived page goes back to its old place in the page tree; without status the page is left as it is. Any other status value is refused before anything is sent.

Files in a Doc page cannot be uploaded through the ClickUp API, so local images are refused unless allow_local_media=true; use hosted image URLs instead.

Requires the CLICKUP_API_TOKEN environment variable (or a .env file passed with --env-file).`;

const UPDATE_TASK_DESCRIPTION = `Update a ClickUp task description from a Markdown file.

By default, the markdown file must contain a frontmatter entry pointing at the task:

    ---
    clickup-task-id: IIHF-523
    ---

For custom task IDs, set CLICKUP_TEAM_ID in the environment or .env file. The optional task_id and team_id args override frontmatter/environment values. Local Markdown image and file links are uploaded as task attachments (a file already attached with the same name and size is reused), then rewritten to ClickUp attachment URLs.

Front matter can also set task fields: status, priority (urgent/high/normal/low/none or 1-4), points, time_estimate ("1h 30m"), start_date and due_date ("2026-11-20", "2026-11-20 14:00" local time, or an ISO timestamp with a zone), outcome (the Outcome custom field), task_type (a task type name such as Bug, or its numeric ID), and time_estimate_by_user (per-assignee estimates such as "Ann=2h, bo@example.com=1h 30m, unassigned=30m"; each name must be an assignee's username, email or user ID; up to 10; needs the Business plan or above).

To create a new task instead, use clickup-list: <List ID or URL> (and optionally clickup-parent-task: <task ID> for a subtask) without clickup-task-id; the first # heading becomes the task name, and the new clickup-task-id is written back into the file before the rest of the update runs. These keys apply only when the task is created (an existing task leaves them unchanged and the result says so): tags (comma-separated), links_to (a task ID to link), group_assignees (User Group names, @handles or IDs, comma-separated), field.<Custom Field name> (text, number, currency, rating, checkbox, date, dropdown option name, or comma-separated label names), and check_required_custom_fields (true to make ClickUp reject the task when a required Custom Field is missing). Names are looked up before the task is created, so a typo fails without creating anything.

Sections headed "## Checklist" or "## Checklist: Name" with "- [ ] item" / "- [x] item" lines (indent to nest) become ClickUp checklists on the task and are left out of the description. Checklists and items are matched by name; missing ones are created, item state and nesting are updated, and nothing is deleted.`;

const ADD_COMMENT_DESCRIPTION = `Post Markdown as a comment on a ClickUp task.

Pass the Markdown as text, or file_path for a Markdown file (its front matter is not posted, and its clickup-task-id is used when task_id is omitted). The Markdown is converted to ClickUp's rich-text comment format: **bold**, *italic*, \`code\`, [links](https://...), bulleted, numbered and "- [ ]" checklist items (indent to nest), and fenced code blocks; headings are posted as bold lines.`;

const EDIT_COMMENT_DESCRIPTION = `Replace the content of an existing ClickUp task comment or threaded reply with Markdown.

comment_id is the numeric ID that add_clickup_comment reports when posting, or the "id" of a comment or reply returned by read_clickup_task with include_comments=true (include_replies=true for replies); that comment's "text" is already Markdown, so it can be edited and sent back. Pass the new Markdown as text, or file_path for a Markdown file (its front matter is not posted). The whole comment is replaced, using the same formatting as add_clickup_comment. Set resolved=true or false to also resolve or reopen the comment, and assignee to assign it; leave them out to keep the comment's current state. To only resolve, reopen or assign a comment, pass resolved and/or assignee without text or file_path: the comment's text is kept.`;

const MOVE_TASK_DESCRIPTION = `Move a ClickUp task to a new home List.

The task keeps its status when the new List has a status with the same name. Otherwise the move is refused and the error lists the new List's statuses; call again with status set to one of them. With move_custom_fields=true the task's Custom Fields are added to the new List. For Tasks in Multiple Lists, only the home List changes.`;

const PULL_PAGE_DESCRIPTION =`Save a ClickUp Doc page as Markdown that update_clickup_page can push back, or explore a whole Doc.

The result starts with clickup-page front matter (and subtitle when the page has one), then status (active or archived; update_clickup_page applies it back), then the page name as a # heading, then the page content. With file_path, the Markdown is written to that file (refused if it exists unless overwrite=true) and the tool reports the path; without file_path, the Markdown is returned. Edit the file and call update_clickup_page with it to push changes.

page_url can also be a Doc URL (https://app.clickup.com/<workspace>/v/dc/<doc>, e.g. from find_clickup_docs). Then: with neither page_name nor dir_path, the page tree is returned (one line per page with its URL); with page_name, that page is pulled (match by name, or "Parent / Child" path when names repeat); with dir_path, every page is written to that directory as its own file (01-intro.md, 02-00-setup.md, 02-01-install.md), each ready for update_clickup_page.`;

const FIND_DOCS_DESCRIPTION = `Find ClickUp Docs whose name contains the given text (all Docs when name is empty).

Returns one line per Doc: its URL, its name, and where it lives (Space, Folder, List or Workspace with the ID). Pass a Doc URL to pull_clickup_page to list its pages or pull them. Needs CLICKUP_TEAM_ID (or team_id). Archived Docs are left out unless include_archived=true.`;

const LIST_TASKS_DESCRIPTION = `List every task in a ClickUp List, Folder or Space, subtasks included.

location is a List, Folder or Space URL, a List ID, or list:ID, folder:ID or space:ID (folder:ID and space:ID need CLICKUP_TEAM_ID or team_id). Returns one line per task: task ID (the custom ID, such as IIHF-523, when the task has one), status, name and URL, tab-separated; subtasks are indented under their parent task, and a subtask whose parent is not listed ends with "subtask of <ID>". A last line counts the tasks. A List includes tasks added to it from another home List, as ClickUp's List view does.

Closed tasks are left out unless include_closed=true. Set include_subtasks=false to list top-level tasks only. With json=true, returns a JSON document instead whose tasks carry id, custom_id, name, status, parent and parent_custom_id, home list, assignees, due_date and url. Pass a task ID to read_clickup_task or pull_clickup_task for its details. Results stop after 50 pages of 100 tasks; the output says so when that happens.`;

const PULL_TASK_DESCRIPTION = `Save a ClickUp task as Markdown that update_clickup_task can push back.

The result starts with front matter (clickup-task-id, clickup-team-id for custom IDs, outcome, task_type unless it is the default Task, status, priority, points, time_estimate), then the task name as a # heading, then the Markdown description, then one "## Checklist: Name" section per checklist. Start and due dates are not written because ClickUp does not report whether they include a time. With file_path, the Markdown is written to that file (refused if it exists unless overwrite=true); without file_path, it is returned. When task_id is omitted, CLICKUP_TASK_ID is used.`;

const READ_TASK_DESCRIPTION = `Read selected details from a ClickUp task as a JSON document.

Returns a JSON object with title, status, description, time estimate, tracked time, tags, the Outcome custom field, task type (task_type: id and name, id 0 is the default "Task"), assignees, group assignees, watchers, priority, start/due dates, points, date done, archived, parent and top-level parent task, home List and other Lists the task is in (locations), dependencies (waiting_on / blocking), linked tasks, attachments, time in each status (null when the Time in Status ClickApp is off), individual time entries (user, date, duration), checklists with item completion, nested subtasks, and the task URL. The description is returned as Markdown. Call with include_comments=true when recent discussion is needed (each comment has a reply_count, and its text is Markdown that edit_clickup_comment accepts); add include_replies=true to also return threaded replies. Comments are omitted by default to keep reads fast and output small. If subtasks_incomplete is true, part of the subtask tree could not be loaded (see subtasks_note).

When task_id is omitted, it is read from CLICKUP_TASK_ID in the environment or .env file. For custom task IDs, set CLICKUP_TEAM_ID in the environment or .env file. The optional team_id arg overrides the environment value.`;

/** Build the MCP server with all ClickUp tools registered. */
export function createServer(overrides: Partial<ToolRunners> = {}): McpServer {
  const runners: ToolRunners = { ...defaultRunners, ...overrides };
  const server = new McpServer({ name: "clickup-tools", version: packageVersion() });

  server.registerTool(
    "update_clickup_page",
    {
      description: UPDATE_PAGE_DESCRIPTION,
      inputSchema: {
        file_path: z.string().describe("Absolute or relative path to the Markdown file."),
        no_open: z.boolean().default(true).describe("When true (default) the browser is NOT opened after update."),
        allow_local_media: z
          .boolean()
          .default(false)
          .describe("When true, update even if local media paths cannot render in ClickUp."),
      },
    },
    async (args) => callRunner(runners.updatePage, updatePageArgv(args)),
  );

  server.registerTool(
    "update_clickup_task",
    {
      description: UPDATE_TASK_DESCRIPTION,
      inputSchema: {
        file_path: z.string().describe("Absolute or relative path to the Markdown file."),
        task_id: z.string().default("").describe("Optional ClickUp task ID, custom task ID, or task URL override."),
        team_id: z.string().default("").describe("Optional ClickUp team/workspace ID override."),
        no_rich_links: z.boolean().default(false).describe("When true, do not normalize bare ClickUp/Figma links."),
      },
    },
    async (args) => callRunner(runners.updateTask, updateTaskArgv(args)),
  );

  server.registerTool(
    "read_clickup_task",
    {
      description: READ_TASK_DESCRIPTION,
      inputSchema: {
        task_id: z
          .string()
          .default("")
          .describe("Optional ClickUp task ID, custom task ID, or task URL. Falls back to CLICKUP_TASK_ID when omitted."),
        team_id: z.string().default("").describe("Optional ClickUp team/workspace ID for custom task IDs."),
        include_comments: z.boolean().default(false).describe("Include recent task comments when true. Defaults to false."),
        include_replies: z
          .boolean()
          .default(false)
          .describe("Also return threaded replies under each comment (implies include_comments). Defaults to false."),
        comment_limit: z.number().int().default(20).describe("Maximum comments to return, from 1 to 100. Defaults to 20."),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => callRunner(runners.readTask, readTaskArgv(args)),
  );

  const fileArgs = {
    file_path: z
      .string()
      .default("")
      .describe("Optional path of the Markdown file to write. When omitted, the Markdown is returned instead."),
    overwrite: z.boolean().default(false).describe("Replace file_path if it already exists. Defaults to false."),
  };

  server.registerTool(
    "pull_clickup_page",
    {
      description: PULL_PAGE_DESCRIPTION,
      inputSchema: {
        page_url: z
          .string()
          .describe("ClickUp Doc page URL (https://app.clickup.com/<workspace>/v/dc/<doc>/<page>) or Doc URL (without the page)."),
        ...fileArgs,
        page_name: z.string().default("").describe("With a Doc URL: name (or \"Parent / Child\" path) of the page to pull."),
        dir_path: z.string().default("").describe("With a Doc URL: directory to write every page into, one Markdown file per page."),
      },
    },
    async (args) => callRunner(runners.pullPage, pullPageArgv(args)),
  );

  server.registerTool(
    "find_clickup_docs",
    {
      description: FIND_DOCS_DESCRIPTION,
      inputSchema: {
        name: z.string().default("").describe("Text the Doc name must contain (case-insensitive). Empty lists every Doc."),
        team_id: z.string().default("").describe("Optional ClickUp team/workspace ID; defaults to CLICKUP_TEAM_ID."),
        include_archived: z.boolean().default(false).describe("Include archived Docs."),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => callRunner(runners.findDocs, findDocsArgv(args)),
  );

  server.registerTool(
    "list_clickup_tasks",
    {
      description: LIST_TASKS_DESCRIPTION,
      inputSchema: {
        location: z.string().describe("List, Folder or Space URL; a List ID; or list:ID, folder:ID, space:ID."),
        team_id: z.string().default("").describe("Optional ClickUp team/workspace ID for folder:ID and space:ID; defaults to CLICKUP_TEAM_ID."),
        include_closed: z.boolean().default(false).describe("Include closed tasks. Defaults to false."),
        include_subtasks: z.boolean().default(true).describe("Include subtasks. Defaults to true."),
        json: z.boolean().default(false).describe("Return JSON with each task's parent, home List, assignees and due date."),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => callRunner(runners.listTasks, listTasksArgv(args)),
  );

  server.registerTool(
    "pull_clickup_task",
    {
      description: PULL_TASK_DESCRIPTION,
      inputSchema: {
        task_id: z
          .string()
          .default("")
          .describe("Optional ClickUp task ID, custom task ID, or task URL. Falls back to CLICKUP_TASK_ID when omitted."),
        team_id: z.string().default("").describe("Optional ClickUp team/workspace ID for custom task IDs."),
        ...fileArgs,
      },
    },
    async (args) => callRunner(runners.pullTask, pullTaskArgv(args)),
  );

  server.registerTool(
    "add_clickup_comment",
    {
      description: ADD_COMMENT_DESCRIPTION,
      inputSchema: {
        task_id: z
          .string()
          .default("")
          .describe("ClickUp task ID, custom task ID, or task URL. Falls back to the file's clickup-task-id, then CLICKUP_TASK_ID."),
        team_id: z.string().default("").describe("Optional ClickUp team/workspace ID for custom task IDs."),
        text: z.string().default("").describe("Markdown to post. Use either text or file_path."),
        file_path: z.string().default("").describe("Markdown file to post (front matter is not posted). Use either text or file_path."),
        notify_all: z.boolean().default(false).describe("Also notify yourself; assignees and watchers are always notified."),
        assignee: z.string().default("").describe("Optional ClickUp user ID (digits) to assign the comment to."),
      },
    },
    async (args) => callRunner(runners.comment, commentArgv(args)),
  );

  server.registerTool(
    "edit_clickup_comment",
    {
      description: EDIT_COMMENT_DESCRIPTION,
      inputSchema: {
        comment_id: z.string().describe("Numeric ID of the comment or reply to edit."),
        text: z.string().default("").describe("New Markdown content. Use either text or file_path; omit both to keep the text and change only resolved/assignee."),
        file_path: z.string().default("").describe("Markdown file with the new content (front matter is not posted). Use either text or file_path."),
        resolved: z.boolean().optional().describe("true resolves the comment, false reopens it; omit to leave it as is."),
        assignee: z.string().default("").describe("Optional ClickUp user ID (digits) to assign the comment to; omit to leave it as is."),
      },
      annotations: { destructiveHint: true, idempotentHint: true },
    },
    async (args) => callRunner(runners.comment, editCommentArgv(args)),
  );

  server.registerTool(
    "move_clickup_task",
    {
      description: MOVE_TASK_DESCRIPTION,
      inputSchema: {
        task_id: z.string().describe("ClickUp task ID, custom task ID, or task URL."),
        list: z.string().describe("Destination List ID or List URL."),
        team_id: z.string().default("").describe("Optional ClickUp team/workspace ID for custom task IDs."),
        status: z.string().default("").describe("Status to use in the new List; by default the task keeps its current status name."),
        move_custom_fields: z.boolean().default(false).describe("Add the task's Custom Fields to the new List."),
      },
      annotations: { idempotentHint: true },
    },
    async (args) => callRunner(runners.moveTask, moveTaskArgv(args)),
  );

  return server;
}

export const PROG = "clickup-mcp-server";

const USAGE = "usage: clickup-mcp-server [-h] [--version] [--env-file PATH]\n";

export const CLI: CliSpec = {
  prog: PROG,
  usage: USAGE,
  help: `${USAGE}
Run the ClickUp Tools MCP server over stdio.

options:
  -h, --help       show this help message and exit
  --version        show the package version and exit
  --env-file PATH  Dotenv file containing CLICKUP_API_TOKEN and
                   CLICKUP_TEAM_ID.
`,
  maxPositionals: 0,
  options: {
    help: { type: "boolean", short: "h" },
    version: { type: "boolean" },
    "env-file": { type: "string" },
  },
};

/** Entry point for the clickup-mcp-server / clickup-tools-mcp commands. */
export async function main(argv: readonly string[] = process.argv.slice(2), io: Output = processOutput): Promise<void> {
  const parsed = parseCli(CLI, argv, io);
  if (typeof parsed === "number") {
    process.exitCode = parsed;
    return;
  }
  if (parsed.values.version === true) {
    io.stdout(`${packageVersion()}\n`);
    return;
  }

  const envFile = stringOption(parsed, "env-file");
  if (envFile) {
    process.env[ENV_FILE_ENV_VAR] = path.resolve(expandUser(envFile));
  }

  await createServer().connect(new StdioServerTransport());
}

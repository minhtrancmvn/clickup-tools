import { describe, expect, it, vi } from "vitest";

import { BufferedOutput } from "../src/common.js";
import { MAX_TASK_PAGES, orderAsTree, parseTaskScope, run, type ListedTask } from "../src/list-tasks.js";
import { listTasksArgv } from "../src/mcp-server.js";
import { jsonResponse, stubFetch, type FetchCall } from "./helpers.js";

const describeCalls = (calls: FetchCall[]) => calls.map((call) => `${call.method} ${call.url}`);

const task = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: `Task ${id}`,
  status: { status: "to do" },
  url: `https://app.clickup.com/t/${id}`,
  ...extra,
});

const listed = (id: string, parent = ""): ListedTask => ({
  id,
  customId: "",
  name: id,
  status: "open",
  parent,
  list: null,
  assignees: [],
  dueDateMs: null,
  url: "",
});

describe("parseTaskScope", () => {
  it("reads_list_folder_and_space_urls", () => {
    expect(parseTaskScope("https://app.clickup.com/9018/v/li/900", "")).toEqual({ kind: "list", id: "900", workspaceId: "9018" });
    expect(parseTaskScope("https://app.clickup.com/9018/v/f/55/77", "")).toEqual({ kind: "folder", id: "55", workspaceId: "9018" });
    expect(parseTaskScope("https://app.clickup.com/9018/v/s/77", "")).toEqual({ kind: "space", id: "77", workspaceId: "9018" });
    expect(parseTaskScope("https://app.clickup.com/9018/v/o/s/77", "")).toEqual({ kind: "space", id: "77", workspaceId: "9018" });
    expect(parseTaskScope("https://app.clickup.com/9018/v/l/li/900", "")).toEqual({ kind: "list", id: "900", workspaceId: "9018" });
  });

  it("reads_the_parent_type_of_a_view_url", () => {
    expect(parseTaskScope("https://app.clickup.com/9018/v/l/6-900-1", "")).toEqual({ kind: "list", id: "900", workspaceId: "9018" });
    expect(parseTaskScope("https://app.clickup.com/9018/v/l/5-55-1", "")).toEqual({ kind: "folder", id: "55", workspaceId: "9018" });
    expect(parseTaskScope("https://app.clickup.com/9018/v/l/4-77-1", "")).toEqual({ kind: "space", id: "77", workspaceId: "9018" });
  });

  it("reads_ids_with_the_default_workspace", () => {
    expect(parseTaskScope(" 901801482831 ", "")).toEqual({ kind: "list", id: "901801482831", workspaceId: "" });
    expect(parseTaskScope("Space: 77", "9018")).toEqual({ kind: "space", id: "77", workspaceId: "9018" });
    expect(parseTaskScope("folder:55", "9018")).toEqual({ kind: "folder", id: "55", workspaceId: "9018" });
    expect(parseTaskScope("list:900", "")).toEqual({ kind: "list", id: "900", workspaceId: "" });
  });

  it("refuses_unknown_locations_and_folder_or_space_ids_without_a_workspace", () => {
    expect(() => parseTaskScope("space:77", "")).toThrow("CLICKUP_TEAM_ID is required to list a Space by ID.");
    expect(() => parseTaskScope("folder:55", "")).toThrow("use the Folder URL");
    expect(() => parseTaskScope("my list", "9018")).toThrow("Cannot parse ClickUp location: 'my list'");
    expect(() => parseTaskScope("workspace", "9018")).toThrow("Cannot parse ClickUp location");
  });
});

describe("orderAsTree", () => {
  it("puts_subtasks_under_their_parent_and_keeps_orphans_and_loops", () => {
    const tasks = [listed("b", "a"), listed("a"), listed("c", "b"), listed("x", "gone"), listed("p", "q"), listed("q", "p")];
    expect(orderAsTree(tasks).map(({ task, depth }) => `${depth}:${task.id}`)).toEqual(["0:a", "1:b", "2:c", "0:x", "0:p", "1:q"]);
  });
});

describe("clickup-list-tasks", () => {
  it("lists_a_list_page_by_page_with_subtasks_as_a_tree", async () => {
    vi.stubEnv("CLICKUP_API_TOKEN", "pk_test");
    const calls = stubFetch((call) =>
      call.url.includes("page=0")
        ? jsonResponse({
            tasks: [task("86b", { custom_id: "AITAI-292", parent: "86a" }), task("86a", { custom_id: "AITAI-200" })],
            last_page: false,
          })
        : jsonResponse({ tasks: [task("86c", { status: { status: "in progress" } })], last_page: true }),
    );
    const io = new BufferedOutput();

    expect(await run(["https://app.clickup.com/9018/v/li/901801482831"], io)).toBe(0);

    expect(describeCalls(calls)).toEqual([
      "GET https://api.clickup.com/api/v2/list/901801482831/task?page=0&subtasks=true&include_timl=true",
      "GET https://api.clickup.com/api/v2/list/901801482831/task?page=1&subtasks=true&include_timl=true",
    ]);
    expect(calls[0]!.headers).toMatchObject({ Authorization: "pk_test" });
    expect(io.out).toBe(
      [
        "AITAI-200\tto do\tTask 86a\thttps://app.clickup.com/t/86a",
        "  AITAI-292\tto do\tTask 86b\thttps://app.clickup.com/t/86b",
        "86c\tin progress\tTask 86c\thttps://app.clickup.com/t/86c",
        "\x1b[96m->\x1b[0m 3 tasks (1 subtask) in List 901801482831; closed tasks not included",
        "",
      ].join("\n"),
    );
    expect(io.err).toBe("");
  });

  it("lists_a_space_through_the_workspace_until_an_empty_page", async () => {
    vi.stubEnv("CLICKUP_API_TOKEN", "pk_test");
    vi.stubEnv("CLICKUP_TEAM_ID", "9018");
    const calls = stubFetch((call) =>
      call.url.includes("page=0") ? jsonResponse({ tasks: [task("1", { parent: "elsewhere" }), task("2")] }) : jsonResponse({ tasks: [] }),
    );
    const io = new BufferedOutput();

    expect(await run(["space:77", "--closed"], io)).toBe(0);

    expect(describeCalls(calls)).toEqual([
      "GET https://api.clickup.com/api/v2/team/9018/task?page=0&subtasks=true&include_closed=true&space_ids[]=77",
      "GET https://api.clickup.com/api/v2/team/9018/task?page=1&subtasks=true&include_closed=true&space_ids[]=77",
    ]);
    expect(io.out).toContain("1\tto do\tTask 1\thttps://app.clickup.com/t/1\tsubtask of elsewhere\n");
    expect(io.out).toContain("2 tasks (1 subtask) in Space 77\n");
    expect(io.out).not.toContain("closed tasks not included");
  });

  it("lists_a_folder_with_team_id_and_prints_json", async () => {
    vi.stubEnv("CLICKUP_API_TOKEN", "pk_test");
    const calls = stubFetch(() =>
      jsonResponse({
        tasks: [
          task("86a", { custom_id: "AITAI-200", list: { id: "900", name: "Sprint" }, assignees: [{ username: "Ann" }], due_date: "1763640000000" }),
          task("86b", { parent: "86a", url: "" }),
          task("86a"),
        ],
        last_page: true,
      }),
    );
    const io = new BufferedOutput();

    expect(await run(["folder:55", "--team-id", "9018", "--no-subtasks", "--json"], io)).toBe(0);

    expect(describeCalls(calls)).toEqual(["GET https://api.clickup.com/api/v2/team/9018/task?page=0&project_ids[]=55"]);
    expect(JSON.parse(io.out)).toEqual({
      location: { type: "folder", id: "55", workspace_id: "9018" },
      include_subtasks: false,
      include_closed: false,
      count: 2,
      truncated: false,
      tasks: [
        {
          id: "86a",
          custom_id: "AITAI-200",
          name: "Task 86a",
          status: "to do",
          parent: null,
          parent_custom_id: null,
          list: { id: "900", name: "Sprint" },
          assignees: ["Ann"],
          due_date: "2025-11-20 12:00 UTC",
          url: "https://app.clickup.com/t/86a",
        },
        {
          id: "86b",
          custom_id: null,
          name: "Task 86b",
          status: "to do",
          parent: "86a",
          parent_custom_id: "AITAI-200",
          list: null,
          assignees: [],
          due_date: null,
          url: "https://app.clickup.com/t/86b",
        },
      ],
    });
    expect(io.err).toBe("");
  });

  it("stops_at_the_page_cap_and_says_so", async () => {
    vi.stubEnv("CLICKUP_API_TOKEN", "pk_test");
    let next = 0;
    const calls = stubFetch(() => jsonResponse({ tasks: [task(String(next++))], last_page: false }));
    const io = new BufferedOutput();

    expect(await run(["900"], io)).toBe(0);

    expect(calls).toHaveLength(MAX_TASK_PAGES);
    expect(io.out).toContain(`${MAX_TASK_PAGES} tasks in List 900`);
    expect(io.err).toContain(`Stopped after ${MAX_TASK_PAGES} result pages`);
  });

  it("reports_an_empty_list", async () => {
    vi.stubEnv("CLICKUP_API_TOKEN", "pk_test");
    stubFetch(() => jsonResponse({ tasks: [], last_page: true }));
    const io = new BufferedOutput();

    expect(await run(["900", "--closed"], io)).toBe(0);
    expect(io.out).toBe("\x1b[96m->\x1b[0m No tasks in List 900\n");
  });

  it("reports_api_errors_and_bad_input_without_crashing", async () => {
    vi.stubEnv("CLICKUP_API_TOKEN", "pk_test");
    stubFetch(() => jsonResponse({ err: "List not found", ECODE: "SUBCAT_016" }, 404));
    const notFound = new BufferedOutput();
    expect(await run(["900"], notFound)).toBe(1);
    expect(notFound.err).toContain("API error 404 Not Found");
    expect(notFound.err).toContain("List not found");

    const bad = new BufferedOutput();
    expect(await run(["space:77"], bad)).toBe(1);
    expect(bad.err).toContain("CLICKUP_TEAM_ID is required to list a Space by ID.");
  });

  it("shows_help_without_a_location_and_needs_a_token", async () => {
    const help = new BufferedOutput();
    expect(await run([], help)).toBe(0);
    expect(help.out).toContain("usage: clickup-list-tasks");

    const noToken = new BufferedOutput();
    expect(await run(["900"], noToken)).toBe(1);
    expect(noToken.err).toContain("CLICKUP_API_TOKEN is not set.");
  });
});

describe("list_clickup_tasks argv", () => {
  it("maps_arguments_to_flags", () => {
    expect(listTasksArgv({ location: "900" })).toEqual(["--", "900"]);
    expect(listTasksArgv({ location: "space:77", team_id: "9018", include_closed: true, include_subtasks: false, json: true })).toEqual([
      "--team-id",
      "9018",
      "--closed",
      "--no-subtasks",
      "--json",
      "--",
      "space:77",
    ]);
  });
});

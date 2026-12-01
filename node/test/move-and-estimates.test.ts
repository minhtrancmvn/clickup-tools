import fs from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { BufferedOutput } from "../src/common.js";
import { moveTaskArgv } from "../src/mcp-server.js";
import { pickDestinationStatus, run as runMoveTask } from "../src/move-task.js";
import { parseEstimatesByUser, resolveEstimateAssignees, run as runUpdateTask } from "../src/update-task.js";
import { bodyJson, jsonResponse, stubFetch, tempDir, type FetchCall } from "./helpers.js";

const describeCalls = (calls: FetchCall[]) => calls.map((call) => `${call.method} ${call.url}`);

const TASK = {
  id: "86abc",
  custom_id: "IIHF-7",
  team_id: "9018",
  status: { id: "st-prog-a", status: "in progress" },
  list: { id: "900", name: "Sprint 1" },
  assignees: [{ id: 11, username: "Ann", email: "ann@example.com" }, { id: 12, username: "Bo", email: "bo@example.com" }],
};

const LIST = { id: "901", name: "Sprint 2", statuses: [{ id: "st-todo-b", status: "to do" }, { id: "st-prog-b", status: "In Progress" }] };

describe("move task", () => {
  it("keeps_the_status_by_name_or_takes_the_requested_one", () => {
    expect(pickDestinationStatus(LIST, "in progress")).toEqual({ id: "st-prog-b", status: "In Progress" });
    expect(pickDestinationStatus(LIST, "in progress", "TO DO")).toEqual({ id: "st-todo-b", status: "to do" });
    expect(pickDestinationStatus({ ...LIST, statuses: [] }, "anything")).toBeNull();
    expect(() => pickDestinationStatus(LIST, "review")).toThrow("List Sprint 2 has no 'review' status. Pass --status with one of: to do, In Progress");
    expect(() => pickDestinationStatus(LIST, "review", "done")).toThrow("List Sprint 2 has no status 'done'. Available: to do, In Progress");
  });

  it("moves_with_a_status_mapping_through_api_v3", async () => {
    vi.stubEnv("CLICKUP_API_TOKEN", "pk_test");
    vi.stubEnv("CLICKUP_TEAM_ID", "9018");
    const calls = stubFetch((call) => {
      if (call.url.includes("/task/IIHF-7")) return jsonResponse(TASK);
      if (call.url.endsWith("/list/901")) return jsonResponse(LIST);
      return jsonResponse({ data: { task_id: "86abc", new_list_id: "901" } });
    });
    const io = new BufferedOutput();

    expect(await runMoveTask(["IIHF-7", "https://app.clickup.com/9018/v/li/901", "--move-custom-fields"], io)).toBe(0);

    expect(describeCalls(calls)).toEqual([
      "GET https://api.clickup.com/api/v2/task/IIHF-7?custom_task_ids=true&team_id=9018",
      "GET https://api.clickup.com/api/v2/list/901",
      "PUT https://api.clickup.com/api/v3/workspaces/9018/tasks/86abc/home_list/901",
    ]);
    expect(bodyJson(calls[2]!)).toEqual({
      status_mappings: [{ source_status_id: "st-prog-a", destination_status_id: "st-prog-b" }],
      move_custom_fields: true,
    });
    expect(io.out).toContain("Status : in progress -> In Progress");
    expect(io.out).toContain("Task IIHF-7 moved to List Sprint 2");
  });

  it("refuses_to_guess_a_status_and_skips_a_move_to_the_same_list", async () => {
    vi.stubEnv("CLICKUP_API_TOKEN", "pk_test");
    const calls = stubFetch((call) => {
      if (call.url.includes("/task/86abc")) return jsonResponse({ ...TASK, status: { id: "st-rev", status: "review" } });
      return jsonResponse(LIST);
    });

    const refused = new BufferedOutput();
    expect(await runMoveTask(["86abc", "901"], refused)).toBe(1);
    expect(refused.err).toContain("Pass --status with one of: to do, In Progress");
    expect(calls.some((call) => call.method === "PUT")).toBe(false);

    const same = new BufferedOutput();
    expect(await runMoveTask(["86abc", "900"], same)).toBe(0);
    expect(same.out).toContain("already in List Sprint 1");
    expect(calls.some((call) => call.method === "PUT")).toBe(false);

    const missing = new BufferedOutput();
    expect(await runMoveTask(["86abc"], missing)).toBe(2);
    expect(missing.err).toContain("the following arguments are required: LIST");
  });

  it("mcp_argv_ends_options_before_the_ids", () => {
    expect(moveTaskArgv({ task_id: "-x", list: "901", status: "to do", move_custom_fields: true })).toEqual([
      "--status=to do",
      "--move-custom-fields",
      "--",
      "-x",
      "901",
    ]);
  });
});

describe("time_estimate_by_user", () => {
  it("parses_and_matches_assignees_by_name_email_or_id", () => {
    const entries = parseEstimatesByUser("ann=2h, bo@example.com=1h 30m, 12=15m, unassigned=30m");
    expect(entries).toEqual([
      { who: "ann", ms: 7_200_000 },
      { who: "bo@example.com", ms: 5_400_000 },
      { who: "12", ms: 900_000 },
      { who: "unassigned", ms: 1_800_000 },
    ]);
    expect(resolveEstimateAssignees(entries, TASK)).toEqual([
      { assignee: 11, time: 7_200_000 },
      { assignee: 12, time: 5_400_000 },
      { assignee: 12, time: 900_000 },
      { assignee: "unassigned", time: 1_800_000 },
    ]);
    expect(() => resolveEstimateAssignees([{ who: "Cy", ms: 1 }], TASK)).toThrow("Cy is not assigned to this task");
    expect(() => parseEstimatesByUser("Ann 2h")).toThrow('entries look like "Ann=2h"');
    expect(() => parseEstimatesByUser("Ann=soon")).toThrow("time_estimate_by_user for Ann must use hours and/or minutes");
    expect(() => parseEstimatesByUser(Array.from({ length: 11 }, (_, i) => `u${i}=1h`).join(","))).toThrow("at most 10 entries");
  });

  it("patches_the_estimates_after_the_task_update", async () => {
    vi.stubEnv("CLICKUP_API_TOKEN", "pk_test");
    const file = path.join(tempDir(), "t.md");
    fs.writeFileSync(file, "---\nclickup-task-id: 86abc\ntime_estimate_by_user: Ann=2h, unassigned=30m\n---\n# T\n");
    const calls = stubFetch((call) => {
      if (call.method === "GET") return jsonResponse(TASK);
      if (call.method === "PATCH") return jsonResponse({ data: { total_time_estimate: 9_000_000, updated_estimates: {} } });
      return jsonResponse({});
    });
    const io = new BufferedOutput();

    expect(await runUpdateTask([file, "--no-rich-links"], io)).toBe(0);

    expect(describeCalls(calls)).toEqual([
      "PUT https://api.clickup.com/api/v2/task/86abc",
      "GET https://api.clickup.com/api/v2/task/86abc",
      "PATCH https://api.clickup.com/api/v3/workspaces/9018/tasks/86abc/time_estimates_by_user",
    ]);
    expect(bodyJson(calls[2]!)).toEqual([
      { assignee: 11, time: 7_200_000 },
      { assignee: "unassigned", time: 1_800_000 },
    ]);
    expect(io.out).toContain("Time estimates by user set (2); task total 2h 30m");
    expect(io.out).toContain("time_estimate_by_user=Ann=2h, unassigned=30m");
  });
});

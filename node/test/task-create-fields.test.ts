import fs from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { BufferedOutput } from "../src/common.js";
import { runPullTask } from "../src/pull.js";
import { customFieldEntry, parseCreateExtras, run as runUpdateTask } from "../src/update-task.js";
import { bodyJson, jsonResponse, stubFetch, tempDir, type FetchCall } from "./helpers.js";

function writeFile(name: string, content: string): string {
  const file = path.join(tempDir(), name);
  fs.writeFileSync(file, content);
  return file;
}

const describeCalls = (calls: FetchCall[]) => calls.map((call) => `${call.method} ${call.url}`);

const LIST_FIELDS = {
  fields: [
    { id: "f-sev", name: "Severity", type: "drop_down", type_config: { options: [{ id: "o-high", name: "High" }, { id: "o-low", name: "Low" }] } },
    { id: "f-lab", name: "Areas", type: "labels", type_config: { options: [{ id: "l-ui", label: "UI" }, { id: "l-api", label: "API" }] } },
    { id: "f-due", name: "Review by", type: "date" },
    { id: "f-num", name: "Count", type: "number" },
    { id: "f-ok", name: "Signed off", type: "checkbox" },
    { id: "f-usr", name: "Owner", type: "users" },
  ],
};

function clickup(call: FetchCall): Response {
  if (call.url.endsWith("/team/9018/custom_item")) return jsonResponse({ custom_items: [{ id: 1001, name: "Bug" }] });
  if (call.url.includes("/group?team_id=9018")) return jsonResponse({ groups: [{ id: "g-1", name: "Design", handle: "design" }, { id: "g-2", name: "QA Team", handle: "qa" }] });
  if (call.url.endsWith("/list/900/field")) return jsonResponse(LIST_FIELDS);
  if (call.method === "GET" && call.url.includes("/task/IIHF-12")) return jsonResponse({ id: "86link" });
  if (call.method === "POST" && call.url.endsWith("/list/900/task")) return jsonResponse({ id: "86new", custom_id: "IIHF-90", team_id: "9018" });
  return jsonResponse({});
}

describe("create-only front matter", () => {
  it("parses_lists_fields_and_booleans", () => {
    expect(
      parseCreateExtras({ tags: " a, b ,, ", group_assignees: "Design", "field.Severity": "High", "field.Empty": " ", check_required_custom_fields: "yes" }),
    ).toEqual({ tags: ["a", "b"], linksTo: "", groupAssignees: ["Design"], fields: [["Severity", "High"]], checkRequired: true });
    expect(() => parseCreateExtras({ check_required_custom_fields: "maybe" })).toThrow("must be true or false");
    expect(() => parseCreateExtras({ "field.": "x" })).toThrow("need a name");
  });

  it("converts_values_by_custom_field_type", () => {
    const [sev, labels, date, num, check, users] = LIST_FIELDS.fields;
    expect(customFieldEntry(sev!, "high")).toEqual({ value: "o-high" });
    expect(customFieldEntry(labels!, "UI, api")).toEqual({ value: ["l-ui", "l-api"] });
    expect(customFieldEntry(date!, "2026-11-20 14:00")).toEqual({ value: new Date(2026, 10, 20, 14, 0).getTime(), value_options: { time: true } });
    expect(customFieldEntry(num!, "-2.5")).toEqual({ value: -2.5 });
    expect(customFieldEntry(check!, "no")).toEqual({ value: false });
    expect(() => customFieldEntry(sev!, "Medium")).toThrow("field.Severity has no option 'Medium'. Options: High, Low");
    expect(() => customFieldEntry(num!, "many")).toThrow("field.Count must be a number");
    expect(() => customFieldEntry(users!, "Ann")).toThrow("field.Owner is a users Custom Field, which front matter cannot set.");
  });

  it("creates_the_task_with_resolved_type_tags_link_groups_and_fields", async () => {
    vi.stubEnv("CLICKUP_API_TOKEN", "pk_test");
    vi.stubEnv("CLICKUP_TEAM_ID", "9018");
    const file = writeFile(
      "new.md",
      [
        "---",
        "clickup-list: 900",
        "task_type: bug",
        "tags: frontend, regression",
        "links_to: IIHF-12",
        "group_assignees: @qa, Design",
        "field.Severity: High",
        "field.areas: UI, API",
        "field.Review by: 2026-11-20",
        "check_required_custom_fields: true",
        "---",
        "# New bug",
        "",
        "Steps",
        "",
      ].join("\n"),
    );
    const calls = stubFetch(clickup);
    const io = new BufferedOutput();

    expect(await runUpdateTask([file, "--no-rich-links"], io)).toBe(0);

    const post = calls.find((call) => call.method === "POST")!;
    expect(bodyJson(post)).toEqual({
      name: "New bug",
      tags: ["frontend", "regression"],
      links_to: "86link",
      group_assignees: ["g-2", "g-1"],
      custom_fields: [
        { id: "f-sev", value: "o-high" },
        { id: "f-lab", value: ["l-ui", "l-api"] },
        { id: "f-due", value: new Date(2026, 10, 20).getTime(), value_options: { time: false } },
      ],
      check_required_custom_fields: true,
      custom_item_id: 1001,
    });
    const put = calls.find((call) => call.method === "PUT")!;
    expect(put.url).toBe("https://api.clickup.com/api/v2/task/86new");
    expect(bodyJson(put)).toMatchObject({ custom_item_id: 1001 });
    expect(bodyJson(put)).not.toHaveProperty("tags");
    expect(io.out).toContain("Created with: tags=frontend, regression  links_to=IIHF-12  group_assignees=@qa, Design");
    expect(io.out).not.toContain("only apply when a task is created");
  });

  it("fails_before_creating_when_a_name_does_not_resolve", async () => {
    vi.stubEnv("CLICKUP_API_TOKEN", "pk_test");
    vi.stubEnv("CLICKUP_TEAM_ID", "9018");
    for (const [line, message] of [
      ["field.Missing: x", "No Custom Field named 'Missing' on List 900. Available: Severity, Areas"],
      ["group_assignees: Ops", "Unknown User Group 'Ops' in group_assignees. Available: Design, QA Team"],
      ["task_type: Epic", "Unknown task_type 'Epic'. Available: Task, Bug"],
    ] as const) {
      const file = writeFile("bad.md", `---\nclickup-list: 900\n${line}\n---\n# Bad\n`);
      const calls = stubFetch(clickup);
      const io = new BufferedOutput();
      expect(await runUpdateTask([file, "--no-rich-links"], io)).toBe(1);
      expect(io.err).toContain(message);
      expect(calls.some((call) => call.method === "POST")).toBe(false);
      expect(fs.readFileSync(file, "utf8")).not.toContain("clickup-task-id");
    }
  });

  it("notes_create_only_keys_on_an_existing_task_and_sets_a_numeric_type", async () => {
    vi.stubEnv("CLICKUP_API_TOKEN", "pk_test");
    const file = writeFile("old.md", "---\nclickup-task-id: 86abc\ntask_type: 1001\ntags: x\nfield.Severity: High\n---\n# Old\n\nBody\n");
    const calls = stubFetch(() => jsonResponse({}));
    const io = new BufferedOutput();

    expect(await runUpdateTask([file, "--no-rich-links"], io)).toBe(0);

    expect(describeCalls(calls)).toEqual(["PUT https://api.clickup.com/api/v2/task/86abc"]);
    expect(bodyJson(calls[0]!)).toEqual({ markdown_content: "Body\n", name: "Old", custom_item_id: 1001 });
    expect(io.out).toContain("Note        : tags, field.Severity only apply when a task is created; left unchanged");
    expect(io.out).toContain("task_type=1001");
  });

  it("looks_up_the_workspace_from_the_task_when_no_team_id_is_set", async () => {
    vi.stubEnv("CLICKUP_API_TOKEN", "pk_test");
    const file = writeFile("t.md", "---\nclickup-task-id: 86abc\ntask_type: Bug\n---\n# T\n");
    const calls = stubFetch((call) => (call.method === "GET" && call.url.endsWith("/task/86abc") ? jsonResponse({ id: "86abc", team_id: "9018" }) : clickup(call)));

    expect(await runUpdateTask([file, "--no-rich-links"], new BufferedOutput())).toBe(0);

    expect(describeCalls(calls)).toEqual([
      "GET https://api.clickup.com/api/v2/task/86abc",
      "GET https://api.clickup.com/api/v2/team/9018/custom_item",
      "PUT https://api.clickup.com/api/v2/task/86abc",
    ]);
    expect(bodyJson(calls[2]!)).toMatchObject({ custom_item_id: 1001 });
  });
});

describe("pull: task_type", () => {
  it("writes_the_type_name_and_leaves_out_the_default", async () => {
    vi.stubEnv("CLICKUP_API_TOKEN", "pk_test");
    let task: Record<string, unknown> = { id: "86abc", name: "T", team_id: "9018", custom_item_id: 1001, custom_fields: [] };
    stubFetch((call) => (call.url.includes("/task/86abc") ? jsonResponse(task) : clickup(call)));

    const typed = new BufferedOutput();
    expect(await runPullTask(["86abc"], typed)).toBe(0);
    expect(typed.out).toContain("clickup-task-id: 86abc\ntask_type: Bug\n");

    task = { ...task, custom_item_id: 0 };
    const plain = new BufferedOutput();
    expect(await runPullTask(["86abc"], plain)).toBe(0);
    expect(plain.out).not.toContain("task_type");
  });
});

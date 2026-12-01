import { describe, expect, it, vi } from "vitest";

import { BufferedOutput } from "../src/common.js";
import { run as runComment } from "../src/comment.js";
import { commentArgv, editCommentArgv } from "../src/mcp-server.js";
import { bodyJson, jsonResponse, stubFetch } from "./helpers.js";

describe("comment: resolve and assign", () => {
  it("sends_resolved_and_assignee_only_when_asked", async () => {
    vi.stubEnv("CLICKUP_API_TOKEN", "pk_test");
    const calls = stubFetch(() => jsonResponse({}));

    const plain = new BufferedOutput();
    expect(await runComment(["--edit", "5", "--text", "hi"], plain)).toBe(0);
    expect(Object.keys(bodyJson(calls[0]!) as object)).toEqual(["comment"]);

    const resolve = new BufferedOutput();
    expect(await runComment(["--edit", "5", "--text", "hi", "--resolve", "--assignee", "183"], resolve)).toBe(0);
    expect(bodyJson(calls[1]!)).toMatchObject({ comment: [{ text: "hi" }, { text: "\n" }], resolved: true, assignee: 183 });
    expect(bodyJson(calls[1]!)).not.toHaveProperty("comment_text");
    expect(resolve.out).toContain("Comment 5 updated (resolved, assigned to 183)");

    expect(await runComment(["--edit", "5", "--text", "hi", "--unresolve"], new BufferedOutput())).toBe(0);
    expect(bodyJson(calls[2]!)).toMatchObject({ resolved: false });
    expect(bodyJson(calls[2]!)).not.toHaveProperty("assignee");
  });

  it("changes_only_the_state_when_no_text_is_given", async () => {
    vi.stubEnv("CLICKUP_API_TOKEN", "pk_test");
    const calls = stubFetch(() => jsonResponse({}));

    const resolve = new BufferedOutput();
    expect(await runComment(["--edit", "5", "--resolve"], resolve)).toBe(0);
    expect(bodyJson(calls[0]!)).toEqual({ resolved: true });
    expect(resolve.out).toContain("Comment 5 updated (text kept, resolved)");

    expect(await runComment(["--edit", "5", "--assignee", "42"], new BufferedOutput())).toBe(0);
    expect(bodyJson(calls[1]!)).toEqual({ assignee: 42 });

    const help = new BufferedOutput();
    expect(await runComment(["--edit", "5"], help)).toBe(0);
    expect(help.out).toContain("usage: clickup-comment");
    expect(calls).toHaveLength(2);
  });

  it("assigns_a_new_comment", async () => {
    vi.stubEnv("CLICKUP_API_TOKEN", "pk_test");
    const calls = stubFetch(() => jsonResponse({ id: "9" }));
    expect(await runComment(["t1", "--text", "please check", "--assignee", "42"], new BufferedOutput())).toBe(0);
    expect(bodyJson(calls[0]!)).toMatchObject({ notify_all: false, assignee: 42 });
  });

  it("rejects_bad_combinations_before_any_request", async () => {
    vi.stubEnv("CLICKUP_API_TOKEN", "pk_test");
    const calls = stubFetch(() => jsonResponse({}));

    const both = new BufferedOutput();
    expect(await runComment(["--edit", "5", "--text", "hi", "--resolve", "--unresolve"], both)).toBe(2);
    expect(both.err).toContain("argument --unresolve: not allowed with argument --resolve");

    const noEdit = new BufferedOutput();
    expect(await runComment(["t1", "--text", "hi", "--resolve"], noEdit)).toBe(2);
    expect(noEdit.err).toContain("argument --resolve: only allowed with argument --edit");

    const badUser = new BufferedOutput();
    expect(await runComment(["--edit", "5", "--text", "hi", "--assignee", "ann"], badUser)).toBe(1);
    expect(badUser.err).toContain("Invalid user ID");
    expect(calls).toHaveLength(0);
  });

  it("mcp_argv_maps_resolved_and_assignee", () => {
    expect(editCommentArgv({ comment_id: "5", text: "x", resolved: true, assignee: "7" })).toEqual(["--edit=5", "--text=x", "--resolve", "--assignee=7"]);
    expect(editCommentArgv({ comment_id: "5", text: "x", resolved: false })).toEqual(["--edit=5", "--text=x", "--unresolve"]);
    expect(editCommentArgv({ comment_id: "5", text: "x" })).toEqual(["--edit=5", "--text=x"]);
    expect(commentArgv({ task_id: "t1", text: "x", assignee: "7" })).toEqual(["t1", "--text=x", "--assignee=7"]);
  });
});

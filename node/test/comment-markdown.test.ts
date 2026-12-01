import { describe, expect, it, vi } from "vitest";

import { commentToMarkdown } from "../src/comment-markdown.js";
import { markdownToComment } from "../src/comment.js";
import { BufferedOutput } from "../src/common.js";
import { run as runReadTask } from "../src/read-task.js";
import { jsonResponse, stubFetch } from "./helpers.js";

describe("commentToMarkdown", () => {
  it("round_trips_what_markdownToComment_posts", () => {
    const markdown = [
      "Deployed to **staging**, see [the run](https://ci.example/1) and `make test`.",
      "*Note*: ~~old~~ is gone",
      "- first",
      "  - nested",
      "- [ ] todo",
      "- [x] done",
      "1. one",
      "2. two",
      "  1. two-a",
      "3. three",
      "```",
      "npm ci",
      "npm test",
      "```",
      "Last line",
    ].join("\n");
    // markdownToComment has no strike support, so compare without that line's markers.
    const posted = markdownToComment(markdown.replace("~~old~~", "old"));
    expect(commentToMarkdown(posted)).toBe(markdown.replace("~~old~~", "old"));
  });

  it("renders_mentions_emoji_strike_headers_and_quotes", () => {
    const ops = [
      { text: "Hi " },
      { type: "tag", user: { id: 7, username: "Ann" } },
      { text: " " },
      { text: "U0001F60A", type: "emoticon", emoticon: { code: "1f60a" } },
      { text: " " },
      { text: "gone", attributes: { strike: true } },
      { text: "\n" },
      { text: "Title" },
      { text: "\n", attributes: { header: 2 } },
      { text: "quoted" },
      { text: "\n", attributes: { blockquote: true } },
    ];
    expect(commentToMarkdown(ops)).toBe("Hi @Ann 😊 ~~gone~~\n## Title\n> quoted");
  });

  it("keeps_spaces_outside_markers_and_splits_multi_line_runs", () => {
    expect(commentToMarkdown([{ text: "a " }, { text: " bold ", attributes: { bold: true } }, { text: "b\nc\n" }])).toBe("a  **bold** b\nc");
    expect(commentToMarkdown([{ text: "  ", attributes: { bold: true } }])).toBe("");
  });

  it("falls_back_to_op_text_for_unknown_types_and_bad_emoji_codes", () => {
    expect(commentToMarkdown([{ type: "task_mention", text: "IIHF-1" }, { type: "emoticon", text: ":x:", emoticon: { code: "zz" } }])).toBe("IIHF-1:x:");
  });
});

describe("read-task: comments as Markdown", () => {
  it("prints_multi_line_comments_indented_under_their_entry", async () => {
    vi.stubEnv("CLICKUP_API_TOKEN", "pk_test");
    stubFetch((call) => {
      if (call.url.includes("/comment")) {
        return jsonResponse({
          comments: [
            {
              id: "1",
              comment_text: "Steps\nfirst",
              comment: [{ text: "Steps" }, { text: "\n" }, { text: "first" }, { text: "\n", attributes: { list: { list: "bullet" } } }],
              user: { username: "Ann" },
              date: "1700000000000",
            },
          ],
        });
      }
      if (call.url.endsWith("/time")) return jsonResponse({ data: [] });
      if (call.url.includes("time_in_status")) return jsonResponse({});
      return jsonResponse({ id: "abc", name: "T", custom_fields: [] });
    });
    const io = new BufferedOutput();

    expect(await runReadTask(["abc", "--include-comments"], io)).toBe(0);

    expect(io.out).toContain("  - 2023-11-14 22:13 UTC  Ann  Steps\n    - first\n");
  });
});

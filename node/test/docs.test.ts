import fs from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { BufferedOutput } from "../src/common.js";
import { findPageByName, pageFileName, flattenPages, parseDocLocation, slugify, type DocPage } from "../src/docs.js";
import { run as runFindDocs } from "../src/find-docs.js";
import { findDocsArgv, pullPageArgv } from "../src/mcp-server.js";
import { runPullPage } from "../src/pull.js";
import { parseFrontMatter, run as runUpdatePage } from "../src/update-page.js";
import { bodyJson, jsonResponse, stubFetch, tempDir, type FetchCall } from "./helpers.js";

const describeCalls = (calls: FetchCall[]) => calls.map((call) => `${call.method} ${call.url}`);
const DOC_URL = "https://app.clickup.com/9018/v/dc/doc1";

const PAGES = [
  { id: "p1", name: "Intro", content: "Hello\n", pages: [] },
  {
    id: "p2",
    name: "Setup",
    sub_title: "How to start",
    content: "Steps\n",
    pages: [
      { id: "p21", name: "Install", content: "npm i\n", pages: [] },
      { id: "p22", name: "Notes", content: "x\n", pages: [] },
    ],
  },
  { id: "p3", name: "Notes", content: "Top notes\n", pages: [] },
];

const tree = (pages: typeof PAGES): DocPage[] =>
  pages.map((page) => ({
    id: page.id,
    name: page.name,
    subTitle: "",
    content: page.content,
    status: "active" as const,
    pages: tree(page.pages as typeof PAGES),
  }));

describe("docs helpers", () => {
  it("flattens_finds_and_names_pages", () => {
    const pages = tree(PAGES);
    expect(flattenPages(pages).map((placed) => placed.path.join(" / "))).toEqual(["Intro", "Setup", "Setup / Install", "Setup / Notes", "Notes"]);
    expect(findPageByName(pages, "install").id).toBe("p21");
    expect(findPageByName(pages, "Setup / Notes").id).toBe("p22");
    expect(findPageByName(pages, "setup/install").id).toBe("p21");
    expect(findPageByName([{ id: "q", name: "Q1/Q2", subTitle: "", content: "", status: "active", pages: [] }], "q1/q2").id).toBe("q");
    expect(() => findPageByName(pages, "Notes")).toThrow("Several pages are named 'Notes': Setup / Notes, Notes.");
    expect(() => findPageByName(pages, "FAQ")).toThrow("No page named 'FAQ' in this Doc.");
    expect(flattenPages(pages).map(pageFileName)).toEqual(["01-intro.md", "02-00-setup.md", "02-01-install.md", "02-02-notes.md", "03-notes.md"]);
    expect(slugify("Café: Q&A — 2026!")).toBe("cafe-q-a-2026");
    expect(slugify("???")).toBe("page");
  });

  it("parses_doc_locations", () => {
    expect(parseDocLocation("https://app.clickup.com/9018/v/li/900", "")).toEqual({ workspaceId: "9018", kind: "list", id: "900" });
    expect(parseDocLocation("https://app.clickup.com/9018/v/f/55/77", "")).toEqual({ workspaceId: "9018", kind: "folder", id: "55" });
    expect(parseDocLocation("https://app.clickup.com/9018/v/o/s/77", "")).toEqual({ workspaceId: "9018", kind: "space", id: "77" });
    expect(parseDocLocation("Space: 77", "9018")).toEqual({ workspaceId: "9018", kind: "space", id: "77" });
    expect(parseDocLocation("workspace", "9018")).toEqual({ workspaceId: "9018", kind: "workspace", id: "9018" });
    expect(() => parseDocLocation("list:900", "")).toThrow("CLICKUP_TEAM_ID");
    expect(() => parseDocLocation("somewhere", "9018")).toThrow("Cannot parse clickup-location");
  });
});

describe("pull-page with a Doc URL", () => {
  it("lists_the_page_tree", async () => {
    vi.stubEnv("CLICKUP_API_TOKEN", "pk_test");
    const calls = stubFetch(() => jsonResponse(PAGES));
    const io = new BufferedOutput();

    expect(await runPullPage([DOC_URL], io)).toBe(0);

    expect(describeCalls(calls)).toEqual(["GET https://api.clickup.com/api/v3/workspaces/9018/docs/doc1/page_listing?max_page_depth=-1"]);
    expect(io.out).toBe(
      [
        "- Intro  https://app.clickup.com/9018/v/dc/doc1/p1",
        "- Setup  https://app.clickup.com/9018/v/dc/doc1/p2",
        "  - Install  https://app.clickup.com/9018/v/dc/doc1/p21",
        "  - Notes  https://app.clickup.com/9018/v/dc/doc1/p22",
        "- Notes  https://app.clickup.com/9018/v/dc/doc1/p3",
        "",
      ].join("\n"),
    );
  });

  it("pulls_one_page_by_name", async () => {
    vi.stubEnv("CLICKUP_API_TOKEN", "pk_test");
    const calls = stubFetch((call) => (call.url.includes("page_listing") ? jsonResponse(PAGES) : jsonResponse({ id: "p21", name: "Install", content: "npm i\n" })));
    const io = new BufferedOutput();

    expect(await runPullPage([DOC_URL, "--page", "Setup / Install"], io)).toBe(0);

    expect(calls[1]!.url).toBe("https://api.clickup.com/api/v3/workspaces/9018/docs/doc1/pages/p21?content_format=text%2Fmd");
    expect(io.out).toContain("clickup-page: https://app.clickup.com/9018/v/dc/doc1/p21\nstatus: active\n---\n\n# Install\n\nnpm i\n");
  });

  it("writes_every_page_into_a_directory_and_refuses_to_overwrite", async () => {
    vi.stubEnv("CLICKUP_API_TOKEN", "pk_test");
    const calls = stubFetch(() => jsonResponse(PAGES));
    const dir = path.join(tempDir(), "handbook");
    const io = new BufferedOutput();

    expect(await runPullPage([DOC_URL, "--dir", dir], io)).toBe(0);

    expect(describeCalls(calls)).toEqual(["GET https://api.clickup.com/api/v3/workspaces/9018/docs/doc1/pages?max_page_depth=-1&content_format=text%2Fmd"]);
    // Sorted file names follow Doc order: a parent before its subpages.
    expect(fs.readdirSync(dir).sort()).toEqual(["01-intro.md", "02-00-setup.md", "02-01-install.md", "02-02-notes.md", "03-notes.md"]);
    const [metadata, body] = parseFrontMatter(fs.readFileSync(path.join(dir, "02-00-setup.md"), "utf8"));
    expect(metadata).toEqual({ "clickup-page": "https://app.clickup.com/9018/v/dc/doc1/p2", subtitle: "How to start", status: "active" });
    expect(body).toBe("\n# Setup\n\nSteps\n");
    expect(io.out).toContain("Pulled : 5 pages into");

    const again = new BufferedOutput();
    expect(await runPullPage([DOC_URL, "--dir", dir], again)).toBe(1);
    expect(again.err).toContain("already exist. Pass --force to overwrite.");
    expect(await runPullPage([DOC_URL, "--dir", dir, "--force"], new BufferedOutput())).toBe(0);
  });

  it("writes_each_page_status_and_skips_deleted_pages", async () => {
    vi.stubEnv("CLICKUP_API_TOKEN", "pk_test");
    stubFetch(() =>
      jsonResponse([
        { id: "p1", name: "Live", content: "a\n", archived: false, deleted: false, pages: [] },
        { id: "p2", name: "Old", content: "b\n", archived: true, pages: [{ id: "p21", name: "Gone", content: "c\n", archived: true, deleted: true, pages: [] }] },
      ]),
    );
    const dir = path.join(tempDir(), "doc");

    expect(await runPullPage([DOC_URL, "--dir", dir], new BufferedOutput())).toBe(0);

    const statuses = fs
      .readdirSync(dir)
      .sort()
      .map((file) => `${file}=${parseFrontMatter(fs.readFileSync(path.join(dir, file), "utf8"))[0].status}`);
    // "Gone" is deleted, so "Old" has no subpages left and needs no 00 slot.
    expect(statuses).toEqual(["01-live.md=active", "02-old.md=archived"]);
  });

  it("rejects_option_mixes_before_any_request", async () => {
    vi.stubEnv("CLICKUP_API_TOKEN", "pk_test");
    const calls = stubFetch(() => jsonResponse(PAGES));
    for (const [argv, message] of [
      [[`${DOC_URL}/p1`, "--page", "Intro"], "already names a page"],
      [[DOC_URL, "--page", "Intro", "--dir", "d"], "use one of them"],
      [[DOC_URL, "-o", "x.md"], "needs --page NAME"],
      [[DOC_URL, "--dir", "d", "-o", "x.md"], "--output writes one page"],
    ] as const) {
      const io = new BufferedOutput();
      expect(await runPullPage([...argv], io)).toBe(1);
      expect(io.err).toContain(message);
    }
    expect(calls).toHaveLength(0);
  });

  it("mcp_argv_maps_page_name_and_dir", () => {
    expect(pullPageArgv({ page_url: DOC_URL, page_name: "-Odd", file_path: "a.md" })).toEqual([DOC_URL, "--output", "a.md", "--page=-Odd"]);
    expect(pullPageArgv({ page_url: DOC_URL, dir_path: "out", overwrite: true })).toEqual([DOC_URL, "--force", "--dir", "out"]);
  });
});

describe("find docs", () => {
  it("pages_through_results_and_filters_by_name", async () => {
    vi.stubEnv("CLICKUP_API_TOKEN", "pk_test");
    vi.stubEnv("CLICKUP_TEAM_ID", "9018");
    const calls = stubFetch((call) =>
      call.url.includes("cursor=c2")
        ? jsonResponse({ docs: [{ id: "d3", name: "Team Handbook v2", parent: { id: "77", type: 4 } }], next_cursor: "" })
        : jsonResponse({
            docs: [
              { id: "d1", name: "Handbook", parent: { id: "900", type: 6 } },
              { id: "d2", name: "Roadmap", parent: { id: "9018", type: 12 } },
              { id: "d4", name: "Old handbook", parent: { id: "900", type: 6 }, archived: true },
              { id: "d5", name: "Gone handbook", deleted: true },
            ],
            next_cursor: "c2",
          }),
    );
    const io = new BufferedOutput();

    expect(await runFindDocs(["HANDBOOK"], io)).toBe(0);

    expect(describeCalls(calls)).toEqual([
      "GET https://api.clickup.com/api/v3/workspaces/9018/docs",
      "GET https://api.clickup.com/api/v3/workspaces/9018/docs?cursor=c2",
    ]);
    expect(io.out).toBe(
      "https://app.clickup.com/9018/v/dc/d1\tHandbook\tList 900\nhttps://app.clickup.com/9018/v/dc/d3\tTeam Handbook v2\tSpace 77\n",
    );
  });

  it("needs_a_workspace_and_maps_mcp_args", async () => {
    vi.stubEnv("CLICKUP_API_TOKEN", "pk_test");
    const io = new BufferedOutput();
    expect(await runFindDocs(["x"], io)).toBe(1);
    expect(io.err).toContain("CLICKUP_TEAM_ID is required");
    expect(findDocsArgv({ name: "-x", include_archived: true })).toEqual(["--archived", "--", "-x"]);
  });
});

describe("update-page: create a Doc from clickup-location", () => {
  it("creates_the_doc_then_its_first_page_and_records_both", async () => {
    vi.stubEnv("CLICKUP_API_TOKEN", "pk_test");
    const file = path.join(tempDir(), "doc.md");
    fs.writeFileSync(file, "---\nclickup-location: https://app.clickup.com/9018/v/li/900\n---\n# Handbook\n\nWelcome\n");
    const calls = stubFetch((call) => (call.url.endsWith("/docs") ? jsonResponse({ id: "doc9" }) : jsonResponse({ id: "page9" })));
    const io = new BufferedOutput();

    expect(await runUpdatePage([file, "--no-open", "--no-rich-links"], io)).toBe(0);

    expect(describeCalls(calls)).toEqual([
      "POST https://api.clickup.com/api/v3/workspaces/9018/docs",
      "POST https://api.clickup.com/api/v3/workspaces/9018/docs/doc9/pages",
    ]);
    expect(bodyJson(calls[0]!)).toEqual({ name: "Handbook", parent: { id: "900", type: 6 }, create_page: false });
    expect(bodyJson(calls[1]!)).toEqual({ name: "Handbook", content: "Welcome\n", content_format: "text/md" });
    const [metadata] = parseFrontMatter(fs.readFileSync(file, "utf8"));
    expect(metadata["clickup-doc"]).toBe("https://app.clickup.com/9018/v/dc/doc9");
    expect(metadata["clickup-page"]).toBe("https://app.clickup.com/9018/v/dc/doc9/page9");
    expect(io.out).toContain("Doc and page created");
  });

  it("adds_the_page_to_the_recorded_doc_when_page_creation_failed_before", async () => {
    vi.stubEnv("CLICKUP_API_TOKEN", "pk_test");
    const file = path.join(tempDir(), "doc.md");
    fs.writeFileSync(file, "---\nclickup-location: list:900\nclickup-team-id: 9018\n---\n# Handbook\n");
    let failPage = true;
    const calls = stubFetch((call) => {
      if (call.url.endsWith("/docs")) return jsonResponse({ id: "doc9" });
      if (failPage) {
        failPage = false;
        return jsonResponse({ err: "boom" }, 500);
      }
      return jsonResponse({ id: "page9" });
    });

    expect(await runUpdatePage([file, "--no-open", "--no-rich-links"], new BufferedOutput())).toBe(1);
    expect(parseFrontMatter(fs.readFileSync(file, "utf8"))[0]["clickup-doc"]).toBe("https://app.clickup.com/9018/v/dc/doc9");

    expect(await runUpdatePage([file, "--no-open", "--no-rich-links"], new BufferedOutput())).toBe(0);
    expect(describeCalls(calls).filter((call) => call.endsWith("/docs"))).toHaveLength(1);
  });
});

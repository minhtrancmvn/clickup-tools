/** ClickUp Docs API v3 helpers: page trees, Doc search and Doc creation. */

import { ValueError, httpRequest, isDict, parseJson, pyRepr, pyUrlencode } from "./common.js";

type Json = Record<string, unknown>;

/** A page's `status` front matter value: active or archived. */
export type PageStatus = "active" | "archived";

/** The status of a page record from its archived flag. */
export function pageStatus(record: unknown): PageStatus {
  return isDict(record) && record.archived === true ? "archived" : "active";
}

/** Whether ClickUp reports a page record as deleted (in the trash). */
export function isDeletedPage(record: unknown): boolean {
  return isDict(record) && record.deleted === true;
}

/**
 * The `archived` value to send for a `status` front matter value: false for
 * active (or enabled), true for archived, null when status is empty. Throws
 * ValueError for any other value.
 */
export function archivedFromStatus(value: string): boolean | null {
  const status = value.trim().toLowerCase();
  if (!status) return null;
  if (status === "active" || status === "enabled") return false;
  if (status === "archived") return true;
  throw new ValueError(`Unknown page status ${pyRepr(value)}. Use active (or enabled) or archived.`);
}

/**
 * A page in a Doc, with its subpages. Content is "" and status is always
 * active when fetched from the page listing, which leaves both out. Deleted
 * pages are left out of the tree.
 */
export interface DocPage {
  id: string;
  name: string;
  subTitle: string;
  content: string;
  status: PageStatus;
  pages: DocPage[];
}

function text(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number") return String(value);
  return "";
}

function headers(apiToken: string, withBody = false): Record<string, string> {
  return withBody
    ? { Authorization: apiToken, "Content-Type": "application/json", Accept: "application/json" }
    : { Authorization: apiToken, Accept: "application/json" };
}

/** Build a canonical ClickUp Doc URL. */
export function buildDocUrl(workspaceId: string, docId: string): string {
  return `https://app.clickup.com/${workspaceId}/v/dc/${docId}`;
}

function toPages(value: unknown): DocPage[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isDict).filter((page) => !isDeletedPage(page)).map((page) => ({
    id: text(page.id),
    name: text(page.name) || "Untitled",
    subTitle: text(page.sub_title),
    content: typeof page.content === "string" ? page.content : "",
    status: pageStatus(page),
    pages: toPages(page.pages),
  }));
}

/**
 * Fetch every page of a Doc, nested. With content, the pages endpoint returns
 * the Markdown of every page in one request; without, the lighter page listing.
 */
export async function getDocPages(
  workspaceId: string,
  docId: string,
  apiToken: string,
  { content = false }: { content?: boolean } = {},
): Promise<DocPage[]> {
  const base = `https://api.clickup.com/api/v3/workspaces/${encodeURIComponent(workspaceId)}/docs/${encodeURIComponent(docId)}`;
  const url = content
    ? `${base}/pages?${pyUrlencode({ max_page_depth: "-1", content_format: "text/md" })}`
    : `${base}/page_listing?${pyUrlencode({ max_page_depth: "-1" })}`;
  const body = await httpRequest(url, { headers: headers(apiToken), timeoutMs: 30_000 });
  const payload = parseJson(body);
  // Documented as a bare array; accept a wrapped one too.
  return toPages(Array.isArray(payload) ? payload : isDict(payload) ? (payload.pages ?? payload.data) : []);
}

/** A page with its position in the tree: path of names from the root, and its index path (1-based). */
export interface PlacedPage {
  page: DocPage;
  path: string[];
  position: number[];
}

/** Flatten a page tree in reading order (each page before its subpages). */
export function flattenPages(pages: DocPage[], path: string[] = [], position: number[] = []): PlacedPage[] {
  return pages.flatMap((page, index) => {
    const placed = { page, path: [...path, page.name], position: [...position, index + 1] };
    return [placed, ...flattenPages(page.pages, placed.path, placed.position)];
  });
}

/** Find a page by name (case-insensitive) or by "Parent / Child" path; throws ValueError when none or several match. */
export function findPageByName(pages: DocPage[], name: string): DocPage {
  const all = flattenPages(pages);
  // "Parent / Child" is a path; anything else is a name, which may be ambiguous.
  const isPath = name.includes("/");
  const wanted = isPath ? name.split("/").map((part) => part.trim().toLowerCase()).join(" / ") : name.trim().toLowerCase();
  let matches = all.filter((placed) => (isPath ? placed.path.join(" / ") : placed.page.name).toLowerCase() === wanted);
  // A page may itself be named "Q1/Q2".
  if (isPath && !matches.length) matches = all.filter((placed) => placed.page.name.toLowerCase() === name.trim().toLowerCase());
  if (matches.length === 1) return matches[0]!.page;
  if (!matches.length) {
    const names = all.map((placed) => placed.path.join(" / ")).join(", ") || "none";
    throw new ValueError(`No page named ${pyRepr(name)} in this Doc. Pages: ${names}`);
  }
  const paths = matches.map((placed) => placed.path.join(" / ")).join(", ");
  throw new ValueError(`Several pages are named ${pyRepr(name)}: ${paths}. Use the full "Parent / Child" path or the page URL.`);
}

/** A file-name-safe slug of a page name. */
export function slugify(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return slug || "page";
}

/**
 * File name for a page: its tree position then a slug, so files sort in Doc
 * order. A page with subpages gets a "00" slot (02-00-setup.md) so it sorts
 * before them (02-01-install.md); a bare slug would sort after, as letters
 * come after digits.
 */
export function pageFileName(placed: PlacedPage): string {
  const position = placed.position.map((index) => String(index).padStart(2, "0"));
  if (placed.page.pages.length) position.push("00");
  return `${position.join("-")}-${slugify(placed.page.name)}.md`;
}

/** Parent types the Create Doc endpoint accepts. */
export const LOCATION_TYPES = { space: 4, folder: 5, list: 6, workspace: 12 } as const;
export type LocationKind = keyof typeof LOCATION_TYPES;

/** Where a new Doc is created. */
export interface DocLocation {
  workspaceId: string;
  kind: LocationKind;
  id: string;
}

/** List, Folder and Space URL patterns: group 1 is the Workspace ID, group 2 the location ID. */
export const LOCATION_URL_PATTERNS: Array<[RegExp, LocationKind]> = [
  [/app\.clickup\.com\/(\d+)\/v\/li\/(\d+)/, "list"],
  [/app\.clickup\.com\/(\d+)\/v\/l\/\d+-(\d+)-\d+/, "list"],
  [/app\.clickup\.com\/(\d+)\/v\/f\/(\d+)/, "folder"],
  [/app\.clickup\.com\/(\d+)\/v\/(?:o\/)?s\/(\d+)/, "space"],
];

/**
 * Parse clickup-location: a Space, Folder or List URL, `space:ID`, `folder:ID`,
 * `list:ID`, or `workspace`. Throws ValueError.
 */
export function parseDocLocation(value: string, defaultWorkspaceId: string): DocLocation {
  const raw = value.trim();
  for (const [pattern, kind] of LOCATION_URL_PATTERNS) {
    const match = pattern.exec(raw);
    if (match) return { workspaceId: match[1]!, kind, id: match[2]! };
  }
  const explicit = /^(space|folder|list)\s*:\s*(\d+)$/i.exec(raw);
  const workspace = raw.toLowerCase() === "workspace";
  if ((explicit || workspace) && !defaultWorkspaceId) {
    throw new ValueError("CLICKUP_TEAM_ID (or clickup-team-id) is required with this clickup-location; or use a Space, Folder or List URL.");
  }
  if (explicit) return { workspaceId: defaultWorkspaceId, kind: explicit[1]!.toLowerCase() as LocationKind, id: explicit[2]! };
  if (workspace) return { workspaceId: defaultWorkspaceId, kind: "workspace", id: defaultWorkspaceId };
  throw new ValueError(
    `Cannot parse clickup-location: ${pyRepr(value)}\nUse a Space, Folder or List URL, or space:ID, folder:ID, list:ID, or workspace.`,
  );
}

/** Create a Doc (without a page) and return its ID. */
export async function createDoc(location: DocLocation, name: string, apiToken: string): Promise<string> {
  const body = await httpRequest(`https://api.clickup.com/api/v3/workspaces/${encodeURIComponent(location.workspaceId)}/docs`, {
    method: "POST",
    headers: headers(apiToken, true),
    body: JSON.stringify({ name, parent: { id: location.id, type: LOCATION_TYPES[location.kind] }, create_page: false }),
  });
  const created = body ? parseJson(body) : {};
  const id = [created, isDict(created) ? created.doc : null, isDict(created) ? created.data : null]
    .map((candidate) => (isDict(candidate) ? text(candidate.id) : ""))
    .find(Boolean);
  if (!id) throw new ValueError("ClickUp did not return the new Doc ID.");
  return id;
}

/** A Doc returned by Search for Docs. */
export interface DocSummary {
  id: string;
  name: string;
  parentType: number | null;
  parentId: string;
  archived: boolean;
  deleted: boolean;
}

/** Most result pages read by searchDocs, so a huge Workspace cannot loop for ever. */
export const MAX_DOC_PAGES = 50;

/**
 * List the Docs in a Workspace (Search for Docs, which has no text filter) and
 * keep those whose name contains `query`. Returns the matches and whether the
 * page cap stopped the search early.
 */
export async function searchDocs(
  workspaceId: string,
  query: string,
  apiToken: string,
  { includeArchived = false }: { includeArchived?: boolean } = {},
): Promise<{ docs: DocSummary[]; truncated: boolean }> {
  const wanted = query.trim().toLowerCase();
  const docs: DocSummary[] = [];
  let cursor = "";
  for (let page = 0; page < MAX_DOC_PAGES; page++) {
    const params: Record<string, string> = {};
    if (cursor) params.cursor = cursor;
    if (includeArchived) params.archived = "true";
    const search = Object.keys(params).length ? `?${pyUrlencode(params)}` : "";
    const body = await httpRequest(`https://api.clickup.com/api/v3/workspaces/${encodeURIComponent(workspaceId)}/docs${search}`, {
      headers: headers(apiToken),
      timeoutMs: 30_000,
    });
    const payload = parseJson(body);
    const record: Json = isDict(payload) ? payload : {};
    for (const doc of Array.isArray(record.docs) ? record.docs.filter(isDict) : []) {
      const parent = isDict(doc.parent) ? doc.parent : {};
      const summary: DocSummary = {
        id: text(doc.id),
        name: text(doc.name) || "Untitled",
        parentType: typeof parent.type === "number" ? parent.type : null,
        parentId: text(parent.id),
        archived: doc.archived === true,
        deleted: doc.deleted === true,
      };
      if (!summary.id || summary.deleted || (summary.archived && !includeArchived)) continue;
      if (!wanted || summary.name.toLowerCase().includes(wanted)) docs.push(summary);
    }
    const next = text(record.next_cursor);
    if (!next || next === cursor) return { docs, truncated: false };
    cursor = next;
  }
  return { docs, truncated: true };
}

/** A readable label for a Doc's parent type. */
export function parentTypeLabel(type: number | null): string {
  const labels: Record<number, string> = { 4: "Space", 5: "Folder", 6: "List", 7: "Everything", 12: "Workspace" };
  return type === null ? "" : (labels[type] ?? `type ${type}`);
}

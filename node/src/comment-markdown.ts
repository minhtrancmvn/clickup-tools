/**
 * Convert ClickUp rich-text comment runs (the `comment` array of Get Task
 * Comments / Get Threaded Comments) back into Markdown, the reverse of
 * markdownToComment in comment.ts.
 */

import { isDict } from "./common.js";

type Json = Record<string, unknown>;

interface Run {
  text: string;
  attributes: Json;
}

interface Line {
  runs: Run[];
  block: Json;
}

/** Wrap text in a Markdown marker, keeping surrounding whitespace outside it. */
function wrap(text: string, open: string, close = open): string {
  const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(text)!;
  const core = match[2]!;
  return core ? `${match[1]}${open}${core}${close}${match[3]}` : text;
}

function inlineCode(text: string): string {
  const fence = text.includes("`") ? "``" : "`";
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

/** Render one run with its inline formatting (code, strike, italic, bold, link). */
function renderRun(run: Run): string {
  const { text, attributes } = run;
  if (!text) return "";
  let rendered = attributes.code ? inlineCode(text) : text;
  if (!attributes.code) {
    if (attributes.strike) rendered = wrap(rendered, "~~");
    if (attributes.italic) rendered = wrap(rendered, "*");
    if (attributes.bold) rendered = wrap(rendered, "**");
  }
  if (typeof attributes.link === "string" && attributes.link) {
    const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(rendered)!;
    if (match[2]) rendered = `${match[1]}[${match[2]}](${attributes.link})${match[3]}`;
  }
  return rendered;
}

function userName(user: unknown): string {
  if (!isDict(user)) return "someone";
  for (const key of ["username", "name", "email"]) {
    const value = user[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return user.id !== undefined && user.id !== null ? `user ${String(user.id)}` : "someone";
}

/** "1f60a" or "1f1fa-1f1f8" -> the emoji characters; "" when the code is not valid hex. */
function emojiFromCode(code: unknown): string {
  if (typeof code !== "string" || !/^[0-9a-f]+(?:-[0-9a-f]+)*$/i.test(code.trim())) return "";
  try {
    return String.fromCodePoint(...code.trim().split("-").map((part) => parseInt(part, 16)));
  } catch {
    return "";
  }
}

/** The text an op contributes: mentions and emoji get readable text, anything else its own text. */
function opText(op: Json): string {
  if (op.type === "tag") return `@${userName(op.user)}`;
  if (op.type === "emoticon") {
    const emoji = isDict(op.emoticon) ? emojiFromCode(op.emoticon.code) : "";
    if (emoji) return emoji;
  }
  return typeof op.text === "string" ? op.text : "";
}

/** Split ops into lines; a "\n" carries the block formatting of the line it ends. */
function toLines(ops: unknown[]): Line[] {
  const lines: Line[] = [];
  let runs: Run[] = [];
  for (const op of ops) {
    if (!isDict(op)) continue;
    const attributes = isDict(op.attributes) ? op.attributes : {};
    const parts = opText(op).split("\n");
    parts.forEach((part, index) => {
      if (part) runs.push({ text: part, attributes: op.type === "tag" ? {} : attributes });
      if (index < parts.length - 1) {
        lines.push({ runs, block: attributes });
        runs = [];
      }
    });
  }
  if (runs.length) lines.push({ runs, block: {} });
  return lines;
}

function listKind(block: Json): string {
  if (isDict(block.list) && typeof block.list.list === "string") return block.list.list;
  return typeof block.list === "string" ? block.list : "";
}

/** Convert ClickUp comment runs to Markdown; returns "" when there is nothing to show. */
export function commentToMarkdown(ops: unknown[]): string {
  const out: string[] = [];
  let inCode = false;
  const ordered = new Map<number, number>();

  for (const line of toLines(ops)) {
    const block = line.block;
    if (block["code-block"]) {
      if (!inCode) out.push("```");
      inCode = true;
      out.push(line.runs.map((run) => run.text).join(""));
      continue;
    }
    if (inCode) {
      out.push("```");
      inCode = false;
    }

    const text = line.runs.map(renderRun).join("");
    const indent = Math.max(0, Math.trunc(Number(block.indent) || 0));
    const pad = "  ".repeat(indent);
    const kind = listKind(block);
    for (const level of [...ordered.keys()]) {
      if (level > indent || (level === indent && kind !== "ordered") || (!kind && !indent)) ordered.delete(level);
    }

    if (kind === "ordered") {
      const number = (ordered.get(indent) ?? 0) + 1;
      ordered.set(indent, number);
      out.push(`${pad}${number}. ${text}`);
    } else if (kind === "bullet" || kind === "toggled") {
      out.push(`${pad}- ${text}`);
    } else if (kind === "checked" || kind === "unchecked") {
      out.push(`${pad}- [${kind === "checked" ? "x" : " "}] ${text}`);
    } else if (typeof block.header === "number" && block.header >= 1 && block.header <= 6) {
      out.push(`${"#".repeat(block.header)} ${text}`);
    } else if (block.blockquote) {
      out.push(`> ${text}`);
    } else {
      out.push(`${pad}${text}`);
    }
  }
  if (inCode) out.push("```");
  return out.join("\n").replace(/\s+$/, "");
}

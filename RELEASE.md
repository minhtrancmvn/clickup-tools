# Release notes

User-visible changes to the npm package [`@kaishj91/clickup-tools-mcp`](node/README.md) (the Node.js build in `node/`). The Python package is frozen and is not tracked here.

Each pull request adds its changes under **Unreleased**. Merging to `main` publishes a new version (the release workflow bumps it from the Conventional Commits: `feat` is a minor release, `fix` a patch). After it publishes, rename **Unreleased** to that version and date.

## Unreleased

### Added

- `clickup-list-tasks` and the `list_clickup_tasks` MCP tool list every task in a List, Folder or Space, with subtasks indented under their parent. Closed tasks are left out unless you ask (`--closed` / `include_closed`). `--json` / `json` returns each task's parent, home List, assignees and due date. A List also shows tasks added to it from another home List.

## 0.5.0 - 2026-12-02

### Added

- `status` front matter on Doc pages. `clickup-pull-page` and `pull_clickup_page` write the page's state: `active` or `archived`. `clickup-update-page` and `update_clickup_page` apply it: `archived` archives the page, and `active` (or `enabled`) unarchives it back to its old place in the page tree. Other values are refused before anything is sent. Pulling a deleted page by URL is refused, and `--dir` skips deleted pages. This uses an `archived` field that ClickUp's API reference doesn't list.

## 0.4.0 - 2026-12-01

### Added

- `clickup-move-task` and the `move_clickup_task` MCP tool move a task to a new home List (API v3). The task keeps its status when the new List has one with the same name; otherwise the move is refused until you pick one with `--status`. `--move-custom-fields` carries Custom Fields over.
- `time_estimate_by_user` front matter sets per-assignee time estimates, for example `Ann=2h, unassigned=30m` (API v3, Business plan and above).
- `task_type` front matter sets the task type by name (`Bug`) or ID, on create and update; `clickup-pull-task` writes it back.
- Creating a task from `clickup-list` also sends `tags`, `links_to`, `group_assignees`, `field.<Custom Field name>` and `check_required_custom_fields`. Names are looked up before the task is created, so a typo creates nothing.
- `clickup-pull-page` and `pull_clickup_page` accept a Doc URL: list the page tree, pull a page by name with `--page` / `page_name`, or write every page to a directory with `--dir` / `dir_path`.
- `clickup-find-docs` and the `find_clickup_docs` MCP tool find Docs by name.
- `clickup-location` front matter makes `clickup-update-page` create a new Doc in a Space, Folder or List.
- `clickup-comment --edit` takes `--resolve` / `--unresolve` and `--assignee`, with or without new text; posting takes `--assignee`. The MCP comment tools gain `resolved` and `assignee`.
- `read_clickup_task` and `clickup-read-task` return `task_type`, `group_assignees`, `watchers`, `locations`, `archived`, `date_done` and `top_level_parent`.

### Changed

- Comment text from `read_clickup_task` and `clickup-read-task` is Markdown rebuilt from ClickUp's rich text, so links, code, lists, @mentions and emoji survive and the text can be edited and posted back with `edit_clickup_comment`.
- Help text and docs use neutral example task IDs.

### Fixed

- Editing a comment (`edit_clickup_comment`, `clickup-comment --edit`) no longer duplicates its text. The edit sent `comment_text` along with the rich text, and ClickUp appended it as an extra plain-text copy.

## 0.3.0 - 2026-11-13

### Added

- `edit_clickup_comment` and `clickup-comment --edit COMMENT_ID` replace an existing comment's or reply's content with Markdown.

### Changed

- Merging to `main` bumps the version automatically from Conventional Commits and publishes it.

## 0.2.0 - 2026-11-12

### Added

- `clickup-comment` and `add_clickup_comment` post Markdown as a task comment in ClickUp's rich-text format.
- `clickup-send-chat` lists ClickUp Chat channels and posts a task list to a channel.
- `clickup-pull-page` / `clickup-pull-task` and the `pull_clickup_page` / `pull_clickup_task` MCP tools save a Doc page or task as Markdown that the update tools can push back.
- `clickup-update-page` creates a page from `clickup-doc` front matter, and `clickup-update-task` creates a task from `clickup-list` front matter.
- `## Checklist` sections sync to ClickUp checklists.
- Task fields from front matter: `status`, `priority`, `points`, `time_estimate`, `start_date`, `due_date`; page `subtitle`.
- `read_clickup_task` returns assignees, priority, dates, points, parent task, List, dependencies, linked tasks, attachments and time in status; comments page past 25 and threaded replies are available with `include_replies`.

### Changed

- Task descriptions are read as Markdown.
- HTTP 429 responses wait for ClickUp's reported reset (up to a minute) and retry up to twice.

## 0.1.1 - 2026-11-11

### Changed

- MCP setup examples pass credentials through the client's `env` block. First release through the GitHub Actions trusted publisher.

## 0.1.0 - 2026-11-11

### Added

- First npm release: a TypeScript port of the Python CLIs and MCP server (`update_clickup_page`, `update_clickup_task`, `read_clickup_task`, `clickup-send-telegram`) that runs with `npx` and needs no Python install.

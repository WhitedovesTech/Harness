import { LEGACY_MCP_SERVER_LABELS, LEGACY_MCP_TOOL_PREFIX } from "@ocean/contracts/legacyNames";

export type OceanMcpToolLogo = "ocean";

export interface OceanMcpToolPresentation {
  readonly displayName: string;
  readonly logo: OceanMcpToolLogo;
}

export type OceanMcpToolSummaryAction =
  | "capabilities"
  | "delegate"
  | "task-status"
  | "task-cancel"
  | "schedule-run"
  | "schedule-create"
  | "schedule-list"
  | "schedule-update"
  | "schedule-delete"
  | "thread-create"
  | "thread-list"
  | "thread-read"
  | "thread-send"
  | "thread-wait"
  | "thread-interrupt"
  | "workflow-stop"
  | "background-wait"
  | "thread-configuration"
  | "thread-configure"
  | "thread-fork"
  | "thread-merge"
  | "thread-search"
  | "thread-transfers"
  | "thread-organize"
  | "thread-update"
  | "queue-list"
  | "queue-read"
  | "queue-edit"
  | "queue-cancel"
  | "queue-reorder"
  | "queue-steer"
  | "question-list"
  | "question-read"
  | "question-respond"
  | "secret-request"
  | "vault-list"
  | "vault-run"
  | "worktree-handoff"
  | "worktree-list"
  | "worktree-status"
  | "project-list"
  | "project-read"
  | "project-create"
  | "project-update"
  | "project-delete"
  | "project-clone"
  | "environment-read"
  | "environment-links"
  | "environment-link"
  | "environment-unlink"
  | "environment-update"
  | "theme-read"
  | "theme-set"
  | "attachment-prepare"
  | "attachment-discard"
  | "attachment-send"
  | "link-pr"
  | "unlink-pr"
  | "list-prs"
  | "watch-pr"
  | "unwatch-pr"
  | "write-pr-guides"
  | "read-pr-guide"
  | "list-issues"
  | "read-issue"
  | "create-issue"
  | "comment-issue"
  | "set-issue-state"
  | "link-issue"
  | "unlink-issue"
  | "list-thread-issues"
  | "read-pr"
  | "list-repo-prs"
  | "create-pr"
  | "update-pr"
  | "respond-pr"
  | "merge-pr"
  | "review-pr"
  | "ci-logs"
  | "ci-rerun"
  | "browser"
  | "device"
  | "html-preview"
  | "html-render"
  | "send-to-user";

export interface OceanMcpToolDefinition {
  readonly displayName: string;
  readonly labels: readonly [action: string, running: string, completed: string, detail: string];
  readonly icon: "ocean" | "browser" | "device" | "pull-request";
  readonly summaryAction: OceanMcpToolSummaryAction;
}

function tool(
  labels: OceanMcpToolDefinition["labels"],
  summaryAction: OceanMcpToolSummaryAction,
  icon: OceanMcpToolDefinition["icon"] = "ocean",
  displayName = `${labels[0]} ${labels[3]}`,
): OceanMcpToolDefinition {
  return { displayName, labels, icon, summaryAction };
}

// Codex registers "ocean-direct" for Ocean tools kept out of Code Mode.
const OCEAN_MCP_SERVER_ALIASES = new Set<string>([
  "ocean",
  "ocean-direct",
  "ocean_direct",
  "ocean_code",
  ...LEGACY_MCP_SERVER_LABELS,
]);
const OCEAN_NAMESPACE_PATTERN = new RegExp(
  `^(?<server>ocean[-_]direct|ocean|${LEGACY_MCP_SERVER_LABELS.join("|")})(?:[.:/]|\\s*·\\s*)(?<tool>.+)$`,
  "i",
);
const OPENCODE_THREAD_SERVER_PREFIX = new RegExp(
  `^(?:ocean|${LEGACY_MCP_SERVER_LABELS.join("|")})-`,
  "i",
);

const OCEAN_MCP_TOOLS: Readonly<Record<string, OceanMcpToolDefinition>> = {
  link_pull_request: tool(
    ["Link", "Linking", "Linked", "a pull request"],
    "link-pr",
    "pull-request",
  ),
  link_pull_requests: tool(
    ["Link", "Linking", "Linked", "pull requests"],
    "link-pr",
    "pull-request",
  ),
  unlink_pull_request: tool(
    ["Unlink", "Unlinking", "Unlinked", "a pull request"],
    "unlink-pr",
    "pull-request",
  ),
  unlink_pull_requests: tool(
    ["Unlink", "Unlinking", "Unlinked", "pull requests by state"],
    "unlink-pr",
    "pull-request",
  ),
  list_thread_pull_requests: tool(
    ["Check", "Checking", "Checked", "linked pull requests"],
    "list-prs",
    "pull-request",
  ),
  watch_pull_request: tool(
    ["Watch", "Watching", "Watching", "a pull request"],
    "watch-pr",
    "pull-request",
  ),
  unwatch_pull_request: tool(
    ["Stop watching", "Unwatching", "Stopped watching", "a pull request"],
    "unwatch-pr",
    "pull-request",
  ),
  write_pull_request_guides: tool(
    ["Write", "Writing", "Started writing", "review guides"],
    "write-pr-guides",
    "pull-request",
  ),
  read_pull_request_guide: tool(
    ["Read", "Reading", "Read", "a review guide"],
    "read-pr-guide",
    "pull-request",
  ),
  list_issues: tool(["List", "Listing", "Listed", "issues"], "list-issues"),
  read_issue: tool(["Read", "Reading", "Read", "an issue"], "read-issue"),
  create_issue: tool(["File", "Filing", "Filed", "an issue"], "create-issue"),
  comment_on_issue: tool(
    ["Comment on", "Commenting on", "Commented on", "an issue"],
    "comment-issue",
  ),
  set_issue_state: tool(["Change", "Changing", "Changed", "an issue's state"], "set-issue-state"),
  link_issue: tool(["Link", "Linking", "Linked", "an issue"], "link-issue"),
  unlink_issue: tool(["Unlink", "Unlinking", "Unlinked", "an issue"], "unlink-issue"),
  list_thread_issues: tool(["Check", "Checking", "Checked", "linked issues"], "list-thread-issues"),
  pull_request_read: tool(["Read", "Reading", "Read", "a pull request"], "read-pr", "pull-request"),
  pull_request_list: tool(
    ["List", "Listing", "Listed", "pull requests"],
    "list-repo-prs",
    "pull-request",
  ),
  pull_request_create: tool(
    ["Open", "Opening", "Opened", "a pull request"],
    "create-pr",
    "pull-request",
  ),
  pull_request_update: tool(
    ["Update", "Updating", "Updated", "a pull request"],
    "update-pr",
    "pull-request",
  ),
  pull_request_respond: tool(
    ["Respond", "Responding", "Responded", "on a pull request"],
    "respond-pr",
    "pull-request",
  ),
  pull_request_review: tool(
    ["Review", "Reviewing", "Reviewed", "a pull request"],
    "review-pr",
    "pull-request",
  ),
  ci_logs: tool(["Read", "Reading", "Read", "CI logs"], "ci-logs", "pull-request"),
  ci_rerun: tool(["Re-run", "Re-running", "Re-ran", "CI"], "ci-rerun", "pull-request"),
  pull_request_merge: tool(
    ["Merge", "Merging", "Merged", "a pull request"],
    "merge-pr",
    "pull-request",
  ),
  orchestrator_capabilities: tool(
    ["Get", "Getting", "Got", "orchestration capabilities"],
    "capabilities",
  ),
  delegate_task: tool(["Delegate", "Delegating", "Delegated", "a child task"], "delegate"),
  task_status: tool(["Get", "Getting", "Got", "delegated task status"], "task-status"),
  task_cancel: tool(
    ["Cancel", "Canceling", "Requested cancellation of", "a delegated task"],
    "task-cancel",
  ),
  schedule_task: tool(["Schedule", "Scheduling", "Scheduled", "a task"], "schedule-create"),
  list_scheduled_tasks: tool(["List", "Listing", "Listed", "scheduled tasks"], "schedule-list"),
  update_scheduled_task: tool(
    ["Update", "Updating", "Updated", "a scheduled task"],
    "schedule-update",
  ),
  delete_scheduled_task: tool(
    ["Delete", "Deleting", "Requested deletion of", "a scheduled task"],
    "schedule-delete",
  ),
  request_secret: tool(["Ask for", "Asking for", "Asked for", "a secret"], "secret-request"),
  vault_list: tool(["List", "Listing", "Listed", "vault secret names"], "vault-list"),
  vault_run: tool(["Run", "Running", "Ran", "a command with vault secrets"], "vault-run"),
  create_threads: tool(["Create", "Creating", "Created", "Ocean threads"], "thread-create"),
  ocean_thread_start: tool(["Start", "Starting", "Started", "an Ocean thread"], "thread-create"),
  ocean_thread_list: tool(["List", "Listing", "Listed", "Ocean threads"], "thread-list"),
  ocean_thread_read: tool(["Read", "Reading", "Read", "an Ocean thread"], "thread-read"),
  ocean_thread_send: tool(["Send", "Sending", "Sent", "to an Ocean thread"], "thread-send"),
  ocean_thread_wait: tool(["Wait", "Waiting", "Waited", "for an Ocean thread"], "thread-wait"),
  ocean_workflow_stop: tool(
    ["Stop", "Stopping", "Requested a stop for", "a workflow"],
    "workflow-stop",
  ),
  ocean_background_wait: tool(
    ["Update", "Updating", "Updated", "background waits"],
    "background-wait",
  ),
  ocean_thread_interrupt: tool(
    ["Interrupt", "Interrupting", "Requested an interrupt of", "an Ocean thread"],
    "thread-interrupt",
  ),
  ocean_worktree_handoff: tool(
    ["Hand off", "Handing off", "Handed off", "thread to a git worktree"],
    "worktree-handoff",
  ),
  ocean_worktree_status: tool(
    ["Get", "Getting", "Got", "thread worktree status"],
    "worktree-status",
  ),
  preview_status: tool(["Get", "Getting", "Got", "preview browser status"], "browser", "browser"),
  preview_open: tool(
    ["Open", "Opening", "Opened", "a page in the preview browser"],
    "browser",
    "browser",
  ),
  preview_navigate: tool(
    ["Navigate", "Navigating", "Navigated", "the preview browser"],
    "browser",
    "browser",
  ),
  preview_dialog: tool(
    ["Respond", "Responding", "Responded", "to a preview browser dialog"],
    "browser",
    "browser",
  ),
  preview_snapshot: tool(
    ["Take a snapshot of", "Taking a snapshot of", "Took a snapshot of", "the preview page"],
    "browser",
    "browser",
    "Snapshot the preview page",
  ),
  preview_act: tool(["Use", "Using", "Used", "the preview browser"], "browser", "browser"),
  preview_click: tool(
    ["Click", "Clicking", "Clicked", "in the preview browser"],
    "browser",
    "browser",
  ),
  preview_press: tool(
    ["Press", "Pressing", "Pressed", "a key in the preview browser"],
    "browser",
    "browser",
  ),
  preview_type: tool(["Type", "Typing", "Typed", "in the preview browser"], "browser", "browser"),
  preview_hover: tool(
    ["Hover", "Hovering", "Hovered", "in the preview browser"],
    "browser",
    "browser",
  ),
  preview_select: tool(
    ["Choose", "Choosing", "Chose", "an option in the preview browser"],
    "browser",
    "browser",
  ),
  preview_drag: tool(
    ["Drag", "Dragging", "Dragged", "in the preview browser"],
    "browser",
    "browser",
  ),
  preview_upload: tool(
    ["Upload", "Uploading", "Uploaded", "files to the preview browser"],
    "browser",
    "browser",
  ),
  preview_scroll: tool(
    ["Scroll", "Scrolling", "Scrolled", "the preview browser"],
    "browser",
    "browser",
  ),
  preview_resize: tool(
    ["Resize", "Resizing", "Resized", "the preview browser"],
    "browser",
    "browser",
  ),
  preview_evaluate: tool(
    ["Evaluate", "Evaluating", "Evaluated", "script in the preview browser"],
    "browser",
    "browser",
  ),
  preview_wait_for: tool(
    ["Wait", "Waiting", "Waited", "for the preview page"],
    "browser",
    "browser",
  ),
  preview_set_appearance: tool(
    ["Set", "Setting", "Set", "preview browser appearance"],
    "browser",
    "browser",
  ),
  preview_recording_start: tool(
    ["Start", "Starting", "Started", "recording the preview browser"],
    "browser",
    "browser",
  ),
  preview_recording_stop: tool(
    ["Stop", "Stopping", "Stopped", "recording the preview browser"],
    "browser",
    "browser",
  ),
  device_list: tool(["List", "Listing", "Listed", "simulators and emulators"], "device", "device"),
  device_open: tool(
    ["Open", "Opening", "Opened", "a device in the Device panel"],
    "device",
    "device",
  ),
  device_screenshot: tool(
    ["Take a screenshot of", "Taking a screenshot of", "Took a screenshot of", "the device"],
    "device",
    "device",
  ),
  device_close: tool(["Close", "Closing", "Closed", "a device"], "device", "device"),
  run_scheduled_task_now: tool(
    ["Run", "Running", "Requested a run of", "a scheduled task"],
    "schedule-run",
  ),
  ocean_queue: tool(["Manage", "Managing", "Managed", "queued messages"], "queue-edit"),
  ocean_pending_request: tool(
    ["Handle", "Handling", "Handled", "pending questions"],
    "question-respond",
  ),
  ocean_workflow: tool(["Use", "Using", "Used", "workflow runs"], "thread-send"),
  ocean_submit_output: tool(["Submit", "Submitting", "Submitted", "the result"], "thread-send"),
  ocean_queue_list: tool(["List", "Listing", "Listed", "queued messages"], "queue-list"),
  ocean_queue_read: tool(["Read", "Reading", "Read", "a queued message"], "queue-read"),
  ocean_queue_edit: tool(["Edit", "Editing", "Edited", "a queued message"], "queue-edit"),
  ocean_queue_cancel: tool(
    ["Cancel", "Canceling", "Requested cancellation of", "a queued run"],
    "queue-cancel",
  ),
  ocean_queue_reorder: tool(
    ["Reorder", "Reordering", "Reordered", "a queued run"],
    "queue-reorder",
  ),
  ocean_queue_promote_to_steer: tool(
    ["Steer with", "Steering with", "Requested steering with", "a queued message"],
    "queue-steer",
  ),
  ocean_pending_request_list: tool(
    ["List", "Listing", "Listed", "pending questions"],
    "question-list",
  ),
  ocean_pending_request_read: tool(
    ["Read", "Reading", "Read", "pending questions"],
    "question-read",
  ),
  ocean_pending_request_respond: tool(
    ["Answer", "Answering", "Answered", "pending questions"],
    "question-respond",
  ),
  ocean_thread_configuration: tool(
    ["Read", "Reading", "Read", "thread configuration"],
    "thread-configuration",
  ),
  ocean_thread_configure: tool(
    ["Use", "Using", "Used", "thread model settings"],
    "thread-configure",
  ),
  ocean_thread_transfer: tool(["Use", "Using", "Used", "thread transfers"], "thread-fork"),
  ocean_thread_fork: tool(["Fork", "Forking", "Requested a fork of", "this thread"], "thread-fork"),
  ocean_thread_merge_back: tool(
    ["Merge", "Merging", "Requested a merge of", "thread context"],
    "thread-merge",
  ),
  ocean_thread_search: tool(["Search", "Searching", "Searched", "thread content"], "thread-search"),
  ocean_thread_transfers: tool(["Read", "Reading", "Read", "thread transfers"], "thread-transfers"),
  ocean_thread_organize: tool(
    ["Organize", "Organizing", "Organized", "a thread"],
    "thread-organize",
  ),
  ocean_thread_update: tool(
    ["Update", "Updating", "Updated", "Ocean thread metadata"],
    "thread-update",
  ),
  ocean_worktree_list: tool(["List", "Listing", "Listed", "workspace branches"], "worktree-list"),
  ocean_preview_list: tool(["List", "Listing", "Listed", "preview tabs"], "browser", "browser"),
  ocean_preview_close: tool(["Close", "Closing", "Closed", "a preview tab"], "browser", "browser"),
  ocean_environment_read: tool(
    ["Read", "Reading", "Read", "environment preferences"],
    "environment-read",
  ),
  ocean_environment_links: tool(
    ["List", "Listing", "Listed", "linked environments"],
    "environment-links",
  ),
  ocean_environment_link: tool(
    ["Ask to link", "Asking to link", "Asked to link", "an environment"],
    "environment-link",
  ),
  ocean_environment_unlink: tool(
    ["Forget", "Forgetting", "Forgot", "a linked environment"],
    "environment-unlink",
  ),
  ocean_environment_preferences_update: tool(
    ["Update", "Updating", "Updated", "environment preferences"],
    "environment-update",
  ),
  ocean_theme_read: tool(["Read", "Reading", "Read", "themes"], "theme-read"),
  ocean_theme_set: tool(["Set", "Setting", "Set", "the theme"], "theme-set"),
  ocean_thread_launch: tool(
    ["Launch", "Launching", "Launched", "a project thread"],
    "thread-create",
  ),
  ocean_project_list: tool(["List", "Listing", "Listed", "projects"], "project-list"),
  ocean_project_read: tool(["Read", "Reading", "Read", "a project"], "project-read"),
  ocean_project_create: tool(
    ["Register", "Registering", "Registered", "a project"],
    "project-create",
  ),
  ocean_project_update: tool(["Update", "Updating", "Updated", "a project"], "project-update"),
  ocean_project_delete: tool(["Delete", "Deleting", "Deleted", "a project"], "project-delete"),
  ocean_project_clone: tool(["Clone", "Cloning", "Cloned", "a repository"], "project-clone"),
  ocean_attachment_prepare_upload: tool(
    ["Prepare", "Preparing", "Prepared", "an attachment upload"],
    "attachment-prepare",
  ),
  ocean_attachment_discard: tool(
    ["Discard", "Discarding", "Discarded", "a pending attachment"],
    "attachment-discard",
  ),
  ocean_thread_send_attachments: tool(
    ["Send", "Sending", "Sent", "attachments"],
    "attachment-send",
  ),
  html_preview: tool(["Preview", "Previewing", "Previewed", "an HTML page"], "html-preview"),
  html_render: tool(["Render", "Rendering", "Rendered", "an HTML page"], "html-render"),
  send_to_user: tool(["Send", "Sending", "Sent", "a message"], "send-to-user"),
};

export const OCEAN_MCP_TOOL_NAMES: ReadonlySet<string> = new Set(Object.keys(OCEAN_MCP_TOOLS));

function normalizeOceanMcpToolLabel(value: string): string {
  return value.replace(/\s+(?:complete|completed)\s*$/i, "").trim();
}

// Timelines resolve every work row's tool name on each update; names repeat across updates.
// ACP titles can carry whole commands, so long labels are parsed but not kept.
const toolNameCache = new Map<string, string | null>();
const TOOL_NAME_CACHE_LIMIT = 10_000;
const TOOL_NAME_CACHE_MAX_KEY_LENGTH = 256;

function resolveOceanMcpToolName(value: string): string | null {
  if (value.length > TOOL_NAME_CACHE_MAX_KEY_LENGTH) return parseOceanMcpToolName(value);
  const cached = toolNameCache.get(value);
  if (cached !== undefined) return cached;
  const name = parseOceanMcpToolName(value);
  if (toolNameCache.size >= TOOL_NAME_CACHE_LIMIT) toolNameCache.clear();
  toolNameCache.set(value, name);
  return name;
}

// ACP tool prefixes vary; match loosely but require a known display-name entry.
function parseOceanMcpToolName(value: string): string | null {
  const label = normalizeOceanMcpToolLabel(value);
  const canonical = (name: string) =>
    name.startsWith(LEGACY_MCP_TOOL_PREFIX)
      ? `ocean_${name.slice(LEGACY_MCP_TOOL_PREFIX.length)}`
      : name;
  const mcpMatch = /^mcp__(?<server>.+?)__(?<tool>.+)$/i.exec(label);
  if (mcpMatch?.groups) {
    const { server, tool } = mcpMatch.groups;
    return server !== undefined &&
      tool !== undefined &&
      OCEAN_MCP_SERVER_ALIASES.has(server.toLowerCase())
      ? canonical(tool)
      : null;
  }

  const namespaceMatch = OCEAN_NAMESPACE_PATTERN.exec(label);
  if (namespaceMatch?.groups) {
    const tool = namespaceMatch.groups.tool;
    return tool === undefined ? null : canonical(tool);
  }

  if (Object.hasOwn(OCEAN_MCP_TOOLS, canonical(label))) return canonical(label);

  const prefixed = /^(?:mcp[-_]{1,2})?ocean(?:__|[-_.:/ ])(?<tool>.+)$/i.exec(label);
  const candidate = prefixed?.groups?.tool ?? label;
  if (Object.hasOwn(OCEAN_MCP_TOOLS, candidate)) return candidate;
  // OpenCode 2 thread prefixes can contain underscores; choose the longest known tool-name suffix.
  if (!OPENCODE_THREAD_SERVER_PREFIX.test(label)) return null;
  let longest: string | null = null;
  for (const tool of Object.keys(OCEAN_MCP_TOOLS)) {
    const legacy = tool.startsWith("ocean_")
      ? `${LEGACY_MCP_TOOL_PREFIX}${tool.slice("ocean_".length)}`
      : null;
    const matches = label.endsWith(`_${tool}`) || (legacy !== null && label.endsWith(`_${legacy}`));
    if (matches && tool.length > (longest?.length ?? 0)) longest = tool;
  }
  return longest;
}

export function resolveOceanMcpToolId(toolName: string | null | undefined): string | null {
  const name = toolName == null ? null : resolveOceanMcpToolName(toolName);
  return name !== null && Object.hasOwn(OCEAN_MCP_TOOLS, name) ? name : null;
}

type SummaryInput = Readonly<Record<string, unknown>>;

const asSummaryInput = (input: unknown): SummaryInput | undefined =>
  typeof input === "object" && input !== null ? (input as SummaryInput) : undefined;

/** Action tools present each call as the single-purpose tool its action replaced. */
const ACTION_TOOLS: Readonly<Record<string, (action: string) => string | undefined>> = {
  preview_act: (action) => `preview_${action}`,
  ocean_queue: (action) => `ocean_queue_${action}`,
  ocean_pending_request: (action) => `ocean_pending_request_${action}`,
  ocean_thread_transfer: (action) =>
    ({
      fork: "ocean_thread_fork",
      merge_back: "ocean_thread_merge_back",
      status: "ocean_thread_transfers",
    })[action],
};

/** Pass the call's input so an action tool resolves to the labels and summary of its action. */
export function resolveOceanMcpToolDefinition(
  toolName: string | null | undefined,
  input?: unknown,
): OceanMcpToolDefinition | null {
  const name = toolName == null ? null : resolveOceanMcpToolName(toolName);
  if (name === null || !Object.hasOwn(OCEAN_MCP_TOOLS, name)) return null;
  const action = asSummaryInput(input)?.action;
  const actionTool = typeof action === "string" ? ACTION_TOOLS[name]?.(action) : undefined;
  return actionTool !== undefined && Object.hasOwn(OCEAN_MCP_TOOLS, actionTool)
    ? OCEAN_MCP_TOOLS[actionTool]!
    : OCEAN_MCP_TOOLS[name]!;
}

/** Tools whose summary depends on which fields a call sets. */
const ACTION_SUMMARIES: Readonly<
  Record<string, (input: SummaryInput) => OceanMcpToolSummaryAction | undefined>
> = {
  ocean_thread_configure: ({ modelSelection }) =>
    modelSelection === undefined ? "thread-configuration" : "thread-configure",
  schedule_task: ({ scheduledTaskId }) =>
    scheduledTaskId === undefined ? "schedule-create" : "schedule-update",
};

export function resolveOceanMcpSummaryAction(
  toolName: string | null | undefined,
  input: unknown,
): OceanMcpToolSummaryAction | null {
  const definition = resolveOceanMcpToolDefinition(toolName, input);
  if (definition === null) return null;
  const summarize = ACTION_SUMMARIES[resolveOceanMcpToolName(toolName!) ?? ""];
  const fields = asSummaryInput(input);
  return (fields && summarize?.(fields)) ?? definition.summaryAction;
}

export function resolveOceanMcpToolPresentation(
  toolName: string | null | undefined,
  input?: unknown,
): OceanMcpToolPresentation | null {
  const definition = resolveOceanMcpToolDefinition(toolName, input);
  return definition === null ? null : { displayName: definition.displayName, logo: "ocean" };
}

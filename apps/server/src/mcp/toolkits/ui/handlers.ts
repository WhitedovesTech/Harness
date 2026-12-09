import {
  OrchestratorMcpFailure,
  ThreadId,
  type AppState,
  type NavigatorFilter,
  type PanelControlAction,
  type PanelControlTab,
  type ToastTone,
  type UiTheme,
} from "@ocean/contracts";
import * as Effect from "effect/Effect";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as PanelControl from "../../PanelControl.ts";
import { readCaller, readThread } from "../../threadAccess.ts";
import { UiToolkit, type UiActionInput } from "./tools.ts";

type UiInput = typeof UiActionInput.Type;

const fail = (message: string) =>
  Effect.fail(new OrchestratorMcpFailure({ code: "invalid_request", message }));

const clean = (value: string | undefined) => {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
};

const tabs: Record<string, PanelControlTab> = {
  browser: "browser",
  changes: "changes",
  diff: "changes",
  terminal: "terminal",
  files: "files",
  file: "files",
  workflow: "workflow",
  agents: "workflow",
  agent: "workflow",
};

const filters: Record<string, NavigatorFilter> = {
  all: "all",
  running: "running",
  active: "running",
  attention: "attention",
  "needs-attention": "attention",
  "needs attention": "attention",
};

const themes: Record<string, UiTheme> = {
  light: "light",
  dark: "dark",
  system: "system",
  auto: "system",
};

const tones: Record<string, ToastTone> = {
  info: "info",
  success: "success",
  warning: "warning",
  warn: "warning",
  error: "error",
};

const runUi = Effect.fn("Ui.run")(function* (input: UiInput) {
  const panel = yield* PanelControl.PanelControl;
  const { caller } = yield* readCaller();
  if (caller === undefined) {
    return yield* fail(
      "UI control needs a calling Ocean thread. Call this from inside a thread, not from outside Ocean.",
    );
  }
  const value = clean(input.value) ?? clean(input.tab);
  const send = (command: PanelControlAction) => panel.control(caller.id, command);
  let state: AppState | undefined;
  switch (input.action) {
    case "app_state": {
      state = yield* send({ action: "app_state" });
      if (state === undefined) {
        return yield* fail(
          "The client answered but sent no app state. Reopen this thread in an updated web or desktop client, then call ocean_app_state again.",
        );
      }
      break;
    }
    case "open_thread": {
      const raw = clean(input.threadId) ?? value;
      if (raw === undefined) {
        return yield* fail(
          "Pass threadId with open_thread, for example {action:'open_thread', threadId:'…'}. Use ocean_app_state first if you are unsure which thread is open.",
        );
      }
      const threadId = ThreadId.make(raw);
      const { projection } = yield* readThread(threadId);
      if (projection.thread.projectId !== caller.projectId || caller.id === threadId) {
        return yield* fail(
          "open_thread needs another thread in the same project as the calling thread. Pick a different threadId and try again.",
        );
      }
      yield* send({ action: "open_thread", threadId });
      break;
    }
    case "open_settings":
      yield* send({
        action: "open_settings",
        ...(value === undefined ? {} : { section: value }),
      });
      break;
    case "open_usage":
      yield* send({ action: "open_usage", ...(value === undefined ? {} : { tab: value }) });
      break;
    case "set_navigator_filter": {
      const filter = value === undefined ? undefined : filters[value.toLowerCase()];
      if (filter === undefined) {
        return yield* fail(
          "Pass value 'all', 'running' or 'attention' with set_navigator_filter, for example {action:'set_navigator_filter', value:'running'}.",
        );
      }
      yield* send({ action: "set_navigator_filter", filter });
      break;
    }
    case "set_theme": {
      const theme = value === undefined ? undefined : themes[value.toLowerCase()];
      if (theme === undefined) {
        return yield* fail(
          "Pass value 'light', 'dark' or 'system' with set_theme, for example {action:'set_theme', value:'dark'}.",
        );
      }
      yield* send({ action: "set_theme", theme });
      break;
    }
    case "select_tab":
    case "inspector_select_tab": {
      const tab = value === undefined ? undefined : tabs[value.toLowerCase()];
      if (tab === undefined) {
        return yield* fail(
          "Pass a tab in value with inspector_select_tab: 'browser', 'changes', 'terminal', 'files' or 'workflow'. For example {action:'inspector_select_tab', value:'files'}.",
        );
      }
      yield* send({ action: "inspector_select_tab", tab });
      break;
    }
    case "run_command": {
      if (value === undefined) {
        return yield* fail(
          "Pass the command in value with run_command, for example {action:'run_command', value:'usage.open'}. Known commands include 'usage.open' and 'settings.open'; call ocean_app_state to see the current screen.",
        );
      }
      yield* send({ action: "run_command", command: value });
      break;
    }
    case "show_toast": {
      if (value === undefined) {
        return yield* fail(
          "Pass the message in value with show_toast, for example {action:'show_toast', value:'Build finished'}.",
        );
      }
      const tone = tones[(clean(input.tone) ?? "info").toLowerCase()] ?? "info";
      yield* send({ action: "show_toast", message: value, tone });
      break;
    }
    default:
      // open, close, inspector_open, inspector_close, toggle_navigator, focus_composer
      yield* send({ action: input.action });
  }
  return {
    applied: true as const,
    action: input.action,
    ...(state === undefined ? {} : { state }),
  };
});

export const layer = McpToolAccess.toLayer(UiToolkit, {
  ocean_app_state: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const result = yield* runUi({ action: "app_state" });
      if (result.state === undefined) {
        return yield* fail(
          "The client sent no app state. Reopen this thread in an updated web or desktop client, then call ocean_app_state again.",
        );
      }
      return result.state;
    }),
  ),
  ocean_ui: McpToolAccess.actsAsCaller(runUi),
  ocean_panel_control: McpToolAccess.actsAsCaller(runUi),
});

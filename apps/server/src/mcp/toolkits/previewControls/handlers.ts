import * as Effect from "effect/Effect";
import { OrchestratorMcpFailure, type PanelControlAction } from "@ocean/contracts";
import * as Preview from "../../../preview/Manager.ts";
import { requireThreadMcpCapability } from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readCaller, readThread, unavailable } from "../../threadAccess.ts";
import { PreviewControlsToolkit } from "./tools.ts";
import * as PreviewAutomationBroker from "../../PreviewAutomationBroker.ts";
import * as PanelControl from "../../PanelControl.ts";

const access = Effect.gen(function* () {
  const scope = yield* requireThreadMcpCapability("preview");
  return { scope, manager: yield* Preview.PreviewManager };
});
export const layer = McpToolAccess.toLayer(PreviewControlsToolkit, {
  ocean_panel_control: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const panel = yield* PanelControl.PanelControl;
      const { caller } = yield* readCaller();
      if (caller === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "target_required",
          message: "Panel control requires a calling Ocean thread.",
        });
      }
      let command: PanelControlAction;
      if (input.action === "select_tab") {
        if (input.tab === undefined) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "Pass tab with select_tab.",
          });
        }
        command = { action: input.action, tab: input.tab };
      } else if (input.action === "open_thread") {
        if (input.threadId === undefined) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "Pass threadId with open_thread.",
          });
        }
        const { projection } = yield* readThread(input.threadId);
        if (projection.thread.projectId !== caller.projectId || caller.id === input.threadId) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "Choose another thread in the same project.",
          });
        }
        command = { action: input.action, threadId: input.threadId };
      } else {
        command = { action: input.action };
      }
      yield* panel.control(caller.id, command);
      return { applied: true as const };
    }),
  ),
  ocean_preview_list: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { scope, manager } = yield* access;
      const result = yield* manager.list({ threadId: scope.thread.threadId });
      const start = input.cursor ?? 0;
      const end = start + (input.limit ?? 20);
      return {
        ...result,
        sessions: result.sessions.slice(start, end),
        nextCursor: end < result.sessions.length ? end : null,
      };
    }),
  ),
  ocean_preview_close: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { scope, manager } = yield* access;
      const { sessions } = yield* manager.list({ threadId: scope.thread.threadId });
      if (
        sessions.some((session) => session.tabId === input.tabId && session.runtime === "server")
      ) {
        const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
        yield* broker.invoke({ scope, operation: "close", input: {}, tabId: input.tabId });
        return {};
      }
      yield* manager
        .close({ threadId: scope.thread.threadId, tabId: input.tabId })
        .pipe(Effect.mapError(unavailable));
      return {};
    }),
  ),
});

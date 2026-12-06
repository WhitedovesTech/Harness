import type {
  EnvironmentId,
  PreviewAppearancePreference,
  PreviewOpenInput,
  PreviewRuntime,
  PreviewSessionSnapshot,
  PreviewViewportSetting,
  PreviewZoomFactor,
  ScopedThreadRef,
} from "@ocean/contracts";
import type { AtomCommandResult } from "@ocean/client-runtime/state/runtime";
import { resolveSearchUrlTemplate } from "@ocean/shared/preview";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";

import { resolveBrowserDefaults } from "~/browser/browserDefaults";
import { BrowserSettingsReadError, isBrowserSettingsReadError } from "~/browser/openFileInPreview";
import { previewRuntimeFor } from "~/browser/previewRuntime";
import { getClientSettings } from "~/hooks/useSettings";
import { applyPreviewServerSnapshot, rememberPreviewUrl } from "~/previewStateStore";

interface OpenPreviewSessionInput<E> {
  openPreview: (input: {
    readonly environmentId: EnvironmentId;
    readonly input: PreviewOpenInput;
  }) => Promise<AtomCommandResult<PreviewSessionSnapshot, E>>;
  threadRef: ScopedThreadRef;
  url?: string;
  useStartPage?: boolean;
  viewport?: PreviewViewportSetting;
  profileId?: string;
  zoomFactor?: PreviewZoomFactor;
  colorScheme?: PreviewAppearancePreference;
  runtime?: PreviewRuntime;
}

export async function openPreviewSession<E>(
  input: OpenPreviewSessionInput<E>,
): Promise<AtomCommandResult<PreviewSessionSnapshot, E | BrowserSettingsReadError>> {
  // Wait for settings hydration so new tabs cannot retain uncorrected schema defaults.
  const defaults = await resolveBrowserDefaults().catch(
    (cause: unknown) => new BrowserSettingsReadError({ cause }),
  );
  if (isBrowserSettingsReadError(defaults)) {
    return AsyncResult.failure(Cause.fail(defaults));
  }
  const runtime = input.runtime ?? previewRuntimeFor(input.threadRef.environmentId);
  const settings = getClientSettings();
  const url =
    input.url ??
    (input.useStartPage && settings.browserStartPage === "search-engine"
      ? new URL(resolveSearchUrlTemplate(settings)).origin + "/"
      : undefined);
  const result = await input.openPreview({
    environmentId: input.threadRef.environmentId,
    input: {
      threadId: input.threadRef.threadId,
      ...(url === undefined ? {} : { url }),
      viewport: input.viewport ?? defaults.viewport,
      profileId: input.profileId ?? defaults.profileId,
      ...(runtime === undefined || runtime === "desktop"
        ? {}
        : {
            runtime,
            zoomFactor: input.zoomFactor ?? defaults.zoomFactor,
            colorScheme: input.colorScheme ?? defaults.appearance,
          }),
    },
  });
  if (result._tag === "Failure") {
    return result;
  }
  const snapshot = result.value;
  applyPreviewServerSnapshot(input.threadRef, snapshot);
  if (url !== undefined) {
    rememberPreviewUrl(
      input.threadRef,
      snapshot.navStatus._tag === "Idle" ? url : snapshot.navStatus.url,
    );
  }
  return result;
}

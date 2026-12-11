import { useGT, useMessages } from "gt-react";

import { useClientSettings } from "../../hooks/useSettings";
import {
  SettingsUnavailableGroup,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { Switch } from "../ui/switch";
import { snapShotDescription, snapShotUnavailableMessage } from "./SnapShotSettings.logic";

// SnapShots capture the desktop window, which only the Electron shell could do; no runtime offers
// it now, so the page keeps its enable row and reports the feature as unavailable.
export function SnapShotSettings() {
  const messages = useMessages();
  const setting = useSearchableSetting();
  const gt = useGT();
  const snapShotEnabled = useClientSettings((current) => current.snapShotEnabled);

  return (
    <SettingsPageContainer>
      <SettingsSection id="snap-shot" title={gt("SnapShots")}>
        <SettingsUnavailableGroup message={snapShotUnavailableMessage(false, messages)}>
          <SettingsRow
            {...setting("snap-shot-enabled")}
            description={snapShotDescription(null, messages)}
            control={
              <Switch checked={snapShotEnabled} disabled aria-label={gt("Enable snapshots")} />
            }
          />
        </SettingsUnavailableGroup>
      </SettingsSection>
    </SettingsPageContainer>
  );
}

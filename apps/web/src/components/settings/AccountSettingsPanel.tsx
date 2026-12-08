import { useGT } from "gt-react";

import { AccountSettings } from "../../account/AccountSettings";
import { useAccountProfile } from "../../account/accountSession";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function AccountSettingsPanel() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const profile = useAccountProfile();
  return (
    <SettingsPageContainer>
      <SettingsSection id="profile" title={gt("Profile")}>
        {profile === null ? (
          <SettingsRow {...setting("account-profile")} title={gt("Not signed in")} />
        ) : (
          <>
            {profile.displayName === null ? null : (
              <SettingsRow
                {...setting("account-profile")}
                title={gt("Name")}
                control={
                  <span className="text-sm text-muted-foreground">{profile.displayName}</span>
                }
              />
            )}
            <SettingsRow
              {...(profile.displayName === null ? setting("account-profile") : {})}
              title={gt("Email")}
              control={<span className="text-sm text-muted-foreground">{profile.email}</span>}
            />
          </>
        )}
      </SettingsSection>
      <AccountSettings />
    </SettingsPageContainer>
  );
}

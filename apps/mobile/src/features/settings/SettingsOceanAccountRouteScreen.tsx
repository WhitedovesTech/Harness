import { T, useGT } from "gt-react-native";
import { View } from "react-native";
import { AppText } from "../../components/ui/AppText";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { OceanAccount } from "../connection/OceanAccount";
import { SettingsScreen } from "./components/SettingsScreen";

export function SettingsOceanAccountRouteScreen() {
  const gt = useGT();
  const environments = useWorkspaceEnvironments().filter((environment) => environment.isEnabled);
  return (
    <SettingsScreen title={gt("Account")}>
      <ScreenScrollView
        className="flex-1"
        contentContainerClassName="gap-4 p-5"
        keyboardShouldPersistTaps="handled"
      >
        {environments.length === 0 && (
          <AppText className="text-muted-foreground">
            <T>Pair an environment to access your Ocean account.</T>
          </AppText>
        )}
        {environments.map((environment) => (
          <View className="gap-2" key={environment.environmentId}>
            {environments.length > 1 && (
              <AppText className="text-muted-foreground">{environment.environmentLabel}</AppText>
            )}
            <OceanAccount environmentId={environment.environmentId} />
          </View>
        ))}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

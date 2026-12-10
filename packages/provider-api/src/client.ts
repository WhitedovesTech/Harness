import { ProviderDriverKind } from "@ocean/contracts";
import { defineProviderClient } from "@ocean/provider-core/client";

import { ApiSettings } from "./settings.ts";

export const apiClient = defineProviderClient({
  driverKind: ProviderDriverKind.make("api"),
  label: "API",
  settingsSchema: ApiSettings,
  // Hidden from Add provider until the instance setup form ships.
  addable: false,
  icon: {
    viewBox: "0 0 24 24",
    fill: { light: "#0F0F0F", dark: "#F5F5F5" },
    paths: [
      {
        d: "M8.7 6.3 3 12l5.7 5.7 1.4-1.4L5.8 12l4.3-4.3zm6.6 0-1.4 1.4 4.3 4.3-4.3 4.3 1.4 1.4L21 12z",
      },
    ],
  },
});

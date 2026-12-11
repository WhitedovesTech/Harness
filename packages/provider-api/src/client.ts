import { ProviderDriverKind } from "@ocean/contracts";
import { defineProviderClient } from "@ocean/provider-core/client";

import { ApiSettings } from "./settings.ts";

export const apiClient = defineProviderClient({
  driverKind: ProviderDriverKind.make("api"),
  label: "API",
  settingsSchema: ApiSettings,
  hasDefaultInstance: false,
  addable: true,
  icon: {
    viewBox: "0 0 256 256",
    fill: { light: "#0F0F0F", dark: "#F5F5F5" },
    paths: [
      {
        d: "M94 46C138 24 194 46 212 96C225 132 215 174 184 202C178 207.5 172 211.5 166.5 214C188 189 200 156 196 120C191 78 156 52 114 58C104 59.5 96 62.5 89.5 65.5C85 67.5 79.5 65 79 60C78.5 54 84.5 50.5 94 46Z",
      },
      {
        d: "M86 82C122 58 174 68 190 112C206 156 180 208 130 222C90 233 50 218 26 190C48 202 76 206 104 197C138 186 160 156 154 126C148.5 100 124 94 102 106C91 112 78 112 72 103.5C66 95 72 91 86 82Z",
      },
      {
        d: "M106 118C128 112 150 126 152 150C154 172 140 194 118 205C134 189 140 170 136 152C132 134 118 126 104 129C98.5 130 95.5 126.5 97.5 122.5C99 119.5 101.5 119.2 106 118Z",
      },
    ],
  },
});

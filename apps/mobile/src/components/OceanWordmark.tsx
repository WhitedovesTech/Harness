import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);

export function OceanWordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  const aspectRatio = 1;
  return (
    <Svg
      accessibilityLabel="Ocean"
      height={props.height}
      width={props.height * aspectRatio}
      viewBox="0 0 64 64"
    >
      <ThemedPath
        d="M19 30 A13 13 0 0 1 45 30 Z M10 33 Q21 27 32 33 T54 33 L54 38 Q43 32 32 38 T10 38 Z M10 41 Q21 36 32 41 T54 41 L54 46 Q43 41 32 46 T10 46 Z M10 49 Q21 44 32 49 T54 49 L54 54 Q43 49 32 54 T10 54 Z"
        color={props.color}
        colorClassName={props.colorClassName}
        fill="currentColor"
      />
    </Svg>
  );
}

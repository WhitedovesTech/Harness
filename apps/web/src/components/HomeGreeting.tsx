import { useGT } from "gt-react";
import { useState } from "react";

import { useAccountProfile } from "../account/accountSession";
import { usePrimaryEnvironment } from "../state/environments";

export function HomeGreeting(props: { readonly className?: string }) {
  const gt = useGT();
  const profile = useAccountProfile();
  const deviceName = usePrimaryEnvironment()?.label;
  const name = profile?.displayName?.trim() || profile?.email.split("@")[0]?.trim() || deviceName;
  const [hour] = useState(() => new Date().getHours());
  const label =
    hour < 12
      ? name
        ? gt("Good morning, {name}", { name })
        : gt("Good morning")
      : hour < 18
        ? name
          ? gt("Good afternoon, {name}", { name })
          : gt("Good afternoon")
        : name
          ? gt("Good evening, {name}", { name })
          : gt("Good evening");
  return <span className={props.className}>{label}</span>;
}

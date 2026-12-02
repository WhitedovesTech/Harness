// The production icon for the Ocean app, whatever this build's channel.
import appIconUrl from "../../../../assets/prod/ocean-web-apple-touch-180.png";

export function OceanAppIcon(props: { readonly className?: string }) {
  return <img src={appIconUrl} alt="" className={props.className} />;
}

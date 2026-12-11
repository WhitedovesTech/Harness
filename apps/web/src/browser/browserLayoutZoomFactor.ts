import { resolveBrowserLayoutZoomFactor } from "./browserViewportLayout";

export function browserLayoutZoomFactor(previewZoomFactor: number) {
  return resolveBrowserLayoutZoomFactor(previewZoomFactor, 1);
}

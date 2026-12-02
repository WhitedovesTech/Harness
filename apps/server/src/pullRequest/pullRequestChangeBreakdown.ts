import type { PullRequestChangeBreakdown } from "@ocean/contracts";
import { summarizeChangedFiles } from "@ocean/shared/changedFileKind";
import type { ProviderFileStats } from "@ocean/source-control-core/server/PullRequestProvider";

export function toChangeBreakdown(stats: ProviderFileStats): PullRequestChangeBreakdown {
  if (stats.truncated) return null;
  return summarizeChangedFiles(stats.files);
}

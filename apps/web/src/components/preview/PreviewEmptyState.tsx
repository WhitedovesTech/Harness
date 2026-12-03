import { T, useGT } from "gt-react";
import type { EnvironmentId, ScopedThreadRef } from "@ocean/contracts";
import { parseUrl } from "@ocean/shared/url";
import { BookOpen, Code2, Globe, History, PlaySquare, RadioTower, Search } from "lucide-react";

import type { BrowserHistoryEntry } from "~/browserHistoryStore";
import { DiscoveryList } from "../ui/discovery-list";

import { PreviewLocalServerCard } from "./PreviewLocalServerCard";
import { PreviewRecentUrlCard } from "./PreviewRecentUrlCard";
import { useDiscoveredLocalServers } from "./useDiscoveredLocalServers";

interface Props {
  threadRef: ScopedThreadRef;
  environmentId: EnvironmentId;
  configuredUrls?: ReadonlyArray<string> | undefined;
  recentEntries: ReadonlyArray<BrowserHistoryEntry>;
  onRemoveRecent: (url: string) => void;
  onOpenUrl: (url: string) => void;
}

export function PreviewEmptyState({
  threadRef,
  environmentId,
  configuredUrls,
  recentEntries,
  onRemoveRecent,
  onOpenUrl,
}: Props) {
  const gt = useGT();
  const servers = useDiscoveredLocalServers({
    environmentId,
    configuredUrls,
  });
  const recents = recentEntries.filter((entry) => parseUrl(entry.url) !== null).slice(0, 8);
  const quickWebShortcuts = [
    { label: gt("Google"), url: "https://www.google.com", icon: Search },
    { label: gt("GitHub"), url: "https://github.com", icon: Code2 },
    { label: gt("YouTube"), url: "https://www.youtube.com", icon: PlaySquare },
    { label: gt("MDN Docs"), url: "https://developer.mozilla.org", icon: BookOpen },
  ] as const;

  return (
    <div className="scrollbar-gutter-both flex h-full min-h-0 overflow-y-auto px-5 py-8">
      <div className="mx-auto flex w-full max-w-xl flex-col gap-6">
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Globe className="size-4 shrink-0" />
            <h2 className="font-medium">
              <T>Browse the web</T>
            </h2>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {quickWebShortcuts.map((site) => {
              const Icon = site.icon;
              return (
                <button
                  key={site.url}
                  type="button"
                  onClick={() => onOpenUrl(site.url)}
                  className="flex items-center gap-2.5 rounded-lg border border-border/70 bg-card/60 px-3 py-2.5 text-left text-xs font-medium text-foreground transition-colors hover:border-border hover:bg-accent"
                >
                  <Icon className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate">{site.label}</span>
                </button>
              );
            })}
          </div>
          <p className="px-1 text-xs text-muted-foreground">
            {gt(
              "Visit any site, sign in with persistent Chrome profiles, or let agents inspect and annotate any page.",
            )}
          </p>
        </div>

        {recents.length > 0 ? (
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <History className="size-4 shrink-0" />
              <h2 className="font-medium">
                <T>Recently used</T>
              </h2>
            </div>
            <DiscoveryList>
              {recents.map((entry) => (
                <PreviewRecentUrlCard
                  key={entry.url}
                  threadRef={threadRef}
                  entry={entry}
                  onOpen={() => onOpenUrl(entry.url)}
                  onRemove={() => onRemoveRecent(entry.url)}
                />
              ))}
            </DiscoveryList>
          </div>
        ) : null}

        {servers.length > 0 ? (
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <RadioTower className="size-4 shrink-0" />
              <h2 className="font-medium">
                <T>Local servers</T>
              </h2>
            </div>
            <DiscoveryList>
              {servers.map((server) => (
                <PreviewLocalServerCard
                  key={`${server.host}:${server.port}`}
                  threadRef={threadRef}
                  server={server}
                  onOpen={() => onOpenUrl(server.requestedUrl)}
                />
              ))}
            </DiscoveryList>
            <p className="px-1 text-xs text-muted-foreground">
              <T>Select a live local server to open it in this browser tab.</T>
            </p>
          </div>
        ) : null}
      </div>
    </div>
  );
}

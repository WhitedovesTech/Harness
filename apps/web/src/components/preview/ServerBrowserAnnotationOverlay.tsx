import type {
  PreviewAnnotationElementTarget,
  PreviewAnnotationPayload,
  PreviewAnnotationPoint,
  PreviewAnnotationRect,
  PreviewAnnotationRegionTarget,
  PreviewAnnotationStrokeTarget,
  PreviewAnnotationSubmission,
} from "@ocean/contracts";
import {
  type DeviceHubAccess,
  inspectPreviewStreamPoint,
} from "@ocean/client-runtime/preview/server-browser-stream";
import { useGT } from "gt-react";
import { MousePointerClick, Pen, Send, SquareDashed, Trash2, X } from "lucide-react";
import {
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";

import type {
  ServerBrowserFrameMetrics,
  ServerBrowserHandle,
} from "~/browser/ServerBrowserSurface";
import { observeResize } from "~/lib/observeResize";
import { Button } from "~/components/ui/button";
import { cn, randomUUID } from "~/lib/utils";

type AnnotationMode = "region" | "element" | "draw";

interface Props {
  readonly surfaceRef: RefObject<ServerBrowserHandle | null>;
  readonly access: DeviceHubAccess | null;
  readonly threadId: string;
  readonly tabId: string;
  readonly pageUrl: string;
  readonly pageTitle: string | null;
  readonly canSend: boolean;
  readonly onSubmit: (
    annotation: PreviewAnnotationPayload,
    submission: PreviewAnnotationSubmission,
  ) => void;
  readonly onCancel: () => void;
}

const MIN_REGION_PX = 8;
const CROP_PADDING_PX = 64;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export function ServerBrowserAnnotationOverlay({
  surfaceRef,
  access,
  threadId,
  tabId,
  pageUrl,
  pageTitle,
  canSend,
  onSubmit,
  onCancel,
}: Props) {
  const gt = useGT();
  const [mode, setMode] = useState<AnnotationMode>("region");
  const [comment, setComment] = useState("");
  const [regions, setRegions] = useState<ReadonlyArray<PreviewAnnotationRegionTarget>>([]);
  const [elements, setElements] = useState<ReadonlyArray<PreviewAnnotationElementTarget>>([]);
  const [strokes, setStrokes] = useState<ReadonlyArray<PreviewAnnotationStrokeTarget>>([]);
  const [draftRegion, setDraftRegion] = useState<PreviewAnnotationRect | null>(null);
  const [draftStroke, setDraftStroke] = useState<ReadonlyArray<PreviewAnnotationPoint> | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [metrics, setMetrics] = useState<ServerBrowserFrameMetrics | null>(null);

  const overlayRef = useRef<HTMLDivElement | null>(null);
  const dragOriginRef = useRef<PreviewAnnotationPoint | null>(null);
  const activeStrokeRef = useRef<PreviewAnnotationPoint[]>([]);
  const commentInputRef = useRef<HTMLInputElement | null>(null);

  // oxlint-disable-next-line ocean/no-unreasoned-state-sync -- tracks canvas frame metrics for overlay coordinate mapping
  useEffect(() => {
    const sync = () => {
      setMetrics(surfaceRef.current?.getFrameMetrics() ?? null);
    };
    const raf = requestAnimationFrame(sync);
    const el = overlayRef.current;
    const stopResize = el ? observeResize(el, sync) : undefined;
    return () => {
      cancelAnimationFrame(raf);
      stopResize?.();
    };
  }, [surfaceRef]);

  const toPagePoint = (clientX: number, clientY: number): PreviewAnnotationPoint | null => {
    const metrics = surfaceRef.current?.getFrameMetrics();
    if (!metrics) return null;
    const localX = clientX - metrics.canvasRect.left - metrics.drawLeft;
    const localY = clientY - metrics.canvasRect.top - metrics.drawTop;
    const pageX = clamp(
      (localX / metrics.drawWidth) * metrics.viewportWidth,
      0,
      metrics.viewportWidth,
    );
    const pageY = clamp(
      (localY / metrics.drawHeight) * metrics.viewportHeight,
      0,
      metrics.viewportHeight,
    );
    return { x: Math.round(pageX), y: Math.round(pageY) };
  };

  const toDisplayRect = (rect: PreviewAnnotationRect) => {
    if (!metrics) return null;
    const sx = metrics.drawWidth / metrics.viewportWidth;
    const sy = metrics.drawHeight / metrics.viewportHeight;
    return {
      left: metrics.drawLeft + rect.x * sx,
      top: metrics.drawTop + rect.y * sy,
      width: Math.max(4, rect.width * sx),
      height: Math.max(4, rect.height * sy),
    };
  };

  const toDisplayPoint = (point: PreviewAnnotationPoint) => {
    if (!metrics) return null;
    return {
      x: metrics.drawLeft + (point.x / metrics.viewportWidth) * metrics.drawWidth,
      y: metrics.drawTop + (point.y / metrics.viewportHeight) * metrics.drawHeight,
    };
  };

  const inspectAndRecord = async (point: PreviewAnnotationPoint, addFallbackBox: boolean) => {
    if (!access) return;
    setInspecting(true);
    const inspected = await inspectPreviewStreamPoint({ access, threadId, tabId }, point).finally(
      () => setInspecting(false),
    );
    if (inspected) {
      const { rect, ...element } = inspected;
      setElements((prev) => [
        ...prev,
        {
          id: randomUUID(),
          element,
          rect:
            rect.width > 0 && rect.height > 0
              ? rect
              : { x: Math.max(0, point.x - 16), y: Math.max(0, point.y - 16), width: 32, height: 32 },
        },
      ]);
      return;
    }
    if (addFallbackBox) {
      setRegions((prev) => [
        ...prev,
        {
          id: randomUUID(),
          rect: { x: Math.max(0, point.x - 18), y: Math.max(0, point.y - 18), width: 36, height: 36 },
        },
      ]);
    }
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const point = toPagePoint(event.clientX, event.clientY);
    if (!point) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    if (mode === "region") {
      dragOriginRef.current = point;
      setDraftRegion({ x: point.x, y: point.y, width: 0, height: 0 });
    } else if (mode === "draw") {
      activeStrokeRef.current = [point];
      setDraftStroke([point]);
    } else {
      void inspectAndRecord(point, true);
    }
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const point = toPagePoint(event.clientX, event.clientY);
    if (!point) return;
    if (mode === "region" && dragOriginRef.current) {
      const origin = dragOriginRef.current;
      setDraftRegion({
        x: Math.min(origin.x, point.x),
        y: Math.min(origin.y, point.y),
        width: Math.abs(point.x - origin.x),
        height: Math.abs(point.y - origin.y),
      });
    } else if (mode === "draw" && activeStrokeRef.current.length > 0) {
      const next = [...activeStrokeRef.current, point];
      activeStrokeRef.current = next;
      setDraftStroke(next);
    }
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (mode === "region" && dragOriginRef.current) {
      const origin = dragOriginRef.current;
      dragOriginRef.current = null;
      const point = toPagePoint(event.clientX, event.clientY) ?? origin;
      const rect: PreviewAnnotationRect = {
        x: Math.min(origin.x, point.x),
        y: Math.min(origin.y, point.y),
        width: Math.abs(point.x - origin.x),
        height: Math.abs(point.y - origin.y),
      };
      setDraftRegion(null);
      if (rect.width >= MIN_REGION_PX && rect.height >= MIN_REGION_PX) {
        setRegions((prev) => [...prev, { id: randomUUID(), rect }]);
        void inspectAndRecord(
          {
            x: Math.round(rect.x + rect.width / 2),
            y: Math.round(rect.y + rect.height / 2),
          },
          false,
        );
      } else {
        void inspectAndRecord(point, true);
      }
    } else if (mode === "draw" && activeStrokeRef.current.length > 0) {
      const pts = activeStrokeRef.current;
      activeStrokeRef.current = [];
      setDraftStroke(null);
      const xs = pts.map((p) => p.x);
      const ys = pts.map((p) => p.y);
      const minX = Math.min(...xs);
      const minY = Math.min(...ys);
      const maxX = Math.max(...xs);
      const maxY = Math.max(...ys);
      setStrokes((prev) => [
        ...prev,
        {
          id: randomUUID(),
          color: "#3b82f6",
          width: 3,
          points: pts,
          bounds: {
            x: minX,
            y: minY,
            width: Math.max(4, maxX - minX),
            height: Math.max(4, maxY - minY),
          },
        },
      ]);
    }
  };

  const buildAnnotatedScreenshot = () => {
    const canvas = surfaceRef.current?.canvas();
    const metrics = surfaceRef.current?.getFrameMetrics();
    if (!canvas || !metrics) return null;

    const full = document.createElement("canvas");
    full.width = canvas.width;
    full.height = canvas.height;
    const ctx = full.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(canvas, 0, 0);

    const sx = canvas.width / metrics.viewportWidth;
    const sy = canvas.height / metrics.viewportHeight;

    ctx.lineWidth = Math.max(2, Math.round(2.5 * sx));
    for (const region of regions) {
      ctx.strokeStyle = "#3b82f6";
      ctx.fillStyle = "rgba(59, 130, 246, 0.14)";
      ctx.fillRect(region.rect.x * sx, region.rect.y * sy, region.rect.width * sx, region.rect.height * sy);
      ctx.strokeRect(region.rect.x * sx, region.rect.y * sy, region.rect.width * sx, region.rect.height * sy);
    }
    for (const item of elements) {
      ctx.strokeStyle = "#22c55e";
      ctx.fillStyle = "rgba(34, 197, 94, 0.12)";
      ctx.fillRect(item.rect.x * sx, item.rect.y * sy, item.rect.width * sx, item.rect.height * sy);
      ctx.strokeRect(item.rect.x * sx, item.rect.y * sy, item.rect.width * sx, item.rect.height * sy);
    }
    for (const stroke of strokes) {
      if (stroke.points.length < 2) continue;
      ctx.strokeStyle = stroke.color;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      stroke.points.forEach((pt, idx) => {
        if (idx === 0) ctx.moveTo(pt.x * sx, pt.y * sy);
        else ctx.lineTo(pt.x * sx, pt.y * sy);
      });
      ctx.stroke();
    }

    const allRects: PreviewAnnotationRect[] = [
      ...regions.map((r) => r.rect),
      ...elements.map((e) => e.rect),
      ...strokes.map((s) => s.bounds),
    ];

    let cropX = 0;
    let cropY = 0;
    let cropW = canvas.width;
    let cropH = canvas.height;
    let pageCropRect: PreviewAnnotationRect = {
      x: 0,
      y: 0,
      width: metrics.viewportWidth,
      height: metrics.viewportHeight,
    };

    if (allRects.length > 0) {
      const minX = Math.min(...allRects.map((r) => r.x));
      const minY = Math.min(...allRects.map((r) => r.y));
      const maxX = Math.max(...allRects.map((r) => r.x + r.width));
      const maxY = Math.max(...allRects.map((r) => r.y + r.height));
      const padX = Math.max(CROP_PADDING_PX, (maxX - minX) * 0.2);
      const padY = Math.max(CROP_PADDING_PX, (maxY - minY) * 0.2);
      const pX = Math.max(0, Math.floor(minX - padX));
      const pY = Math.max(0, Math.floor(minY - padY));
      const pMaxX = Math.min(metrics.viewportWidth, Math.ceil(maxX + padX));
      const pMaxY = Math.min(metrics.viewportHeight, Math.ceil(maxY + padY));
      pageCropRect = { x: pX, y: pY, width: Math.max(1, pMaxX - pX), height: Math.max(1, pMaxY - pY) };
      cropX = Math.round(pageCropRect.x * sx);
      cropY = Math.round(pageCropRect.y * sy);
      cropW = Math.max(1, Math.round(pageCropRect.width * sx));
      cropH = Math.max(1, Math.round(pageCropRect.height * sy));
    }

    const out = document.createElement("canvas");
    out.width = cropW;
    out.height = cropH;
    const outCtx = out.getContext("2d");
    if (!outCtx) return null;
    outCtx.drawImage(full, cropX, cropY, cropW, cropH, 0, 0, cropW, cropH);
    return {
      dataUrl: out.toDataURL("image/png"),
      width: cropW,
      height: cropH,
      cropRect: pageCropRect,
    };
  };

  const hasMarks = regions.length > 0 || elements.length > 0 || strokes.length > 0;
  const canSubmit = hasMarks || comment.trim().length > 0;

  const submit = (submission: PreviewAnnotationSubmission) => {
    if (!canSubmit) return;
    const screenshot = buildAnnotatedScreenshot();
    onSubmit(
      {
        id: randomUUID(),
        pageUrl,
        pageTitle,
        comment: comment.trim(),
        elements,
        regions,
        strokes,
        styleChanges: [],
        screenshot,
        createdAt: new Date().toISOString(),
      },
      submission,
    );
  };

  const clearMarks = () => {
    setRegions([]);
    setElements([]);
    setStrokes([]);
  };

  const renderedRegions = [
    ...regions.map((r) => ({ id: r.id, rect: r.rect, draft: false })),
    ...(draftRegion ? [{ id: "draft", rect: draftRegion, draft: true }] : []),
  ];

  return (
    <div
      ref={overlayRef}
      className="absolute inset-0 z-20 select-none"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          onCancel();
        }
      }}
    >
      <div
        className={cn(
          "absolute inset-0 bg-black/10",
          mode === "element" ? "cursor-pointer" : "cursor-crosshair",
        )}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
      >
        {renderedRegions.map((item) => {
          const box = toDisplayRect(item.rect);
          if (!box) return null;
          return (
            <div
              key={item.id}
              className={cn(
                "pointer-events-none absolute rounded-sm border-2 border-primary bg-primary/15",
                item.draft && "border-dashed",
              )}
              style={box}
            />
          );
        })}

        {elements.map((item) => {
          const box = toDisplayRect(item.rect);
          if (!box) return null;
          return (
            <div
              key={item.id}
              className="pointer-events-none absolute rounded-sm border-2 border-ring bg-ring/15"
              style={box}
            >
              <span className="absolute -top-5 left-0 max-w-52 truncate rounded bg-primary px-1.5 py-0.5 text-3xs font-medium text-primary-foreground shadow">
                {item.element.componentName ?? item.element.selector ?? item.element.tagName}
              </span>
            </div>
          );
        })}

        <svg className="pointer-events-none absolute inset-0 h-full w-full text-primary">
          {[
            ...strokes.map((s) => ({ id: s.id, points: s.points })),
            ...(draftStroke ? [{ id: "draft-stroke", points: draftStroke }] : []),
          ].map((stroke) => {
            const displayPts = stroke.points
              .map((p) => toDisplayPoint(p))
              .filter((p): p is { x: number; y: number } => p !== null);
            if (displayPts.length < 2) return null;
            return (
              <polyline
                key={stroke.id}
                fill="none"
                stroke="currentColor"
                strokeWidth="3"
                strokeLinecap="round"
                strokeLinejoin="round"
                points={displayPts.map((p) => `${p.x},${p.y}`).join(" ")}
              />
            );
          })}
        </svg>
      </div>

      {/* Top mode switcher */}
      <div className="pointer-events-auto absolute top-3 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1 rounded-full border border-border bg-background/95 p-1 shadow-lg backdrop-blur">
        <Button
          type="button"
          size="xs"
          variant={mode === "region" ? "secondary" : "ghost"}
          onClick={() => setMode("region")}
        >
          <SquareDashed className="size-3.5" />
          <span>{gt("Area")}</span>
        </Button>
        <Button
          type="button"
          size="xs"
          variant={mode === "element" ? "secondary" : "ghost"}
          onClick={() => setMode("element")}
        >
          <MousePointerClick className="size-3.5" />
          <span>{gt("Element")}</span>
        </Button>
        <Button
          type="button"
          size="xs"
          variant={mode === "draw" ? "secondary" : "ghost"}
          onClick={() => setMode("draw")}
        >
          <Pen className="size-3.5" />
          <span>{gt("Draw")}</span>
        </Button>
        {hasMarks ? (
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            onClick={clearMarks}
            aria-label={gt("Clear marks")}
          >
            <Trash2 className="size-3.5" />
          </Button>
        ) : null}
      </div>

      {/* Bottom comment + submit bar */}
      <div className="pointer-events-auto absolute right-3 bottom-3 left-3 z-30 mx-auto flex max-w-xl items-center gap-1.5 rounded-xl border border-border bg-background/95 p-1.5 shadow-lg backdrop-blur">
        <input
          ref={commentInputRef}
          type="text"
          value={comment}
          onChange={(event) => setComment(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && canSubmit) {
              event.preventDefault();
              submit(canSend ? "send" : "attach");
            }
          }}
          placeholder={
            inspecting
              ? gt("Inspecting element...")
              : gt("Describe what the agent should do here...")
          }
          aria-label={gt("Annotation note")}
          className="h-7 min-w-0 flex-1 bg-transparent px-2 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
        />
        <Button type="button" size="xs" variant="ghost" onClick={onCancel} aria-label={gt("Cancel")}>
          <X className="size-3.5" />
        </Button>
        <Button
          type="button"
          size="xs"
          variant="secondary"
          disabled={!canSubmit}
          onClick={() => submit("attach")}
        >
          {gt("Attach")}
        </Button>
        {canSend ? (
          <Button
            type="button"
            size="xs"
            disabled={!canSubmit}
            onClick={() => submit("send")}
          >
            <Send className="size-3" />
            <span>{gt("Send")}</span>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

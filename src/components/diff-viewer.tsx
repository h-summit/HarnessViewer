"use client";

import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

import { diffLines } from "diff";

import { cn } from "@/lib/cn";
import { REDACTED_JSON_VALUE_MARKER } from "@/lib/json";

interface DiffViewerProps {
  current: string;
  previous?: string | null;
  currentLabel?: string;
  previousLabel?: string;
  displayMode?: "changes" | "all";
  truncateLongLines?: boolean;
  truncationLimit?: number;
  onLineClick?: ((line: string) => void) | null;
}

interface DiffRow {
  kind: "added" | "removed" | "unchanged";
  leftNumber: number | null;
  rightNumber: number | null;
  text: string;
}

interface OverviewSegment {
  kind: "added" | "removed";
  start: number;
  length: number;
}

interface DiffGapRow {
  kind: "gap";
  omittedCount: number;
}

type VisibleDiffRow =
  | {
      kind: "row";
      row: DiffRow;
      sourceIndex: number;
    }
  | DiffGapRow;

const monoTextClass =
  "font-['IBM_Plex_Mono','SFMono-Regular','Consolas','Liberation_Mono',monospace]";
const diffTableClass = "overflow-auto max-h-[min(78vh,1200px)]";
const diffRowBaseClass = cn(
  "grid items-stretch text-[0.8rem] leading-[1.4]",
  monoTextClass,
  "[grid-template-columns:40px_40px_16px_minmax(0,1fr)]",
  "max-[760px]:[grid-template-columns:36px_36px_16px_minmax(0,1fr)]",
  "max-[720px]:[grid-template-columns:34px_34px_14px_minmax(0,1fr)]",
);
const diffLineCellClass =
  "select-none border-r border-[rgba(18,78,102,0.08)] bg-[rgba(18,78,102,0.035)] px-1 py-[6px] text-right text-[0.7rem] leading-[1.3] text-[#6b7883]";
const diffContentClass = cn(
  monoTextClass,
  "m-0 overflow-x-auto whitespace-pre-wrap break-words px-2.5 py-[6px] text-[0.8rem] leading-[1.4]",
);

const rowToneClass: Record<DiffRow["kind"] | "plain", string> = {
  added: "bg-[#edf9f1]",
  removed: "bg-[#fff3ef]",
  unchanged: "bg-[rgba(255,255,255,0.52)]",
  plain: "bg-[rgba(255,255,255,0.52)]",
};

const markerToneClass: Record<DiffRow["kind"] | "plain", string> = {
  added: "bg-[rgba(86,179,125,0.14)] text-[#17623a]",
  removed: "bg-[rgba(199,93,77,0.12)] text-[#a5432c]",
  unchanged: "",
  plain: "",
};
const hiddenValueBadgeClass =
  "inline-flex translate-y-[-1px] items-center rounded-[6px] border border-[rgba(199,93,77,0.24)] bg-[linear-gradient(180deg,rgba(199,93,77,0.14)_0%,rgba(199,93,77,0.1)_100%)] px-1.5 py-px text-[0.69rem] font-extrabold uppercase tracking-[0.06em] text-[#a5432c] shadow-[inset_0_1px_0_rgba(255,255,255,0.55)]";
const hiddenNativeScrollbarClass = cn(
  "[scrollbar-width:none]",
  "[-ms-overflow-style:none]",
  "[&::-webkit-scrollbar]:h-0",
  "[&::-webkit-scrollbar]:w-0",
  "[&::-webkit-scrollbar-thumb]:bg-transparent",
  "[&::-webkit-scrollbar-track]:bg-transparent",
);
const overviewTrackClass =
  "relative h-full w-[10px] overflow-hidden rounded-full border border-[rgba(18,78,102,0.12)] bg-[linear-gradient(180deg,rgba(18,78,102,0.08)_0%,rgba(18,78,102,0.03)_100%)]";
const overviewSegmentToneClass: Record<OverviewSegment["kind"], string> = {
  added: "bg-[rgba(86,179,125,0.72)]",
  removed: "bg-[rgba(199,93,77,0.72)]",
};
const changesContextRows = 3;
const defaultTruncationLimit = 1000;

type DiffLineToken =
  | {
      kind: "text";
      value: string;
    }
  | {
      kind: "badge";
      label: "hidden";
    };

function buildRows(previous: string, current: string): DiffRow[] {
  let leftNumber = 1;
  let rightNumber = 1;
  const rows: DiffRow[] = [];
  const parts = diffLines(previous, current);

  for (const part of parts) {
    const lines = part.value.split("\n");
    if (lines.at(-1) === "") {
      lines.pop();
    }

    for (const line of lines) {
      if (part.added) {
        rows.push({
          kind: "added",
          leftNumber: null,
          rightNumber,
          text: line,
        });
        rightNumber += 1;
        continue;
      }

      if (part.removed) {
        rows.push({
          kind: "removed",
          leftNumber,
          rightNumber: null,
          text: line,
        });
        leftNumber += 1;
        continue;
      }

      rows.push({
        kind: "unchanged",
        leftNumber,
        rightNumber,
        text: line,
      });
      leftNumber += 1;
      rightNumber += 1;
    }
  }

  return rows;
}

function handleInteractiveLineKeyDown(
  event: KeyboardEvent<HTMLDivElement>,
  line: string,
  onLineClick: ((line: string) => void) | null | undefined,
) {
  if (!onLineClick || (event.key !== "Enter" && event.key !== " ")) {
    return;
  }

  event.preventDefault();
  onLineClick(line);
}

function renderLineBadge(label: "hidden" | "truncated", key: string, className?: string) {
  return (
    <span className={cn(hiddenValueBadgeClass, className)} key={key}>
      {label}
    </span>
  );
}

function buildDiffLineTokens(text: string): DiffLineToken[] {
  const markerToken = `"${REDACTED_JSON_VALUE_MARKER}"`;
  if (!text.includes(markerToken)) {
    return [
      {
        kind: "text",
        value: text,
      },
    ];
  }

  const parts = text.split(markerToken);

  return parts.flatMap<DiffLineToken>((part, index) => {
    if (index === parts.length - 1) {
      return [
        {
          kind: "text",
          value: part,
        },
      ];
    }

    return [
      {
        kind: "text",
        value: part,
      },
      {
        kind: "badge",
        label: "hidden",
      },
    ];
  });
}

function truncateDiffLineTokens(tokens: DiffLineToken[], limit: number) {
  let remainingCharacters = limit;
  let truncated = false;
  const visibleTokens: DiffLineToken[] = [];

  for (const token of tokens) {
    if (remainingCharacters <= 0) {
      truncated = true;
      break;
    }

    if (token.kind === "badge") {
      visibleTokens.push(token);
      continue;
    }

    if (token.value.length <= remainingCharacters) {
      visibleTokens.push(token);
      remainingCharacters -= token.value.length;
      continue;
    }

    visibleTokens.push({
      kind: "text",
      value: token.value.slice(0, remainingCharacters),
    });
    truncated = true;
    break;
  }

  return {
    visibleTokens,
    truncated,
  };
}

function renderDiffLineText(
  text: string,
  truncateLongLines: boolean,
  truncationLimit: number,
): ReactNode {
  const tokens = buildDiffLineTokens(text);
  const { visibleTokens, truncated } = truncateLongLines
    ? truncateDiffLineTokens(tokens, truncationLimit)
    : {
        visibleTokens: tokens,
        truncated: false,
      };
  const renderedParts = visibleTokens.flatMap<ReactNode>((token, index) => {
    if (token.kind === "text") {
      return [token.value];
    }

    return [renderLineBadge(token.label, `hidden-${index}`)];
  });

  if (truncated) {
    renderedParts.push(renderLineBadge("truncated", "truncated", "ml-1.5"));
  }

  if (renderedParts.length === 0) {
    return " ";
  }

  if (
    renderedParts.length === 1 &&
    typeof renderedParts[0] === "string" &&
    renderedParts[0] === ""
  ) {
    return " ";
  }

  return renderedParts;
}

function buildOverviewSegments(rows: DiffRow[]): OverviewSegment[] {
  const segments: OverviewSegment[] = [];
  let currentSegment: OverviewSegment | null = null;

  rows.forEach((row, index) => {
    if (row.kind !== "added" && row.kind !== "removed") {
      currentSegment = null;
      return;
    }

    if (currentSegment && currentSegment.kind === row.kind) {
      currentSegment.length += 1;
      return;
    }

    currentSegment = {
      kind: row.kind,
      start: index,
      length: 1,
    };
    segments.push(currentSegment);
  });

  return segments;
}

function buildChangeWindows(rows: DiffRow[], contextRowCount: number): VisibleDiffRow[] {
  const changedIndices = rows.flatMap((row, index) =>
    row.kind === "unchanged" ? [] : [index],
  );

  if (changedIndices.length === 0) {
    return [];
  }

  const windows: Array<{ start: number; end: number }> = [];

  for (const changedIndex of changedIndices) {
    const nextWindow = {
      start: Math.max(changedIndex - contextRowCount, 0),
      end: Math.min(changedIndex + contextRowCount, rows.length - 1),
    };
    const previousWindow = windows.at(-1);

    if (!previousWindow || nextWindow.start > previousWindow.end + 1) {
      windows.push(nextWindow);
      continue;
    }

    previousWindow.end = Math.max(previousWindow.end, nextWindow.end);
  }

  const visibleRows: VisibleDiffRow[] = [];

  windows.forEach((window, windowIndex) => {
    if (windowIndex > 0) {
      const previousWindow = windows[windowIndex - 1];
      const omittedCount = window.start - previousWindow.end - 1;
      if (omittedCount > 0) {
        visibleRows.push({
          kind: "gap",
          omittedCount,
        });
      }
    }

    for (let rowIndex = window.start; rowIndex <= window.end; rowIndex += 1) {
      visibleRows.push({
        kind: "row",
        row: rows[rowIndex],
        sourceIndex: rowIndex,
      });
    }
  });

  return visibleRows;
}

function renderDiffLineRow(
  key: string,
  leftNumber: number | null,
  rightNumber: number | null,
  marker: string,
  text: string,
  toneClass: string,
  markerClass: string,
  truncateLongLines: boolean,
  truncationLimit: number,
  onLineClick: ((line: string) => void) | null | undefined,
) {
  const isInteractive = Boolean(onLineClick && text.trim());

  return (
    <div
      aria-label={
        isInteractive
          ? `Inspect payload line ${rightNumber ?? leftNumber ?? 1}`
          : undefined
      }
      className={cn(
        diffRowBaseClass,
        toneClass,
        isInteractive &&
          "cursor-pointer transition duration-150 hover:bg-[rgba(18,78,102,0.07)] focus-visible:bg-[rgba(18,78,102,0.07)] focus-visible:outline-none",
      )}
      key={key}
      onClick={isInteractive ? () => onLineClick?.(text) : undefined}
      onKeyDown={
        isInteractive
          ? (event) => handleInteractiveLineKeyDown(event, text, onLineClick)
          : undefined
      }
      role={isInteractive ? "button" : undefined}
      tabIndex={isInteractive ? 0 : undefined}
    >
      <div className={diffLineCellClass}>{leftNumber === null ? "" : leftNumber}</div>
      <div className={diffLineCellClass}>{rightNumber === null ? "" : rightNumber}</div>
      <div className={cn(diffLineCellClass, "text-center font-black", markerClass)}>
        {marker}
      </div>
      <pre className={diffContentClass}>
        {renderDiffLineText(text, truncateLongLines, truncationLimit)}
      </pre>
    </div>
  );
}

function renderSingle(
  text: string,
  truncateLongLines: boolean,
  truncationLimit: number,
  onLineClick: ((line: string) => void) | null | undefined,
) {
  const lines = text.split("\n");

  return (
    <div className={diffTableClass}>
      {lines.map((line, index) => (
        renderDiffLineRow(
          `${index}-${line}`,
          index + 1,
          index + 1,
          " ",
          line,
          rowToneClass.plain,
          markerToneClass.plain,
          truncateLongLines,
          truncationLimit,
          onLineClick,
        )
      ))}
    </div>
  );
}

function renderGapRow(key: string, omittedCount: number) {
  return (
    <div
      className={cn(
        diffRowBaseClass,
        "bg-[linear-gradient(180deg,rgba(18,78,102,0.045)_0%,rgba(18,78,102,0.02)_100%)] text-[#5f6e79]",
      )}
      key={key}
    >
      <div
        className={cn(
          diffLineCellClass,
          "col-span-3 border-r border-[rgba(18,78,102,0.08)] bg-[rgba(18,78,102,0.05)] text-center font-bold tracking-[0.04em]",
        )}
      >
        ...
      </div>
      <div className="px-2.5 py-[6px] text-[0.76rem] font-semibold italic leading-[1.4] text-[#5f6e79]">
        {omittedCount} unchanged {omittedCount === 1 ? "line" : "lines"} hidden
      </div>
    </div>
  );
}

export function DiffViewer({
  current,
  previous,
  currentLabel = "Current",
  previousLabel = "Previous",
  displayMode = "all",
  truncateLongLines = false,
  truncationLimit = defaultTruncationLimit,
  onLineClick = null,
}: DiffViewerProps) {
  const scrollViewportRef = useRef<HTMLDivElement | null>(null);
  const overviewTrackRef = useRef<HTMLDivElement | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const [viewportThumbStyle, setViewportThumbStyle] = useState({
    top: 0,
    height: 1,
  });
  const rows = previous ? buildRows(previous, current) : [];
  const visibleRows =
    displayMode === "changes"
      ? buildChangeWindows(rows, changesContextRows)
      : rows.map((row, index) => ({
          kind: "row" as const,
          row,
          sourceIndex: index,
        }));
  const showScrollOverview = displayMode === "all" && rows.length > 0;
  const overviewSegments = showScrollOverview ? buildOverviewSegments(rows) : [];

  function updateViewportThumb() {
    const element = scrollViewportRef.current;
    if (!element) {
      return;
    }

    const { clientHeight, scrollHeight, scrollTop } = element;
    if (scrollHeight <= 0 || clientHeight <= 0) {
      setViewportThumbStyle({
        top: 0,
        height: 1,
      });
      return;
    }

    const nextHeight = Math.min(Math.max(clientHeight / scrollHeight, 0.08), 1);
    const rawTop = scrollTop / scrollHeight;
    const nextTop = Math.min(Math.max(rawTop, 0), Math.max(1 - nextHeight, 0));

    setViewportThumbStyle({
      top: nextTop,
      height: nextHeight,
    });
  }

  function scrollViewportFromTrackPointer(clientY: number) {
    const viewport = scrollViewportRef.current;
    const track = overviewTrackRef.current;
    if (!viewport || !track) {
      return;
    }

    const rect = track.getBoundingClientRect();
    if (rect.height <= 0) {
      return;
    }

    const pointerRatio = (clientY - rect.top) / rect.height;
    const thumbHeight = Math.min(Math.max(viewportThumbStyle.height, 0.08), 1);
    const thumbTravel = Math.max(1 - thumbHeight, 0.0001);
    const thumbTopRatio = Math.min(
      Math.max(pointerRatio - thumbHeight / 2, 0),
      thumbTravel,
    );
    const scrollableHeight = Math.max(
      viewport.scrollHeight - viewport.clientHeight,
      0,
    );
    const nextScrollTop = (thumbTopRatio / thumbTravel) * scrollableHeight;

    viewport.scrollTop = nextScrollTop;
    updateViewportThumb();
  }

  function handleOverviewPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    activePointerIdRef.current = event.pointerId;
    event.currentTarget.setPointerCapture(event.pointerId);
    scrollViewportFromTrackPointer(event.clientY);
  }

  function handleOverviewPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (activePointerIdRef.current !== event.pointerId) {
      return;
    }

    scrollViewportFromTrackPointer(event.clientY);
  }

  function handleOverviewPointerEnd(event: ReactPointerEvent<HTMLDivElement>) {
    if (activePointerIdRef.current !== event.pointerId) {
      return;
    }

    activePointerIdRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  useEffect(() => {
    const frameId = window.requestAnimationFrame(() => {
      updateViewportThumb();
    });

    const element = scrollViewportRef.current;
    if (!element || typeof ResizeObserver === "undefined") {
      return () => {
        window.cancelAnimationFrame(frameId);
      };
    }

    const resizeObserver = new ResizeObserver(() => {
      updateViewportThumb();
    });

    resizeObserver.observe(element);
    window.addEventListener("resize", updateViewportThumb);

    return () => {
      window.cancelAnimationFrame(frameId);
      resizeObserver.disconnect();
      window.removeEventListener("resize", updateViewportThumb);
    };
  }, [current, previous, displayMode, truncateLongLines, truncationLimit]);

  if (!previous) {
    return renderSingle(current, truncateLongLines, truncationLimit, onLineClick);
  }

  return (
    <div className="overflow-hidden rounded-[16px] border border-[rgba(18,78,102,0.12)] bg-[rgba(255,255,255,0.58)]">
      <div className="grid grid-cols-2 gap-0 border-b border-[rgba(18,78,102,0.08)] bg-[rgba(18,78,102,0.06)] px-2.5 py-1.5 text-[0.69rem] font-bold uppercase tracking-[0.08em] text-[#6b7883] max-[760px]:grid-cols-1 max-[760px]:gap-1">
        <span>{previousLabel}</span>
        <span>{currentLabel}</span>
      </div>
      <div className="flex items-stretch gap-0">
        <div
          className={cn(
            diffTableClass,
            "min-w-0 flex-1",
            showScrollOverview && hiddenNativeScrollbarClass,
          )}
          onScroll={showScrollOverview ? updateViewportThumb : undefined}
          ref={scrollViewportRef}
        >
          {visibleRows.length === 0 ? (
            <div className="grid min-h-[140px] place-items-center gap-2 p-4 text-center text-[#5f6e79]">
              <strong className="m-0">No differences in this view.</strong>
              <p className="m-0">Switch to full content to inspect the complete payload.</p>
            </div>
          ) : (
            visibleRows.map((item, index) => {
              if (item.kind === "gap") {
                return renderGapRow(`gap-${index}-${item.omittedCount}`, item.omittedCount);
              }

              const { row, sourceIndex } = item;
              return renderDiffLineRow(
                `${sourceIndex}-${row.leftNumber ?? "x"}-${row.rightNumber ?? "x"}-${row.text}`,
                row.leftNumber,
                row.rightNumber,
                row.kind === "added" ? "+" : row.kind === "removed" ? "-" : " ",
                row.text,
                rowToneClass[row.kind],
                markerToneClass[row.kind],
                truncateLongLines,
                truncationLimit,
                onLineClick,
              );
            })
          )}
        </div>

        {showScrollOverview ? (
          <div className="flex w-4 shrink-0 items-stretch justify-center border-l border-[rgba(18,78,102,0.08)] bg-[rgba(18,78,102,0.025)] py-1">
            <div
              className={cn(
                overviewTrackClass,
                "cursor-pointer touch-none select-none",
              )}
              onPointerCancel={handleOverviewPointerEnd}
              onPointerDown={handleOverviewPointerDown}
              onPointerMove={handleOverviewPointerMove}
              onPointerUp={handleOverviewPointerEnd}
              ref={overviewTrackRef}
            >
              {overviewSegments.map((segment, index) => {
                const top = (segment.start / rows.length) * 100;
                const height = Math.max((segment.length / rows.length) * 100, 0.7);

                return (
                  <div
                    className={cn(
                      "absolute inset-x-0 rounded-full",
                      overviewSegmentToneClass[segment.kind],
                    )}
                    key={`${segment.kind}-${segment.start}-${segment.length}-${index}`}
                    style={{
                      top: `${top}%`,
                      height: `${height}%`,
                    }}
                  />
                );
              })}

              <div
                className="pointer-events-none absolute inset-x-0 rounded-full border border-[rgba(18,78,102,0.26)] bg-[rgba(18,78,102,0.14)] shadow-[0_0_0_1px_rgba(255,255,255,0.25)]"
                style={{
                  top: `${viewportThumbStyle.top * 100}%`,
                  height: `${Math.max(viewportThumbStyle.height * 100, 8)}%`,
                }}
              />
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

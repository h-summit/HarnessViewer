"use client";

import type { KeyboardEvent } from "react";

import { diffLines } from "diff";

import { cn } from "@/lib/cn";

interface DiffViewerProps {
  current: string;
  previous?: string | null;
  currentLabel?: string;
  previousLabel?: string;
  displayMode?: "changes" | "all";
  onLineClick?: ((line: string) => void) | null;
}

interface DiffRow {
  kind: "added" | "removed" | "unchanged";
  leftNumber: number | null;
  rightNumber: number | null;
  text: string;
}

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

function renderDiffLineRow(
  key: string,
  leftNumber: number | null,
  rightNumber: number | null,
  marker: string,
  text: string,
  toneClass: string,
  markerClass: string,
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
      <pre className={diffContentClass}>{text || " "}</pre>
    </div>
  );
}

function renderSingle(
  text: string,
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
          onLineClick,
        )
      ))}
    </div>
  );
}

export function DiffViewer({
  current,
  previous,
  currentLabel = "Current",
  previousLabel = "Previous",
  displayMode = "all",
  onLineClick = null,
}: DiffViewerProps) {
  if (!previous) {
    return renderSingle(current, onLineClick);
  }

  const rows = buildRows(previous, current);
  const visibleRows =
    displayMode === "changes"
      ? rows.filter((row) => row.kind !== "unchanged")
      : rows;

  return (
    <div className="overflow-hidden rounded-[16px] border border-[rgba(18,78,102,0.12)] bg-[rgba(255,255,255,0.58)]">
      <div className="grid grid-cols-2 gap-0 border-b border-[rgba(18,78,102,0.08)] bg-[rgba(18,78,102,0.06)] px-2.5 py-1.5 text-[0.69rem] font-bold uppercase tracking-[0.08em] text-[#6b7883] max-[760px]:grid-cols-1 max-[760px]:gap-1">
        <span>{previousLabel}</span>
        <span>{currentLabel}</span>
      </div>
      <div className={diffTableClass}>
        {visibleRows.length === 0 ? (
          <div className="grid min-h-[140px] place-items-center gap-2 p-4 text-center text-[#5f6e79]">
            <strong className="m-0">No differences in this view.</strong>
            <p className="m-0">Switch to full content to inspect the complete payload.</p>
          </div>
        ) : (
          visibleRows.map((row, index) => (
            renderDiffLineRow(
              `${index}-${row.leftNumber ?? "x"}-${row.rightNumber ?? "x"}-${row.text}`,
              row.leftNumber,
              row.rightNumber,
              row.kind === "added" ? "+" : row.kind === "removed" ? "-" : " ",
              row.text,
              rowToneClass[row.kind],
              markerToneClass[row.kind],
              onLineClick,
            )
          ))
        )}
      </div>
    </div>
  );
}

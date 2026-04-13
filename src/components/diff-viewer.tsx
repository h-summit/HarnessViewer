"use client";

import {
  useEffect,
  useRef,
  useState,
  useMemo,
  useCallback,
  type ReactNode,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

import { diffLines } from "diff";

import { cn } from "@/lib/cn";
import { REDACTED_JSON_VALUE_MARKER, tryParseTextAsJson } from "@/lib/json";

interface DiffViewerProps {
  current: string;
  previous?: string | null;
  currentLabel?: string;
  previousLabel?: string;
  displayMode?: "changes" | "all";
  diffStrategy?: "line" | "json-top-level-fields";
  truncateLongLines?: boolean;
  truncationLimit?: number;
  foldCommand?: {
    action: "expand-all" | "collapse-all";
    nonce: number;
  } | null;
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
  top: number;
  height: number;
}

interface JsonFoldMeta {
  endLine: number;
  kind: "object" | "array";
}

interface JsonLineMeta {
  path: string;
  fold?: JsonFoldMeta;
}

interface JsonTreeModel {
  lines: string[];
  metaByLineNumber: Map<number, JsonLineMeta>;
  foldStartLineByPath: Map<string, number>;
}

interface JsonTopLevelFieldBlock {
  key: string;
  path: string;
  startLine: number;
  endLine: number;
  lines: string[];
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
  "[grid-template-columns:24px_40px_40px_16px_minmax(0,1fr)]",
  "max-[760px]:[grid-template-columns:22px_36px_36px_16px_minmax(0,1fr)]",
  "max-[720px]:[grid-template-columns:20px_34px_34px_14px_minmax(0,1fr)]",
);
const diffFoldCellClass =
  "flex items-center justify-center border-r border-[rgba(18,78,102,0.08)] bg-[rgba(18,78,102,0.03)] px-0.5 py-[6px]";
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

interface FoldControl {
  path: string;
  isExpanded: boolean;
}

interface RowJsonInfo {
  leftMeta: JsonLineMeta | null;
  rightMeta: JsonLineMeta | null;
  pathLabel: string | null;
  foldControl: FoldControl | null;
}

interface RenderedRowItem {
  key: string;
  row: DiffRow;
  sourceIndex: number;
  jsonInfo: RowJsonInfo | null;
}

interface DiffLineRowProps {
  leftNumber: number | null;
  rightNumber: number | null;
  marker: string;
  text: string;
  toneClass: string;
  markerClass: string;
  truncateLongLines: boolean;
  truncationLimit: number;
  jsonInfo: RowJsonInfo | null;
  onToggleFold: ((path: string) => void) | null;
  onLineClick: ((line: string) => void) | null | undefined;
  rowRef?: ((node: HTMLDivElement | null) => void) | null;
}

function appendJsonPath(basePath: string, segment: string | number) {
  if (typeof segment === "number") {
    return `${basePath}[${segment}]`;
  }

  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(segment)
    ? `${basePath}.${segment}`
    : `${basePath}[${JSON.stringify(segment)}]`;
}

function buildJsonTreeModel(text: string): JsonTreeModel | null {
  const parsed = tryParseTextAsJson(text);
  if (parsed === null) {
    return null;
  }

  const lines = text.split("\n");
  const metaByLineNumber = new Map<number, JsonLineMeta>();
  const foldStartLineByPath = new Map<string, number>();
  let lineNumber = 1;

  function assignLineMeta(path: string, fold?: JsonFoldMeta) {
    metaByLineNumber.set(lineNumber, {
      path,
      fold,
    });
  }

  function walk(value: unknown, path: string) {
    if (Array.isArray(value)) {
      if (value.length === 0) {
        assignLineMeta(path);
        lineNumber += 1;
        return;
      }

      const startLine = lineNumber;
      assignLineMeta(path, {
        endLine: startLine,
        kind: "array",
      });
      foldStartLineByPath.set(path, startLine);
      lineNumber += 1;

      value.forEach((entry, index) => {
        walk(entry, appendJsonPath(path, index));
      });

      assignLineMeta(path);
      const startMeta = metaByLineNumber.get(startLine);
      if (startMeta?.fold) {
        startMeta.fold.endLine = lineNumber;
      }
      lineNumber += 1;
      return;
    }

    if (value && typeof value === "object") {
      const entries = Object.entries(value);
      if (entries.length === 0) {
        assignLineMeta(path);
        lineNumber += 1;
        return;
      }

      const startLine = lineNumber;
      assignLineMeta(path, {
        endLine: startLine,
        kind: "object",
      });
      foldStartLineByPath.set(path, startLine);
      lineNumber += 1;

      entries.forEach(([key, entry]) => {
        walk(entry, appendJsonPath(path, key));
      });

      assignLineMeta(path);
      const startMeta = metaByLineNumber.get(startLine);
      if (startMeta?.fold) {
        startMeta.fold.endLine = lineNumber;
      }
      lineNumber += 1;
      return;
    }

    assignLineMeta(path);
    lineNumber += 1;
  }

  walk(parsed, "$");

  if (lineNumber - 1 !== lines.length) {
    return null;
  }

  return {
    lines,
    metaByLineNumber,
    foldStartLineByPath,
  };
}

function isPlainJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function findJsonPathStartLine(model: JsonTreeModel, path: string) {
  const foldStartLine = model.foldStartLineByPath.get(path);
  if (foldStartLine) {
    return foldStartLine;
  }

  for (const [lineNumber, meta] of model.metaByLineNumber.entries()) {
    if (meta.path === path) {
      return lineNumber;
    }
  }

  return null;
}

function buildJsonTopLevelFieldBlocks(
  text: string,
  model: JsonTreeModel | null,
): Map<string, JsonTopLevelFieldBlock> | null {
  if (
    !model ||
    model.lines.length < 3 ||
    model.lines[0] !== "{" ||
    model.lines.at(-1) !== "}"
  ) {
    return null;
  }

  const parsed = tryParseTextAsJson(text);
  if (!isPlainJsonObject(parsed)) {
    return null;
  }

  const blocks = new Map<string, JsonTopLevelFieldBlock>();

  for (const key of Object.keys(parsed)) {
    const path = appendJsonPath("$", key);
    const startLine = findJsonPathStartLine(model, path);
    if (!startLine) {
      return null;
    }

    const startMeta = model.metaByLineNumber.get(startLine) ?? null;
    const endLine = startMeta?.fold ? startMeta.fold.endLine : startLine;

    blocks.set(key, {
      key,
      path,
      startLine,
      endLine,
      lines: model.lines.slice(startLine - 1, endLine),
    });
  }

  return blocks;
}

function collectFoldablePaths(...models: Array<JsonTreeModel | null>) {
  const paths = new Set<string>();

  for (const model of models) {
    if (!model) {
      continue;
    }

    for (const path of model.foldStartLineByPath.keys()) {
      paths.add(path);
    }
  }

  return Array.from(paths).sort();
}

function describeJsonPath(
  leftMeta: JsonLineMeta | null,
  rightMeta: JsonLineMeta | null,
) {
  if (rightMeta?.path && leftMeta?.path) {
    if (rightMeta.path === leftMeta.path) {
      return rightMeta.path;
    }

    return `${rightMeta.path} · previous ${leftMeta.path}`;
  }

  if (rightMeta?.path) {
    return `${rightMeta.path} (current)`;
  }

  if (leftMeta?.path) {
    return `${leftMeta.path} (previous)`;
  }

  return null;
}

function pickFoldControl(
  leftMeta: JsonLineMeta | null,
  rightMeta: JsonLineMeta | null,
  collapsedPaths: ReadonlySet<string>,
): FoldControl | null {
  const activeMeta = rightMeta?.fold ? rightMeta : leftMeta?.fold ? leftMeta : null;
  if (!activeMeta?.fold) {
    return null;
  }

  return {
    path: activeMeta.path,
    isExpanded: !collapsedPaths.has(activeMeta.path),
  };
}

function isLineInsideCollapsedBlock(
  lineNumber: number | null,
  model: JsonTreeModel | null,
  collapsedPaths: ReadonlySet<string>,
) {
  if (!lineNumber || !model || collapsedPaths.size === 0) {
    return false;
  }

  for (const collapsedPath of collapsedPaths) {
    const collapsedStartLine = model.foldStartLineByPath.get(collapsedPath);
    if (!collapsedStartLine) {
      continue;
    }

    const collapsedMeta = model.metaByLineNumber.get(collapsedStartLine);
    if (!collapsedMeta?.fold) {
      continue;
    }

    if (
      lineNumber > collapsedStartLine &&
      lineNumber <= collapsedMeta.fold.endLine
    ) {
      return true;
    }
  }

  return false;
}

function buildRowsFromTextDiff(
  previous: string,
  current: string,
  leftStartNumber = 1,
  rightStartNumber = 1,
): DiffRow[] {
  let leftNumber = leftStartNumber;
  let rightNumber = rightStartNumber;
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

function buildRows(previous: string, current: string): DiffRow[] {
  return buildRowsFromTextDiff(previous, current);
}

function buildRowsForJsonFieldBlock(
  previousBlock: JsonTopLevelFieldBlock | null,
  currentBlock: JsonTopLevelFieldBlock | null,
): DiffRow[] {
  if (!previousBlock && !currentBlock) {
    return [];
  }

  if (!previousBlock && currentBlock) {
    return currentBlock.lines.map((line, index) => ({
      kind: "added",
      leftNumber: null,
      rightNumber: currentBlock.startLine + index,
      text: line,
    }));
  }

  if (previousBlock && !currentBlock) {
    return previousBlock.lines.map((line, index) => ({
      kind: "removed",
      leftNumber: previousBlock.startLine + index,
      rightNumber: null,
      text: line,
    }));
  }

  return buildRowsFromTextDiff(
    previousBlock!.lines.join("\n"),
    currentBlock!.lines.join("\n"),
    previousBlock!.startLine,
    currentBlock!.startLine,
  );
}

function buildJsonTopLevelFieldRows(
  previous: string,
  current: string,
  previousModel: JsonTreeModel | null,
  currentModel: JsonTreeModel | null,
): DiffRow[] | null {
  const previousBlocks = buildJsonTopLevelFieldBlocks(previous, previousModel);
  const currentBlocks = buildJsonTopLevelFieldBlocks(current, currentModel);

  if (!previousBlocks || !currentBlocks || !previousModel || !currentModel) {
    return null;
  }

  const topLevelKeys = Array.from(
    new Set([...previousBlocks.keys(), ...currentBlocks.keys()]),
  ).sort((left, right) => left.localeCompare(right));

  const previousLastLine = previousModel.lines.length;
  const currentLastLine = currentModel.lines.length;
  if (topLevelKeys.length === 0 || previousLastLine < 2 || currentLastLine < 2) {
    return null;
  }

  const rows: DiffRow[] = [
    {
      kind: "unchanged",
      leftNumber: 1,
      rightNumber: 1,
      text: currentModel.lines[0],
    },
  ];

  for (const key of topLevelKeys) {
    rows.push(
      ...buildRowsForJsonFieldBlock(
        previousBlocks.get(key) ?? null,
        currentBlocks.get(key) ?? null,
      ),
    );
  }

  rows.push({
    kind: "unchanged",
    leftNumber: previousLastLine,
    rightNumber: currentLastLine,
    text: currentModel.lines.at(-1) ?? "}",
  });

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

function measureOverviewSegments(
  rows: RenderedRowItem[],
  viewport: HTMLDivElement,
  rowElements: ReadonlyMap<string, HTMLDivElement>,
): OverviewSegment[] {
  const scrollHeight = viewport.scrollHeight;
  if (scrollHeight <= 0) {
    return [];
  }

  const viewportRect = viewport.getBoundingClientRect();
  const segments: OverviewSegment[] = [];
  let currentSegment: OverviewSegment | null = null;

  rows.forEach((item) => {
    const element = rowElements.get(item.key);
    if (!element) {
      currentSegment = null;
      return;
    }

    const { row } = item;
    if (row.kind !== "added" && row.kind !== "removed") {
      currentSegment = null;
      return;
    }

    const elementRect = element.getBoundingClientRect();
    const rowTop =
      (elementRect.top - viewportRect.top + viewport.scrollTop) / scrollHeight;
    const rowBottom =
      (elementRect.bottom - viewportRect.top + viewport.scrollTop) / scrollHeight;

    if (
      currentSegment &&
      currentSegment.kind === row.kind &&
      rowTop <= currentSegment.top + currentSegment.height + 0.001
    ) {
      const segmentBottom = Math.max(
        currentSegment.top + currentSegment.height,
        rowBottom,
      );
      currentSegment.height = segmentBottom - currentSegment.top;
      return;
    }

    currentSegment = {
      kind: row.kind,
      top: rowTop,
      height: Math.max(rowBottom - rowTop, 0),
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

function buildRenderedRows(
  rows: DiffRow[],
  currentModel: JsonTreeModel | null,
  previousModel: JsonTreeModel | null,
  collapsedPaths: ReadonlySet<string>,
): RenderedRowItem[] {
  return rows.flatMap((row, sourceIndex) => {
    if (
      isLineInsideCollapsedBlock(row.leftNumber, previousModel, collapsedPaths) ||
      isLineInsideCollapsedBlock(row.rightNumber, currentModel, collapsedPaths)
    ) {
      return [];
    }

      const leftMeta =
        row.leftNumber && previousModel
          ? previousModel.metaByLineNumber.get(row.leftNumber) ?? null
          : null;
      const rightMeta =
        row.rightNumber && currentModel
          ? currentModel.metaByLineNumber.get(row.rightNumber) ?? null
          : null;

      return {
        key: `${sourceIndex}-${row.leftNumber ?? "x"}-${row.rightNumber ?? "x"}-${row.text}`,
        row,
        sourceIndex,
        jsonInfo:
          leftMeta || rightMeta
            ? {
                leftMeta,
                rightMeta,
                pathLabel: describeJsonPath(leftMeta, rightMeta),
                foldControl: pickFoldControl(leftMeta, rightMeta, collapsedPaths),
              }
            : null,
      };
    });
}

function DiffLineRow({
  leftNumber,
  rightNumber,
  marker,
  text,
  toneClass,
  markerClass,
  truncateLongLines,
  truncationLimit,
  jsonInfo,
  onToggleFold,
  onLineClick,
  rowRef = null,
}: DiffLineRowProps) {
  const isInteractive = Boolean(onLineClick && text.trim());
  const foldControl = jsonInfo?.foldControl ?? null;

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
      ref={rowRef ?? undefined}
      onClick={isInteractive ? () => onLineClick?.(text) : undefined}
      onKeyDown={
        isInteractive
          ? (event) => handleInteractiveLineKeyDown(event, text, onLineClick)
          : undefined
      }
      role={isInteractive ? "button" : undefined}
      tabIndex={isInteractive ? 0 : undefined}
    >
      <div className={diffFoldCellClass}>
        {foldControl ? (
          <button
            aria-label={foldControl.isExpanded ? "Collapse JSON block" : "Expand JSON block"}
            className="inline-flex h-[16px] w-[16px] items-center justify-center rounded-[4px] text-[0.9rem] font-black leading-none text-[#124e66] transition duration-150 hover:bg-[rgba(18,78,102,0.12)] hover:text-[#0f3f52]"
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onToggleFold?.(foldControl.path);
            }}
            type="button"
          >
            {foldControl.isExpanded ? "▾" : "▸"}
          </button>
        ) : null}
      </div>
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
          "col-span-4 border-r border-[rgba(18,78,102,0.08)] bg-[rgba(18,78,102,0.05)] text-center font-bold tracking-[0.04em]",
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
  diffStrategy = "line",
  truncateLongLines = false,
  truncationLimit = defaultTruncationLimit,
  foldCommand = null,
  onLineClick = null,
}: DiffViewerProps) {
  const scrollViewportRef = useRef<HTMLDivElement | null>(null);
  const overviewTrackRef = useRef<HTMLDivElement | null>(null);
  const rowElementsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const activePointerIdRef = useRef<number | null>(null);
  const [viewportThumbStyle, setViewportThumbStyle] = useState({
    top: 0,
    height: 1,
  });
  const [overviewSegments, setOverviewSegments] = useState<OverviewSegment[]>([]);
  const [stickyPathLabel, setStickyPathLabel] = useState<string | null>(null);
  const [collapseState, setCollapseState] = useState<{
    current: string;
    previous: string | null;
    displayMode: "changes" | "all";
    commandNonce: number;
    overrides: Record<string, boolean>;
  }>({
    current,
    previous: previous ?? null,
    displayMode,
    commandNonce: foldCommand?.nonce ?? 0,
    overrides: {},
  });
  const collapseStateCurrent = collapseState.current;
  const collapseStatePrevious = collapseState.previous;
  const collapseStateDisplayMode = collapseState.displayMode;
  const collapseStateCommandNonce = collapseState.commandNonce;
  const collapseStateOverrides = collapseState.overrides;
  const currentDiffModel = useMemo(
    () => (diffStrategy === "json-top-level-fields" ? buildJsonTreeModel(current) : null),
    [current, diffStrategy],
  );
  const previousDiffModel = useMemo(
    () =>
      diffStrategy === "json-top-level-fields" && previous
        ? buildJsonTreeModel(previous)
        : null,
    [diffStrategy, previous],
  );
  const rows = useMemo(
    () => {
      if (!previous) {
        return [];
      }

      if (diffStrategy === "json-top-level-fields") {
        return (
          buildJsonTopLevelFieldRows(
            previous,
            current,
            previousDiffModel,
            currentDiffModel,
          ) ?? buildRows(previous, current)
        );
      }

      return buildRows(previous, current);
    },
    [current, currentDiffModel, diffStrategy, previous, previousDiffModel],
  );
  const currentOnlyRows = useMemo(
    () =>
      current.split("\n").map((line, index) => ({
        kind: "unchanged" as const,
        leftNumber: index + 1,
        rightNumber: index + 1,
        text: line,
      })),
    [current],
  );
  const currentModel = useMemo(
    () => (displayMode === "all" ? buildJsonTreeModel(current) : null),
    [current, displayMode],
  );
  const previousModel = useMemo(
    () =>
      displayMode === "all" && previous ? buildJsonTreeModel(previous) : null,
    [displayMode, previous],
  );
  const allFoldablePaths = useMemo(
    () => collectFoldablePaths(currentModel, previousModel),
    [currentModel, previousModel],
  );
  const baselineCollapsedPaths = useMemo(
    () =>
      foldCommand?.action === "collapse-all"
        ? new Set(allFoldablePaths)
        : new Set<string>(),
    [allFoldablePaths, foldCommand?.action],
  );
  const fullRenderedRows = useMemo(
    () => {
      const activeCollapsedPaths = new Set(baselineCollapsedPaths);
      const canApplyOverrides =
        collapseStateCurrent === current &&
        collapseStatePrevious === (previous ?? null) &&
        collapseStateDisplayMode === displayMode &&
        collapseStateCommandNonce === (foldCommand?.nonce ?? 0);

      if (canApplyOverrides) {
        for (const [path, isCollapsed] of Object.entries(collapseStateOverrides)) {
          if (isCollapsed) {
            activeCollapsedPaths.add(path);
          } else {
            activeCollapsedPaths.delete(path);
          }
        }
      }

      return previous
        ? buildRenderedRows(rows, currentModel, previousModel, activeCollapsedPaths)
        : buildRenderedRows(currentOnlyRows, currentModel, null, activeCollapsedPaths);
    },
    [
      baselineCollapsedPaths,
      collapseStateCurrent,
      collapseStateCommandNonce,
      collapseStateDisplayMode,
      collapseStateOverrides,
      collapseStatePrevious,
      current,
      currentModel,
      currentOnlyRows,
      displayMode,
      foldCommand?.nonce,
      previous,
      previousModel,
      rows,
    ],
  );
  const changeRows = useMemo(
    () => buildChangeWindows(rows, changesContextRows),
    [rows],
  );
  const showScrollOverview =
    Boolean(previous) && displayMode === "all" && fullRenderedRows.length > 0;
  const showStickyPath =
    displayMode === "all" &&
    fullRenderedRows.some((item) => Boolean(item.jsonInfo?.pathLabel));

  const toggleFold = useCallback(
    (path: string) => {
      setCollapseState((state) => {
        const stateMatchesCurrentView =
          state.current === current &&
          state.previous === (previous ?? null) &&
          state.displayMode === displayMode &&
          state.commandNonce === (foldCommand?.nonce ?? 0);
        const nextOverrides = stateMatchesCurrentView ? { ...state.overrides } : {};
        const nextCollapsed = fullRenderedRows.some(
          (item) => item.jsonInfo?.foldControl?.path === path && item.jsonInfo.foldControl.isExpanded,
        );
        const baselineCollapsed = baselineCollapsedPaths.has(path);

        if (nextCollapsed === baselineCollapsed) {
          delete nextOverrides[path];
        } else {
          nextOverrides[path] = nextCollapsed;
        }

        return {
          current,
          previous: previous ?? null,
          displayMode,
          commandNonce: foldCommand?.nonce ?? 0,
          overrides: nextOverrides,
        };
      });
    },
    [baselineCollapsedPaths, current, displayMode, foldCommand?.nonce, fullRenderedRows, previous],
  );

  const updateViewportThumb = useCallback(() => {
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

    const scrollableHeight = Math.max(scrollHeight - clientHeight, 0);
    const nextHeight = Math.min(clientHeight / scrollHeight, 1);
    const nextTop =
      scrollableHeight <= 0
        ? 0
        : (scrollTop / scrollableHeight) * Math.max(1 - nextHeight, 0);

    setViewportThumbStyle({
      top: nextTop,
      height: nextHeight,
    });
  }, []);

  const updateOverviewSegments = useCallback(() => {
    if (!showScrollOverview) {
      setOverviewSegments([]);
      return;
    }

    const viewport = scrollViewportRef.current;
    if (!viewport) {
      return;
    }

    setOverviewSegments(
      measureOverviewSegments(
        fullRenderedRows,
        viewport,
        rowElementsRef.current,
      ),
    );
  }, [fullRenderedRows, showScrollOverview]);

  const updateStickyPath = useCallback(() => {
    if (!showStickyPath) {
      setStickyPathLabel(null);
      return;
    }

    const viewport = scrollViewportRef.current;
    if (!viewport) {
      return;
    }

    const viewportRect = viewport.getBoundingClientRect();
    let nextPath = fullRenderedRows[0]?.jsonInfo?.pathLabel ?? null;
    const threshold = viewport.scrollTop + 6;

    for (const item of fullRenderedRows) {
      const element = rowElementsRef.current.get(item.key);
      if (!element) {
        continue;
      }

      const elementTop =
        element.getBoundingClientRect().top - viewportRect.top + viewport.scrollTop;

      if (elementTop <= threshold) {
        nextPath = item.jsonInfo?.pathLabel ?? nextPath;
        continue;
      }

      break;
    }

    setStickyPathLabel(nextPath);
  }, [fullRenderedRows, showStickyPath]);

  const updateViewportState = useCallback(() => {
    if (showScrollOverview) {
      updateViewportThumb();
    }
    if (showStickyPath) {
      updateStickyPath();
    }
  }, [showScrollOverview, showStickyPath, updateStickyPath, updateViewportThumb]);

  const handleRowElementRef = useCallback(
    (key: string, node: HTMLDivElement | null) => {
      if (node) {
        rowElementsRef.current.set(key, node);
      } else {
        rowElementsRef.current.delete(key);
      }
    },
    [],
  );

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
    const thumbHeight = Math.min(Math.max(viewportThumbStyle.height, 0), 1);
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
      updateOverviewSegments();
      updateViewportState();
    });

    const element = scrollViewportRef.current;
    if (!element || typeof ResizeObserver === "undefined") {
      return () => {
        window.cancelAnimationFrame(frameId);
      };
    }

    const resizeObserver = new ResizeObserver(() => {
      updateOverviewSegments();
      updateViewportState();
    });

    resizeObserver.observe(element);
    window.addEventListener("resize", updateViewportState);

    return () => {
      window.cancelAnimationFrame(frameId);
      resizeObserver.disconnect();
      window.removeEventListener("resize", updateViewportState);
    };
  }, [
    current,
    previous,
    displayMode,
    stickyPathLabel,
    truncateLongLines,
    truncationLimit,
    showScrollOverview,
    showStickyPath,
    fullRenderedRows,
    updateOverviewSegments,
    updateViewportState,
  ]);

  const scrollableContent = (
    <div
      className={cn(
        diffTableClass,
        "min-w-0 flex-1",
        "overscroll-y-contain",
        showScrollOverview && hiddenNativeScrollbarClass,
      )}
      onScroll={showScrollOverview || showStickyPath ? updateViewportState : undefined}
      ref={scrollViewportRef}
    >
      {showStickyPath && stickyPathLabel ? (
        <div className="sticky top-0 z-[1] border-b border-[rgba(18,78,102,0.08)] bg-[linear-gradient(180deg,rgba(255,252,246,0.98)_0%,rgba(255,252,246,0.92)_100%)] px-2.5 py-2 text-[0.72rem] font-bold tracking-[0.04em] text-[#4f6472] backdrop-blur-[6px]">
          {stickyPathLabel}
        </div>
      ) : null}

      {!previous && fullRenderedRows.length === 0 ? (
        <div className="grid min-h-[140px] place-items-center gap-2 p-4 text-center text-[#5f6e79]">
          <strong className="m-0">No payload lines available.</strong>
        </div>
      ) : previous && displayMode === "changes" && changeRows.length === 0 ? (
        <div className="grid min-h-[140px] place-items-center gap-2 p-4 text-center text-[#5f6e79]">
          <strong className="m-0">No differences in this view.</strong>
          <p className="m-0">Switch to full content to inspect the complete payload.</p>
        </div>
      ) : previous && displayMode === "changes" ? (
        changeRows.map((item, index) => {
          if (item.kind === "gap") {
            return renderGapRow(`gap-${index}-${item.omittedCount}`, item.omittedCount);
          }

          const { row, sourceIndex } = item;
          return (
            <DiffLineRow
              key={`${sourceIndex}-${row.leftNumber ?? "x"}-${row.rightNumber ?? "x"}-${row.text}`}
              leftNumber={row.leftNumber}
              marker={row.kind === "added" ? "+" : row.kind === "removed" ? "-" : " "}
              markerClass={markerToneClass[row.kind]}
              jsonInfo={null}
              onLineClick={onLineClick}
              onToggleFold={null}
              rightNumber={row.rightNumber}
              text={row.text}
              toneClass={rowToneClass[row.kind]}
              truncateLongLines={truncateLongLines}
              truncationLimit={truncationLimit}
            />
          );
        })
      ) : (
        fullRenderedRows.map((item) =>
          <DiffLineRow
            key={item.key}
            leftNumber={item.row.leftNumber}
            marker={
              previous
                ? item.row.kind === "added"
                  ? "+"
                  : item.row.kind === "removed"
                    ? "-"
                    : " "
                : " "
            }
            markerClass={previous ? markerToneClass[item.row.kind] : markerToneClass.plain}
            jsonInfo={item.jsonInfo}
            onLineClick={onLineClick}
            onToggleFold={toggleFold}
            rightNumber={item.row.rightNumber}
            rowRef={(node) => {
              handleRowElementRef(item.key, node);
            }}
            text={item.row.text}
            toneClass={previous ? rowToneClass[item.row.kind] : rowToneClass.plain}
            truncateLongLines={truncateLongLines}
            truncationLimit={truncationLimit}
          />,
        )
      )}
    </div>
  );

  if (!previous) {
    return scrollableContent;
  }

  return (
    <div className="overflow-hidden rounded-[16px] border border-[rgba(18,78,102,0.12)] bg-[rgba(255,255,255,0.58)]">
      <div className="grid grid-cols-2 gap-0 border-b border-[rgba(18,78,102,0.08)] bg-[rgba(18,78,102,0.06)] px-2.5 py-1.5 text-[0.69rem] font-bold uppercase tracking-[0.08em] text-[#6b7883] max-[760px]:grid-cols-1 max-[760px]:gap-1">
        <span>{previousLabel}</span>
        <span>{currentLabel}</span>
      </div>
      <div className="flex items-stretch gap-0">
        {scrollableContent}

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
                const top = segment.top * 100;
                const height = Math.max(segment.height * 100, 0.7);

                return (
                  <div
                    className={cn(
                      "absolute inset-x-0 rounded-full",
                      overviewSegmentToneClass[segment.kind],
                    )}
                    key={`${segment.kind}-${segment.top}-${segment.height}-${index}`}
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
                  height: `${viewportThumbStyle.height * 100}%`,
                }}
              />
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

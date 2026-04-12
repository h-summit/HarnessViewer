"use client";

import { diffLines } from "diff";

interface DiffViewerProps {
  current: string;
  previous?: string | null;
  currentLabel?: string;
  previousLabel?: string;
}

interface DiffRow {
  kind: "added" | "removed" | "unchanged";
  leftNumber: number | null;
  rightNumber: number | null;
  text: string;
}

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

function renderSingle(text: string) {
  const lines = text.split("\n");
  return (
    <div className="diff-table">
      {lines.map((line, index) => (
        <div className="diff-row diff-row--plain" key={`${index}-${line}`}>
          <div className="diff-line-number">{index + 1}</div>
          <div className="diff-line-number">{index + 1}</div>
          <div className="diff-marker diff-marker--plain"> </div>
          <pre className="diff-content">{line}</pre>
        </div>
      ))}
    </div>
  );
}

export function DiffViewer({
  current,
  previous,
  currentLabel = "Current",
  previousLabel = "Previous",
}: DiffViewerProps) {
  if (!previous) {
    return renderSingle(current);
  }

  const rows = buildRows(previous, current);

  return (
    <div className="diff-shell">
      <div className="diff-header">
        <span>{previousLabel}</span>
        <span>{currentLabel}</span>
      </div>
      <div className="diff-table">
        {rows.map((row, index) => (
          <div className={`diff-row diff-row--${row.kind}`} key={`${index}-${row.text}`}>
            <div className="diff-line-number">
              {row.leftNumber === null ? "" : row.leftNumber}
            </div>
            <div className="diff-line-number">
              {row.rightNumber === null ? "" : row.rightNumber}
            </div>
            <div className={`diff-marker diff-marker--${row.kind}`}>
              {row.kind === "added" ? "+" : row.kind === "removed" ? "-" : " "}
            </div>
            <pre className="diff-content">{row.text || " "}</pre>
          </div>
        ))}
      </div>
    </div>
  );
}

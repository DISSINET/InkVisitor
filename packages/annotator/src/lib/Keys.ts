import { EditMode } from "./constants";
import Cursor from "./Cursor";
import { HistorySnapshot } from "./History";
import {
  SHORTCUT_OPTIONS,
  SHORTCUT_PARAGRAPH_MARKS,
  matchesShortcut,
} from "./shortcuts";
import Text, { CaretAffinity } from "./Text";
import Viewport from "./Viewport";

/** Snapshot of caret before an arrow-key nudge (absolute line / column). */
type CaretPoint = { xLine: number; yLine: number };

enum Key {
  CapsLock = "CapsLock",
  Shift = "Shift",
  Control = "Control",
  Alt = "Alt",
  Tab = "Tab",
  Escape = "Escape",
  Enter = "Enter",
  Delete = "Delete",
  Insert = "Insert",
  Home = "Home",
  End = "End",
  Meta = "Meta",
  PageUp = "PageUp",
  PageDown = "PageDown",
  Fn = "Fn",
  FnLock = "FnLock",
  NumLock = "NumLock",
  ScrollLock = "ScrollLock",
  Backspace = "Backspace",
  ArrowUp = "ArrowUp",
  ArrowDown = "ArrowDown",
  ArrowLeft = "ArrowLeft",
  ArrowRight = "ArrowRight",
}

export interface AnnotatorCallbacks {
  onTextChangeCb?: (text: string) => void;
  onCopyText(): void;
  onPasteText(): void;
  draw(): void;
  resetCaretBlink(): void;
  width: number;
  charWidth: number;
  /**
   * Proportional text flag. When true, vertical Up/Down remember the
   * caret's pixel x (goal-column resolved via the prefix table); when false,
   * legacy char-column goal behavior applies.
   */
  proportional: boolean;
  cursor: Cursor;
  viewport: Viewport;
  text: Text;
  element: HTMLCanvasElement;
  scrollExtentLineCount(): number;
  // undo/redo (#3086)
  captureSnapshot(): HistorySnapshot;
  recordHistory(before: HistorySnapshot, coalesce: boolean): void;
  undo(): void;
  redo(): void;
  // context-menu commands that also carry a keyboard shortcut
  toggleParagraphMarks(): void;
  openSettings(): void;
}

export default class Keys {
  annotator: AnnotatorCallbacks;

  cursor: Cursor;
  viewport: Viewport;
  text: Text;

  constructor(annotatorBackfill: AnnotatorCallbacks) {
    this.annotator = annotatorBackfill;
    this.cursor = this.annotator.cursor;
    this.viewport = this.annotator.viewport;
    this.text = this.annotator.text;

    this.annotator.element.onkeydown = this.onKeyDown.bind(this);
  }

  /**
   * After a navigation handler has moved the visual caret, make the
   * canonical `head` offset follow it and either EXTEND the selection (shift:
   * `anchor` stays fixed, selectStart/End are derived from anchor/head) or
   * COLLAPSE it (anchor = head, selection cleared). Replaces the visual-anchor
   * juggling of `extendShiftSelectionToCaret` — a stable anchor offset makes the
   * anchor-crossing cases fall out for free.
   */
  private finishCaretMove(extendSelection: boolean): void {
    const { offset, affinity } = this.text.offsetWithAffinityFromVisual(
      this.cursor.xLine,
      this.cursor.yLine
    );
    this.cursor.head = offset;
    this.cursor.headAffinity = affinity;
    if (extendSelection) {
      this.cursor.syncVisualFromOffset(this.text);
    } else {
      this.cursor.anchor = offset;
      this.cursor.anchorAffinity = affinity;
      this.cursor.selectStart = undefined;
      this.cursor.selectEnd = undefined;
      this.cursor.setTrueSelectionDirection();
    }
  }

  private compareDocPoints(a: CaretPoint, b: CaretPoint): number {
    if (a.yLine !== b.yLine) return a.yLine - b.yLine;
    return a.xLine - b.xLine;
  }

  private docCaretMin(a: CaretPoint, b: CaretPoint): CaretPoint {
    return this.compareDocPoints(a, b) <= 0 ? { ...a } : { ...b };
  }

  private docCaretMax(a: CaretPoint, b: CaretPoint): CaretPoint {
    return this.compareDocPoints(a, b) >= 0 ? { ...a } : { ...b };
  }

  /** Scroll so cursor line is 3rd from top when above viewport, 3rd from bottom when below. */
  scrollCursorIntoView() {
    const absY = this.cursor.yLine;
    const noLines = this.viewport.noLines;
    const extent = this.annotator.scrollExtentLineCount();
    const maxStart = Math.max(0, extent - 1 - noLines);

    if (absY < this.viewport.lineStart) {
      // cursor is before viewport -> scroll to the 3rd line of viewport
      this.viewport.scrollTo(Math.max(0, absY - 2), extent);
    } else if (absY >= this.viewport.lineEnd) {
      // cursor is after viewport -> scroll to the 3rd line from the end of viewport
      const targetStart = Math.min(maxStart, absY - (noLines - 1 - 2));
      this.viewport.scrollTo(Math.max(0, targetStart), extent);
    }
  }

  onKeyHome({ ctrlKey, shiftKey }: { ctrlKey?: boolean; shiftKey?: boolean }) {
    this.cursor.xLine = 0;

    if (ctrlKey) {
      this.cursor.yLine = 0;
      this.viewport.lineStart = 0;
    }

    this.finishCaretMove(!!shiftKey);
  }

  onKeyEnd({ ctrlKey, shiftKey }: { ctrlKey?: boolean; shiftKey?: boolean }) {
    if (ctrlKey) {
      const lastLine = this.text.noLines > 0 ? this.text.noLines - 1 : 0;
      this.cursor.yLine = lastLine;
      const extent = this.annotator.scrollExtentLineCount();
      this.viewport.scrollTo(extent, extent);
    }

    const line = this.text.getCurrentLine(this.viewport, this.cursor) || "";
    this.cursor.xLine = line.length;

    this.finishCaretMove(!!shiftKey);
  }

  onKeyBackspace({
    ctrlKey,
    altKey,
    metaKey,
    shiftKey,
  }: {
    ctrlKey?: boolean;
    altKey?: boolean;
    metaKey?: boolean;
    shiftKey?: boolean;
  }) {
    if (this.text.mode === EditMode.HIGHLIGHT) {
      return;
    }

    const area = this.cursor.getSelectedArea();
    if (area) {
      this.text.deleteRangeText(area[0], area[1]);
      this.cursor.reset();
      this.cursor.setPosition(area[0].xLine, area[0].yLine);
    } else if (metaKey && !altKey && !ctrlKey) {
      // Cmd+Backspace: delete from beginning of line to caret (macOS-style).
      // In RAW mode a tag right before the caret is deleted as a whole instead.
      const end = this.cursor.getAbsolutePosition();
      const endOffset = this.text.offsetFromVisual(end.xLine, end.yLine);
      const tagStart =
        this.text.mode === EditMode.RAW && endOffset >= 0
          ? this.text.tagStartBefore(endOffset)
          : -1;
      const tagStartPos =
        tagStart >= 0 ? this.text.visualFromOffset(tagStart) : null;
      if (tagStartPos) {
        this.text.deleteRangeText(tagStartPos, end);
        this.cursor.moveToOffset(this.text, tagStart);
      } else {
        const start = { xLine: 0, yLine: end.yLine };
        this.text.deleteRangeText(start, end);
        this.cursor.setPosition(0, end.yLine);
      }
    } else {
      // Delete word-wise: Ctrl / Alt / ⌥+⌘ + ←  or Ctrl+Alt + ← on Windows
      const before = this.cursor.getAbsolutePosition();
      const beforeOffset = this.text.offsetFromVisual(before.xLine, before.yLine);
      this.onArrowLeft({
        ctrlKey: ctrlKey || altKey,
        shiftKey,
        altKey: false,
        metaKey: false,
      });
      let after = this.cursor.getAbsolutePosition();
      let caretOffset = this.text.offsetFromVisual(after.xLine, after.yLine);

      // Soft-wrap boundary: the start of a continuation line and the end of the
      // previous line are the SAME offset, so arrow-left can move the caret
      // visually without moving the offset
      if (
        beforeOffset >= 0 &&
        caretOffset === beforeOffset &&
        (after.xLine !== before.xLine || after.yLine !== before.yLine)
      ) {
        const next = this.text.stepVisualLeft(after.xLine, after.yLine);
        after = { xLine: next.xLine, yLine: next.yLine };
        caretOffset = this.text.offsetFromVisual(after.xLine, after.yLine);
      }

      // Capture the caret's landing offset (the left edge of the deletion) BEFORE the edit
      this.text.deleteRangeText(before, after);
      if (caretOffset >= 0) {
        this.cursor.moveToOffset(this.text, caretOffset);
      }
    }
  }

  onKeyDelete({
    ctrlKey,
    altKey,
    metaKey,
    shiftKey,
  }: {
    ctrlKey?: boolean;
    altKey?: boolean;
    metaKey?: boolean;
    shiftKey?: boolean;
  }) {
    if (this.text.mode === EditMode.HIGHLIGHT) {
      return;
    }

    const area = this.cursor.getSelectedArea();
    if (area) {
      this.text.deleteRangeText(area[0], area[1]);
      this.cursor.reset();
      this.cursor.setPosition(area[0].xLine, area[0].yLine);
    } else if (metaKey && !altKey && !ctrlKey) {
      // Cmd+Delete: delete from caret to end of line. In RAW mode a tag right
      // after the caret is deleted as a whole instead.
      const before = this.cursor.getAbsolutePosition();
      const startOffset = this.text.offsetFromVisual(
        before.xLine,
        before.yLine
      );
      const tagEnd =
        this.text.mode === EditMode.RAW && startOffset >= 0
          ? this.text.tagEndAfter(startOffset)
          : -1;
      const tagEndPos =
        tagEnd >= 0 ? this.text.visualFromOffset(tagEnd) : null;
      if (tagEndPos) {
        this.text.deleteRangeText(before, tagEndPos);
        this.cursor.moveToOffset(this.text, startOffset);
      } else {
        const line = this.text.getCurrentLine(this.viewport, this.cursor) || "";
        const end = { xLine: line.length, yLine: before.yLine };
        this.text.deleteRangeText(before, end);
        this.cursor.setPosition(before.xLine, before.yLine);
      }
    } else {
      const before = this.cursor.getAbsolutePosition();
      this.onArrowRight({
        ctrlKey: ctrlKey || altKey,
        shiftKey,
        altKey: false,
        metaKey: false,
      });
      const after = this.cursor.getAbsolutePosition();

      // Caret stays at before (the left edge). Capture its offset before the
      // edit and re-derive the visual position afterwards
      const caretOffset = this.text.offsetFromVisual(before.xLine, before.yLine);
      this.text.deleteRangeText(before, after);
      if (caretOffset >= 0) {
        this.cursor.moveToOffset(this.text, caretOffset);
      } else {
        this.cursor.xLine = before.xLine;
        this.cursor.yLine = before.yLine;
      }
    }
  }

  onKeyPgUp({ shiftKey }: { ctrlKey?: boolean; shiftKey?: boolean }) {
    this.cursor.reconcileOffsetsFromVisual(this.text);
    const pageStep = this.viewport.noLines;

    this.cursor.yLine = Math.max(0, this.cursor.yLine - pageStep);
    if (this.cursor.yLine === 0) {
      this.cursor.xLine = 0;
    }

    const line = this.text.getCurrentLine(this.viewport, this.cursor) || "";
    if (line.length < this.cursor.xLine) {
      this.cursor.xLine = line.length;
    }

    this.finishCaretMove(!!shiftKey);
    this.scrollCursorIntoView();
  }

  onKeyPgDown({
    shiftKey,
  }: {
    ctrlKey?: boolean;
    shiftKey?: boolean;
  }) {
    this.cursor.reconcileOffsetsFromVisual(this.text);
    const pageStep = this.viewport.noLines;
    const maxLine = Math.max(0, this.text.noLines - 1);

    this.cursor.yLine = Math.min(maxLine, this.cursor.yLine + pageStep);

    const line = this.text.getCurrentLine(this.viewport, this.cursor) || "";
    if (line.length < this.cursor.xLine) {
      this.cursor.xLine = line.length;
    }

    this.finishCaretMove(!!shiftKey);
    this.scrollCursorIntoView();
  }

  onKeyEnter() {
    if (this.text.mode === EditMode.HIGHLIGHT) {
      return;
    }
    const area = this.cursor.getSelectedArea();
    if (area) {
      this.text.deleteRangeText(area[0], area[1]);
      this.cursor.reset();
      this.cursor.setPosition(area[0].xLine, area[0].yLine);
    }

    // The newline is inserted at the caret's raw offset; the caret follows it to
    // offset+1. Deriving the visual position from that offset is always in
    // bounds — unlike the old blind `moveToNewline` (yLine += 1), which
    // overshoots when the split re-wraps the prefix into fewer visual lines.
    const insertOffset = this.text.offsetFromVisual(
      this.cursor.xLine,
      this.cursor.yLine
    );
    this.text.insertNewline(this.viewport, this.cursor);
    const newlineAt = insertOffset >= 0 ? insertOffset : this.cursor.head;
    this.cursor.moveToOffset(this.text, newlineAt + 1);
    this.scrollCursorIntoView();
  }

  onArrowUp({
    ctrlKey,
    shiftKey,
    metaKey,
  }: {
    ctrlKey?: boolean;
    shiftKey?: boolean;
    metaKey?: boolean;
  }) {
    const originalXLine = this.cursor.xLine;
    const originalAbsYline = this.cursor.yLine;

    if (metaKey) {
      // Cmd+Up/Down jump to document bounds — not a column-preserving move.
      this.cursor.goalColumn = null;
    }

    if (metaKey && shiftKey) {
      const [hStart, hEnd] = this.cursor.getAbsBounds();
      const hasRange =
        hStart &&
        hEnd &&
        (hStart.xLine !== hEnd.xLine || hStart.yLine !== hEnd.yLine);

      // Extend to document start while keeping the far end of the current
      // range (not the caret alone — after Cmd+Shift+Right the caret is at EOL
      // but the passive anchor must stay at the line-start column).
      this.cursor.selectStart = { xLine: 0, yLine: 0 };
      if (hasRange && hEnd) {
        this.cursor.selectEnd = {
          xLine: hEnd.xLine,
          yLine: hEnd.yLine,
        };
      } else {
        this.cursor.selectEnd = {
          xLine: originalXLine,
          yLine: originalAbsYline,
        };
      }
      this.viewport.scrollTo(0, this.annotator.scrollExtentLineCount());
      this.cursor.yLine = 0;
      this.cursor.xLine = 0;
      this.cursor.setTrueSelectionDirection();
      return;
    } else if (metaKey && !shiftKey) {
      // Cmd + Up: jump to very start of text (first line, col 0)
      this.viewport.scrollTo(0, this.annotator.scrollExtentLineCount());
      this.cursor.yLine = 0;
      this.cursor.xLine = 0;
      this.cursor.selectStart = undefined;
      this.cursor.selectEnd = undefined;
      this.cursor.setTrueSelectionDirection();
      return;
    }

    if (this.cursor.yLine <= 0) {
      this.cursor.yLine = 0;
    } else {
      this.cursor.move(0, -1);
      if (this.cursor.yLine === 0) {
        this.cursor.xLine = 0;
      }
    }

    // Preserve the desired column across vertical moves (goal column): clamp to
    // this line for the move, but remember the original column to restore later.
    // In proportional mode the goal is a remembered PIXEL x, resolved to
    // the nearest column on each line (captured once, alongside goalColumn).
    if (this.cursor.goalColumn === null) {
      this.cursor.goalColumn = originalXLine;
      this.cursor.goalPixelX = this.annotator.proportional
        ? this.text.columnToPixelX(originalAbsYline, originalXLine)
        : null;
    }
    const line = this.text.getCurrentLine(this.viewport, this.cursor) || "";
    this.cursor.xLine =
      this.annotator.proportional && this.cursor.goalPixelX !== null
        ? this.text.pixelXToColumn(this.cursor.yLine, this.cursor.goalPixelX)
        : Math.min(this.cursor.goalColumn, line.length);

    this.finishCaretMove(!!shiftKey);
    this.scrollCursorIntoView();
  }

  onArrowDown({
    ctrlKey,
    shiftKey,
    metaKey,
  }: {
    ctrlKey?: boolean;
    shiftKey?: boolean;
    metaKey?: boolean;
  }) {
    const originalXLine = this.cursor.xLine;
    const originalAbsYline = this.cursor.yLine;

    if (metaKey) {
      // Cmd+Up/Down jump to document bounds — not a column-preserving move.
      this.cursor.goalColumn = null;
    }

    if (metaKey && shiftKey) {
      const lastLineIndex = this.text.noLines > 0 ? this.text.noLines - 1 : 0;
      const lineText = this.text.getLine(lastLineIndex) ?? "";
      const [hStart, hEnd] = this.cursor.getAbsBounds();
      const hasRange =
        hStart &&
        hEnd &&
        (hStart.xLine !== hEnd.xLine || hStart.yLine !== hEnd.yLine);

      // Extend to EOF while keeping the document-ordered start of the range
      // (caret may be at EOL after Cmd+Shift+Right; anchor stays at oldX).
      if (hasRange && hStart) {
        this.cursor.selectStart = {
          xLine: hStart.xLine,
          yLine: hStart.yLine,
        };
      } else {
        this.cursor.selectStart = {
          xLine: originalXLine,
          yLine: originalAbsYline,
        };
      }
      this.cursor.selectEnd = {
        xLine: lineText.length,
        yLine: lastLineIndex,
      };
      this.viewport.scrollTo(
        this.annotator.scrollExtentLineCount(),
        this.annotator.scrollExtentLineCount()
      );
      this.cursor.yLine = lastLineIndex;
      this.cursor.xLine = lineText.length;
      this.cursor.setTrueSelectionDirection();
      return;
    } else if (metaKey && !shiftKey) {
      const lastLineIndex = this.text.noLines > 0 ? this.text.noLines - 1 : 0;
      const lineText = this.text.getLine(lastLineIndex) ?? "";
      this.viewport.scrollTo(
        this.annotator.scrollExtentLineCount(),
        this.annotator.scrollExtentLineCount()
      );
      this.cursor.yLine = lastLineIndex;
      this.cursor.xLine = lineText.length;
      this.cursor.selectStart = undefined;
      this.cursor.selectEnd = undefined;
      this.cursor.setTrueSelectionDirection();
      return;
    }

    // Preserve the desired column across vertical moves (goal column).
    // Proportional mode remembers a pixel x (see onArrowUp).
    if (this.cursor.goalColumn === null) {
      this.cursor.goalColumn = originalXLine;
      this.cursor.goalPixelX = this.annotator.proportional
        ? this.text.columnToPixelX(originalAbsYline, originalXLine)
        : null;
    }

    this.cursor.move(0, 1);

    const line = this.text.getCurrentLine(this.viewport, this.cursor) || "";

    if (this.cursor.yLine >= this.text.noLines) {
      // Past the last line: stay on the last line, at its end.
      this.cursor.yLine = Math.max(0, this.text.noLines - 1);
      this.cursor.xLine = line.length;
    } else {
      this.cursor.xLine =
        this.annotator.proportional && this.cursor.goalPixelX !== null
          ? this.text.pixelXToColumn(this.cursor.yLine, this.cursor.goalPixelX)
          : Math.min(this.cursor.goalColumn, line.length);
    }

    this.finishCaretMove(!!shiftKey);
    this.scrollCursorIntoView();
  }

  /**
   * Ctrl/Alt + Left: jump by word/tag. Line boundaries act as delimiters —
   * when the cursor reaches position 0 it stops at the end of the previous line
   * rather than continuing to scan for words across lines.
   * In RAW mode the offset is applied directly to the line position;
   * if it would cross a line boundary the absolute index is used instead.
   */
  onArrowLeft({
    ctrlKey,
    altKey,
    shiftKey,
    metaKey,
  }: {
    ctrlKey?: boolean;
    altKey?: boolean;
    shiftKey?: boolean;
    metaKey?: boolean;
  }) {
    // Offsets may be stale when called directly (tests, onKeyBackspace) rather
    // than via onKeyDown — reconcile so anchor/head reflect the current caret.
    this.cursor.reconcileOffsetsFromVisual(this.text);
    const absY = this.cursor.yLine;
    if (metaKey && shiftKey) {
      const [hStart, hEnd] = this.cursor.getAbsBounds();
      const hasRange =
        hStart &&
        hEnd &&
        (hStart.xLine !== hEnd.xLine || hStart.yLine !== hEnd.yLine);

      const curX = this.cursor.xLine;
      // Line segment: BOL of current row → caret (before move). Union with any
      // existing range so multi-line selections are not replaced / “reversed”.
      if (hasRange && hStart && hEnd) {
        const segLo: CaretPoint = { xLine: 0, yLine: absY };
        const segHi: CaretPoint = { xLine: curX, yLine: absY };
        const u0 = this.docCaretMin(hStart, segLo);
        const u1 = this.docCaretMax(hEnd, segHi);
        this.cursor.selectStart = { ...u0 };
        this.cursor.selectEnd = { ...u1 };
      } else {
        this.cursor.selectStart = { xLine: 0, yLine: absY };
        this.cursor.selectEnd = { xLine: curX, yLine: absY };
      }
      this.cursor.xLine = 0;
      this.cursor.setTrueSelectionDirection();
      return;
    } else if (metaKey && !shiftKey) {
      this.cursor.xLine = 0;
      this.cursor.selectStart = undefined;
      this.cursor.selectEnd = undefined;
      this.cursor.setTrueSelectionDirection();
      return;
    }

    let offsetLeft = -1;

    ctrlKey = ctrlKey || altKey;
    const originalXLine = this.cursor.xLine;

    // Word-jump: scan left for the nearest word/tag boundary.
    // Stops at line boundaries so each press crosses at most one line.
    let ctrlHandled = false;
    if (ctrlKey) {
      offsetLeft = 0;
      const startYLine = this.cursor.yLine;
      while (!offsetLeft) {
        [offsetLeft] = this.text.getCursorWordOffsets(
          this.viewport,
          this.cursor
        );

        if (offsetLeft === 0) {
          // Reached start of line — jump to end of previous line and stop
          if (this.cursor.xLine <= 0) {
            if (this.cursor.yLine > 0) {
              this.cursor.yLine = this.cursor.yLine - 1;
              const prevLine = this.text.getCurrentLine(
                this.viewport,
                this.cursor
              );
              this.cursor.xLine = prevLine?.length || 0;
            }
            ctrlHandled = true;
            break;
          }
          this.cursor.move(-1, 0);
          // Line wrapped during move — treat as line boundary
          if (this.cursor.yLine !== startYLine) {
            ctrlHandled = true;
            break;
          }
        }
      }
    }

    // Apply the word offset to move the cursor
    if (ctrlKey && offsetLeft !== 0) {
      const pos = this.text.cursorToIndex(this.viewport, this.cursor);
      if (pos) {
        if (this.text.mode === EditMode.RAW) {
          // offsetRight is relative to current cursor.xLine (may differ from
          // originalXLine if the while-loop advanced past whitespace)
          const desiredX = this.cursor.xLine + offsetLeft;
          if (desiredX >= 0) {
            this.cursor.xLine = desiredX;
          } else {
            // Crosses line boundary — resolve via absolute text index
            const abs = this.text.getAbsTextIndexFromPosition(pos) + offsetLeft;
            const target = this.text.getSegmentFromAbsTextIndex(abs);
            if (target) {
              const coords = this.text.positionToCursor(this.viewport, target);
              if (coords) {
                this.cursor.xLine = coords.xLine;
                this.cursor.yLine = this.viewport.lineStart + coords.yLine;
              }
            }
          }
        } else {
          const seg = this.text.segments[pos.segmentIndex];
          const targetParsed = Math.max(
            0,
            Math.min(pos.parsedTextIndex + offsetLeft, seg?.parsed?.length ?? 0)
          );
          const lineChar = this.text.getLineAndCharFromSegmentParsedIndex(
            pos.segmentIndex,
            targetParsed
          );
          if (seg && lineChar) {
            this.cursor.xLine = lineChar.charInLineIndex;
            this.cursor.yLine = seg.lineStart + lineChar.lineIndex;
          }
        }
      }
    } else if (!ctrlHandled) {
      // Single visible column left via the anchor/head offset model (any mode).
      const hadSelection = this.cursor.anchor !== this.cursor.head;
      if (!shiftKey && hadSelection) {
        // Collapse to the left edge of the selection (no further move).
        this.cursor.moveToOffset(
          this.text,
          Math.min(this.cursor.anchor, this.cursor.head)
        );
      } else {
        const info = this.text.caretStepLeft(
          this.cursor.xLine,
          this.cursor.yLine
        );
        this.cursor.stepHeadTo(this.text, info.offset, info.affinity, !!shiftKey);
      }
      this.scrollCursorIntoView();
      return;
    }

    if (shiftKey) {
      this.finishCaretMove(true);
    } else {
      // Non-shift word-jump with an active selection collapses to its left edge.
      if (this.cursor.isSelected()) {
        const [docStart] = this.cursor.getAbsBounds();
        if (docStart) {
          this.cursor.xLine = docStart.xLine;
          this.cursor.yLine = docStart.yLine;
        }
      }
      this.finishCaretMove(false);
    }

    this.scrollCursorIntoView();
  }

  /**
   * Ctrl/Alt + Right: jump by word/tag. Line boundaries act as delimiters —
   * when the cursor reaches end-of-line it stops at position 0 of the next line
   * rather than continuing to scan for words across lines.
   * In RAW mode the offset is applied directly to the line position;
   * if it would cross a line boundary the absolute index is used instead.
   */
  onArrowRight({
    ctrlKey,
    altKey,
    shiftKey,
    metaKey,
  }: {
    ctrlKey?: boolean;
    altKey?: boolean;
    shiftKey?: boolean;
    metaKey?: boolean;
  }) {
    // See onArrowLeft: reconcile offsets for direct (non-onKeyDown) callers.
    this.cursor.reconcileOffsetsFromVisual(this.text);
    const absY = this.cursor.yLine;
    const line = this.text.getLine(absY) ?? "";
    if (metaKey && shiftKey) {
      const [hStart, hEnd] = this.cursor.getAbsBounds();
      const hasRange =
        hStart &&
        hEnd &&
        (hStart.xLine !== hEnd.xLine || hStart.yLine !== hEnd.yLine);

      const curX = this.cursor.xLine;
      const lineLen = line.length;
      if (hasRange && hStart && hEnd) {
        const segLo: CaretPoint = { xLine: curX, yLine: absY };
        const segHi: CaretPoint = { xLine: lineLen, yLine: absY };
        const u0 = this.docCaretMin(hStart, segLo);
        const u1 = this.docCaretMax(hEnd, segHi);
        this.cursor.selectStart = { ...u0 };
        this.cursor.selectEnd = { ...u1 };
      } else {
        this.cursor.selectStart = { xLine: curX, yLine: absY };
        this.cursor.selectEnd = { xLine: lineLen, yLine: absY };
      }
      this.cursor.xLine = line.length;
      this.cursor.setTrueSelectionDirection();
      return;
    } else if (metaKey && !shiftKey) {
      this.cursor.xLine = line.length;
      this.cursor.selectStart = undefined;
      this.cursor.selectEnd = undefined;
      this.cursor.setTrueSelectionDirection();
      return;
    }

    let offsetRight = 1;

    ctrlKey = ctrlKey || altKey;
    const originalXLine = this.cursor.xLine;

    // Word-jump: scan right for the nearest word/tag boundary.
    // Stops at line boundaries so each press crosses at most one line.
    let ctrlRightHandled = false;
    if (ctrlKey) {
      offsetRight = 0;
      const startYLine = this.cursor.yLine;
      while (!offsetRight) {
        [, offsetRight] = this.text.getCursorWordOffsets(
          this.viewport,
          this.cursor
        );
        if (!offsetRight) {
          const lineText =
            this.text.getCurrentLine(this.viewport, this.cursor) || "";
          if (this.cursor.xLine >= lineText.length) {
            // At end of last line — nothing more to the right, bail out
            if (this.cursor.yLine >= this.text.noLines - 1) {
              ctrlRightHandled = true;
              break;
            }
            // Reached end of line — jump to start of next line and stop
            this.cursor.xLine = 0;
            this.cursor.yLine++;
            if (this.cursor.yLine >= this.text.noLines) {
              this.cursor.yLine = this.text.noLines - 1;
            }
            ctrlRightHandled = true;
            break;
          }
          this.cursor.move(1, 0);
          // Line wrapped during move — treat as line boundary
          if (this.cursor.yLine !== startYLine) {
            ctrlRightHandled = true;
            break;
          }
        }

        if (this.cursor.yLine >= this.text.noLines) {
          this.cursor.yLine = Math.max(0, this.text.noLines - 1);
          break;
        }
      }
    }

    // Apply the word offset to move the cursor
    if (ctrlKey && offsetRight !== 0) {
      const pos = this.text.cursorToIndex(this.viewport, this.cursor);
      if (pos) {
        if (this.text.mode === EditMode.RAW) {
          const lineText =
            this.text.getCurrentLine(this.viewport, this.cursor) || "";
          // offsetRight is relative to current cursor.xLine (may differ from
          // originalXLine if the while-loop advanced past whitespace)
          const desiredX = this.cursor.xLine + offsetRight;
          if (desiredX <= lineText.length) {
            this.cursor.xLine = desiredX;
          } else {
            // Crosses line boundary — resolve via absolute text index
            const abs =
              this.text.getAbsTextIndexFromPosition(pos) + offsetRight;
            const target = this.text.getSegmentFromAbsTextIndex(abs);
            if (target) {
              const coords = this.text.positionToCursor(this.viewport, target);
              if (coords) {
                this.cursor.xLine = coords.xLine;
                this.cursor.yLine = this.viewport.lineStart + coords.yLine;
              }
            }
          }
        } else {
          const seg = this.text.segments[pos.segmentIndex];
          const targetParsed = Math.max(
            0,
            Math.min(
              pos.parsedTextIndex + offsetRight,
              seg?.parsed?.length ?? 0
            )
          );
          const lineChar = this.text.getLineAndCharFromSegmentParsedIndex(
            pos.segmentIndex,
            targetParsed
          );
          if (seg && lineChar) {
            this.cursor.xLine = lineChar.charInLineIndex;
            this.cursor.yLine = seg.lineStart + lineChar.lineIndex;
          }
        }
      }
    } else if (!ctrlKey && !ctrlRightHandled) {
      // Single visible column right via the anchor/head offset model (any mode).
      const hadSelection = this.cursor.anchor !== this.cursor.head;
      if (!shiftKey && hadSelection) {
        // Collapse to the right edge of the selection (no further move).
        this.cursor.moveToOffset(
          this.text,
          Math.max(this.cursor.anchor, this.cursor.head)
        );
      } else {
        // Step one visible column right (crosses line boundaries, honours the
        // soft-wrap affinity and the wrap-boundary rules, clamps at EOF).
        const info = this.text.caretStepRight(
          this.cursor.xLine,
          this.cursor.yLine,
          !!shiftKey
        );
        this.cursor.stepHeadTo(this.text, info.offset, info.affinity, !!shiftKey);
      }
      this.scrollCursorIntoView();
      return;
    }

    // Clamp cursor to document bounds.
    // `cursor.yLine` and `cursor.xLine` should never exceed what the text
    // actually contains; otherwise, selection/highlighting can drift by 1.
    const maxAbsY = Math.max(0, this.text.noLines - 1);
    this.cursor.yLine = Math.max(0, Math.min(this.cursor.yLine, maxAbsY));
    const currentLine = this.text.getLine(this.cursor.yLine) ?? "";
    this.cursor.xLine = Math.max(
      0,
      Math.min(this.cursor.xLine, currentLine.length)
    );

    if (shiftKey) {
      this.finishCaretMove(true);
    } else {
      // Non-shift word-jump with an active selection collapses to its right edge.
      if (this.cursor.isSelected()) {
        const [, docEnd] = this.cursor.getAbsBounds();
        if (docEnd) {
          this.cursor.xLine = docEnd.xLine;
          this.cursor.yLine = docEnd.yLine;
        }
      }
      this.finishCaretMove(false);
    }

    this.scrollCursorIntoView();
  }

  onKeyDown(e: KeyboardEvent) {
    // Allow browser-level refresh shortcuts to work normally, even when the
    // annotator canvas is focused. This keeps standard behaviour for:
    // - F5
    // - Cmd+R / Ctrl+R (including with Shift, e.g. hard reload)
    // - Cmd+Shift+F (hide browser header)
    // - Cmd+L / Ctrl+L (focus the address bar)
    // - every Ctrl+Cmd combo, which macOS keeps for itself (Ctrl+Cmd+F full screen)
    if (
      (e.ctrlKey && e.metaKey) ||
      // refresh windows
      e.key === "F5" ||
      // refresh mac
      (e.key === "r" && (e.metaKey || e.ctrlKey)) ||
      // address bar
      (e.code === "KeyL" && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) ||
      // access dev tools mac
      // Use `code` instead of `key` because `key` can vary by layout/case.
      (e.code === "KeyI" && e.metaKey && e.altKey) ||
      (e.code === "KeyF" && e.shiftKey && e.metaKey && !e.altKey) ||
      // zoom in / out / reset — Cmd on macOS, Ctrl on Windows/Linux (browser default)
      ((e.metaKey || e.ctrlKey) &&
        !e.altKey &&
        (e.code === "Equal" ||
          e.code === "Minus" ||
          e.code === "NumpadAdd" ||
          e.code === "NumpadSubtract" ||
          e.code === "Digit0"))
    ) {
      return;
    }

    e.preventDefault();

    // Any real key activity makes the caret solid immediately (#3092).
    this.annotator.resetCaretBlink();

    // View commands mirroring the context menu. They touch neither the document
    // nor the caret, so they return before the edit/history bookkeeping below.
    if (matchesShortcut(e, SHORTCUT_PARAGRAPH_MARKS)) {
      this.annotator.toggleParagraphMarks();
      return;
    }
    if (matchesShortcut(e, SHORTCUT_OPTIONS)) {
      this.annotator.openSettings();
      return;
    }

    let key: Key = e.key as Key;
    // Snapshot to fire onTextChangeCb only when the document actually changes.
    const valueBefore = this.text.value;

    // Make the canonical head/anchor offsets authoritative before handling the
    // key — the caret/selection may have been set visually (setPosition, mouse,
    // setMode) without updating the offsets.
    this.cursor.reconcileOffsetsFromVisual(this.text);

    // Undo/redo: capture the pre-edit state, and whether this key is a
    // coalescable single-character typing insert (a contiguous typing run is one
    // undo step). Recorded at the very end iff the document actually changed.
    const historyBefore = this.annotator.captureSnapshot();
    const coalesceEdit = key.length === 1 && !e.ctrlKey && !e.metaKey;

    // Any key other than vertical movement drops the goal column; ArrowUp/Down
    // manage it themselves so the desired column survives short lines.
    if (e.key !== Key.ArrowUp && e.key !== Key.ArrowDown) {
      this.cursor.goalColumn = null;
    }

    switch (e.key) {
      case Key.Enter:
        this.onKeyEnter();
        break;

      case Key.ArrowUp:
        this.onArrowUp(e);
        break;

      case Key.ArrowDown:
        this.onArrowDown(e);
        break;

      case Key.ArrowLeft:
        this.onArrowLeft(e);
        break;

      case Key.ArrowRight:
        this.onArrowRight(e);
        break;

      case Key.Backspace:
        this.onKeyBackspace(e);
        break;

      case Key.Delete:
        this.onKeyDelete(e);
        break;

      case Key.PageUp:
        this.onKeyPgUp(e);
        break;

      case Key.PageDown:
        this.onKeyPgDown(e);
        break;

      case Key.End:
        this.onKeyEnd(e);
        break;

      case Key.Home:
        this.onKeyHome(e);
        break;

      case Key.Tab:
        if (this.text.mode !== EditMode.HIGHLIGHT) {
          const sel = this.cursor.getSelectedArea();
          if (sel) {
            this.text.deleteRangeText(sel[0], sel[1]);
            this.cursor.reset();
            this.cursor.setPosition(sel[0].xLine, sel[0].yLine);
          }
          const tabOffset = this.text.offsetFromVisual(
            this.cursor.xLine,
            this.cursor.yLine
          );
          this.text.insertText(this.viewport, this.cursor, "\t");
          const tabAt = tabOffset >= 0 ? tabOffset : this.cursor.head;
          this.cursor.moveToOffset(this.text, tabAt + 1);
          this.scrollCursorIntoView();
        }
        break;

      default:
        if (e.ctrlKey || e.metaKey) {
          if (e.key === "c") {
            this.annotator.onCopyText();
          } else if (e.key === "v") {
            this.annotator.onPasteText();
          } else if (e.key === "x") {
            if (this.text.mode === EditMode.RAW) {
              this.annotator.onCopyText();
              const area = this.cursor.getSelectedArea();
              if (area) {
                this.text.deleteRangeText(area[0], area[1]);
                this.cursor.reset();
                this.cursor.setPosition(area[0].xLine, area[0].yLine);
              }
            } else if (this.text.mode === EditMode.SEMI) {
              this.annotator.onCopyText();
              this.onKeyDelete(e);
            }
          } else if (e.key === "a") {
            this.cursor.selectStart = {
              yLine: 0,
              xLine: 0,
            };

            const lastLine = Math.max(0, this.text.noLines - 1);
            this.cursor.selectEnd = {
              xLine: (this.text.getLine(lastLine) ?? "").length,
              yLine: lastLine,
            };
          } else if ((e.key === "z" || e.key === "Z") && !e.shiftKey) {
            // Undo (Ctrl/Cmd+Z). Self-contained: it restores + scrolls + fires
            // the change callback + draws, so return before the generic
            // end-of-key recorder runs (it must not record the undo as an edit).
            this.annotator.undo();
            return;
          } else if (
            ((e.key === "z" || e.key === "Z") && e.shiftKey) ||
            e.key === "y" ||
            e.key === "Y"
          ) {
            // Redo (Ctrl/Cmd+Shift+Z, or Ctrl+Y on Windows).
            this.annotator.redo();
            return;
          }
          break;
        }

        if (key.length === 1) {
          if (this.text.mode === EditMode.HIGHLIGHT) {
            return;
          }

          const area = this.cursor.getSelectedArea();
          if (area) {
            this.text.deleteRangeText(area[0], area[1]);
            this.cursor.reset();
            this.cursor.setPosition(area[0].xLine, area[0].yLine);
          }

          // Insert at the caret's raw offset and move to offset + length via the
          // offset model. This keeps the caret in bounds after a re-wrap and
          // clears any stale (collapsed) selection — replacing move() +
          // fixOutOfBounds, which left both to drift.
          const insertOffset = this.text.offsetFromVisual(
            this.cursor.xLine,
            this.cursor.yLine
          );
          // captured before the edit mutates affinity
          const wasAtWrappedLineEnd =
            this.cursor.headAffinity === CaretAffinity.UPSTREAM;
          this.text.insertText(this.viewport, this.cursor, key);
          const insertAt =
            insertOffset >= 0 ? insertOffset : this.cursor.head;
          const caretAt = insertAt + key.length;
          // Typing at a wrapped line's end keeps the caret there (UPSTREAM)
          // instead of jumping to the next line; a mid-line tail that wraps
          // down still follows it (DOWNSTREAM). #3145
          const typedAffinity =
            wasAtWrappedLineEnd && this.text.isWrapBoundary(caretAt)
              ? CaretAffinity.UPSTREAM
              : CaretAffinity.DOWNSTREAM;
          this.cursor.moveToOffset(this.text, caretAt, typedAffinity);

          // When typing moves the cursor outside of the current viewport,
          // keep behaviour consistent with arrow keys and scroll so that
          // the cursor line is visible again.
          this.scrollCursorIntoView();
        }
    }

    if (
      this.text.mode !== EditMode.HIGHLIGHT &&
      this.annotator.onTextChangeCb &&
      this.text.value !== valueBefore
    ) {
      this.annotator.onTextChangeCb(this.text.value);
    }

    // Keep the canonical document offset (head/anchor) in sync with the final
    // visual caret after ANY key. Edits set head exactly via moveToOffset and
    // re-deriving from the visual is idempotent; pure-visual navigation
    // (vertical, Home/End, word-jump, page, mouse-independent) is captured here.
    // keepAnchor while a selection is active so the fixed end is preserved.
    if (this.cursor.xLine >= 0 && this.cursor.yLine >= 0) {
      this.cursor.syncOffsetFromVisual(this.text, this.cursor.isSelected());
    }

    // Record the pre-edit state for undo when the document actually changed.
    // Undo/redo keypresses returned earlier, so they are never recorded here.
    if (this.text.value !== valueBefore) {
      this.annotator.recordHistory(historyBefore, coalesceEdit);
    }

    this.annotator.draw();
  }
}

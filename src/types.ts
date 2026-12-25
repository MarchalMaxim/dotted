/**
 * Shared vocabulary.
 *
 * "View space" is what the reader sees: PDF points (1/72 inch), origin at the
 * top-left of the page as displayed (after the page's own /Rotate, its crop box
 * and any rotation the reader applied), y pointing down.
 * "PDF space" is the page's own user space, y pointing up.
 * A page's `toView` matrix maps PDF space to view space.
 */
export interface Point { x: number; y: number }
export interface Rect { x: number; y: number; w: number; h: number }
/** [a b c d e f], as in PDF: x' = a·x + c·y + e, y' = b·x + d·y + f */
export type Matrix = [number, number, number, number, number, number];
export type Rot = 0 | 90 | 180 | 270;

/** A piece of text already on the page, in view space. */
export interface TextBox extends Rect {
  str: string;
  /** Font size in points. */
  size: number;
}

/** Somewhere on a page that is waiting to be filled in, though the PDF has no field there. */
export interface Blank {
  /**
   * line   a rule or dotted leader to write on top of
   * box    a table cell or outlined box to write inside
   * comb   a row of small cells taking one character each
   * check  a small square or circle to tick
   */
  kind: 'line' | 'box' | 'comb' | 'check';
  /** Area to write in, clear of any printed label. View space. */
  rect: Rect;
  /** Suggested text baseline (y), for single-line kinds. */
  baseline?: number;
  /** Suggested font size in points. */
  size: number;
  /** Large box that should wrap text over several lines. */
  multiline?: boolean;
  /** comb only: the x edges of the cells, length = cells + 1. */
  cells?: number[];
  /** check only: drawn as a circle. */
  round?: boolean;
}

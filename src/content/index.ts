/**
 * Finds the text and images on a page and really removes some of them from the
 * content streams, so that they cannot be selected, searched or recovered.
 */
import { PDFArray, PDFDict, PDFStream, type PDFDocument, type PDFPage } from '@cantoo/pdf-lib';
import { contains } from '../geometry.ts';
import type { Point, Rect } from '../types.ts';
import { commit } from './commit.ts';
import { initialState, interpret, type Plan, type Walk } from './interpret.ts';
import { get, ownerOf, streamBytes } from './objects.ts';
import { isRegular, latin1 } from './tokens.ts';

export interface Glyph {
  /** Box in PDF user space of the page (y up): advance width by roughly -0.2em..0.8em; for rotated text, the bounding box. */
  rect: Rect;
  /** Point used to decide whether an erased area covers it: middle of the advance, about 0.3em above the baseline. */
  center: Point;
  /** Unicode if known through ToUnicode, a standard encoding or Differences; otherwise ''. */
  text: string;
  /** Effective font size in user space. */
  size: number;
  /** Render mode 3, as in OCR layers. */
  invisible: boolean;
}

export interface PlacedImage {
  /** Bounding box of the painted image in PDF user space. Clipping is not taken into account. */
  rect: Rect;
}

/**
 * Every glyph shown on the page, in drawing order, including those in Form
 * XObjects. `complete` is false if anything could not be fully understood.
 */
export function listGlyphs(doc: PDFDocument, page: PDFPage): { glyphs: Glyph[]; complete: boolean } {
  const { glyphs, plan } = analyse(doc, page, { seek: 'text' });
  return { glyphs, complete: plan?.complete ?? false };
}

/**
 * Removes every glyph whose centre falls in one of `areas` (PDF user space).
 * Nothing else moves. A stream that is not fully understood is left exactly as
 * it was, with `complete` false.
 *
 * Text drawn with a font from `doc.embedFont` can be followed only after
 * `await doc.flush()`. Save with `doc.save()`: an incremental save keeps the
 * old page in the file.
 */
export function removeGlyphs(doc: PDFDocument, page: PDFPage, areas: Rect[]): { removed: number; complete: boolean } {
  return remove(doc, page, { seek: 'text', hitGlyph: center => areas.some(a => contains(a, center)) });
}

/** Every painted image, inline ones and masks too, in drawing order. */
export function listImages(doc: PDFDocument, page: PDFPage): { images: PlacedImage[]; complete: boolean } {
  const { images, plan } = analyse(doc, page, { seek: 'images' });
  return { images, complete: plan?.complete ?? false };
}

/** How far the edges of an image may be off, in points. */
const SLACK = 1.5;

/**
 * Takes images off the page: with `exact`, those whose box is `rect`, otherwise
 * all that lie wholly inside it, give or take 1.5 points. The same rules as for
 * glyphs apply.
 */
export function removeImages(
  doc: PDFDocument, page: PDFPage, areas: { rect: Rect; exact?: boolean }[],
): { removed: number; complete: boolean } {
  const hit = ({ rect: a, exact }: { rect: Rect; exact?: boolean }, r: Rect) => {
    // How far each edge of the image lies inside the area.
    const inside = [r.x - a.x, r.y - a.y, a.x + a.w - r.x - r.w, a.y + a.h - r.y - r.h];
    return inside.every(d => d >= -SLACK && (!exact || d <= SLACK));
  };
  return remove(doc, page, { seek: 'images', hitImage: rect => areas.some(a => hit(a, rect)) });
}

type Query = Pick<Walk, 'seek'> & Partial<Pick<Walk, 'hitGlyph' | 'hitImage'>>;

function remove(doc: PDFDocument, page: PDFPage, query: Query): { removed: number; complete: boolean } {
  const { plan } = analyse(doc, page, query);
  try {
    return { removed: plan ? commit(doc, page, plan) : 0, complete: plan?.complete ?? false };
  } catch {
    return { removed: 0, complete: false };
  }
}

function analyse(doc: PDFDocument, page: PDFPage, query: Query): Pick<Walk, 'glyphs' | 'images'> & { plan?: Plan } {
  const walk: Walk = {
    glyphs: [], images: [], hitGlyph: () => false, hitImage: () => false, ...query,
    fonts: new Map(), contents: new Map(), open: [], looping: new Set(), budget: 3e7,
  };
  try {
    if (doc.isEncrypted && !doc.context.isDecrypted) return walk;
    const { bytes, joins } = pageContent(page);
    const resources = get(ownerOf(page.node, 'Resources'), 'Resources', PDFDict);
    return { ...walk, plan: interpret(walk, bytes, resources, initialState(), joins) };
  } catch {
    return walk;
  }
}

/** The page's streams as the single one they stand for. Throws if one cannot be read. */
function pageContent(page: PDFPage): { bytes: Uint8Array; joins: number[] } {
  const contents = page.node.Contents() as unknown;
  const items = contents instanceof PDFArray ? contents.asArray().map(o => page.doc.context.lookup(o)) : [contents];
  const parts = items.filter(o => o instanceof PDFStream).map(streamBytes);
  const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length + 1, 0)), joins: number[] = [];
  let at = 0;
  parts.forEach((part, i) => {
    bytes.set(part, at);
    at += part.length;
    joins.push(at);
    bytes[at++] = 10;
    // Readers disagree on whether a number or name cut in two is one or two, so stay out of it. After an
    // operator it makes no difference: files often lack the space between, say, Q and the next stream's q.
    const last = /[^\s()<>[\]{}%]*$/.exec(latin1(part.slice(-20)))![0], next = String.fromCharCode(parts[i + 1]?.[0] ?? 32);
    if (last && isRegular(next.charCodeAt(0)) && !/^[A-Za-z*'"]+$/.test(last) && !(/^[\d.+-]+$/.test(last) && /[A-Za-z'"]/.test(next))) {
      throw new Error('token split across streams');
    }
  });
  return { bytes, joins };
}

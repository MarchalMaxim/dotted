/** Forgiving access to pdf-lib objects: a wrong type reads as "not there" instead of throwing. */
import {
  decodePDFRawStream, PDFArray, PDFContentStream, PDFDict, PDFName, PDFNumber, PDFRawStream, PDFStream,
  type PDFContext, type PDFObject,
} from '@cantoo/pdf-lib';

type Class<T> = { prototype: T };

/** Entry `key` of a dictionary, or element `key` of an array, if it is a `type`. */
export function get<T extends PDFObject>(from: PDFDict | PDFArray | undefined, key: string | number, type: Class<T>): T | undefined {
  if (!from) return undefined;
  const value = from instanceof PDFDict ? from.lookup(PDFName.of(key as string))
    : from.lookup(key as number);
  return value instanceof (type as unknown as new () => T) ? value : undefined;
}

export const getNumber = (from: PDFDict | PDFArray | undefined, key: string | number) => get(from, key, PDFNumber)?.asNumber();
export const getName = (from: PDFDict | PDFArray | undefined, key: string | number) => get(from, key, PDFName)?.decodeText();

export function getNumbers(from: PDFDict | PDFArray | undefined, key: string | number): number[] | undefined {
  const array = get(from, key, PDFArray);
  if (!array) return undefined;
  const out = Array.from({ length: array.size() }, (_, i) => getNumber(array, i));
  return out.includes(undefined) ? undefined : (out as number[]);
}

/** Decoded bytes of a stream. Throws if that is not possible. */
export function streamBytes(stream: PDFStream): Uint8Array {
  if (stream instanceof PDFContentStream) return stream.getUnencodedContents();
  if (!(stream instanceof PDFRawStream)) throw new Error('unknown kind of stream');
  const { dict } = stream;
  const parms = get(dict, 'DecodeParms', PDFDict) ?? get(get(dict, 'DecodeParms', PDFArray), 0, PDFDict);
  // pdf-lib ignores predictors, and only reads the data inside the file.
  if ((getNumber(parms, 'Predictor') ?? 1) > 1 || dict.has(PDFName.of('F'))) throw new Error('unsupported stream');
  return decodePDFRawStream(stream).decode();
}

/** A Flate stream with these bytes that keeps the entries of `like` that are not about encoding. */
export function flateStream(context: PDFContext, bytes: Uint8Array, like?: PDFDict): PDFRawStream {
  const stream = context.flateStream(bytes);
  for (const [key, value] of like?.entries() ?? []) {
    if (!['Length', 'Filter', 'DecodeParms', 'DL', 'PieceInfo'].includes(key.decodeText())) stream.dict.set(key, value);
  }
  return stream;
}

/** The page or page tree node that holds `key` for this page, itself or by inheritance. */
export function ownerOf(node: PDFDict, key: string): PDFDict | undefined {
  let at: PDFDict | undefined = node;
  for (let depth = 0; at && depth < 50; depth++, at = get(at, 'Parent', PDFDict)) {
    if (at.has(PDFName.of(key))) return at;
  }
  return undefined;
}

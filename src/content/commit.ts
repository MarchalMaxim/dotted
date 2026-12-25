/** Carries out a plan from interpret.ts, leaving alone whatever other pages may share. */
import {
  PDFArray, PDFContentStream, PDFDict, PDFName, PDFRef, PDFStream,
  type PDFContext, type PDFDocument, type PDFObject, type PDFPage, type PDFRawStream,
} from '@cantoo/pdf-lib';
import { removals, type Plan } from './interpret.ts';
import { flateStream, get, ownerOf } from './objects.ts';
import { fromLatin1 } from './tokens.ts';

interface Written { bytes: Uint8Array; resources: PDFDict | undefined }

/** Writes changed copies of forms and properties, and returns the stream that uses them. */
function write(context: PDFContext, plan: Plan): Written {
  const edits = [...plan.edits];
  let resources = plan.resources;

  const swaps = [
    ...plan.forms.map(f => ({ category: 'XObject', name: f.name, make: () => writeForm(context, f.stream, f.plan) })),
    ...plan.properties.map(({ name, dict }) => ({
      category: 'Properties',
      name,
      make: (): PDFObject => {
        const copy = dict.clone();
        copy.delete(PDFName.of('ActualText'));
        return copy;
      },
    })),
  ];
  // An original nobody here draws any more must not stay behind with its text or picture.
  const unused = plan.lent ? [] : [...plan.dropped].filter(key => !plan.kept.has(key));
  if (resources && (swaps.length || unused.length)) {
    resources = resources.clone();
    const categories = new Map<string, PDFDict>();
    const entriesOf = (category: string) => {
      let entries = categories.get(category);
      if (!entries) {
        entries = get(resources, category, PDFDict)!.clone();
        categories.set(category, entries);
        resources!.set(PDFName.of(category), entries);
      }
      return entries;
    };
    for (const { category, name, make } of swaps) {
      const entries = entriesOf(category);
      let i = 1;
      while (entries.has(PDFName.of(`Cut${i}`))) i++;
      entries.set(PDFName.of(`Cut${i}`), context.register(make()));
      edits.push({ s: name.s, e: name.e, text: `/Cut${i}` });
    }
    for (const key of unused) {
      const slash = key.indexOf('/');
      entriesOf(key.slice(0, slash)).delete(PDFName.of(key.slice(slash + 1)));
    }
  }
  return { bytes: splice(plan.bytes, edits), resources };
}

function writeForm(context: PDFContext, form: PDFStream, plan: Plan): PDFRawStream {
  const { bytes, resources } = write(context, plan);
  const copy = flateStream(context, bytes, form.dict);
  if (resources && resources !== plan.resources) copy.dict.set(PDFName.Resources, resources);
  return copy;
}

function splice(bytes: Uint8Array, edits: Plan['edits']): Uint8Array {
  const parts: Uint8Array[] = [];
  let at = 0;
  for (const { s, e, text } of edits.sort((a, b) => a.s - b.s)) {
    if (s < at) throw new Error('edits overlap');
    // Spaces, as `Tj(…)` and `/Fm1 Do/Fm2 Do` may leave nothing to separate the new text from its neighbours.
    parts.push(bytes.subarray(at, s), fromLatin1(` ${text} `));
    at = e;
  }
  parts.push(bytes.subarray(at));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) { out.set(p, offset); offset += p.length; }
  return out;
}

/** Returns how many glyphs or images were removed. */
export function commit(doc: PDFDocument, page: PDFPage, plan: Plan): number {
  const count = removals(plan);
  if (!count) return 0;
  const { context } = doc, { node } = page;
  const { bytes, resources } = write(context, plan);
  const before = [node.get(PDFName.Contents), ownerOf(node, 'Resources')?.get(PDFName.Resources)];

  node.set(PDFName.Contents, context.obj([context.register(flateStream(context, bytes))]));
  // pdf-lib goes on drawing into the stream it added last, which is not on the page any more.
  Object.assign(page, { contentStream: undefined, contentStreamRef: undefined });
  if (resources && resources !== plan.resources) {
    dropInheritedResources(doc, page);
    node.set(PDFName.Resources, context.register(resources));
  }
  try {
    deleteUnused(context, before, page.ref);
  } catch { /* the page is done; what is left over does no harm to it */ }
  return count;
}

/** Resources inherited by this page alone would keep the original forms alive. */
function dropInheritedResources(doc: PDFDocument, page: PDFPage) {
  const owner = ownerOf(page.node, 'Resources');
  if (owner && owner !== page.node && !doc.getPages().some(p => p !== page && ownerOf(p.node, 'Resources') === owner)) {
    owner.delete(PDFName.Resources);
  }
}

/**
 * Deletes what only the replaced objects used. pdf-lib writes every object it
 * holds, used or not, so the old text would otherwise still be in the file.
 */
function deleteUnused(context: PDFContext, replaced: (PDFObject | undefined)[], keep: PDFRef) {
  const candidates = new Set<PDFRef>();
  /** Follows references as far as `enter` allows. */
  const follow = (from: (PDFObject | undefined)[], enter: (ref: PDFRef, object: PDFObject | undefined) => boolean) => {
    const queue = [...from];
    while (queue.length) {
      eachRef(queue.pop(), ref => {
        const object = context.lookup(ref);
        if (enter(ref, object)) queue.push(object);
      });
    }
  };
  follow(replaced, (ref, object) => {
    // pdf-lib hands out one shared stream with just `q` and one with `Q`; it needs them again.
    if (candidates.has(ref) || ref === keep || (object instanceof PDFContentStream && object.getContentsSize() < 16)) return false;
    candidates.add(ref);
    return true;
  });
  const others = context.enumerateIndirectObjects().filter(([ref]) => !candidates.has(ref)).map(([, object]) => object);
  follow([...Object.values(context.trailerInfo), ...others], ref => candidates.delete(ref));
  candidates.forEach(ref => context.delete(ref));
}

/** Calls `visit` for each reference written directly in an object. */
function eachRef(object: PDFObject | undefined, visit: (ref: PDFRef) => void) {
  if (object instanceof PDFRef) visit(object);
  else if (object instanceof PDFArray) object.asArray().forEach(o => eachRef(o, visit));
  else if (object instanceof PDFDict) object.values().forEach(o => eachRef(o, visit));
  else if (object instanceof PDFStream) eachRef(object.dict, visit);
}

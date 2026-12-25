# Dotted

A small PDF viewer and editor for phones. It fills in forms, also those that have no form fields, and makes small changes to what is printed.

**Try it: https://marchalmaxim.github.io/dotted/**

## What it does

- **Fill**: finds lines, boxes, tick boxes and character cells on a flat page and lets you type or tick in them. Real form fields work as usual. Tap bare paper to add text anywhere. The yellow blanks can be switched off.
- **Edit**: tap printed text to change it. Only the words that differ are replaced, in a matching font. On scanned pages one word at a time is covered and typed anew. Tap a picture to replace or remove it.
- **Erase, sign, draw, highlight**, and turn, move or delete pages.
- **Save** a copy. Erased and replaced text and pictures are taken out of the file. Where that isn't possible (part of a scan, for example) they are painted over, and the save screen says so.

## Run it

```
npm install
npm run dev        # development server
npm run build      # static site in dist/
npm test           # unit tests
npx tsc --noEmit   # type check
```

`dist/` works from any static host or folder path. Served over HTTPS it can be added to the home screen and works offline.

The live site is the `gh-pages` branch, which holds the contents of `dist/`.

The Android app in `android/` wraps the same build. See `android/README.md`.

## How it is put together

| Path | Role |
| --- | --- |
| `src/model.ts` | The things placed on a page, text metrics, undo history |
| `src/pdf/source.ts` | Reading and drawing pages (pdf.js) |
| `src/pdf/export.ts` | Writing the saved copy (pdf-lib) |
| `src/content/` | Finds and removes text and pictures in page content streams |
| `src/detect/` | Finds blanks to fill in from the picture of a page |
| `src/reword.ts`, `src/scan.ts` | Changing part of a printed line; finding a word on a scan |
| `src/ui/` | Viewer, editor, sheets, home screen |

Positions on a page are in PDF points from the top left, after the page's own rotation and crop.

## Limits

- Replaced text uses Arimo, Tinos or Cousine, which match Helvetica, Times and Courier in width. Other fonts are approximated.
- Slanted text can't be edited, and text does not flow on to the next line.
- Letters outside Western European alphabets are saved as a picture of the text.
- Erasing takes words off the page. Copies elsewhere in the file, such as its title, bookmarks or comments, are not searched.

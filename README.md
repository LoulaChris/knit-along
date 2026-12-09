# Knit Along

A small web app for following knitting patterns.

- Add a PDF pattern and read it in the browser (vertical scrolling, zoom).
- Row counter with repeat tracking, stitch counter, and per-pattern notes.
- Draggable horizontal highlight band and vertical line to mark your place.
- Keyboard shortcuts: Space/Up = row +1, Down = row -1, S = stitch +1, Shift+S = stitch -1.

Everything is stored in your browser (IndexedDB and localStorage). Nothing is uploaded anywhere.

## Run it

Browsers don't load ES modules from `file://`, so serve the folder:

    python3 -m http.server 8000 --bind 127.0.0.1

Then open http://localhost:8000.

## Credits

PDF rendering uses [PDF.js](https://github.com/mozilla/pdf.js) (Apache-2.0), included in `lib/`; see `lib/PDFJS-LICENSE`.

Pattern PDFs are not part of this repository. Respect each designer's copyright.

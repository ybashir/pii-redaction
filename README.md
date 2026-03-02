# Client-Side PII Redaction

This is a local, browser-based redaction tool for PDFs and images.

## Clone

```bash
git clone <your-repo-url>
cd redaction
```

## Install

```bash
npm install
```

## Run

Start the local development server:

```bash
npm run dev
```

Then open the local URL shown by Vite, usually:

```text
http://localhost:5173
```

## Build

To create a production build:

```bash
npm run build
```

## Test

To run the test suite:

```bash
npm test
```

## Notes

- Processing happens in the browser.
- Uploaded files are not sent to a backend.
- OCR supports `Tesseract.js`, and the app can also use `Scribe.js` if installed.

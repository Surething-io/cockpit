/**
 * The output contract every domain command shares (PDR-0004), applied in one
 * place — the dispatcher in bin/cockpit.mjs — instead of in each module:
 *
 *   - `--json` prints ONE document carrying `version: OUTPUT_VERSION`. A module
 *     that already prints such a document passes through untouched; any other
 *     JSON it prints is wrapped (an object gains `version`, anything else goes
 *     under `data`); plain text goes under `text`.
 *   - a command that changes something prints the board link the server
 *     answered with (client.mjs `lastLink`), unless the module printed it — on
 *     stderr, so stdout stays the command's value (`M=$(cockpit snapshot mark)`,
 *     `cockpit secret … | sudo -S`); with `--json` it is a field of the document.
 *
 * Both need the module's whole stdout, so for those runs it is held and written
 * once at exit — synchronously, from the 'exit' event, which also catches the
 * many `process.exit` calls inside the modules. Other runs stream as before.
 *
 * Pinned by constraints/cli-works-from-any-caller.test.ts.
 */
import { writeSync } from 'node:fs';
import { OUTPUT_VERSION } from './registry.mjs';
import { lastLink, serverBase } from './client.mjs';

function writeAll(text, fd = 1) {
  const buf = Buffer.from(text, 'utf8');
  let off = 0;
  while (off < buf.length) {
    try {
      off += writeSync(fd, buf, off);
    } catch (err) {
      if (err.code !== 'EAGAIN') throw err; // a non-blocking pipe that is full: try again
    }
  }
}

/** The link as something a person can open: root-relative links get the server origin. */
function absolute(link) {
  return link.startsWith('/') ? `${serverBase()}${link}` : link;
}

export function jsonDocument(text, link) {
  const trimmed = text.trim();
  let parsed;
  try { parsed = trimmed ? JSON.parse(trimmed) : undefined; } catch { parsed = undefined; }
  let doc;
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    doc = parsed.version === OUTPUT_VERSION ? parsed : { version: OUTPUT_VERSION, ...parsed };
  } else if (parsed !== undefined) {
    doc = { version: OUTPUT_VERSION, data: parsed };
  } else {
    doc = { version: OUTPUT_VERSION, text: trimmed };
  }
  if (link && doc.link === undefined) doc = { ...doc, link };
  // One form for every link a document carries: openable as printed.
  if (typeof doc.link === 'string') doc = { ...doc, link: absolute(doc.link) };
  return `${JSON.stringify(doc)}\n`;
}

/** Hold stdout for this run when `--json` is asked for or the verb writes. */
export function shapeOutput({ json, writes }) {
  if (!json && !writes) return;
  const chunks = [];
  const realWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk, encoding, cb) => {
    if (typeof encoding === 'function') { cb = encoding; encoding = undefined; }
    chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString(encoding ?? 'utf8'));
    if (cb) queueMicrotask(cb);
    return true;
  };
  process.on('exit', () => {
    process.stdout.write = realWrite;
    const text = chunks.join('');
    const link = writes ? lastLink() : null;
    if (json) { writeAll(jsonDocument(text, link)); return; }
    writeAll(text);
    if (link && !text.includes(link) && !text.includes(absolute(link))) {
      writeAll(`link  ${absolute(link)}\n`, 2);
    }
  });
}

// A minimal .xlsx reader: cell text only, every sheet, no styles, no dates.
//
// An .xlsx is a zip of XML. Node has inflate (node:zlib) but no zip reader,
// and the spreadsheet libraries on npm are either abandoned with open
// advisories or an order of magnitude heavier than this file. Reading the
// zip directory and three XML parts is ~80 lines, and the compendium upload
// is the only caller.

import { inflateRawSync } from "node:zlib";

// Every size is bounded: an upload is untrusted, and a zip can declare
// anything. 64 MB is far beyond any compendium.
const MAX_ENTRY_BYTES = 64 * 1024 * 1024;
// And across ALL entries: the per-entry cap alone let a 1.4 MB upload of 24
// entries inflate to 1.5 GB before anything looked at the sheet.
const MAX_TOTAL_BYTES = 128 * 1024 * 1024;

function zipEntries(buf: Buffer): Map<string, Buffer> {
  // End-of-central-directory record: scanned from the tail (it has a comment).
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("not a zip file");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map<string, Buffer>();
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("corrupt zip directory");
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (usize > MAX_ENTRY_BYTES) throw new Error(`zip entry too large: ${name}`);
    // The declared size rejects an honest bomb before any memory is spent;
    // the inflate limit below holds when the directory lies about it.
    if (total + usize > MAX_TOTAL_BYTES) throw new Error("zip inflates too large");
    const dataStart = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(dataStart, dataStart + csize);
    let data: Buffer;
    if (method === 0) data = raw;
    else if (method === 8) data = inflateRawSync(raw, { maxOutputLength: Math.min(MAX_ENTRY_BYTES, MAX_TOTAL_BYTES - total) });
    else throw new Error(`unsupported zip compression ${method} for ${name}`);
    total += data.length;
    out.set(name, data);
  }
  return out;
}

function unescape(s: string): string {
  return s.replace(/&(lt|gt|amp|quot|apos|#x[0-9a-fA-F]+|#\d+);/g, (_, e: string) =>
    e === "lt" ? "<" : e === "gt" ? ">" : e === "amp" ? "&" : e === "quot" ? '"' : e === "apos" ? "'"
      : String.fromCodePoint(e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)));
}

/** All <t> text inside one element, rich-text runs concatenated. */
function textOf(xml: string): string {
  let s = "";
  for (const m of xml.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)) s += m[1];
  return unescape(s);
}

function columnIndex(ref: string): number {
  let n = 0;
  for (const ch of ref) {
    if (ch < "A" || ch > "Z") break;
    n = n * 26 + (ch.charCodeAt(0) - 64);
  }
  return n - 1;
}

export interface Sheet { name: string; rows: string[][] }

/** Every sheet's cells as text, in sheet order. Empty cells are "". */
export function readXlsx(buf: Buffer): Sheet[] {
  const files = zipEntries(buf);
  const part = (name: string) => files.get(name)?.toString("utf8");
  const workbook = part("xl/workbook.xml");
  if (!workbook) throw new Error("not a spreadsheet (no workbook)");

  const shared: string[] = [];
  const sst = part("xl/sharedStrings.xml") ?? "";
  for (const m of sst.matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push(textOf(m[1]));

  const rels = new Map<string, string>();
  for (const m of (part("xl/_rels/workbook.xml.rels") ?? "").matchAll(/<Relationship\s[^>]*>/g)) {
    const id = /Id="([^"]+)"/.exec(m[0])?.[1];
    const target = /Target="([^"]+)"/.exec(m[0])?.[1];
    if (id && target) rels.set(id, target.replace(/^\/?(xl\/)?/, "xl/"));
  }

  const sheets: Sheet[] = [];
  for (const m of workbook.matchAll(/<sheet\s[^>]*>/g)) {
    const name = unescape(/name="([^"]*)"/.exec(m[0])?.[1] ?? "");
    const rid = /r:id="([^"]+)"/.exec(m[0])?.[1];
    const xml = rid ? part(rels.get(rid) ?? "") : undefined;
    if (!xml) continue;
    const rows: string[][] = [];
    for (const r of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const row: string[] = [];
      for (const c of r[1].matchAll(/<c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = c[1];
        const col = columnIndex(/r="([A-Z]+)\d+"/.exec(attrs)?.[1] ?? "");
        if (col < 0) continue;
        const type = /\bt="([^"]+)"/.exec(attrs)?.[1];
        const body = c[2] ?? "";
        let value = "";
        if (type === "s") value = shared[Number(/<v>([^<]*)<\/v>/.exec(body)?.[1])] ?? "";
        else if (type === "inlineStr") value = textOf(body);
        else value = unescape(/<v>([^<]*)<\/v>/.exec(body)?.[1] ?? "");
        while (row.length < col) row.push("");
        row[col] = value.trim();
      }
      rows.push(row);
    }
    sheets.push({ name, rows });
  }
  return sheets;
}

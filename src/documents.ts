/** Извлечение текста из офисных документов: docx, xlsx, pptx, odt, ods, odp. */

export const DOCUMENT_EXTENSIONS = new Set(["docx", "xlsx", "pptx", "odt", "ods", "odp"]);

export const DOCUMENT_TYPE = "документы: docx, xlsx, pptx, odt, ods и odp";
export const DOCUMENT_TOO_BIG = "текст из документа больше 4 МБ";

const ZIP_BROKEN = "файл не читается как zip-документ";
const EOCD = 0x06054b50;
const CEN = 0x02014b50;
const LOC = 0x04034b50;

export async function extractDocumentText(ext: string, bytes: Uint8Array): Promise<string> {
  if (ext === "docx") return docxText(bytes);
  if (ext === "xlsx") return xlsxText(bytes);
  if (ext === "pptx") return pptxText(bytes);
  if (ext === "odt" || ext === "ods" || ext === "odp") return odfText(bytes);
  throw new Error(DOCUMENT_TYPE);
}

async function docxText(bytes: Uint8Array): Promise<string> {
  const parts = await unzip(bytes);
  const xml = parts.get("word/document.xml");
  if (!xml) throw new Error("внутри нет word/document.xml — это не документ Word");
  let out = "";
  let inside = false;
  walkXml(decodeText(xml), {
    tag: (tag) => {
      if (tag === "<w:t>" || tag.startsWith("<w:t ")) inside = true;
      else if (tag === "</w:t>") inside = false;
      else if (tag.startsWith("<w:tab")) out += "\t";
      else if (tag.startsWith("<w:br") || tag.startsWith("<w:cr")) out += "\n";
      else if (tag === "</w:p>" || isSelfClosing(tag, "w:p")) out += "\n";
    },
    text: (text) => {
      if (inside) out += text;
    },
  });
  return out;
}

async function pptxText(bytes: Uint8Array): Promise<string> {
  const parts = await unzip(bytes);
  const slides: { n: number; name: string }[] = [];
  for (const name of parts.keys()) {
    const match = /^ppt\/slides\/slide(\d+)\.xml$/.exec(name);
    if (match) slides.push({ n: Number(match[1]), name });
  }
  if (slides.length === 0) throw new Error("внутри нет ppt/slides — это не презентация PowerPoint");
  slides.sort((a, b) => a.n - b.n);
  const blocks: string[] = [];
  for (const slide of slides) {
    let out = "";
    let inside = false;
    walkXml(decodeText(parts.get(slide.name)!), {
      tag: (tag) => {
        if (tag === "<a:t>" || tag.startsWith("<a:t ")) inside = true;
        else if (tag === "</a:t>") inside = false;
        else if (tag === "</a:p>" || isSelfClosing(tag, "a:p")) out += "\n";
      },
      text: (text) => {
        if (inside) out += text;
      },
    });
    if (out.trim()) blocks.push("Слайд " + slide.n + "\n" + out.trim());
  }
  return blocks.join("\n\n");
}

async function xlsxText(bytes: Uint8Array): Promise<string> {
  const parts = await unzip(bytes);
  const sharedXml = parts.get("xl/sharedStrings.xml");
  const shared = sharedXml ? sharedStrings(decodeText(sharedXml)) : [];
  const names = sheetOrder(parts);
  const blocks: string[] = [];
  for (const sheet of names) {
    const rows = sheetRows(decodeText(parts.get(sheet.part)!), shared);
    if (rows.length === 0) continue;
    blocks.push("Лист: " + sheet.name + "\n" + rows.join("\n"));
  }
  if (blocks.length === 0) throw new Error("в книге нет заполненных листов");
  return blocks.join("\n\n");
}

function sheetOrder(parts: Map<string, Uint8Array>): { name: string; part: string }[] {
  const workbook = parts.get("xl/workbook.xml");
  const byRid = new Map<string, string>();
  if (workbook) {
    const rels = parts.get("xl/_rels/workbook.xml.rels");
    if (rels) {
      for (const tag of openTags(decodeText(rels), /^<Relationship[\s>]/)) {
        const id = tagAttr(tag, "Id");
        const target = tagAttr(tag, "Target");
        if (id && target) byRid.set(id, target.replace(/^\/?(?:xl\/)?/, "xl/"));
      }
    }
    const sheets: { name: string; part: string }[] = [];
    for (const tag of openTags(decodeText(workbook), /^<sheet[\s>]/)) {
      const name = tagAttr(tag, "name");
      const part = byRid.get(tagAttr(tag, "r:id") ?? "");
      if (name && part && parts.has(part)) sheets.push({ name, part });
    }
    if (sheets.length > 0) return sheets;
  }
  const fallback: { name: string; part: string }[] = [];
  for (const name of parts.keys()) {
    const match = /^xl\/worksheets\/sheet(\d+)\.xml$/.exec(name);
    if (match) fallback.push({ name: "sheet" + match[1], part: name });
  }
  fallback.sort((a, b) => Number(a.part.match(/(\d+)/)![1]) - Number(b.part.match(/(\d+)/)![1]));
  return fallback;
}

function sheetRows(xml: string, shared: string[]): string[] {
  const rows: string[] = [];
  for (const row of matchGroups(xml, /<row(?:\s[^>]*)?>[\s\S]*?<\/row>/g)) {
    const cells: string[] = [];
    for (const cell of matchGroups(row, /<c(?:\s[^>]*)?\/>|<c(?:\s[^>]*)?>[\s\S]*?<\/c>/g)) {
      cells.push(cellText(cell, shared).replace(/\s+/g, " ").trim());
    }
    const line = cells.join("\t").replace(/\t+$/, "");
    if (line.trim()) rows.push(line);
  }
  return rows;
}

function cellText(cell: string, shared: string[]): string {
  const type = tagAttr(cell, "t") ?? "";
  if (type === "inlineStr") return innerText(cell, /^<t[\s>]/, "</t>");
  const value = matchGroups(cell, /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/g)[0];
  if (value === undefined) return "";
  if (type === "s") {
    const index = Number(value);
    return Number.isInteger(index) ? shared[index] ?? "" : "";
  }
  return value;
}

function sharedStrings(xml: string): string[] {
  const out: string[] = [];
  for (const item of matchGroups(xml, /<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g)) {
    out.push(innerText(item, /^<t[\s>]/, "</t>"));
  }
  return out;
}

async function odfText(bytes: Uint8Array): Promise<string> {
  const parts = await unzip(bytes);
  const xml = parts.get("content.xml");
  if (!xml) throw new Error("внутри нет content.xml — это не документ OpenDocument");
  let out = "";
  walkXml(decodeText(xml), {
    tag: (tag) => {
      if (tag.startsWith("<text:tab")) out += "\t";
      else if (tag.startsWith("<text:line-break")) out += "\n";
      else if (tag.startsWith("<text:s")) out += " ";
      else if (tag === "</text:p>" || tag === "</text:h>" || isSelfClosing(tag, "text:p") || isSelfClosing(tag, "text:h")) out += "\n";
    },
    text: (text) => {
      out += text;
    },
  });
  return out;
}

/** Последовательные теги и текст между ними; значения атрибутов в кавычках внутрь тега не пускаем. */
function walkXml(xml: string, walker: { tag: (tag: string) => void; text: (text: string) => void }): void {
  const tags = /<(?:"[^"]*"|'[^']*'|[^>"'])*>/g;
  let last = 0;
  for (let match = tags.exec(xml); match !== null; match = tags.exec(xml)) {
    if (match.index > last) walker.text(decodeEntities(xml.slice(last, match.index)));
    walker.tag(match[0]);
    last = match.index + match[0].length;
  }
  if (last < xml.length) walker.text(decodeEntities(xml.slice(last)));
}

/** Текст всех узлов с открывающим тегом по образцу, до парного закрывающего. */
function innerText(xml: string, open: RegExp, close: string): string {
  let out = "";
  let inside = false;
  walkXml(xml, {
    tag: (tag) => {
      if (inside) {
        if (tag === close || tag.startsWith(close.slice(0, -1) + " ")) inside = false;
      } else if (open.test(tag)) inside = true;
    },
    text: (text) => {
      if (inside) out += text;
    },
  });
  return out;
}

function openTags(xml: string, pattern: RegExp): string[] {
  const out: string[] = [];
  walkXml(xml, { tag: (tag) => { if (pattern.test(tag)) out.push(tag); }, text: () => {} });
  return out;
}

function matchGroups(xml: string, re: RegExp): string[] {
  const out: string[] = [];
  for (let match = re.exec(xml); match !== null; match = re.exec(xml)) {
    out.push(match[1] ?? match[0]);
    if (match[0].length === 0) re.lastIndex += 1;
  }
  return out;
}

function tagAttr(tag: string, name: string): string | undefined {
  const value = new RegExp("(?:^|\\s)" + name + '="([^"]*)"').exec(tag);
  return value ? decodeEntities(value[1]) : undefined;
}

function isSelfClosing(tag: string, name: string): boolean {
  return tag.startsWith("<" + name) && tag.endsWith("/>");
}

function decodeEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function decodeText(bytes: Uint8Array): string {
  return new TextDecoder("utf-8").decode(bytes);
}

async function unzip(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  const eocd = locateEocd(bytes);
  if (eocd === -1) throw new Error(ZIP_BROKEN);
  const count = u16(bytes, eocd + 10);
  let offset = u32(bytes, eocd + 16);
  const parts = new Map<string, Uint8Array>();
  for (let i = 0; i < count; i++) {
    if (offset + 46 > bytes.length || u32(bytes, offset) !== CEN) throw new Error(ZIP_BROKEN);
    const method = u16(bytes, offset + 10);
    const size = u32(bytes, offset + 20);
    const nameLen = u16(bytes, offset + 28);
    const extraLen = u16(bytes, offset + 30);
    const commentLen = u16(bytes, offset + 32);
    const local = u32(bytes, offset + 42);
    const name = decodeText(bytes.subarray(offset + 46, offset + 46 + nameLen));
    parts.set(name, await entryData(bytes, local, method, size));
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return parts;
}

function locateEocd(bytes: Uint8Array): number {
  const stop = Math.max(0, bytes.length - 22 - 65535);
  for (let i = bytes.length - 22; i >= stop; i--) {
    if (u32(bytes, i) === EOCD) return i;
  }
  return -1;
}

async function entryData(bytes: Uint8Array, local: number, method: number, size: number): Promise<Uint8Array> {
  if (local + 30 > bytes.length || u32(bytes, local) !== LOC) throw new Error(ZIP_BROKEN);
  const nameLen = u16(bytes, local + 26);
  const extraLen = u16(bytes, local + 28);
  const from = local + 30 + nameLen + extraLen;
  const raw = bytes.subarray(from, from + size);
  if (method === 0) return raw;
  if (method !== 8) throw new Error(ZIP_BROKEN + ": метод сжатия " + method);
  return inflateRaw(raw);
}

async function inflateRaw(raw: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream !== "function") throw new Error("окружение не умеет распаковывать deflate");
  const copy = new Uint8Array(raw.byteLength);
  copy.set(raw);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function u16(bytes: Uint8Array, at: number): number {
  return bytes[at] | (bytes[at + 1] << 8);
}

function u32(bytes: Uint8Array, at: number): number {
  return (bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24)) >>> 0;
}

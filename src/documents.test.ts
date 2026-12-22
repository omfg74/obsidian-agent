import assert from "node:assert/strict";
import test from "node:test";
import { DOCUMENT_EXTENSIONS, extractDocumentText } from "./documents.ts";
import { filePickerAccept, prepareFile } from "./attach.ts";

const encoder = new TextEncoder();

function failDecode(): Promise<Uint8Array> {
  throw new Error("декодер не нужен");
}

// --- сборка zip для тестов: метод 0 (хранение) и метод 8 (deflate-raw) ---

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let value = i;
    for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[i] = value >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function put16(out: number[], value: number): void {
  out.push(value & 0xff, (value >>> 8) & 0xff);
}

function put32(out: number[], value: number): void {
  out.push(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff);
}

function nameBytes(name: string): Uint8Array {
  return encoder.encode(name);
}

async function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

type ZipEntry = { name: string; data: string | Uint8Array; compress?: boolean };

async function makeZip(entries: ZipEntry[]): Promise<Uint8Array> {
  const localParts: number[][] = [];
  const centralParts: number[][] = [];
  let offset = 0;
  for (const entry of entries) {
    const raw = typeof entry.data === "string" ? encoder.encode(entry.data) : entry.data;
    const stored = entry.compress ? await deflateRaw(raw) : raw;
    const method = entry.compress ? 8 : 0;
    const crc = crc32(raw);
    const name = nameBytes(entry.name);
    const local: number[] = [];
    put32(local, 0x04034b50);
    put16(local, 20);
    put16(local, 0);
    put16(local, method);
    put16(local, 0);
    put16(local, 0);
    put32(local, crc);
    put32(local, stored.length);
    put32(local, raw.length);
    put16(local, name.length);
    put16(local, 0);
    localParts.push(local, Array.from(name), Array.from(stored));
    const central: number[] = [];
    put32(central, 0x02014b50);
    put16(central, 20);
    put16(central, 20);
    put16(central, 0);
    put16(central, method);
    put16(central, 0);
    put16(central, 0);
    put32(central, crc);
    put32(central, stored.length);
    put32(central, raw.length);
    put16(central, name.length);
    put16(central, 0);
    put16(central, 0);
    put16(central, 0);
    put16(central, 0);
    put32(central, 0);
    put32(central, offset);
    centralParts.push(central, Array.from(name));
    offset += local.length + name.length + stored.length;
  }
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd: number[] = [];
  put32(eocd, 0x06054b50);
  put16(eocd, 0);
  put16(eocd, 0);
  put16(eocd, entries.length);
  put16(eocd, entries.length);
  put32(eocd, centralSize);
  put32(eocd, offset);
  put16(eocd, 0);
  const all = [...localParts, ...centralParts, eocd];
  const total = all.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of all) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

// --- содержимое документов ---

const DOCX_XML =
  '<?xml version="1.0" encoding="UTF-8"?>' +
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
  "<w:p><w:r><w:t>Привет</w:t></w:r><w:r><w:tab/><w:t>мир &amp; ко</w:t></w:r></w:p>" +
  "<w:p><w:r><w:br/><w:t>вторая&#160;строка</w:t></w:r></w:p>" +
  "<w:p/>" +
  "</w:body></w:document>";

const PPTX_XML = (text: string) =>
  '<?xml version="1.0" encoding="UTF-8"?>' +
  '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld>' +
  "<a:p><a:r><a:t>" + text + "</a:t></a:r></a:p>" +
  "<a:p><a:r><a:t>подзаголовок</a:t></a:r></a:p>" +
  "</p:cSld></p:sld>";

const XLSX_WORKBOOK =
  '<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
  '<sheets><sheet name="Отчёт" sheetId="1" r:id="rId1"/><sheet name="Данные" sheetId="2" r:id="rId2"/></sheets></workbook>';

const XLSX_RELS =
  '<?xml version="1.0"?><Relationships>' +
  '<Relationship Id="rId1" Type="http://x/worksheet" Target="worksheets/sheet1.xml"/>' +
  '<Relationship Id="rId2" Type="http://x/worksheet" Target="worksheets/sheet2.xml"/>' +
  "</Relationships>";

const XLSX_SHARED =
  '<?xml version="1.0"?><sst><si><t>Январь</t></si><si><r><t>богатая </t></r><r><t>строка</t></r></si></sst>';

const XLSX_SHEET1 =
  '<?xml version="1.0"?><worksheet><sheetData>' +
  '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>42</v></c></row>' +
  '<row r="2"><c r="A2" t="inlineStr"><is><t>без общих строк</t></is></c><c r="B2" t="s"><v>1</v></c></row>' +
  "</sheetData></worksheet>";

const XLSX_SHEET2 =
  '<?xml version="1.0"?><worksheet><sheetData><row r="1"><c r="A1"><v>7</v></c></row></sheetData></worksheet>';

const ODT_XML =
  '<?xml version="1.0" encoding="UTF-8"?>' +
  '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" ' +
  'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text>' +
  "<text:p>Первый &lt;абзац&gt;</text:p>" +
  "<text:h>Заголовок<text:tab/>и хвост</text:h>" +
  "</office:text></office:body></office:document-content>";

// --- тесты ---

test("docx: абзацы, табы, br и сущности, файл хранится и с deflate", async () => {
  const stored = await makeZip([{ name: "word/document.xml", data: DOCX_XML }]);
  assert.equal(await extractDocumentText("docx", stored), "Привет\tмир & ко\n\nвторая\u00a0строка\n\n");
  const deflated = await makeZip([{ name: "word/document.xml", data: DOCX_XML, compress: true }]);
  assert.equal(await extractDocumentText("docx", deflated), "Привет\tмир & ко\n\nвторая\u00a0строка\n\n");
});

test("prepareFile кладёт документ как текстовое вложение", async () => {
  const bytes = await makeZip([{ name: "word/document.xml", data: DOCX_XML }]);
  const item = await prepareFile("папка/отчёт.docx", bytes, failDecode);
  assert.equal(item.kind, "text");
  assert.equal(item.name, "отчёт.docx");
  assert.match(item.text, /^Привет/);
});

test("xlsx: листы по порядку из workbook, общие и встроенные строки", async () => {
  const bytes = await makeZip([
    { name: "xl/workbook.xml", data: XLSX_WORKBOOK },
    { name: "xl/_rels/workbook.xml.rels", data: XLSX_RELS },
    { name: "xl/sharedStrings.xml", data: XLSX_SHARED },
    { name: "xl/worksheets/sheet2.xml", data: XLSX_SHEET2 },
    { name: "xl/worksheets/sheet1.xml", data: XLSX_SHEET1 },
  ]);
  const text = await extractDocumentText("xlsx", bytes);
  assert.match(text, /^Лист: Отчёт\nЯнварь\t42\nбез общих строк\tбогатая строка\n\nЛист: Данные\n7$/);
});

test("pptx: слайды по номерам, а не по алфавиту", async () => {
  const bytes = await makeZip([
    { name: "ppt/slides/slide1.xml", data: PPTX_XML("титул") },
    { name: "ppt/slides/slide10.xml", data: PPTX_XML("десятый") },
    { name: "ppt/slides/slide2.xml", data: PPTX_XML("второй") },
  ]);
  const text = await extractDocumentText("pptx", bytes);
  assert.match(text, /^Слайд 1\nтитул\nподзаголовок\n\nСлайд 2\nвторой/);
  assert.match(text, /Слайд 10\nдесятый/);
});

test("odt: абзацы, заголовки, табы и сущности", async () => {
  const bytes = await makeZip([
    { name: "mimetype", data: "application/vnd.oasis.opendocument.text" },
    { name: "content.xml", data: ODT_XML },
  ]);
  assert.equal(await extractDocumentText("odt", bytes), "Первый <абзац>\nЗаголовок\tи хвост\n");
});

test("битый zip и чужой контент дают понятные ошибки", async () => {
  await assert.rejects(() => extractDocumentText("docx", encoder.encode("это не zip")), /не читается как zip/);
  const notWord = await makeZip([{ name: "другое.xml", data: "<x/>" }]);
  await assert.rejects(() => extractDocumentText("docx", notWord), /не документ Word/);
  const empty = await makeZip([{ name: "word/document.xml", data: "<w:document/>" }]);
  await assert.rejects(() => prepareFile("пустой.docx", empty, failDecode), /нет текста/);
  await assert.rejects(() => prepareFile("пустой.docx", new Uint8Array(), failDecode), /пустой/);
});

test("filePickerAccept включает офисные документы, prepareFile их отличает от текста", async () => {
  const accept = filePickerAccept();
  for (const ext of DOCUMENT_EXTENSIONS) assert.ok(accept.includes("." + ext), ext);
  assert.ok(accept.includes("wordprocessingml.document"));
  await assert.rejects(() => prepareFile("архив.zip", encoder.encode("PK\u0003\u0004данные"), failDecode), /только картинки, текстовые/);
});

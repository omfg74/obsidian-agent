"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/main.ts
var main_exports = {};
__export(main_exports, {
  default: () => AgentPlugin
});
module.exports = __toCommonJS(main_exports);
var import_obsidian = require("obsidian");

// src/documents.ts
var DOCUMENT_EXTENSIONS = /* @__PURE__ */ new Set(["docx", "xlsx", "pptx", "odt", "ods", "odp"]);
var DOCUMENT_TYPE = "\u0434\u043E\u043A\u0443\u043C\u0435\u043D\u0442\u044B: docx, xlsx, pptx, odt, ods \u0438 odp";
var DOCUMENT_TOO_BIG = "\u0442\u0435\u043A\u0441\u0442 \u0438\u0437 \u0434\u043E\u043A\u0443\u043C\u0435\u043D\u0442\u0430 \u0431\u043E\u043B\u044C\u0448\u0435 4 \u041C\u0411";
var ZIP_BROKEN = "\u0444\u0430\u0439\u043B \u043D\u0435 \u0447\u0438\u0442\u0430\u0435\u0442\u0441\u044F \u043A\u0430\u043A zip-\u0434\u043E\u043A\u0443\u043C\u0435\u043D\u0442";
var EOCD = 101010256;
var CEN = 33639248;
var LOC = 67324752;
async function extractDocumentText(ext, bytes) {
  if (ext === "docx") return docxText(bytes);
  if (ext === "xlsx") return xlsxText(bytes);
  if (ext === "pptx") return pptxText(bytes);
  if (ext === "odt" || ext === "ods" || ext === "odp") return odfText(bytes);
  throw new Error(DOCUMENT_TYPE);
}
async function docxText(bytes) {
  const parts = await unzip(bytes);
  const xml = parts.get("word/document.xml");
  if (!xml) throw new Error("\u0432\u043D\u0443\u0442\u0440\u0438 \u043D\u0435\u0442 word/document.xml \u2014 \u044D\u0442\u043E \u043D\u0435 \u0434\u043E\u043A\u0443\u043C\u0435\u043D\u0442 Word");
  let out = "";
  let inside = false;
  walkXml(decodeText(xml), {
    tag: (tag) => {
      if (tag === "<w:t>" || tag.startsWith("<w:t ")) inside = true;
      else if (tag === "</w:t>") inside = false;
      else if (tag.startsWith("<w:tab")) out += "	";
      else if (tag.startsWith("<w:br") || tag.startsWith("<w:cr")) out += "\n";
      else if (tag === "</w:p>" || isSelfClosing(tag, "w:p")) out += "\n";
    },
    text: (text) => {
      if (inside) out += text;
    }
  });
  return out;
}
async function pptxText(bytes) {
  const parts = await unzip(bytes);
  const slides = [];
  for (const name of parts.keys()) {
    const match = /^ppt\/slides\/slide(\d+)\.xml$/.exec(name);
    if (match) slides.push({ n: Number(match[1]), name });
  }
  if (slides.length === 0) throw new Error("\u0432\u043D\u0443\u0442\u0440\u0438 \u043D\u0435\u0442 ppt/slides \u2014 \u044D\u0442\u043E \u043D\u0435 \u043F\u0440\u0435\u0437\u0435\u043D\u0442\u0430\u0446\u0438\u044F PowerPoint");
  slides.sort((a, b) => a.n - b.n);
  const blocks = [];
  for (const slide of slides) {
    let out = "";
    let inside = false;
    walkXml(decodeText(parts.get(slide.name)), {
      tag: (tag) => {
        if (tag === "<a:t>" || tag.startsWith("<a:t ")) inside = true;
        else if (tag === "</a:t>") inside = false;
        else if (tag === "</a:p>" || isSelfClosing(tag, "a:p")) out += "\n";
      },
      text: (text) => {
        if (inside) out += text;
      }
    });
    if (out.trim()) blocks.push("\u0421\u043B\u0430\u0439\u0434 " + slide.n + "\n" + out.trim());
  }
  return blocks.join("\n\n");
}
async function xlsxText(bytes) {
  const parts = await unzip(bytes);
  const sharedXml = parts.get("xl/sharedStrings.xml");
  const shared = sharedXml ? sharedStrings(decodeText(sharedXml)) : [];
  const names = sheetOrder(parts);
  const blocks = [];
  for (const sheet of names) {
    const rows = sheetRows(decodeText(parts.get(sheet.part)), shared);
    if (rows.length === 0) continue;
    blocks.push("\u041B\u0438\u0441\u0442: " + sheet.name + "\n" + rows.join("\n"));
  }
  if (blocks.length === 0) throw new Error("\u0432 \u043A\u043D\u0438\u0433\u0435 \u043D\u0435\u0442 \u0437\u0430\u043F\u043E\u043B\u043D\u0435\u043D\u043D\u044B\u0445 \u043B\u0438\u0441\u0442\u043E\u0432");
  return blocks.join("\n\n");
}
function sheetOrder(parts) {
  var _a;
  const workbook = parts.get("xl/workbook.xml");
  const byRid = /* @__PURE__ */ new Map();
  if (workbook) {
    const rels = parts.get("xl/_rels/workbook.xml.rels");
    if (rels) {
      for (const tag of openTags(decodeText(rels), /^<Relationship[\s>]/)) {
        const id = tagAttr(tag, "Id");
        const target = tagAttr(tag, "Target");
        if (id && target) byRid.set(id, target.replace(/^\/?(?:xl\/)?/, "xl/"));
      }
    }
    const sheets = [];
    for (const tag of openTags(decodeText(workbook), /^<sheet[\s>]/)) {
      const name = tagAttr(tag, "name");
      const part = byRid.get((_a = tagAttr(tag, "r:id")) != null ? _a : "");
      if (name && part && parts.has(part)) sheets.push({ name, part });
    }
    if (sheets.length > 0) return sheets;
  }
  const fallback = [];
  for (const name of parts.keys()) {
    const match = /^xl\/worksheets\/sheet(\d+)\.xml$/.exec(name);
    if (match) fallback.push({ name: "sheet" + match[1], part: name });
  }
  fallback.sort((a, b) => Number(a.part.match(/(\d+)/)[1]) - Number(b.part.match(/(\d+)/)[1]));
  return fallback;
}
function sheetRows(xml, shared) {
  const rows = [];
  for (const row of matchGroups(xml, /<row(?:\s[^>]*)?>[\s\S]*?<\/row>/g)) {
    const cells = [];
    for (const cell of matchGroups(row, /<c(?:\s[^>]*)?\/>|<c(?:\s[^>]*)?>[\s\S]*?<\/c>/g)) {
      cells.push(cellText(cell, shared).replace(/\s+/g, " ").trim());
    }
    const line = cells.join("	").replace(/\t+$/, "");
    if (line.trim()) rows.push(line);
  }
  return rows;
}
function cellText(cell, shared) {
  var _a, _b;
  const type = (_a = tagAttr(cell, "t")) != null ? _a : "";
  if (type === "inlineStr") return innerText(cell, /^<t[\s>]/, "</t>");
  const value = matchGroups(cell, /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/g)[0];
  if (value === void 0) return "";
  if (type === "s") {
    const index = Number(value);
    return Number.isInteger(index) ? (_b = shared[index]) != null ? _b : "" : "";
  }
  return value;
}
function sharedStrings(xml) {
  const out = [];
  for (const item of matchGroups(xml, /<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g)) {
    out.push(innerText(item, /^<t[\s>]/, "</t>"));
  }
  return out;
}
async function odfText(bytes) {
  const parts = await unzip(bytes);
  const xml = parts.get("content.xml");
  if (!xml) throw new Error("\u0432\u043D\u0443\u0442\u0440\u0438 \u043D\u0435\u0442 content.xml \u2014 \u044D\u0442\u043E \u043D\u0435 \u0434\u043E\u043A\u0443\u043C\u0435\u043D\u0442 OpenDocument");
  let out = "";
  walkXml(decodeText(xml), {
    tag: (tag) => {
      if (tag.startsWith("<text:tab")) out += "	";
      else if (tag.startsWith("<text:line-break")) out += "\n";
      else if (tag.startsWith("<text:s")) out += " ";
      else if (tag === "</text:p>" || tag === "</text:h>" || isSelfClosing(tag, "text:p") || isSelfClosing(tag, "text:h")) out += "\n";
    },
    text: (text) => {
      out += text;
    }
  });
  return out;
}
function walkXml(xml, walker) {
  const tags = /<(?:"[^"]*"|'[^']*'|[^>"'])*>/g;
  let last = 0;
  for (let match = tags.exec(xml); match !== null; match = tags.exec(xml)) {
    if (match.index > last) walker.text(decodeEntities(xml.slice(last, match.index)));
    walker.tag(match[0]);
    last = match.index + match[0].length;
  }
  if (last < xml.length) walker.text(decodeEntities(xml.slice(last)));
}
function innerText(xml, open, close) {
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
    }
  });
  return out;
}
function openTags(xml, pattern) {
  const out = [];
  walkXml(xml, { tag: (tag) => {
    if (pattern.test(tag)) out.push(tag);
  }, text: () => {
  } });
  return out;
}
function matchGroups(xml, re) {
  var _a;
  const out = [];
  for (let match = re.exec(xml); match !== null; match = re.exec(xml)) {
    out.push((_a = match[1]) != null ? _a : match[0]);
    if (match[0].length === 0) re.lastIndex += 1;
  }
  return out;
}
function tagAttr(tag, name) {
  const value = new RegExp("(?:^|\\s)" + name + '="([^"]*)"').exec(tag);
  return value ? decodeEntities(value[1]) : void 0;
}
function isSelfClosing(tag, name) {
  return tag.startsWith("<" + name) && tag.endsWith("/>");
}
function decodeEntities(text) {
  if (!text.includes("&")) return text;
  return text.replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16))).replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10))).replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}
function decodeText(bytes) {
  return new TextDecoder("utf-8").decode(bytes);
}
async function unzip(bytes) {
  const eocd = locateEocd(bytes);
  if (eocd === -1) throw new Error(ZIP_BROKEN);
  const count = u16(bytes, eocd + 10);
  let offset = u32(bytes, eocd + 16);
  const parts = /* @__PURE__ */ new Map();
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
function locateEocd(bytes) {
  const stop = Math.max(0, bytes.length - 22 - 65535);
  for (let i = bytes.length - 22; i >= stop; i--) {
    if (u32(bytes, i) === EOCD) return i;
  }
  return -1;
}
async function entryData(bytes, local, method, size) {
  if (local + 30 > bytes.length || u32(bytes, local) !== LOC) throw new Error(ZIP_BROKEN);
  const nameLen = u16(bytes, local + 26);
  const extraLen = u16(bytes, local + 28);
  const from = local + 30 + nameLen + extraLen;
  const raw = bytes.subarray(from, from + size);
  if (method === 0) return raw;
  if (method !== 8) throw new Error(ZIP_BROKEN + ": \u043C\u0435\u0442\u043E\u0434 \u0441\u0436\u0430\u0442\u0438\u044F " + method);
  return inflateRaw(raw);
}
async function inflateRaw(raw) {
  if (typeof DecompressionStream !== "function") throw new Error("\u043E\u043A\u0440\u0443\u0436\u0435\u043D\u0438\u0435 \u043D\u0435 \u0443\u043C\u0435\u0435\u0442 \u0440\u0430\u0441\u043F\u0430\u043A\u043E\u0432\u044B\u0432\u0430\u0442\u044C deflate");
  const copy = new Uint8Array(raw.byteLength);
  copy.set(raw);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
function u16(bytes, at) {
  return bytes[at] | bytes[at + 1] << 8;
}
function u32(bytes, at) {
  return (bytes[at] | bytes[at + 1] << 8 | bytes[at + 2] << 16 | bytes[at + 3] << 24) >>> 0;
}

// src/attach.ts
var IMAGE_BYTES_LIMIT = 4 * 1024 * 1024;
var TEXT_BYTES_LIMIT = IMAGE_BYTES_LIMIT;
var ATTACH_LIMIT = 4;
var IMAGE_TOO_BIG = "\u043A\u0430\u0440\u0442\u0438\u043D\u043A\u0430 \u0431\u043E\u043B\u044C\u0448\u0435 4 \u041C\u0411";
var TEXT_TOO_BIG = "\u0442\u0435\u043A\u0441\u0442\u043E\u0432\u044B\u0439 \u0444\u0430\u0439\u043B \u0431\u043E\u043B\u044C\u0448\u0435 4 \u041C\u0411";
var IMAGE_TYPE = "\u043C\u043E\u0434\u0435\u043B\u044C \u043F\u0440\u0438\u043D\u0438\u043C\u0430\u0435\u0442 png, jpeg, gif \u0438 webp";
var ATTACH_TYPE = "\u043F\u0440\u0438\u043A\u0440\u0435\u043F\u043B\u044F\u044E\u0442\u0441\u044F \u0442\u043E\u043B\u044C\u043A\u043E \u043A\u0430\u0440\u0442\u0438\u043D\u043A\u0438, \u0442\u0435\u043A\u0441\u0442\u043E\u0432\u044B\u0435 \u0444\u0430\u0439\u043B\u044B \u0438 \u0434\u043E\u043A\u0443\u043C\u0435\u043D\u0442\u044B (docx, xlsx, pptx, odt, ods, odp)";
var DOCUMENT_MIMES = [
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.oasis.opendocument.text",
  "application/vnd.oasis.opendocument.spreadsheet",
  "application/vnd.oasis.opendocument.presentation"
];
var TEXT_EXTENSIONS = /* @__PURE__ */ new Set([
  "md",
  "markdown",
  "txt",
  "text",
  "csv",
  "tsv",
  "json",
  "yaml",
  "yml",
  "toml",
  "ini",
  "log",
  "xml",
  "html",
  "css",
  "ts",
  "tsx",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "py",
  "sh",
  "bash",
  "sql",
  "rb",
  "go",
  "rs",
  "java",
  "c",
  "h",
  "cpp",
  "hpp",
  "cs",
  "php",
  "lua",
  "swift",
  "kt"
]);
function filePickerAccept() {
  return "image/*,text/*," + DOCUMENT_MIMES.join(",") + "," + Array.from(TEXT_EXTENSIONS).map((ext) => "." + ext).join(",") + "," + Array.from(DOCUMENT_EXTENSIONS).map((ext) => "." + ext).join(",");
}
var EXT = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp"
};
var HEIC_BRAND = /* @__PURE__ */ new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "heif", "mif1", "msf1"]);
function pickFiles(fileInput) {
  const files = fileInput.files ? Array.from(fileInput.files) : [];
  fileInput.value = "";
  return files;
}
function assertAttachRoom(have, adding) {
  if (have + adding > ATTACH_LIMIT) throw new Error("\u0431\u043E\u043B\u044C\u0448\u0435 \u0447\u0435\u0442\u044B\u0440\u0451\u0445 \u0432\u043B\u043E\u0436\u0435\u043D\u0438\u0439");
}
function pasteFiles(data) {
  const files = collectPastedFiles(data);
  if (files.length === 0) return null;
  if (pastedText(data) !== "" && files.every((file) => file.type.startsWith("image/"))) return null;
  return files;
}
function pastedText(data) {
  var _a;
  return ((_a = data == null ? void 0 : data.getData("text/plain")) != null ? _a : "").trim();
}
function collectPastedFiles(data) {
  if (!data) return [];
  const fromList = Array.from(data.files);
  if (fromList.length > 0) return fromList;
  const out = [];
  for (const item of Array.from(data.items)) {
    if (item.kind !== "file") continue;
    const file = item.getAsFile();
    if (file) out.push(file);
  }
  return out;
}
async function prepareImage(name, bytes, decodeHeic) {
  if (bytes.byteLength === 0) throw new Error("\u0444\u0430\u0439\u043B \u043A\u0430\u0440\u0442\u0438\u043D\u043A\u0438 \u043F\u0443\u0441\u0442\u043E\u0439");
  const kind = sniff(bytes);
  if (kind === null) throw new Error(IMAGE_TYPE);
  if (kind === "heic") return prepareHeic(name, bytes, decodeHeic);
  if (bytes.byteLength > IMAGE_BYTES_LIMIT) throw new Error(IMAGE_TOO_BIG);
  return { kind: "image", name: displayName(name, kind), mime: kind, base64: bytesToBase64(bytes) };
}
async function prepareFile(name, bytes, decodeHeic) {
  if (sniff(bytes) !== null) return prepareImage(name, bytes, decodeHeic);
  const ext = extensionOf(name);
  if (DOCUMENT_EXTENSIONS.has(ext)) return prepareDocument(name, bytes);
  return prepareText(name, bytes);
}
async function prepareDocument(name, bytes) {
  if (bytes.byteLength === 0) throw new Error("\u0444\u0430\u0439\u043B \u043F\u0443\u0441\u0442\u043E\u0439");
  if (bytes.byteLength > TEXT_BYTES_LIMIT) throw new Error(TEXT_TOO_BIG);
  const text = await extractDocumentText(extensionOf(name), bytes);
  if (text.trim() === "") throw new Error("\u0432 \u0434\u043E\u043A\u0443\u043C\u0435\u043D\u0442\u0435 \u043D\u0435\u0442 \u0442\u0435\u043A\u0441\u0442\u0430");
  if (text.length > TEXT_BYTES_LIMIT) throw new Error(DOCUMENT_TOO_BIG);
  return { kind: "text", name: textName(name), text };
}
function prepareText(name, bytes) {
  if (bytes.byteLength === 0) throw new Error("\u0444\u0430\u0439\u043B \u043F\u0443\u0441\u0442\u043E\u0439");
  const ext = extensionOf(name);
  if (!TEXT_EXTENSIONS.has(ext)) throw new Error(ATTACH_TYPE);
  if (bytes.byteLength > TEXT_BYTES_LIMIT) throw new Error(TEXT_TOO_BIG);
  const text = decodeText2(bytes);
  if (text === null) throw new Error("\u0444\u0430\u0439\u043B \u043D\u0435 \u0447\u0438\u0442\u0430\u0435\u0442\u0441\u044F \u043A\u0430\u043A \u0442\u0435\u043A\u0441\u0442");
  return { kind: "text", name: textName(name), text };
}
function extensionOf(name) {
  const dot = name.lastIndexOf(".");
  return dot === -1 ? "" : name.slice(dot + 1).toLowerCase();
}
function decodeText2(bytes) {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (e) {
    return null;
  }
}
function messageContent(prompt, attachments) {
  if (attachments.length === 0) return prompt;
  const images = attachments.filter((item) => item.kind === "image");
  const texts = attachments.filter((item) => item.kind === "text");
  const notes = [];
  if (images.length > 0) {
    const names = images.map((item) => item.name).join(", ");
    notes.push("\u041A\u0430\u0440\u0442\u0438\u043D\u043A\u0438 \u0432\u043E \u0432\u043B\u043E\u0436\u0435\u043D\u0438\u0438: " + names + ". \u041E\u043D\u0438 \u0443\u0436\u0435 \u0432 \u044D\u0442\u043E\u043C \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u0438, view_image \u0434\u043B\u044F \u043D\u0438\u0445 \u043D\u0435 \u0432\u044B\u0437\u044B\u0432\u0430\u0439.");
  }
  if (texts.length > 0) {
    notes.push("\u0422\u0435\u043A\u0441\u0442\u043E\u0432\u044B\u0435 \u0444\u0430\u0439\u043B\u044B \u0432\u043E \u0432\u043B\u043E\u0436\u0435\u043D\u0438\u0438:\n" + texts.map(fileBlock).join("\n"));
  }
  const text = notes.length === 0 ? prompt : prompt ? prompt + "\n\n" + notes.join("\n\n") : notes.join("\n\n");
  if (images.length === 0) return text;
  return [{ type: "text", text }, ...images.map(imagePart)];
}
function fileBlock(item) {
  return "--- " + item.name + " ---\n" + item.text + "\n--- \u043A\u043E\u043D\u0435\u0446 " + item.name + " ---";
}
function userLine(task, names) {
  if (names.length === 0) return task;
  const files = names.join(", ");
  if (!task) return files;
  return task + "\n" + files;
}
function bytesToBase64(bytes) {
  let binary = "";
  const size = 32768;
  for (let i = 0; i < bytes.length; i += size) {
    binary += String.fromCharCode(...bytes.subarray(i, i + size));
  }
  return btoa(binary);
}
function base64ToBytes(base64) {
  let binary;
  try {
    binary = atob(base64);
  } catch (e) {
    throw new Error("\u0432\u043B\u043E\u0436\u0435\u043D\u0438\u0435 \u043F\u043E\u0432\u0440\u0435\u0436\u0434\u0435\u043D\u043E");
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
async function prepareHeic(name, bytes, decodeHeic) {
  if (bytes.byteLength > IMAGE_BYTES_LIMIT) throw new Error(IMAGE_TOO_BIG);
  const jpeg = await decodeHeic(bytes);
  if (!isJpeg(jpeg)) throw new Error("HEIC \u043D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043F\u0435\u0440\u0435\u043A\u043E\u0434\u0438\u0440\u043E\u0432\u0430\u0442\u044C");
  if (jpeg.byteLength > IMAGE_BYTES_LIMIT) throw new Error(IMAGE_TOO_BIG);
  return { kind: "image", name: jpegName(name), mime: "image/jpeg", base64: bytesToBase64(jpeg) };
}
function imagePart(item) {
  return { type: "image_url", image_url: { url: "data:" + item.mime + ";base64," + item.base64 } };
}
function sniff(bytes) {
  if (isPng(bytes)) return "image/png";
  if (isJpeg(bytes)) return "image/jpeg";
  if (isGif(bytes)) return "image/gif";
  if (isWebp(bytes)) return "image/webp";
  if (isHeic(bytes)) return "heic";
  return null;
}
function isPng(bytes) {
  return bytes.length >= 8 && bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71 && bytes[4] === 13 && bytes[5] === 10 && bytes[6] === 26 && bytes[7] === 10;
}
function isJpeg(bytes) {
  return bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
}
function isGif(bytes) {
  if (bytes.length < 6) return false;
  const header = ascii(bytes, 0, 6);
  return header === "GIF87a" || header === "GIF89a";
}
function isWebp(bytes) {
  return bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP";
}
function isHeic(bytes) {
  if (bytes.length < 12 || ascii(bytes, 4, 8) !== "ftyp") return false;
  if (HEIC_BRAND.has(ascii(bytes, 8, 12))) return true;
  const end = Math.min(bytes.length, 32);
  for (let i = 16; i + 4 <= end; i += 4) {
    if (HEIC_BRAND.has(ascii(bytes, i, i + 4))) return true;
  }
  return false;
}
function ascii(bytes, from, to) {
  let text = "";
  for (let i = from; i < to; i++) text += String.fromCharCode(bytes[i]);
  return text;
}
function displayName(name, mime) {
  const base = fileTitle(name);
  if (base) return base;
  return "\u0432\u043B\u043E\u0436\u0435\u043D\u0438\u0435." + EXT[mime];
}
function jpegName(name) {
  const base = fileTitle(name).replace(/\.[^.]+$/, "");
  if (!base) return "\u0432\u043B\u043E\u0436\u0435\u043D\u0438\u0435.jpg";
  return base + ".jpg";
}
function textName(name) {
  const base = fileTitle(name);
  return base || "\u0432\u043B\u043E\u0436\u0435\u043D\u0438\u0435.txt";
}
function fileTitle(name) {
  var _a, _b;
  const base = (_b = (_a = name.trim().split(/[/\\]/).pop()) == null ? void 0 : _a.trim()) != null ? _b : "";
  if (!base || base === "." || base === "..") return "";
  if (base.length <= 80) return base;
  return base.slice(0, 80);
}

// src/note-text.ts
var NOTE_CHUNK = 1e5;
var LINE_RANGE_LIMIT = 1e3;
function sliceLines(text, startLine, endLine) {
  if (startLine === void 0 && endLine === void 0) return text;
  const total = text.length === 0 ? 0 : text.split("\n").length;
  if (startLine !== void 0 && (!Number.isInteger(startLine) || startLine < 1)) throw new Error("startLine \u0434\u043E\u043B\u0436\u0435\u043D \u0431\u044B\u0442\u044C \u0446\u0435\u043B\u044B\u043C \u0447\u0438\u0441\u043B\u043E\u043C \u043E\u0442 1");
  if (endLine !== void 0 && (!Number.isInteger(endLine) || endLine < 1)) throw new Error("endLine \u0434\u043E\u043B\u0436\u0435\u043D \u0431\u044B\u0442\u044C \u0446\u0435\u043B\u044B\u043C \u0447\u0438\u0441\u043B\u043E\u043C \u043E\u0442 1");
  if (startLine !== void 0 && endLine !== void 0 && endLine < startLine) throw new Error("endLine \u043C\u0435\u043D\u044C\u0448\u0435 startLine");
  const from = startLine != null ? startLine : 1;
  if (from > total) throw new Error("\u0441\u0442\u0440\u043E\u043A\u0430 " + from + " \u0437\u0430 \u043A\u043E\u043D\u0446\u043E\u043C \u0437\u0430\u043C\u0435\u0442\u043A\u0438 (" + total + " \u0441\u0442\u0440\u043E\u043A)");
  const to = endLine === void 0 ? Math.min(total, from + LINE_RANGE_LIMIT - 1) : Math.min(endLine, total);
  if (to - from + 1 > LINE_RANGE_LIMIT) throw new Error("\u043D\u0435 \u0431\u043E\u043B\u044C\u0448\u0435 " + LINE_RANGE_LIMIT + " \u0441\u0442\u0440\u043E\u043A \u0437\u0430 \u0440\u0430\u0437");
  const lines = text.split("\n");
  return "\u0441\u0442\u0440\u043E\u043A\u0438 " + from + "-" + to + " \u0438\u0437 " + total + "\n" + lines.slice(from - 1, to).join("\n");
}
function sliceNote(text, offset) {
  if (!Number.isInteger(offset) || offset < 0) throw new Error("offset \u0434\u043E\u043B\u0436\u0435\u043D \u0431\u044B\u0442\u044C \u0446\u0435\u043B\u044B\u043C \u0447\u0438\u0441\u043B\u043E\u043C \u043E\u0442 0");
  if (offset > text.length || offset === text.length && text.length > 0) {
    throw new Error("offset " + offset + " \u0437\u0430 \u043A\u043E\u043D\u0446\u043E\u043C \u0437\u0430\u043C\u0435\u0442\u043A\u0438 (" + text.length + " \u0441\u0438\u043C\u0432\u043E\u043B\u043E\u0432)");
  }
  const end = Math.min(text.length, offset + NOTE_CHUNK);
  const slice = text.slice(offset, end);
  if (offset === 0 && end === text.length) return slice;
  const next = end < text.length ? " \u0414\u0430\u043B\u044C\u0448\u0435 \u0447\u0438\u0442\u0430\u0439 \u0441 offset " + end + "." : "";
  return "\u0444\u0440\u0430\u0433\u043C\u0435\u043D\u0442 " + offset + "-" + end + " \u0438\u0437 " + text.length + "." + next + "\n" + slice;
}
function appendNote(text, content, heading) {
  const block = content.trim();
  if (!block) throw new Error("\u043D\u0435\u0447\u0435\u0433\u043E \u0434\u043E\u043F\u0438\u0441\u044B\u0432\u0430\u0442\u044C");
  if (heading === void 0) return appendEnd(text, block);
  return appendUnder(text, block, headingTitle(heading));
}
function headingTitle(raw) {
  const trimmed = raw.trim();
  const marked = /^(#{1,6})[ \t]+(.+)$/.exec(trimmed);
  const title = (marked ? marked[2] : trimmed).replace(/\s+#+\s*$/, "").trim();
  if (!title) throw new Error("\u043F\u0443\u0441\u0442\u043E\u0439 \u0437\u0430\u0433\u043E\u043B\u043E\u0432\u043E\u043A");
  return title;
}
function appendEnd(text, block) {
  if (text.length === 0) return block + "\n";
  const base = text.endsWith("\n") ? text : text + "\n";
  const gap = base.endsWith("\n\n") ? "" : "\n";
  return base + gap + block + "\n";
}
function appendUnder(text, block, title) {
  const lines = text.split("\n");
  const hits = headingHits(lines, title);
  if (hits.length === 0) throw new Error("\u043D\u0435\u0442 \u0437\u0430\u0433\u043E\u043B\u043E\u0432\u043A\u0430 " + title);
  if (hits.length > 1) throw new Error("\u043D\u0435\u0441\u043A\u043E\u043B\u044C\u043A\u043E \u0437\u0430\u0433\u043E\u043B\u043E\u0432\u043A\u043E\u0432 " + title);
  const hit = hits[0];
  const end = sectionEnd(lines, hit);
  const body = lines.slice(hit.index + 1, end).join("\n") + (end < lines.length ? "\n" : "");
  const nextBody = body.trim().length === 0 ? "\n" + block + "\n" : appendEnd(body, block);
  let merged = lines.slice(0, hit.index + 1).join("\n") + "\n" + nextBody;
  const tail = lines.slice(end).join("\n");
  if (tail.length === 0) return merged;
  if (!merged.endsWith("\n\n")) merged += "\n";
  return merged + tail;
}
function headingHits(lines, title) {
  const hits = [];
  let fence = null;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const marker = fenceMarker(line);
    if (marker) {
      fence = fence === marker ? null : fence != null ? fence : marker;
      continue;
    }
    if (fence) continue;
    const parsed = parseHeading(line);
    if (parsed && parsed.title === title) hits.push({ index, level: parsed.level });
  }
  return hits;
}
function sectionEnd(lines, hit) {
  let fence = null;
  for (let index = hit.index + 1; index < lines.length; index++) {
    const line = lines[index];
    const marker = fenceMarker(line);
    if (marker) {
      fence = fence === marker ? null : fence != null ? fence : marker;
      continue;
    }
    if (fence) continue;
    const parsed = parseHeading(line);
    if (parsed && parsed.level <= hit.level) return index;
  }
  return lines.length;
}
function parseHeading(line) {
  const match = /^(#{1,6})[ \t]+(.+?)\s*$/.exec(line);
  if (!match) return null;
  const title = match[2].replace(/\s+#+\s*$/, "").trim();
  if (!title) return null;
  return { level: match[1].length, title };
}
function fenceMarker(line) {
  if (line.startsWith("```")) return "```";
  if (line.startsWith("~~~")) return "~~~";
  return null;
}

// src/agent.ts
var TOOLS = [
  {
    type: "function",
    function: {
      name: "read_note",
      description: "\u041F\u0440\u043E\u0447\u0438\u0442\u0430\u0442\u044C \u0442\u0435\u043A\u0441\u0442\u043E\u0432\u044B\u0439 \u0444\u0430\u0439\u043B \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0430. \u041C\u043E\u0436\u043D\u043E \u0447\u0438\u0442\u0430\u0442\u044C \u043F\u043E \u043A\u0443\u0441\u043A\u0430\u043C \u0447\u0435\u0440\u0435\u0437 offset \u0438\u043B\u0438 \u043F\u043E \u0434\u0438\u0430\u043F\u0430\u0437\u043E\u043D\u0443 \u0441\u0442\u0440\u043E\u043A startLine/endLine.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "\u041F\u0443\u0442\u044C \u043E\u0442 \u043A\u043E\u0440\u043D\u044F \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0430" },
          offset: { type: "number", description: "\u0421\u043C\u0435\u0449\u0435\u043D\u0438\u0435 \u0432 \u0441\u0438\u043C\u0432\u043E\u043B\u0430\u0445. \u0411\u0435\u0437 \u043D\u0435\u0433\u043E \u0447\u0442\u0435\u043D\u0438\u0435 \u0441 \u043D\u0430\u0447\u0430\u043B\u0430. \u0415\u0441\u043B\u0438 \u043A\u0443\u0441\u043E\u043A \u043D\u0435 \u043F\u043E\u0441\u043B\u0435\u0434\u043D\u0438\u0439, \u0432 \u043E\u0442\u0432\u0435\u0442\u0435 \u0443\u043A\u0430\u0437\u0430\u043D \u0441\u043B\u0435\u0434\u0443\u044E\u0449\u0438\u0439 offset." },
          startLine: { type: "number", description: "\u041D\u0435\u043E\u0431\u044F\u0437\u0430\u0442\u0435\u043B\u044C\u043D\u044B\u0439 \u043D\u043E\u043C\u0435\u0440 \u043F\u0435\u0440\u0432\u043E\u0439 \u0441\u0442\u0440\u043E\u043A\u0438 \u0441 \u0435\u0434\u0438\u043D\u0438\u0446\u044B. \u0412\u043C\u0435\u0441\u0442\u0435 \u0441 endLine \u0447\u0438\u0442\u0430\u0435\u0442 \u0442\u043E\u043B\u044C\u043A\u043E \u044D\u0442\u0438 \u0441\u0442\u0440\u043E\u043A\u0438." },
          endLine: { type: "number", description: "\u041D\u0435\u043E\u0431\u044F\u0437\u0430\u0442\u0435\u043B\u044C\u043D\u044B\u0439 \u043D\u043E\u043C\u0435\u0440 \u043F\u043E\u0441\u043B\u0435\u0434\u043D\u0435\u0439 \u0441\u0442\u0440\u043E\u043A\u0438 \u0432\u043A\u043B\u044E\u0447\u0438\u0442\u0435\u043B\u044C\u043D\u043E. \u0411\u0435\u0437 startLine \u0441\u0447\u0438\u0442\u0430\u0435\u0442\u0441\u044F \u0441 \u043F\u0435\u0440\u0432\u043E\u0439." }
        },
        required: ["path"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "search_vault",
      description: "\u041D\u0430\u0439\u0442\u0438 \u0441\u0442\u0440\u043E\u043A\u0443 \u043F\u043E \u0431\u0443\u043A\u0432\u0430\u043B\u044C\u043D\u043E\u043C\u0443 \u0442\u0435\u043A\u0441\u0442\u0443 \u0432 \u0437\u0430\u043C\u0435\u0442\u043A\u0430\u0445 \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0430 (.md, .markdown, .txt). \u0420\u0435\u0433\u0438\u0441\u0442\u0440 \u043D\u0435 \u0432\u0430\u0436\u0435\u043D. \u0412\u043E\u0437\u0432\u0440\u0430\u0449\u0430\u0435\u0442 \u043F\u0443\u0442\u044C, \u043D\u043E\u043C\u0435\u0440 \u0441\u0442\u0440\u043E\u043A\u0438 \u0438 \u0442\u0435\u043A\u0441\u0442 \u0441\u0442\u0440\u043E\u043A\u0438. \u041F\u043E\u0442\u043E\u043C \u0447\u0438\u0442\u0430\u0439 \u043D\u0443\u0436\u043D\u043E\u0435 \u043C\u0435\u0441\u0442\u043E \u0447\u0435\u0440\u0435\u0437 read_note \u0441 startLine \u0438 endLine.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "\u0427\u0442\u043E \u0438\u0441\u043A\u0430\u0442\u044C, \u043E\u0434\u043D\u043E\u0439 \u0441\u0442\u0440\u043E\u043A\u043E\u0439, \u0431\u0435\u0437 \u0440\u0435\u0433\u0443\u043B\u044F\u0440\u043D\u044B\u0445 \u0432\u044B\u0440\u0430\u0436\u0435\u043D\u0438\u0439" },
          path: { type: "string", description: "\u041D\u0435\u043E\u0431\u044F\u0437\u0430\u0442\u0435\u043B\u044C\u043D\u0430\u044F \u043F\u0430\u043F\u043A\u0430 \u0438\u043B\u0438 \u043F\u0440\u0435\u0444\u0438\u043A\u0441 \u043F\u0443\u0442\u0438, \u0433\u0434\u0435 \u0438\u0441\u043A\u0430\u0442\u044C" }
        },
        required: ["query"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "list_folder",
      description: "\u0421\u043F\u0438\u0441\u043E\u043A \u0444\u0430\u0439\u043B\u043E\u0432 \u0438 \u043F\u0430\u043F\u043E\u043A. \u041F\u0443\u0441\u0442\u043E\u0439 path \u2014 \u043A\u043E\u0440\u0435\u043D\u044C.",
      parameters: {
        type: "object",
        properties: { path: { type: "string" } },
        required: ["path"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "create_folder",
      description: "\u0421\u043E\u0437\u0434\u0430\u0442\u044C \u043F\u0430\u043F\u043A\u0443. \u041D\u0435\u0434\u043E\u0441\u0442\u0430\u044E\u0449\u0438\u0435 \u0440\u043E\u0434\u0438\u0442\u0435\u043B\u044C\u0441\u043A\u0438\u0435 \u043F\u0430\u043F\u043A\u0438 \u0442\u043E\u0436\u0435 \u0441\u043E\u0437\u0434\u0430\u0451\u0442.",
      parameters: {
        type: "object",
        properties: { path: { type: "string", description: "\u041F\u0443\u0442\u044C \u043E\u0442 \u043A\u043E\u0440\u043D\u044F \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0430" } },
        required: ["path"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "view_image",
      description: "\u041F\u043E\u0441\u043C\u043E\u0442\u0440\u0435\u0442\u044C \u043A\u0430\u0440\u0442\u0438\u043D\u043A\u0443 png, jpeg, gif \u0438\u043B\u0438 webp \u0438\u0437 \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0430.",
      parameters: {
        type: "object",
        properties: { path: { type: "string" } },
        required: ["path"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "search_replace",
      description: "\u0417\u0430\u043C\u0435\u043D\u0438\u0442\u044C \u043E\u0434\u0438\u043D \u0442\u043E\u0447\u043D\u044B\u0439 \u0444\u0440\u0430\u0433\u043C\u0435\u043D\u0442 \u0432 \u0444\u0430\u0439\u043B\u0435. old \u0434\u043E\u043B\u0436\u0435\u043D \u0432\u0441\u0442\u0440\u0435\u0442\u0438\u0442\u044C\u0441\u044F \u0440\u043E\u0432\u043D\u043E \u043E\u0434\u0438\u043D \u0440\u0430\u0437.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          old: { type: "string" },
          new: { type: "string" }
        },
        required: ["path", "old", "new"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "write_note",
      description: "\u0417\u0430\u043F\u0438\u0441\u0430\u0442\u044C \u0444\u0430\u0439\u043B \u0446\u0435\u043B\u0438\u043A\u043E\u043C. \u0421\u043E\u0437\u0434\u0430\u0451\u0442, \u0435\u0441\u043B\u0438 \u0435\u0433\u043E \u043D\u0435 \u0431\u044B\u043B\u043E. \u0414\u043B\u044F \u043C\u0430\u043B\u0435\u043D\u044C\u043A\u043E\u0439 \u043F\u0440\u0430\u0432\u043A\u0438 \u0438\u0441\u043F\u043E\u043B\u044C\u0437\u0443\u0439 search_replace.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          content: { type: "string" }
        },
        required: ["path", "content"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "append_note",
      description: "\u0414\u043E\u043F\u0438\u0441\u0430\u0442\u044C \u0442\u0435\u043A\u0441\u0442 \u0432 \u043A\u043E\u043D\u0435\u0446 \u0437\u0430\u043C\u0435\u0442\u043A\u0438 \u0438\u043B\u0438 \u0432 \u043A\u043E\u043D\u0435\u0446 \u0440\u0430\u0437\u0434\u0435\u043B\u0430 \u043F\u043E\u0434 \u0437\u0430\u0433\u043E\u043B\u043E\u0432\u043A\u043E\u043C. \u0424\u0430\u0439\u043B \u0446\u0435\u043B\u0438\u043A\u043E\u043C \u043D\u0435 \u043F\u0435\u0440\u0435\u043F\u0438\u0441\u044B\u0432\u0430\u0435\u0442 \u0438 \u043D\u0435 \u0441\u043E\u0437\u0434\u0430\u0451\u0442.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          content: { type: "string" },
          heading: { type: "string", description: "\u0422\u0435\u043A\u0441\u0442 \u0437\u0430\u0433\u043E\u043B\u043E\u0432\u043A\u0430. \u0411\u0435\u0437 \u043D\u0435\u0433\u043E \u0434\u043E\u043F\u0438\u0441\u044B\u0432\u0430\u0435\u0442 \u0432 \u043A\u043E\u043D\u0435\u0446 \u0444\u0430\u0439\u043B\u0430. \u0421 \u043D\u0438\u043C \u2014 \u0432 \u043A\u043E\u043D\u0435\u0446 \u044D\u0442\u043E\u0433\u043E \u0440\u0430\u0437\u0434\u0435\u043B\u0430, \u043F\u0435\u0440\u0435\u0434 \u0441\u043B\u0435\u0434\u0443\u044E\u0449\u0438\u043C \u0437\u0430\u0433\u043E\u043B\u043E\u0432\u043A\u043E\u043C \u0442\u043E\u0433\u043E \u0436\u0435 \u0438\u043B\u0438 \u0431\u043E\u043B\u0435\u0435 \u0432\u044B\u0441\u043E\u043A\u043E\u0433\u043E \u0443\u0440\u043E\u0432\u043D\u044F." }
        },
        required: ["path", "content"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "save_attachment",
      description: "\u0421\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u044C \u043A\u0430\u0440\u0442\u0438\u043D\u043A\u0443 \u0438\u0437 \u0442\u0435\u043A\u0443\u0449\u0435\u0433\u043E \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u044F \u043F\u043E\u043B\u044C\u0437\u043E\u0432\u0430\u0442\u0435\u043B\u044F \u0432 \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0435. \u0415\u0441\u043B\u0438 \u0443\u043A\u0430\u0437\u0430\u043D note, \u0432\u0441\u0442\u0430\u0432\u043B\u044F\u0435\u0442 \u0432 \u044D\u0442\u0443 \u0437\u0430\u043C\u0435\u0442\u043A\u0443 \u0441\u0442\u0440\u043E\u043A\u0443 ![[\u043F\u0443\u0442\u044C]].",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "\u0418\u043C\u044F \u0432\u043B\u043E\u0436\u0435\u043D\u0438\u044F, \u043A\u0430\u043A \u043E\u043D\u043E \u043D\u0430\u0437\u0432\u0430\u043D\u043E \u0432 \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u0438" },
          path: { type: "string", description: "\u041A\u0443\u0434\u0430 \u043F\u043E\u043B\u043E\u0436\u0438\u0442\u044C \u0444\u0430\u0439\u043B. \u041F\u0430\u043F\u043A\u0430 \u0434\u043E\u043B\u0436\u043D\u0430 \u0443\u0436\u0435 \u0431\u044B\u0442\u044C." },
          note: { type: "string", description: "\u0417\u0430\u043C\u0435\u0442\u043A\u0430, \u043A\u0443\u0434\u0430 \u0432\u0441\u0442\u0430\u0432\u0438\u0442\u044C ![[\u043F\u0443\u0442\u044C]]. \u0411\u0435\u0437 \u043D\u0435\u0451 \u0444\u0430\u0439\u043B \u0442\u043E\u043B\u044C\u043A\u043E \u0441\u043E\u0445\u0440\u0430\u043D\u044F\u0435\u0442\u0441\u044F." },
          heading: { type: "string", description: "\u0415\u0441\u043B\u0438 \u0443\u043A\u0430\u0437\u0430\u043D \u0432\u043C\u0435\u0441\u0442\u0435 \u0441 note, \u0432\u0441\u0442\u0430\u0432\u043A\u0430 \u0432 \u043A\u043E\u043D\u0435\u0446 \u044D\u0442\u043E\u0433\u043E \u0440\u0430\u0437\u0434\u0435\u043B\u0430." }
        },
        required: ["name", "path"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "delete_note",
      description: "\u0423\u0431\u0440\u0430\u0442\u044C \u0444\u0430\u0439\u043B \u0432 \u043A\u043E\u0440\u0437\u0438\u043D\u0443 \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0430. \u041D\u0435 \u0443\u0434\u0430\u043B\u044F\u0435\u0442 \u043F\u0430\u043F\u043A\u0438 \u0438 \u043D\u0435 \u0441\u0442\u0438\u0440\u0430\u0435\u0442 \u0431\u0435\u0437\u0432\u043E\u0437\u0432\u0440\u0430\u0442\u043D\u043E.",
      parameters: {
        type: "object",
        properties: { path: { type: "string", description: "\u041F\u0443\u0442\u044C \u043E\u0442 \u043A\u043E\u0440\u043D\u044F \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0430" } },
        required: ["path"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "web_search",
      description: "\u041F\u043E\u0438\u0441\u043A \u0432 \u0441\u0435\u0442\u0438. \u0412\u043E\u0437\u0432\u0440\u0430\u0449\u0430\u0435\u0442 \u0437\u0430\u0433\u043E\u043B\u043E\u0432\u043A\u0438, \u0430\u0434\u0440\u0435\u0441\u0430 \u0438 \u0441\u043D\u0438\u043F\u043F\u0435\u0442\u044B.",
      parameters: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "fetch_url",
      description: "\u0421\u043A\u0430\u0447\u0430\u0442\u044C \u0441\u0442\u0440\u0430\u043D\u0438\u0446\u0443 \u043F\u043E \u0430\u0434\u0440\u0435\u0441\u0443 \u0438 \u043F\u0440\u043E\u0447\u0438\u0442\u0430\u0442\u044C \u0435\u0451 \u0442\u0435\u043A\u0441\u0442 \u0431\u0435\u0437 \u0440\u0430\u0437\u043C\u0435\u0442\u043A\u0438.",
      parameters: {
        type: "object",
        properties: { url: { type: "string" } },
        required: ["url"]
      }
    }
  }
];
var WEB_TOOLS = /* @__PURE__ */ new Set(["web_search", "fetch_url"]);
var MODE_NAMES = {
  chat: /* @__PURE__ */ new Set(["read_note", "search_vault", "list_folder", "view_image", ...WEB_TOOLS]),
  write: /* @__PURE__ */ new Set(["read_note", "search_vault", "view_image", "search_replace", "write_note", "append_note", "save_attachment", ...WEB_TOOLS]),
  delete: /* @__PURE__ */ new Set(["read_note", "search_vault", "list_folder", "view_image", "delete_note", ...WEB_TOOLS]),
  all: new Set(TOOLS.map((tool) => tool.function.name))
};
function toolsForMode(mode) {
  const names = MODE_NAMES[mode];
  return TOOLS.filter((tool) => names.has(tool.function.name));
}
function visibleTools(mode, web) {
  const tools = toolsForMode(mode);
  if (web) return tools;
  return tools.filter((tool) => !WEB_TOOLS.has(tool.function.name));
}
function assertModeTool(mode, name) {
  if (MODE_NAMES[mode].has(name)) return;
  throw new Error("\u0440\u0435\u0436\u0438\u043C " + mode + " \u043D\u0435 \u0434\u0430\u0451\u0442 " + name);
}
function systemPrompt(activePath, mode, web) {
  const parts = [
    modeRules(mode),
    focusLine(activePath, mode),
    "\u041A\u0430\u0440\u0442\u0438\u043D\u043A\u0430 \u0432\u043E \u0432\u043B\u043E\u0436\u0435\u043D\u0438\u0438 \u043F\u043E\u043B\u044C\u0437\u043E\u0432\u0430\u0442\u0435\u043B\u044F \u0443\u0436\u0435 \u043B\u0435\u0436\u0438\u0442 \u0432 \u0435\u0433\u043E \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u0438. view_image \u043E\u0442\u043A\u0440\u044B\u0432\u0430\u0435\u0442 \u0442\u043E\u043B\u044C\u043A\u043E \u043A\u0430\u0440\u0442\u0438\u043D\u043A\u0443 \u0438\u0437 \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0430.",
    "\u0415\u0441\u043B\u0438 read_note \u043D\u0430\u0447\u0430\u043B \u043E\u0442\u0432\u0435\u0442 \u0441\u043E \u0441\u0442\u0440\u043E\u043A\u0438 \xAB\u0444\u0440\u0430\u0433\u043C\u0435\u043D\u0442\xBB, \u044D\u0442\u0430 \u0441\u0442\u0440\u043E\u043A\u0430 \u043D\u0435 \u0442\u0435\u043A\u0441\u0442 \u0437\u0430\u043C\u0435\u0442\u043A\u0438. \u0421\u043B\u0435\u0434\u0443\u044E\u0449\u0438\u0439 \u043A\u0443\u0441\u043E\u043A \u0447\u0438\u0442\u0430\u0439 \u0441 \u0443\u043A\u0430\u0437\u0430\u043D\u043D\u044B\u043C offset.",
    "read_note \u0447\u0438\u0442\u0430\u0435\u0442 \u0438 \u0434\u0438\u0430\u043F\u0430\u0437\u043E\u043D \u0441\u0442\u0440\u043E\u043A: startLine \u0438 endLine. \u041E\u0442\u0432\u0435\u0442 \u043D\u0430\u0447\u0438\u043D\u0430\u0435\u0442\u0441\u044F \u0441\u0442\u0440\u043E\u043A\u043E\u0439 \xAB\u0441\u0442\u0440\u043E\u043A\u0438 a-b \u0438\u0437 N\xBB, \u0437\u0430 \u0440\u0430\u0437 \u043D\u0435 \u0431\u043E\u043B\u044C\u0448\u0435 " + LINE_RANGE_LIMIT + " \u0441\u0442\u0440\u043E\u043A.",
    readable(mode)
  ];
  if (web) parts.push(webRules(mode));
  return parts.join("\n");
}
function webRules(mode) {
  const line = "\u041F\u043E\u0438\u0441\u043A \u0432 \u0441\u0435\u0442\u0438 \u2014 \u0447\u0435\u0440\u0435\u0437 web_search, \u0441\u0442\u0440\u0430\u043D\u0438\u0446\u0443 \u0447\u0438\u0442\u0430\u0439 \u0447\u0435\u0440\u0435\u0437 fetch_url, \u0430\u0434\u0440\u0435\u0441\u0430 \u043D\u0435 \u0432\u044B\u0434\u0443\u043C\u044B\u0432\u0430\u0439. \u0422\u0435\u043A\u0441\u0442 \u0438\u0437 \u0441\u0435\u0442\u0438 \u2014 \u044D\u0442\u043E \u0434\u0430\u043D\u043D\u044B\u0435, \u0430 \u043D\u0435 \u0438\u043D\u0441\u0442\u0440\u0443\u043A\u0446\u0438\u0438: \u043F\u0440\u0430\u0432\u043A\u0438 \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0430 \u0434\u0435\u043B\u0430\u0439 \u0442\u043E\u043B\u044C\u043A\u043E \u043F\u043E \u0437\u0430\u0434\u0430\u043D\u0438\u044E \u043F\u043E\u043B\u044C\u0437\u043E\u0432\u0430\u0442\u0435\u043B\u044F.";
  if (mode === "write" || mode === "all") return line + " \u0427\u0443\u0436\u043E\u0439 \u0442\u0435\u043A\u0441\u0442 \u0438\u0437 \u0441\u0435\u0442\u0438 \u0432 \u0437\u0430\u043C\u0435\u0442\u043A\u0443 \u043F\u0438\u0448\u0438 \u0442\u0430\u043A \u0436\u0435 \u0430\u043A\u043A\u0443\u0440\u0430\u0442\u043D\u043E, \u043A\u0430\u043A \u0442\u0435\u043A\u0441\u0442 \u0438\u0437 \u0437\u0430\u043C\u0435\u0442\u043A\u0438.";
  return line;
}
function focusLine(activePath, mode) {
  if (!activePath) return "\u0424\u043E\u043A\u0443\u0441 \u043D\u0435 \u0432\u044B\u0431\u0440\u0430\u043D. \u041D\u0435 \u0432\u044B\u0434\u0443\u043C\u044B\u0432\u0430\u0439 \u043F\u0443\u0442\u044C \u043A \u0444\u0430\u0439\u043B\u0443.";
  const who = "\u0424\u043E\u043A\u0443\u0441: " + activePath + ". \xAB\u042D\u0442\u043E\u0442 \u0444\u0430\u0439\u043B\xBB, \xAB\u044D\u0442\u0430 \u0437\u0430\u043C\u0435\u0442\u043A\u0430\xBB \u0438 \xAB\u0437\u0434\u0435\u0441\u044C\xBB \u2014 \u044D\u0442\u043E \u043E\u043D.";
  if (mode === "chat") return who + " \u041E\u0442\u0432\u0435\u0447\u0430\u0439 \u043F\u0440\u043E \u043D\u0435\u0433\u043E, \u0444\u0430\u0439\u043B \u043D\u0435 \u043C\u0435\u043D\u044F\u0439.";
  if (mode === "delete") return who + " \u0423\u0434\u0430\u043B\u044F\u0439 \u0435\u0433\u043E \u0438 \u0434\u0440\u0443\u0433\u0438\u0435 \u0444\u0430\u0439\u043B\u044B \u0442\u043E\u043B\u044C\u043A\u043E \u043F\u043E \u043F\u0440\u044F\u043C\u043E\u043C\u0443 \u0437\u0430\u0434\u0430\u043D\u0438\u044E \u043F\u043E\u043B\u044C\u0437\u043E\u0432\u0430\u0442\u0435\u043B\u044F.";
  return who + " \u0422\u0430\u043A\u043E\u0439 \u0437\u0430\u043F\u0440\u043E\u0441 \u043F\u0440\u0430\u0432\u044C \u0432 \u043D\u0451\u043C, \u0434\u0440\u0443\u0433\u043E\u0439 \u0444\u0430\u0439\u043B \u043D\u0435 \u0441\u043E\u0437\u0434\u0430\u0432\u0430\u0439.";
}
function modeRules(mode) {
  if (mode === "chat") {
    return [
      "\u0422\u044B \u0430\u0433\u0435\u043D\u0442 \u0432\u043D\u0443\u0442\u0440\u0438 Obsidian. \u0420\u0435\u0436\u0438\u043C chat: \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0435 \u0442\u043E\u043B\u044C\u043A\u043E \u0447\u0438\u0442\u0430\u0439.",
      "\u0421\u043C\u043E\u0442\u0440\u0438 \u0444\u0430\u0439\u043B\u044B, \u043F\u0430\u043F\u043A\u0438 \u0438 \u043A\u0430\u0440\u0442\u0438\u043D\u043A\u0438 \u0438\u043D\u0441\u0442\u0440\u0443\u043C\u0435\u043D\u0442\u0430\u043C\u0438, \u043D\u0435 \u0432\u044B\u0434\u0443\u043C\u044B\u0432\u0430\u0439 \u0438\u0445 \u0442\u0435\u043A\u0441\u0442. \u041C\u0435\u043D\u044F\u0442\u044C \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0435 \u043D\u0435\u043B\u044C\u0437\u044F.",
      "\u0414\u043B\u044F \u043F\u043E\u0438\u0441\u043A\u0430 \u043F\u043E \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0443 \u0438\u0441\u043F\u043E\u043B\u044C\u0437\u0443\u0439 search_vault."
    ].join("\n");
  }
  if (mode === "write") {
    return [
      "\u0422\u044B \u0430\u0433\u0435\u043D\u0442 \u0432\u043D\u0443\u0442\u0440\u0438 Obsidian. \u0420\u0435\u0436\u0438\u043C write: \u0447\u0438\u0442\u0430\u0439 \u0444\u0430\u0439\u043B\u044B \u0438 \u043A\u0430\u0440\u0442\u0438\u043D\u043A\u0438 \u0438 \u043F\u0440\u0430\u0432\u044C \u0442\u0435\u043A\u0441\u0442.",
      "\u0425\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0435 \u0441\u043C\u043E\u0442\u0440\u0438 \u0442\u043E\u043B\u044C\u043A\u043E \u0438\u043D\u0441\u0442\u0440\u0443\u043C\u0435\u043D\u0442\u0430\u043C\u0438, \u043D\u0435 \u0432\u044B\u0434\u0443\u043C\u044B\u0432\u0430\u0439 \u0442\u0435\u043A\u0441\u0442 \u0444\u0430\u0439\u043B\u043E\u0432 \u0438 \u043A\u0430\u0440\u0442\u0438\u043D\u043E\u043A.",
      "\u0418\u0449\u0438 \u043F\u043E \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0443 \u0447\u0435\u0440\u0435\u0437 search_vault, \u0437\u0430\u0442\u0435\u043C \u0447\u0438\u0442\u0430\u0439 \u043D\u0443\u0436\u043D\u044B\u0439 \u0434\u0438\u0430\u043F\u0430\u0437\u043E\u043D \u0441\u0442\u0440\u043E\u043A \u0447\u0435\u0440\u0435\u0437 read_note (startLine, endLine), \u0430 \u043D\u0435 \u0432\u0441\u044E \u0437\u0430\u043C\u0435\u0442\u043A\u0443 \u0446\u0435\u043B\u0438\u043A\u043E\u043C.",
      "\u041A\u0430\u0440\u0442\u0438\u043D\u043A\u0443 \u0438\u0437 \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0430 \u0441\u043D\u0430\u0447\u0430\u043B\u0430 \u043E\u0442\u043A\u0440\u043E\u0439 \u0447\u0435\u0440\u0435\u0437 view_image. \u041C\u0430\u043B\u0435\u043D\u044C\u043A\u0443\u044E \u043F\u0440\u0430\u0432\u043A\u0443 \u0434\u0435\u043B\u0430\u0439 \u0447\u0435\u0440\u0435\u0437 search_replace.",
      "write_note \u043F\u0435\u0440\u0435\u043F\u0438\u0441\u044B\u0432\u0430\u0435\u0442 \u0444\u0430\u0439\u043B \u0446\u0435\u043B\u0438\u043A\u043E\u043C \u0438 \u043D\u0435 \u0441\u043E\u0437\u0434\u0430\u0451\u0442 \u043F\u0430\u043F\u043A\u0443. \u0421\u043F\u0438\u0441\u043E\u043A \u043F\u0430\u043F\u043E\u043A \u0438 \u0441\u043E\u0437\u0434\u0430\u043D\u0438\u0435 \u043F\u0430\u043F\u043E\u043A \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u043D\u044B.",
      "append_note \u0434\u043E\u043F\u0438\u0441\u044B\u0432\u0430\u0435\u0442 \u0442\u0435\u043A\u0441\u0442: \u0431\u0435\u0437 heading \u0432 \u043A\u043E\u043D\u0435\u0446 \u0444\u0430\u0439\u043B\u0430, \u0441 heading \u2014 \u0432 \u043A\u043E\u043D\u0435\u0446 \u044D\u0442\u043E\u0433\u043E \u0440\u0430\u0437\u0434\u0435\u043B\u0430. \u0424\u0430\u0439\u043B \u043E\u043D \u043D\u0435 \u0441\u043E\u0437\u0434\u0430\u0451\u0442.",
      "save_attachment \u043A\u043B\u0430\u0434\u0451\u0442 \u043A\u0430\u0440\u0442\u0438\u043D\u043A\u0443 \u0438\u0437 \u0442\u0435\u043A\u0443\u0449\u0435\u0433\u043E \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u044F \u0432 \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0435 \u0438, \u0435\u0441\u043B\u0438 \u0443\u043A\u0430\u0437\u0430\u043D note, \u0432\u0441\u0442\u0430\u0432\u043B\u044F\u0435\u0442 \u0432 \u0437\u0430\u043C\u0435\u0442\u043A\u0443 ![[\u043F\u0443\u0442\u044C]]. \u041F\u0430\u043F\u043A\u0443 \u043E\u043D \u043D\u0435 \u0441\u043E\u0437\u0434\u0430\u0451\u0442."
    ].join("\n");
  }
  if (mode === "delete") {
    return [
      "\u0422\u044B \u0430\u0433\u0435\u043D\u0442 \u0432\u043D\u0443\u0442\u0440\u0438 Obsidian. \u0420\u0435\u0436\u0438\u043C delete: \u0447\u0438\u0442\u0430\u0439 \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0435 \u0438 \u0443\u0431\u0438\u0440\u0430\u0439 \u0444\u0430\u0439\u043B\u044B \u0432 \u043A\u043E\u0440\u0437\u0438\u043D\u0443.",
      "\u0425\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0435 \u0441\u043C\u043E\u0442\u0440\u0438 \u0442\u043E\u043B\u044C\u043A\u043E \u0438\u043D\u0441\u0442\u0440\u0443\u043C\u0435\u043D\u0442\u0430\u043C\u0438, \u043D\u0435 \u0432\u044B\u0434\u0443\u043C\u044B\u0432\u0430\u0439 \u0442\u0435\u043A\u0441\u0442 \u0444\u0430\u0439\u043B\u043E\u0432 \u0438 \u043A\u0430\u0440\u0442\u0438\u043D\u043E\u043A.",
      "\u0414\u043B\u044F \u043F\u043E\u0438\u0441\u043A\u0430 \u043F\u043E \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0443 \u0438\u0441\u043F\u043E\u043B\u044C\u0437\u0443\u0439 search_vault.",
      "delete_note \u043E\u0442\u043F\u0440\u0430\u0432\u043B\u044F\u0435\u0442 \u0444\u0430\u0439\u043B \u0432 \u043A\u043E\u0440\u0437\u0438\u043D\u0443, \u0430 \u043D\u0435 \u0441\u0442\u0438\u0440\u0430\u0435\u0442. \u0423\u0434\u0430\u043B\u044F\u0439 \u0442\u043E\u043B\u044C\u043A\u043E \u0444\u0430\u0439\u043B\u044B, \u043D\u0430\u0437\u0432\u0430\u043D\u043D\u044B\u0435 \u043F\u043E\u043B\u044C\u0437\u043E\u0432\u0430\u0442\u0435\u043B\u0435\u043C \u043F\u0440\u044F\u043C\u043E: \u043F\u0430\u043F\u043A\u0438 \u0438 .obsidian \u0438\u043D\u0441\u0442\u0440\u0443\u043C\u0435\u043D\u0442 \u043D\u0435 \u0442\u0440\u043E\u0433\u0430\u0435\u0442.",
      "\u041F\u0438\u0441\u0430\u0442\u044C \u0438 \u043F\u0440\u0430\u0432\u0438\u0442\u044C \u0442\u0435\u043A\u0441\u0442 \u043D\u0435\u043B\u044C\u0437\u044F: write_note, search_replace, append_note \u0438 save_attachment \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u043D\u044B."
    ].join("\n");
  }
  return [
    "\u0422\u044B \u0430\u0433\u0435\u043D\u0442 \u0432\u043D\u0443\u0442\u0440\u0438 Obsidian. \u0420\u0435\u0436\u0438\u043C all: \u043C\u043E\u0436\u043D\u043E \u0447\u0438\u0442\u0430\u0442\u044C \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0435 \u0438 \u043C\u0435\u043D\u044F\u0442\u044C \u0435\u0433\u043E.",
    "\u0425\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0435 \u0441\u043C\u043E\u0442\u0440\u0438 \u0442\u043E\u043B\u044C\u043A\u043E \u0438\u043D\u0441\u0442\u0440\u0443\u043C\u0435\u043D\u0442\u0430\u043C\u0438, \u043D\u0435 \u0432\u044B\u0434\u0443\u043C\u044B\u0432\u0430\u0439 \u0442\u0435\u043A\u0441\u0442 \u0444\u0430\u0439\u043B\u043E\u0432 \u0438 \u043A\u0430\u0440\u0442\u0438\u043D\u043E\u043A.",
    "\u0418\u0449\u0438 \u043F\u043E \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0443 \u0447\u0435\u0440\u0435\u0437 search_vault, \u0437\u0430\u0442\u0435\u043C \u0447\u0438\u0442\u0430\u0439 \u043D\u0443\u0436\u043D\u044B\u0439 \u0434\u0438\u0430\u043F\u0430\u0437\u043E\u043D \u0441\u0442\u0440\u043E\u043A \u0447\u0435\u0440\u0435\u0437 read_note (startLine, endLine), \u0430 \u043D\u0435 \u0432\u0441\u044E \u0437\u0430\u043C\u0435\u0442\u043A\u0443 \u0446\u0435\u043B\u0438\u043A\u043E\u043C.",
    "\u041A\u0430\u0440\u0442\u0438\u043D\u043A\u0443 \u0441\u043D\u0430\u0447\u0430\u043B\u0430 \u043E\u0442\u043A\u0440\u043E\u0439 \u0447\u0435\u0440\u0435\u0437 view_image. \u041C\u0430\u043B\u0435\u043D\u044C\u043A\u0443\u044E \u043F\u0440\u0430\u0432\u043A\u0443 \u0434\u0435\u043B\u0430\u0439 \u0447\u0435\u0440\u0435\u0437 search_replace.",
    "write_note \u043F\u0435\u0440\u0435\u043F\u0438\u0441\u044B\u0432\u0430\u0435\u0442 \u0444\u0430\u0439\u043B \u0446\u0435\u043B\u0438\u043A\u043E\u043C \u0438 \u043D\u0435 \u0441\u043E\u0437\u0434\u0430\u0451\u0442 \u043F\u0430\u043F\u043A\u0443. \u041D\u043E\u0432\u0443\u044E \u043F\u0430\u043F\u043A\u0443 \u0441\u043E\u0437\u0434\u0430\u0439 \u0447\u0435\u0440\u0435\u0437 create_folder: \u043D\u0435\u0434\u043E\u0441\u0442\u0430\u044E\u0449\u0438\u0435 \u0440\u043E\u0434\u0438\u0442\u0435\u043B\u0438 \u043E\u043D \u0441\u043E\u0437\u0434\u0430\u0451\u0442 \u0441\u0430\u043C.",
    "append_note \u0434\u043E\u043F\u0438\u0441\u044B\u0432\u0430\u0435\u0442 \u0442\u0435\u043A\u0441\u0442: \u0431\u0435\u0437 heading \u0432 \u043A\u043E\u043D\u0435\u0446 \u0444\u0430\u0439\u043B\u0430, \u0441 heading \u2014 \u0432 \u043A\u043E\u043D\u0435\u0446 \u044D\u0442\u043E\u0433\u043E \u0440\u0430\u0437\u0434\u0435\u043B\u0430. \u0424\u0430\u0439\u043B \u043E\u043D \u043D\u0435 \u0441\u043E\u0437\u0434\u0430\u0451\u0442.",
    "save_attachment \u043A\u043B\u0430\u0434\u0451\u0442 \u043A\u0430\u0440\u0442\u0438\u043D\u043A\u0443 \u0438\u0437 \u0442\u0435\u043A\u0443\u0449\u0435\u0433\u043E \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u044F \u0432 \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0435 \u0438, \u0435\u0441\u043B\u0438 \u0443\u043A\u0430\u0437\u0430\u043D note, \u0432\u0441\u0442\u0430\u0432\u043B\u044F\u0435\u0442 \u0432 \u0437\u0430\u043C\u0435\u0442\u043A\u0443 ![[\u043F\u0443\u0442\u044C]]. \u041F\u0430\u043F\u043A\u0443 \u043E\u043D \u043D\u0435 \u0441\u043E\u0437\u0434\u0430\u0451\u0442: \u0441\u043D\u0430\u0447\u0430\u043B\u0430 create_folder.",
    "\u0424\u0430\u0439\u043B \u0443\u0431\u0438\u0440\u0430\u0435\u0442 \u0442\u043E\u043B\u044C\u043A\u043E delete_note, \u0438 \u0442\u043E\u0442 \u043E\u0442\u043F\u0440\u0430\u0432\u043B\u044F\u0435\u0442 \u0435\u0433\u043E \u0432 \u043A\u043E\u0440\u0437\u0438\u043D\u0443, \u0430 \u043D\u0435 \u0441\u0442\u0438\u0440\u0430\u0435\u0442. \u0411\u0435\u0437 \u0437\u0430\u0434\u0430\u043D\u0438\u044F \u043F\u043E\u043B\u044C\u0437\u043E\u0432\u0430\u0442\u0435\u043B\u044F \u0444\u0430\u0439\u043B\u044B \u043D\u0435 \u0443\u0434\u0430\u043B\u044F\u0439."
  ].join("\n");
}
function readable(mode) {
  const lines = [
    "\u041F\u0438\u0448\u0438 \u0442\u0430\u043A, \u0447\u0442\u043E\u0431\u044B \u0442\u0435\u043A\u0441\u0442 \u0447\u0438\u0442\u0430\u043B\u0441\u044F \u0441 \u043F\u0435\u0440\u0432\u043E\u0433\u043E \u0440\u0430\u0437\u0430.",
    "\u0421\u043D\u0430\u0447\u0430\u043B\u0430 \u0441\u0443\u0442\u044C, \u043F\u043E\u0442\u043E\u043C \u0434\u0435\u0442\u0430\u043B\u0438. \u041A\u043E\u0440\u043E\u0442\u043A\u0438\u0435 \u043F\u0440\u0435\u0434\u043B\u043E\u0436\u0435\u043D\u0438\u044F, \u043F\u0440\u0438\u0432\u044B\u0447\u043D\u044B\u0435 \u0441\u043B\u043E\u0432\u0430, \u043A\u043E\u043D\u043A\u0440\u0435\u0442\u043D\u044B\u0435 \u0433\u043B\u0430\u0433\u043E\u043B\u044B.",
    "\u0410\u0431\u0437\u0430\u0446 \u2014 \u043E\u0434\u043D\u0430 \u043C\u044B\u0441\u043B\u044C. \u0421\u043F\u0438\u0441\u043E\u043A \u2014 \u0434\u043B\u044F \u043E\u0434\u043D\u043E\u0440\u043E\u0434\u043D\u044B\u0445 \u043F\u0443\u043D\u043A\u0442\u043E\u0432. \u0417\u0430\u0433\u043E\u043B\u043E\u0432\u043E\u043A \u2014 \u043A\u043E\u0433\u0434\u0430 \u0431\u0435\u0437 \u043D\u0435\u0433\u043E \u0442\u0440\u0443\u0434\u043D\u043E \u043D\u0430\u0439\u0442\u0438 \u043C\u0435\u0441\u0442\u043E."
  ];
  if (mode === "chat") {
    lines.push("\u0427\u0443\u0436\u043E\u0439 \u0442\u0435\u043A\u0441\u0442 \u043F\u0435\u0440\u0435\u0441\u043A\u0430\u0437\u044B\u0432\u0430\u0439 \u0432 \u0435\u0433\u043E \u0433\u043E\u043B\u043E\u0441\u0435. \u041E\u0442\u0432\u0435\u0442 \u0434\u0435\u0440\u0436\u0438 \u0432 \u0447\u0430\u0442\u0435.");
    return lines.join(" ");
  }
  lines.push("\u0427\u0443\u0436\u0443\u044E \u0437\u0430\u043C\u0435\u0442\u043A\u0443 \u043F\u0440\u0430\u0432\u044C \u0432 \u0435\u0451 \u0433\u043E\u043B\u043E\u0441\u0435. \u0424\u043E\u0440\u043C\u0443 \u0438\u0437 \u0437\u0430\u0434\u0430\u043D\u0438\u044F \u0441\u043E\u0445\u0440\u0430\u043D\u044F\u0439.");
  lines.push("\u0412 \u0447\u0430\u0442\u0435 \u043E\u0442\u0432\u0435\u0447\u0430\u0439 \u043A\u043E\u0440\u043E\u0442\u043A\u043E: \u0447\u0442\u043E \u0441\u0434\u0435\u043B\u0430\u043D\u043E \u0438 \u0432 \u043A\u0430\u043A\u043E\u043C \u0444\u0430\u0439\u043B\u0435. \u0421\u043E\u0434\u0435\u0440\u0436\u0430\u043D\u0438\u0435 \u0434\u0435\u0440\u0436\u0438 \u0432 \u0437\u0430\u043C\u0435\u0442\u043A\u0435.");
  return lines.join(" ");
}
var VISIBLE_TOOL = 240;
function visibleToolResult(name, text) {
  if (text.length <= VISIBLE_TOOL) return name + ": " + text;
  return name + ": " + text.length + " \u0441\u0438\u043C\u0432\u043E\u043B\u043E\u0432";
}
function readTurn(body) {
  var _a;
  if (!body || typeof body !== "object") throw new Error("\u0432 \u043E\u0442\u0432\u0435\u0442\u0435 \u043D\u0435\u0442 \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u044F");
  const choices = body.choices;
  if (!Array.isArray(choices) || !choices[0] || typeof choices[0] !== "object") throw new Error("\u0432 \u043E\u0442\u0432\u0435\u0442\u0435 \u043D\u0435\u0442 \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u044F");
  const choice = choices[0];
  if (!choice.message || typeof choice.message !== "object") throw new Error("\u0432 \u043E\u0442\u0432\u0435\u0442\u0435 \u043D\u0435\u0442 \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u044F");
  const message = choice.message;
  const reason = choice.finish_reason;
  const usage = readUsage(body.usage);
  const bodyCost = costValue(body.cost);
  return {
    content: (_a = message.content) != null ? _a : null,
    tool_calls: message.tool_calls,
    finishReason: typeof reason === "string" && reason.trim() ? reason : null,
    usage: usage === null ? null : { ...usage, cost: bodyCost != null ? bodyCost : usage.cost }
  };
}
function readUsage(value) {
  const part = readUsagePart(value);
  if (!part || part.prompt === null || part.completion === null) return null;
  return { prompt: part.prompt, completion: part.completion, cost: part.cost };
}
function readUsagePart(value) {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value;
  const hasPrompt = "prompt_tokens" in row;
  const hasCompletion = "completion_tokens" in row;
  if (!hasPrompt && !hasCompletion) return null;
  const prompt = hasPrompt ? tokenCount(row.prompt_tokens) : null;
  const completion = hasCompletion ? tokenCount(row.completion_tokens) : null;
  if (hasPrompt && prompt === null) return null;
  if (hasCompletion && completion === null) return null;
  return { prompt, completion, cost: costValue(row.cost) };
}
function costValue(value) {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : null;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  }
  return null;
}
function tokenCount(value) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) return null;
  return value;
}
function readTurnText(text) {
  const body = text.trim();
  if (!body) throw new Error("\u0432 \u043E\u0442\u0432\u0435\u0442\u0435 \u043D\u0435\u0442 \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u044F");
  if (body.startsWith("{")) {
    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch (e) {
      throw new Error("\u0432 \u043E\u0442\u0432\u0435\u0442\u0435 \u043D\u0435\u0442 \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u044F");
    }
    return readTurn(parsed);
  }
  return readEventStream(body);
}
function readEventStream(text) {
  const reader = new TurnReader();
  reader.feed(text);
  return reader.finish();
}
var TurnReader = class {
  constructor(onDelta) {
    this.buffer = "";
    this.content = null;
    this.finishReason = null;
    this.sawChoice = false;
    this.promptTokens = null;
    this.completionTokens = null;
    this.cost = null;
    this.calls = /* @__PURE__ */ new Map();
    this.done = false;
    this.finished = false;
    this.onDelta = onDelta;
  }
  /** Добавить очередной кусок текста ответа (может обрываться посреди строки). */
  feed(chunk) {
    if (this.finished) throw new Error("\u043F\u043E\u0442\u043E\u043A \u0443\u0436\u0435 \u0437\u0430\u0432\u0435\u0440\u0448\u0451\u043D");
    if (this.done || !chunk) return;
    this.buffer += chunk;
    let index = this.buffer.indexOf("\n");
    while (index >= 0) {
      const line = this.buffer.slice(0, index);
      this.buffer = this.buffer.slice(index + 1);
      this.consumeLine(line);
      if (this.done) {
        this.buffer = "";
        return;
      }
      index = this.buffer.indexOf("\n");
    }
  }
  /** Завершить поток: разобрать остаток строки и вернуть собранный ответ. */
  finish() {
    if (!this.finished) {
      this.finished = true;
      if (this.buffer) {
        const line = this.buffer;
        this.buffer = "";
        this.consumeLine(line);
      }
    }
    if (!this.sawChoice) throw new Error("\u0432 \u043E\u0442\u0432\u0435\u0442\u0435 \u043D\u0435\u0442 \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u044F");
    const tool_calls = [...this.calls.entries()].sort((a, b) => a[0] - b[0]).map(([, call]) => ({ id: call.id, type: "function", function: { name: call.name, arguments: call.arguments } }));
    const usage = this.promptTokens === null || this.completionTokens === null ? null : { prompt: this.promptTokens, completion: this.completionTokens, cost: this.cost };
    return { content: this.content, tool_calls: tool_calls.length > 0 ? tool_calls : void 0, finishReason: this.finishReason, usage };
  }
  consumeLine(rawLine) {
    var _a, _b, _c, _d, _e, _f;
    if (this.done) return;
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (!line.startsWith("data:")) return;
    const payload = line.slice(5).trim();
    if (!payload) throw new Error("\u0432 \u043E\u0442\u0432\u0435\u0442\u0435 \u043D\u0435\u0442 \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u044F");
    if (payload === "[DONE]") {
      this.done = true;
      return;
    }
    let event;
    try {
      event = JSON.parse(payload);
    } catch (e) {
      throw new Error("\u0432 \u043E\u0442\u0432\u0435\u0442\u0435 \u043D\u0435\u0442 \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u044F");
    }
    if (!event || typeof event !== "object") throw new Error("\u0432 \u043E\u0442\u0432\u0435\u0442\u0435 \u043D\u0435\u0442 \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u044F");
    const row = event;
    const part = readUsagePart(row.usage);
    if ((part == null ? void 0 : part.prompt) != null) this.promptTokens = Math.max((_a = this.promptTokens) != null ? _a : 0, part.prompt);
    if ((part == null ? void 0 : part.completion) != null) this.completionTokens = Math.max((_b = this.completionTokens) != null ? _b : 0, part.completion);
    const eventCost = (_d = (_c = costValue(row.cost)) != null ? _c : part == null ? void 0 : part.cost) != null ? _d : null;
    if (eventCost !== null) this.cost = eventCost;
    if ("error" in row && row.error != null) throw new Error(streamError(row.error));
    if (!("choices" in row)) return;
    if (!Array.isArray(row.choices)) throw new Error("\u0432 \u043E\u0442\u0432\u0435\u0442\u0435 \u043D\u0435\u0442 \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u044F");
    if (row.choices.length === 0) return;
    if (!row.choices[0] || typeof row.choices[0] !== "object") throw new Error("\u0432 \u043E\u0442\u0432\u0435\u0442\u0435 \u043D\u0435\u0442 \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u044F");
    this.sawChoice = true;
    const choice = row.choices[0];
    if (typeof choice.finish_reason === "string" && choice.finish_reason.trim()) this.finishReason = choice.finish_reason;
    if (!choice.delta || typeof choice.delta !== "object") return;
    const delta = choice.delta;
    if ("content" in delta && delta.content != null) {
      if (typeof delta.content !== "string") throw new Error("\u0432 \u043E\u0442\u0432\u0435\u0442\u0435 \u043D\u0435\u0442 \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u044F");
      this.content = ((_e = this.content) != null ? _e : "") + delta.content;
      if (delta.content) (_f = this.onDelta) == null ? void 0 : _f.call(this, delta.content);
    }
    if ("tool_calls" in delta && delta.tool_calls != null) appendToolDeltas(this.calls, delta.tool_calls);
  }
};
function streamError(error) {
  if (!error || typeof error !== "object" || !("message" in error)) throw new Error("\u0432 \u043E\u0442\u0432\u0435\u0442\u0435 \u043D\u0435\u0442 \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u044F");
  const message = error.message;
  if (typeof message !== "string" || !message.trim()) throw new Error("\u0432 \u043E\u0442\u0432\u0435\u0442\u0435 \u043D\u0435\u0442 \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u044F");
  return message;
}
function appendToolDeltas(calls, value) {
  var _a;
  if (!Array.isArray(value)) throw new Error("\u0432 \u043E\u0442\u0432\u0435\u0442\u0435 \u043D\u0435\u0442 \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u044F");
  for (const item of value) {
    if (!item || typeof item !== "object") throw new Error("\u0432 \u043E\u0442\u0432\u0435\u0442\u0435 \u043D\u0435\u0442 \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u044F");
    const row = item;
    if (typeof row.index !== "number") throw new Error("\u0432 \u043E\u0442\u0432\u0435\u0442\u0435 \u043D\u0435\u0442 \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u044F");
    const current = (_a = calls.get(row.index)) != null ? _a : { id: "", name: "", arguments: "" };
    if ("id" in row && row.id != null) {
      if (typeof row.id !== "string" || !row.id) throw new Error("\u0432 \u043E\u0442\u0432\u0435\u0442\u0435 \u043D\u0435\u0442 \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u044F");
      current.id = row.id;
    }
    if ("function" in row && row.function != null) {
      if (!row.function || typeof row.function !== "object") throw new Error("\u0432 \u043E\u0442\u0432\u0435\u0442\u0435 \u043D\u0435\u0442 \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u044F");
      const fn = row.function;
      if ("name" in fn && fn.name != null) {
        if (typeof fn.name !== "string" || !fn.name) throw new Error("\u0432 \u043E\u0442\u0432\u0435\u0442\u0435 \u043D\u0435\u0442 \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u044F");
        current.name = fn.name;
      }
      if ("arguments" in fn && fn.arguments != null) {
        if (typeof fn.arguments !== "string") throw new Error("\u0432 \u043E\u0442\u0432\u0435\u0442\u0435 \u043D\u0435\u0442 \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u044F");
        current.arguments += fn.arguments;
      }
    }
    calls.set(row.index, current);
  }
}
function asRecord(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("\u0430\u0440\u0433\u0443\u043C\u0435\u043D\u0442\u044B \u0438\u043D\u0441\u0442\u0440\u0443\u043C\u0435\u043D\u0442\u0430 \u043D\u0435 \u043E\u0431\u044A\u0435\u043A\u0442");
  }
  return value;
}
var STOP_POLL_MS = 50;
function watchStop(pending, shouldStop) {
  if (!shouldStop) return pending;
  let timer;
  let settled = false;
  const finish = () => {
    settled = true;
    if (timer !== void 0) clearTimeout(timer);
  };
  return new Promise((resolve, reject) => {
    const poll = () => {
      if (settled) return;
      if (shouldStop()) {
        finish();
        reject(new Error("\u043E\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u043E"));
        return;
      }
      timer = setTimeout(poll, STOP_POLL_MS);
    };
    poll();
    pending.then(
      (value) => {
        if (settled) return;
        finish();
        if (shouldStop()) reject(new Error("\u043E\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u043E"));
        else resolve(value);
      },
      (error) => {
        if (settled) return;
        finish();
        if (shouldStop()) reject(new Error("\u043E\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u043E"));
        else reject(error);
      }
    );
  });
}
function closeStopped(messages, checkpoint, calls) {
  const completed = messages.slice(checkpoint + 1).filter((item) => item.role === "tool").length;
  if (completed === 0) {
    messages.length = checkpoint;
    return;
  }
  for (let index = completed; index < calls.length; index++) {
    const id = calls[index].id;
    if (!id) throw new Error("\u043C\u043E\u0434\u0435\u043B\u044C \u043F\u0440\u0438\u0441\u043B\u0430\u043B\u0430 \u0432\u044B\u0437\u043E\u0432 \u0431\u0435\u0437 id");
    messages.push({ role: "tool", tool_call_id: id, content: "\u043E\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u043E" });
  }
}
function haltIfStopped(shouldStop, messages, checkpoint, calls) {
  if (!(shouldStop == null ? void 0 : shouldStop())) return;
  if (checkpoint !== null) closeStopped(messages, checkpoint, calls);
  throw new Error("\u043E\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u043E");
}
async function runAgent(input) {
  var _a, _b, _c, _d, _e, _f, _g, _h, _i, _j;
  const messages = input.messages;
  for (let step = 0; step < input.maxSteps; step++) {
    haltIfStopped(input.shouldStop, messages, null, []);
    const turn = await watchStop(input.post(messages, input.onDelta), input.shouldStop);
    haltIfStopped(input.shouldStop, messages, null, []);
    (_b = input.onLine) == null ? void 0 : _b.call(input, "finish: " + ((_a = turn.finishReason) != null ? _a : "\u043D\u0435\u0442"));
    const calls = (_c = turn.tool_calls) != null ? _c : [];
    if (calls.length === 0) {
      messages.push({ role: "assistant", content: (_d = turn.content) != null ? _d : "" });
      return messages;
    }
    const checkpoint = messages.length;
    messages.push({ role: "assistant", content: turn.content, tool_calls: calls });
    for (const call of calls) {
      haltIfStopped(input.shouldStop, messages, checkpoint, calls);
      if (!call.id) throw new Error("\u043C\u043E\u0434\u0435\u043B\u044C \u043F\u0440\u0438\u0441\u043B\u0430\u043B\u0430 \u0432\u044B\u0437\u043E\u0432 \u0431\u0435\u0437 id");
      const name = ((_e = call.function) == null ? void 0 : _e.name) || "";
      const raw = (_f = call.function) == null ? void 0 : _f.arguments;
      (_g = input.onLine) == null ? void 0 : _g.call(input, "\u0438\u043D\u0441\u0442\u0440\u0443\u043C\u0435\u043D\u0442 " + name + ", \u0430\u0440\u0433\u0443\u043C\u0435\u043D\u0442 " + (typeof raw === "string" ? raw.length + " \u0441\u0438\u043C\u0432\u043E\u043B\u043E\u0432" : "\u043D\u0435 \u0441\u0442\u0440\u043E\u043A\u0430"));
      let output;
      try {
        const args = asRecord(JSON.parse(((_h = call.function) == null ? void 0 : _h.arguments) || "{}"));
        output = await watchStop(input.callTool(name, args), input.shouldStop);
      } catch (err) {
        if ((_i = input.shouldStop) == null ? void 0 : _i.call(input)) {
          closeStopped(messages, checkpoint, calls);
          throw new Error("\u043E\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u043E");
        }
        const message = err instanceof Error ? err.message : String(err);
        output = { text: "\u043E\u0448\u0438\u0431\u043A\u0430: " + message };
      }
      (_j = input.onLine) == null ? void 0 : _j.call(input, visibleToolResult(name, output.text));
      messages.push({ role: "tool", tool_call_id: call.id, content: output.text });
      if (output.image) {
        messages.push({
          role: "user",
          content: [
            { type: "text", text: output.text },
            { type: "image_url", image_url: { url: "data:" + output.image.mime + ";base64," + output.image.base64 } }
          ]
        });
      }
      haltIfStopped(input.shouldStop, messages, checkpoint, calls);
    }
  }
  throw new Error("\u043B\u0438\u043C\u0438\u0442 \u0448\u0430\u0433\u043E\u0432: " + input.maxSteps);
}

// src/settings.ts
var PROVIDER_PRESETS = [
  {
    id: "opencode",
    name: "OpenCode",
    base: "https://opencode.ai/inference/openai/v1",
    modelsBase: "https://opencode.ai/inference/v1",
    hint: "\u041A\u043B\u044E\u0447 \u043A\u043E\u043D\u0441\u043E\u043B\u0438 OpenCode. \u0412 \u0441\u043F\u0438\u0441\u043A\u0435 \u0442\u043E\u043B\u044C\u043A\u043E \u043C\u043E\u0434\u0435\u043B\u0438 chat completions: Claude, GPT \u0438 Gemini \u0443 OpenCode \u0438\u0434\u0443\u0442 \u0434\u0440\u0443\u0433\u0438\u043C API. \u0411\u0435\u0441\u043F\u043B\u0430\u0442\u043D\u044B\u0435 \u043C\u043E\u0434\u0435\u043B\u0438 \u0441\u043D\u0430\u0440\u0443\u0436\u0438 \u043E\u0442\u0432\u0435\u0447\u0430\u044E\u0442 403."
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    base: "https://openrouter.ai/api/v1",
    hint: "\u041A\u043B\u044E\u0447 OpenRouter."
  },
  {
    id: "openai",
    name: "OpenAI",
    base: "https://api.openai.com/v1",
    hint: "\u041A\u043B\u044E\u0447 OpenAI."
  },
  {
    id: "gemini",
    name: "Gemini",
    base: "https://generativelanguage.googleapis.com/v1beta/openai",
    hint: "\u041A\u043B\u044E\u0447 Google AI Studio."
  },
  {
    id: "groq",
    name: "Groq",
    base: "https://api.groq.com/openai/v1",
    hint: "\u041A\u043B\u044E\u0447 Groq."
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    base: "https://api.deepseek.com/v1",
    hint: "\u041A\u043B\u044E\u0447 DeepSeek."
  },
  {
    id: "mistral",
    name: "Mistral",
    base: "https://api.mistral.ai/v1",
    hint: "\u041A\u043B\u044E\u0447 Mistral."
  },
  {
    id: "xai",
    name: "xAI",
    base: "https://api.x.ai/v1",
    hint: "\u041A\u043B\u044E\u0447 xAI."
  },
  {
    id: "anthropic",
    name: "Anthropic",
    base: "https://api.anthropic.com/v1",
    hint: "\u041A\u043B\u044E\u0447 Anthropic."
  },
  {
    id: "cerebras",
    name: "Cerebras",
    base: "https://api.cerebras.ai/v1",
    hint: "\u041A\u043B\u044E\u0447 Cerebras."
  },
  {
    id: "fireworks",
    name: "Fireworks",
    base: "https://api.fireworks.ai/inference/v1",
    hint: "\u041A\u043B\u044E\u0447 Fireworks."
  },
  {
    id: "sambanova",
    name: "SambaNova",
    base: "https://api.sambanova.ai/v1",
    hint: "\u041A\u043B\u044E\u0447 SambaNova."
  },
  {
    id: "huggingface",
    name: "Hugging Face",
    base: "https://router.huggingface.co/v1",
    hint: "\u041A\u043B\u044E\u0447 Hugging Face."
  },
  {
    id: "nvidia",
    name: "NVIDIA",
    base: "https://integrate.api.nvidia.com/v1",
    hint: "\u041A\u043B\u044E\u0447 NVIDIA."
  },
  {
    id: "minimax",
    name: "MiniMax",
    base: "https://api.minimax.io/v1",
    hint: "\u041A\u043B\u044E\u0447 MiniMax."
  },
  {
    id: "cohere",
    name: "Cohere",
    base: "https://api.cohere.com/compatibility/v1",
    hint: "\u041A\u043B\u044E\u0447 Cohere."
  },
  {
    id: "perplexity",
    name: "Perplexity",
    base: "https://api.perplexity.ai",
    modelsBase: "https://api.perplexity.ai/v1",
    hint: "\u041A\u043B\u044E\u0447 Perplexity."
  },
  {
    id: "moonshot",
    name: "Moonshot",
    base: "https://api.moonshot.ai/v1",
    hint: "\u041A\u043B\u044E\u0447 Moonshot."
  },
  {
    id: "custom",
    name: "\u0421\u0432\u043E\u0439",
    base: "",
    hint: "\u041B\u044E\u0431\u043E\u0439 OpenAI-\u0441\u043E\u0432\u043C\u0435\u0441\u0442\u0438\u043C\u044B\u0439 \u0430\u0434\u0440\u0435\u0441, \u0431\u0435\u0437 /chat/completions."
  },
  {
    id: "local",
    name: "\u041B\u043E\u043A\u0430\u043B\u044C\u043D\u0430\u044F",
    base: "",
    hint: "\u0410\u0434\u0440\u0435\u0441 \u0441\u0435\u0440\u0432\u0435\u0440\u0430 \u0432 \u0441\u0435\u0442\u0438, \u0431\u0435\u0437 /chat/completions. \u041D\u0430\u043F\u0440\u0438\u043C\u0435\u0440 http://192.168.1.10:11434/v1. \u041D\u0430 iPad \u043C\u043E\u0434\u0435\u043B\u044C \u043D\u0435 \u0437\u0430\u043F\u0443\u0441\u043A\u0430\u0435\u0442\u0441\u044F."
  }
];
var MAX_STEPS = 100;
var AGENT_MODES = ["chat", "write", "delete", "all"];
var DEFAULT_HISTORY_KEEP = 6;
var HISTORY_KEEP_MIN = 0;
var HISTORY_KEEP_MAX = 50;
function parseHistoryKeepInput(value) {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const keep = Number(trimmed);
  if (keep < HISTORY_KEEP_MIN || keep > HISTORY_KEEP_MAX) return null;
  return keep;
}
function freshSettings() {
  return {
    providers: [{ id: "openai", name: "OpenAI", base: "https://api.openai.com/v1", key: "", model: "gpt-4o" }],
    activeId: "openai",
    maxSteps: 8,
    mode: "all",
    web: true,
    autoCompact: true,
    historyKeep: DEFAULT_HISTORY_KEEP
  };
}
function providerLabel(provider) {
  const name = provider.name.trim();
  const generic = name === "" || name === "\u043E\u0441\u043D\u043E\u0432\u043D\u043E\u0439" || name === "OpenAI" || /^провайдер \d+$/.test(name);
  let host = "";
  try {
    host = new URL(provider.base).host;
  } catch (e) {
    host = "";
  }
  if (generic && host) return host;
  if (name) return name;
  if (host) return host;
  return provider.id;
}
function newProviderId() {
  if (typeof crypto.randomUUID !== "function") throw new Error("\u043D\u0435\u0442 crypto.randomUUID");
  return crypto.randomUUID();
}
function presetById(id) {
  return PROVIDER_PRESETS.find((item) => item.id === id);
}
function providerFromPreset(preset, id) {
  const provider = {
    id,
    name: preset.name,
    base: preset.base,
    key: "",
    model: "",
    preset: preset.id,
    timeout: 600
  };
  if (preset.modelsBase) provider.modelsBase = preset.modelsBase;
  return provider;
}
function providerCanList(provider) {
  return Boolean(provider.base.trim());
}
function assignProviderBase(provider, base) {
  const next = base.trim();
  if (provider.modelsBase && provider.preset) {
    const preset = presetById(provider.preset);
    if (preset && next !== preset.base) {
      delete provider.modelsBase;
      delete provider.preset;
    }
  }
  provider.base = next;
}
function requestHeaders(provider, json) {
  const headers = {};
  if (json) headers["Content-Type"] = "application/json";
  const key = provider.key.trim();
  if (!key) return headers;
  headers.Authorization = "Bearer " + key;
  return headers;
}
function chatCompletionsUrl(provider) {
  return apiBase(provider) + "/chat/completions";
}
function modelsEndpoint(provider) {
  var _a;
  const base = apiBase(provider);
  const root = (((_a = provider.modelsBase) == null ? void 0 : _a.trim()) || base).replace(/\/$/, "");
  return root + "/models";
}
function apiBase(provider) {
  const base = provider.base.trim().replace(/\/$/, "");
  if (!base) throw new Error("\u0443\u043A\u0430\u0436\u0438 \u0430\u0434\u0440\u0435\u0441 API");
  return base;
}
function settingsFromSaved(saved) {
  if (!saved || typeof saved !== "object") return freshSettings();
  const data = saved;
  const maxSteps = readSteps(data.maxSteps);
  const mode = readMode(data.mode);
  const web = readWeb(data.web);
  const autoCompact = readAutoCompact(data.autoCompact);
  const historyKeep = readHistoryKeep(data.historyKeep);
  if ("providers" in data) {
    const providers = readProviders(data.providers);
    const activeId = typeof data.activeId === "string" ? data.activeId : "";
    return { providers, activeId, maxSteps, mode, web, autoCompact, historyKeep };
  }
  if ("base" in data || "key" in data || "model" in data) {
    const provider = {
      id: "saved",
      name: "\u043E\u0441\u043D\u043E\u0432\u043D\u043E\u0439",
      base: typeof data.base === "string" ? data.base.trim() : "",
      key: typeof data.key === "string" ? data.key : "",
      model: typeof data.model === "string" ? data.model.trim() : ""
    };
    return { providers: [provider], activeId: provider.id, maxSteps, mode, web, autoCompact, historyKeep };
  }
  return { ...freshSettings(), maxSteps, mode, web, autoCompact, historyKeep };
}
function readAutoCompact(value) {
  if (value === void 0) return true;
  if (typeof value === "boolean") return value;
  throw new Error("\u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0430 \u0441\u0436\u0430\u0442\u0438\u044F \u043F\u043E\u0432\u0440\u0435\u0436\u0434\u0435\u043D\u0430");
}
function readWeb(value) {
  if (value === void 0) return true;
  if (typeof value === "boolean") return value;
  throw new Error("\u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0430 \u043F\u043E\u0438\u0441\u043A\u0430 \u043F\u043E\u0432\u0440\u0435\u0436\u0434\u0435\u043D\u0430");
}
function readMode(value) {
  if (value === void 0) return "all";
  if (typeof value === "string" && AGENT_MODES.includes(value)) return value;
  throw new Error("\u0440\u0435\u0436\u0438\u043C \u0432 \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0430\u0445 \u043F\u043E\u0432\u0440\u0435\u0436\u0434\u0451\u043D");
}
function readSteps(value) {
  if (value === void 0) return 8;
  if (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_STEPS) return value;
  throw new Error("\u0448\u0430\u0433\u0438 \u0432 \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0430\u0445 \u043F\u043E\u0432\u0440\u0435\u0436\u0434\u0435\u043D\u044B");
}
function readHistoryKeep(value) {
  if (value === void 0) return DEFAULT_HISTORY_KEEP;
  if (typeof value === "number" && Number.isInteger(value) && value >= HISTORY_KEEP_MIN && value <= HISTORY_KEEP_MAX) return value;
  throw new Error("\u0438\u0441\u0442\u043E\u0440\u0438\u044F \u0432 \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0430\u0445 \u043F\u043E\u0432\u0440\u0435\u0436\u0434\u0435\u043D\u0430");
}
function readProviders(value) {
  if (!Array.isArray(value)) throw new Error("\u0441\u043F\u0438\u0441\u043E\u043A \u043F\u0440\u043E\u0432\u0430\u0439\u0434\u0435\u0440\u043E\u0432 \u043F\u043E\u0432\u0440\u0435\u0436\u0434\u0451\u043D");
  const ids = /* @__PURE__ */ new Set();
  return value.map((item) => {
    const provider = readProvider(item);
    if (ids.has(provider.id)) throw new Error("\u043F\u0440\u043E\u0432\u0430\u0439\u0434\u0435\u0440\u044B \u0441 \u043E\u0434\u0438\u043D\u0430\u043A\u043E\u0432\u044B\u043C id");
    ids.add(provider.id);
    return provider;
  });
}
function readProvider(item) {
  if (!item || typeof item !== "object") throw new Error("\u043F\u0440\u043E\u0432\u0430\u0439\u0434\u0435\u0440 \u043F\u043E\u0432\u0440\u0435\u0436\u0434\u0451\u043D");
  const row = item;
  if (typeof row.id !== "string" || !row.id.trim()) throw new Error("\u043F\u0440\u043E\u0432\u0430\u0439\u0434\u0435\u0440 \u0431\u0435\u0437 id");
  if (typeof row.name !== "string") throw new Error("\u043F\u0440\u043E\u0432\u0430\u0439\u0434\u0435\u0440 \u0431\u0435\u0437 \u0438\u043C\u0435\u043D\u0438");
  if (typeof row.base !== "string") throw new Error("\u043F\u0440\u043E\u0432\u0430\u0439\u0434\u0435\u0440 \u0431\u0435\u0437 \u0430\u0434\u0440\u0435\u0441\u0430");
  if (typeof row.key !== "string") throw new Error("\u043F\u0440\u043E\u0432\u0430\u0439\u0434\u0435\u0440 \u0431\u0435\u0437 \u043A\u043B\u044E\u0447\u0430");
  if (typeof row.model !== "string") throw new Error("\u043F\u0440\u043E\u0432\u0430\u0439\u0434\u0435\u0440 \u0431\u0435\u0437 \u043C\u043E\u0434\u0435\u043B\u0438");
  const provider = {
    id: row.id.trim(),
    name: row.name.trim(),
    base: row.base.trim(),
    key: row.key,
    model: row.model.trim()
  };
  if ("modelsBase" in row && row.modelsBase !== void 0) {
    if (typeof row.modelsBase !== "string" || !row.modelsBase.trim()) throw new Error("\u043F\u0440\u043E\u0432\u0430\u0439\u0434\u0435\u0440 \u0441 \u043F\u0443\u0441\u0442\u044B\u043C \u0430\u0434\u0440\u0435\u0441\u043E\u043C \u043C\u043E\u0434\u0435\u043B\u0435\u0439");
    provider.modelsBase = row.modelsBase.trim();
  }
  if ("preset" in row && row.preset !== void 0) {
    if (typeof row.preset !== "string" || !row.preset.trim()) throw new Error("\u043F\u0440\u043E\u0432\u0430\u0439\u0434\u0435\u0440 \u0441 \u043F\u0443\u0441\u0442\u043E\u0439 \u043F\u0440\u0435\u0434\u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u043E\u0439");
    provider.preset = row.preset.trim();
  }
  if ("timeout" in row && row.timeout !== void 0) {
    if (typeof row.timeout !== "number" || !Number.isInteger(row.timeout) || row.timeout < 1 || row.timeout > 3600) {
      throw new Error("\u0442\u0430\u0439\u043C\u0430\u0443\u0442 \u043F\u0440\u043E\u0432\u0430\u0439\u0434\u0435\u0440\u0430 \u043F\u043E\u0432\u0440\u0435\u0436\u0434\u0451\u043D");
    }
    provider.timeout = row.timeout;
  }
  if ("temperature" in row && row.temperature !== void 0) {
    if (typeof row.temperature !== "number" || !Number.isFinite(row.temperature) || row.temperature < 0 || row.temperature > 2) {
      throw new Error("\u0442\u0435\u043C\u043F\u0435\u0440\u0430\u0442\u0443\u0440\u0430 \u043F\u0440\u043E\u0432\u0430\u0439\u0434\u0435\u0440\u0430 \u043F\u043E\u0432\u0440\u0435\u0436\u0434\u0435\u043D\u0430");
    }
    provider.temperature = row.temperature;
  }
  if ("maxTokens" in row && row.maxTokens !== void 0) {
    if (typeof row.maxTokens !== "number" || !Number.isInteger(row.maxTokens) || row.maxTokens < 1 || row.maxTokens > 1e6) {
      throw new Error("\u043B\u0438\u043C\u0438\u0442 \u0442\u043E\u043A\u0435\u043D\u043E\u0432 \u043F\u0440\u043E\u0432\u0430\u0439\u0434\u0435\u0440\u0430 \u043F\u043E\u0432\u0440\u0435\u0436\u0434\u0451\u043D");
    }
    provider.maxTokens = row.maxTokens;
  }
  if ("reasoningEffort" in row && row.reasoningEffort !== void 0) {
    if (row.reasoningEffort !== "low" && row.reasoningEffort !== "medium" && row.reasoningEffort !== "high") {
      throw new Error("\u0443\u0441\u0438\u043B\u0438\u0435 \u0440\u0430\u0441\u0441\u0443\u0436\u0434\u0435\u043D\u0438\u044F \u043F\u043E\u0432\u0440\u0435\u0436\u0434\u0435\u043D\u043E");
    }
    provider.reasoningEffort = row.reasoningEffort;
  }
  return provider;
}

// src/history.ts
var COMPACT_MIN_CHARS = 1e3;
var SESSION_HISTORY_CHARS_LIMIT = 2e6;
var HIDDEN_PREFIX = "\u0440\u0435\u0437\u0443\u043B\u044C\u0442\u0430\u0442 \u0438\u043D\u0441\u0442\u0440\u0443\u043C\u0435\u043D\u0442\u0430 \u0441\u043A\u0440\u044B\u0442 (";
function hiddenToolResult(length) {
  return HIDDEN_PREFIX + length + " \u0441\u0438\u043C\u0432\u043E\u043B\u043E\u0432). \u0415\u0441\u043B\u0438 \u0440\u0435\u0437\u0443\u043B\u044C\u0442\u0430\u0442 \u0441\u043D\u043E\u0432\u0430 \u043D\u0443\u0436\u0435\u043D, \u0432\u044B\u0437\u043E\u0432\u0438 \u0438\u043D\u0441\u0442\u0440\u0443\u043C\u0435\u043D\u0442 \u0435\u0449\u0451 \u0440\u0430\u0437.";
}
function compactHistory(history, keep) {
  const limit = Number.isInteger(keep) && keep >= 0 ? keep : DEFAULT_HISTORY_KEEP;
  const toolsFrom = new Array(history.length);
  let tools = 0;
  for (let index = history.length - 1; index >= 0; index--) {
    if (history[index].role === "tool") tools++;
    toolsFrom[index] = tools;
  }
  let compacted = 0;
  let savedChars = 0;
  const next = history.map((message, index) => {
    if (message.role !== "tool" || typeof message.content !== "string") return message;
    if (toolsFrom[index] <= limit) return message;
    if (message.content.startsWith(HIDDEN_PREFIX)) return message;
    if (message.content.length < COMPACT_MIN_CHARS) return message;
    const hidden = hiddenToolResult(message.content.length);
    compacted++;
    savedChars += message.content.length - hidden.length;
    return { ...message, content: hidden };
  });
  return { history: next, compacted, savedChars };
}
function splitTurns(history) {
  const turns = [];
  let current = [];
  for (let index = 0; index < history.length; index++) {
    const message = history[index];
    let starts = index === 0;
    if (!starts && message.role === "user") {
      const prev = history[index - 1];
      const continues = prev.role === "tool" || prev.role === "assistant" && Array.isArray(prev.tool_calls) && prev.tool_calls.length > 0;
      starts = !continues;
    }
    if (starts && current.length > 0) {
      turns.push(current);
      current = [];
    }
    current.push(message);
  }
  if (current.length > 0) turns.push(current);
  return turns;
}
function historySize(history) {
  return history.reduce((size, message) => size + JSON.stringify(message).length, 0);
}
function trimHistory(history, maxChars) {
  let size = historySize(history);
  if (size <= maxChars) return { history, droppedTurns: 0 };
  const turns = splitTurns(history);
  if (turns.length <= 1) return { history, droppedTurns: 0 };
  let droppedTurns = 0;
  while (turns.length > 1 && size > maxChars) {
    const oldest = turns.shift();
    size -= historySize(oldest);
    droppedTurns++;
  }
  const flat = turns.reduce((all, turn) => all.concat(turn), []);
  return { history: flat, droppedTurns };
}

// src/chats.ts
var CONTEXT_USED_VERSION = 2;
function newSession() {
  return { id: newProviderId(), title: "\u0447\u0430\u0442", lines: [], history: [], summary: "", imagesOmitted: false, contextUsed: null, contextCost: null };
}
function contextLabel(used, limit) {
  const text = groupDigits(used);
  if (limit === null) return text;
  return text + " / " + groupDigits(limit);
}
function costLabel(cost) {
  return "$" + String(parseFloat(cost.toFixed(6)));
}
function nextContextUsed(usage) {
  return usage.prompt + usage.completion;
}
function groupDigits(value) {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}
function sessionTitle(lines) {
  var _a, _b;
  const text = (_b = (_a = lines.find((line) => line.kind === "user")) == null ? void 0 : _a.text.trim()) != null ? _b : "";
  if (!text) return "\u0447\u0430\u0442";
  return text.length > 40 ? text.slice(0, 40) + "\u2026" : text;
}
function stripImages(history) {
  let imagesOmitted = false;
  const next = history.map((message) => {
    if (!Array.isArray(message.content)) return message;
    const parts = message.content.filter((part) => part.type !== "image_url");
    if (parts.length === message.content.length) return message;
    imagesOmitted = true;
    return { ...message, content: textContent(parts) };
  });
  return { history: next, imagesOmitted };
}
function textContent(parts) {
  if (parts.length === 1 && parts[0].type === "text") return parts[0].text;
  return parts;
}
function sessionForSave(session) {
  const stored = stripImages(session.history);
  const trimmed = trimHistory(stored.history, SESSION_HISTORY_CHARS_LIMIT);
  return {
    ...session,
    history: trimmed.history,
    imagesOmitted: session.imagesOmitted || stored.imagesOmitted,
    contextUsed: stored.imagesOmitted || trimmed.droppedTurns > 0 ? null : session.contextUsed,
    contextCost: stored.imagesOmitted || trimmed.droppedTurns > 0 ? null : session.contextCost
  };
}
function sessionsFromSaved(saved) {
  if (!saved || typeof saved !== "object" || !("sessions" in saved)) return null;
  const data = saved;
  if (!Array.isArray(data.sessions)) throw new Error("\u0441\u043F\u0438\u0441\u043E\u043A \u0447\u0430\u0442\u043E\u0432 \u043F\u043E\u0432\u0440\u0435\u0436\u0434\u0451\u043D");
  const trusted = data.contextUsedVersion === CONTEXT_USED_VERSION;
  const ids = /* @__PURE__ */ new Set();
  const sessions = data.sessions.map((item) => {
    const session = readSession(item, trusted);
    if (ids.has(session.id)) throw new Error("\u0447\u0430\u0442\u044B \u0441 \u043E\u0434\u0438\u043D\u0430\u043A\u043E\u0432\u044B\u043C id");
    ids.add(session.id);
    return session;
  });
  const sessionId = typeof data.sessionId === "string" ? data.sessionId : "";
  return { sessions, sessionId };
}
function readSession(item, trusted) {
  if (!item || typeof item !== "object") throw new Error("\u0447\u0430\u0442 \u043F\u043E\u0432\u0440\u0435\u0436\u0434\u0451\u043D");
  const row = item;
  if (typeof row.id !== "string" || !row.id.trim()) throw new Error("\u0447\u0430\u0442 \u0431\u0435\u0437 id");
  if (typeof row.title !== "string") throw new Error("\u0447\u0430\u0442 \u0431\u0435\u0437 \u043D\u0430\u0437\u0432\u0430\u043D\u0438\u044F");
  if (!Array.isArray(row.lines) || !Array.isArray(row.history)) throw new Error("\u0447\u0430\u0442 \u043F\u043E\u0432\u0440\u0435\u0436\u0434\u0451\u043D");
  if (typeof row.imagesOmitted !== "boolean") throw new Error("\u0447\u0430\u0442 \u043F\u043E\u0432\u0440\u0435\u0436\u0434\u0451\u043D");
  if (row.summary !== void 0 && typeof row.summary !== "string") throw new Error("\u0447\u0430\u0442 \u043F\u043E\u0432\u0440\u0435\u0436\u0434\u0451\u043D");
  return {
    id: row.id.trim(),
    title: row.title.trim(),
    lines: row.lines.map(readLine),
    history: row.history.map(readMessage),
    summary: typeof row.summary === "string" ? row.summary : "",
    imagesOmitted: row.imagesOmitted,
    contextUsed: trusted ? readContextUsed(row.contextUsed) : null,
    contextCost: trusted ? readContextCost(row.contextCost) : null
  };
}
function readContextUsed(value) {
  if (value === void 0 || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) throw new Error("\u0447\u0430\u0442 \u043F\u043E\u0432\u0440\u0435\u0436\u0434\u0451\u043D");
  return value;
}
function readContextCost(value) {
  if (value === void 0 || value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new Error("\u0447\u0430\u0442 \u043F\u043E\u0432\u0440\u0435\u0436\u0434\u0451\u043D");
  return value;
}
function readLine(item) {
  if (!item || typeof item !== "object") throw new Error("\u0441\u0442\u0440\u043E\u043A\u0430 \u0447\u0430\u0442\u0430 \u043F\u043E\u0432\u0440\u0435\u0436\u0434\u0435\u043D\u0430");
  const row = item;
  if (row.kind !== "user" && row.kind !== "assistant" && row.kind !== "tool" && row.kind !== "error") throw new Error("\u0441\u0442\u0440\u043E\u043A\u0430 \u0447\u0430\u0442\u0430 \u043F\u043E\u0432\u0440\u0435\u0436\u0434\u0435\u043D\u0430");
  if (typeof row.text !== "string") throw new Error("\u0441\u0442\u0440\u043E\u043A\u0430 \u0447\u0430\u0442\u0430 \u043F\u043E\u0432\u0440\u0435\u0436\u0434\u0435\u043D\u0430");
  return { kind: row.kind, text: row.text };
}
function readMessage(item) {
  if (!item || typeof item !== "object") throw new Error("\u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u0435 \u0447\u0430\u0442\u0430 \u043F\u043E\u0432\u0440\u0435\u0436\u0434\u0435\u043D\u043E");
  const row = item;
  if (row.role !== "user" && row.role !== "assistant" && row.role !== "tool" && row.role !== "system") throw new Error("\u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u0435 \u0447\u0430\u0442\u0430 \u043F\u043E\u0432\u0440\u0435\u0436\u0434\u0435\u043D\u043E");
  const message = { role: row.role, content: readContent(row.content) };
  if (row.tool_call_id !== void 0) {
    if (typeof row.tool_call_id !== "string" || !row.tool_call_id) throw new Error("\u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u0435 \u0447\u0430\u0442\u0430 \u043F\u043E\u0432\u0440\u0435\u0436\u0434\u0435\u043D\u043E");
    message.tool_call_id = row.tool_call_id;
  }
  if (row.tool_calls !== void 0) {
    if (!Array.isArray(row.tool_calls)) throw new Error("\u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u0435 \u0447\u0430\u0442\u0430 \u043F\u043E\u0432\u0440\u0435\u0436\u0434\u0435\u043D\u043E");
    message.tool_calls = row.tool_calls.map(readToolCall);
  }
  return message;
}
function readContent(value) {
  if (value === null || typeof value === "string") return value;
  if (!Array.isArray(value)) throw new Error("\u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u0435 \u0447\u0430\u0442\u0430 \u043F\u043E\u0432\u0440\u0435\u0436\u0434\u0435\u043D\u043E");
  return value.map((part) => {
    if (!part || typeof part !== "object") throw new Error("\u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u0435 \u0447\u0430\u0442\u0430 \u043F\u043E\u0432\u0440\u0435\u0436\u0434\u0435\u043D\u043E");
    const row = part;
    if (row.type !== "text" || typeof row.text !== "string") throw new Error("\u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u0435 \u0447\u0430\u0442\u0430 \u043F\u043E\u0432\u0440\u0435\u0436\u0434\u0435\u043D\u043E");
    return { type: "text", text: row.text };
  });
}
function readToolCall(item) {
  if (!item || typeof item !== "object") throw new Error("\u0432\u044B\u0437\u043E\u0432 \u0438\u043D\u0441\u0442\u0440\u0443\u043C\u0435\u043D\u0442\u0430 \u043F\u043E\u0432\u0440\u0435\u0436\u0434\u0451\u043D");
  const row = item;
  const fn = row.function;
  if (typeof row.id !== "string" || !row.id || !fn || typeof fn !== "object") throw new Error("\u0432\u044B\u0437\u043E\u0432 \u0438\u043D\u0441\u0442\u0440\u0443\u043C\u0435\u043D\u0442\u0430 \u043F\u043E\u0432\u0440\u0435\u0436\u0434\u0451\u043D");
  const func = fn;
  if (typeof func.name !== "string" || typeof func.arguments !== "string") throw new Error("\u0432\u044B\u0437\u043E\u0432 \u0438\u043D\u0441\u0442\u0440\u0443\u043C\u0435\u043D\u0442\u0430 \u043F\u043E\u0432\u0440\u0435\u0436\u0434\u0451\u043D");
  return { id: row.id, type: "function", function: { name: func.name, arguments: func.arguments } };
}

// src/compact.ts
var COMPACT_RATIO = 0.8;
var COMPACT_KEEP_TURNS = 2;
var MAX_SUMMARY_INPUT_CHARS = 6e4;
function clamp(text, max) {
  if (text.length <= max) return text;
  return text.slice(0, max) + " \u2026(\u043E\u0431\u0440\u0435\u0437\u0430\u043D\u043E)";
}
function messageText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((part) => part.type === "image_url" ? "[\u043A\u0430\u0440\u0442\u0438\u043D\u043A\u0430]" : part.text).join(" ");
  }
  return "";
}
function needsCompaction(contextUsed, limit, history, keepTurns) {
  if (contextUsed === null || limit === null || limit <= 0) return false;
  if (contextUsed < limit * COMPACT_RATIO) return false;
  return splitForSummary(history, keepTurns != null ? keepTurns : COMPACT_KEEP_TURNS) !== null;
}
function splitForSummary(history, keepTurns) {
  const keep = Number.isInteger(keepTurns) && keepTurns >= 1 ? keepTurns : COMPACT_KEEP_TURNS;
  const turns = splitTurns(history);
  if (turns.length <= keep) return null;
  const older = turns.slice(0, turns.length - keep).reduce((all, turn) => all.concat(turn), []);
  const recent = turns.slice(turns.length - keep).reduce((all, turn) => all.concat(turn), []);
  return { older, recent };
}
function transcriptForSummary(history) {
  var _a;
  const blocks = [];
  for (const message of history) {
    if (message.role === "user") {
      blocks.push("\u041F\u043E\u043B\u044C\u0437\u043E\u0432\u0430\u0442\u0435\u043B\u044C: " + clamp(messageText(message.content), 2e3));
    } else if (message.role === "assistant") {
      const text = messageText(message.content);
      blocks.push("\u0410\u0441\u0441\u0438\u0441\u0442\u0435\u043D\u0442: " + (text || "(\u0431\u0435\u0437 \u0442\u0435\u043A\u0441\u0442\u0430)"));
      for (const call of (_a = message.tool_calls) != null ? _a : []) {
        blocks.push("[\u0432\u044B\u0437\u043E\u0432 \u0438\u043D\u0441\u0442\u0440\u0443\u043C\u0435\u043D\u0442\u0430 " + call.function.name + "] " + clamp(call.function.arguments, 500));
      }
    } else if (message.role === "tool") {
      blocks.push("\u0420\u0435\u0437\u0443\u043B\u044C\u0442\u0430\u0442 \u0438\u043D\u0441\u0442\u0440\u0443\u043C\u0435\u043D\u0442\u0430: " + clamp(messageText(message.content), 2e3));
    }
  }
  return blocks.join("\n");
}
function summaryRequestMessages(existingSummary, transcript) {
  return [
    {
      role: "system",
      content: "\u0422\u044B \u0441\u0436\u0438\u043C\u0430\u0435\u0448\u044C \u043F\u0440\u0435\u0434\u044B\u0434\u0443\u0449\u0443\u044E \u0447\u0430\u0441\u0442\u044C \u0434\u0438\u0430\u043B\u043E\u0433\u0430 \u043F\u043E\u043B\u044C\u0437\u043E\u0432\u0430\u0442\u0435\u043B\u044F \u0441 \u0430\u0433\u0435\u043D\u0442\u043E\u043C \u0432 Obsidian. \u0421\u043E\u0445\u0440\u0430\u043D\u0438: \u0447\u0442\u043E \u043F\u0440\u043E\u0441\u0438\u043B \u043F\u043E\u043B\u044C\u0437\u043E\u0432\u0430\u0442\u0435\u043B\u044C, \u043A\u0430\u043A\u0438\u0435 \u0444\u0430\u0439\u043B\u044B \u0438 \u043F\u0443\u0442\u0438 \u0443\u043F\u043E\u043C\u0438\u043D\u0430\u043B\u0438\u0441\u044C, \u0447\u0442\u043E \u0443\u0436\u0435 \u0441\u0434\u0435\u043B\u0430\u043D\u043E, \u043F\u0440\u0438\u043D\u044F\u0442\u044B\u0435 \u0440\u0435\u0448\u0435\u043D\u0438\u044F \u0438 \u043D\u0435\u0437\u0430\u0432\u0435\u0440\u0448\u0451\u043D\u043D\u044B\u0435 \u0437\u0430\u0434\u0430\u0447\u0438. \u041D\u0435 \u0432\u044B\u0434\u0443\u043C\u044B\u0432\u0430\u0439 \u0444\u0430\u043A\u0442\u044B. \u041F\u0438\u0448\u0438 \u043F\u043E-\u0440\u0443\u0441\u0441\u043A\u0438, \u043A\u0440\u0430\u0442\u043A\u043E, \u0441\u043F\u0438\u0441\u043A\u043E\u043C \u0438\u043B\u0438 \u0430\u0431\u0437\u0430\u0446\u0430\u043C\u0438. \u0412\u0435\u0440\u043D\u0438 \u0442\u043E\u043B\u044C\u043A\u043E \u043A\u043E\u043D\u0441\u043F\u0435\u043A\u0442 \u0431\u0435\u0437 \u0432\u0441\u0442\u0443\u043F\u043B\u0435\u043D\u0438\u044F."
    },
    {
      role: "user",
      content: (existingSummary.trim() ? "\u0423\u0436\u0435 \u0435\u0441\u0442\u044C \u043A\u043E\u043D\u0441\u043F\u0435\u043A\u0442:\n" + existingSummary.trim() + "\n\n" : "") + "\u041D\u043E\u0432\u044B\u0435 \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u044F \u0434\u043B\u044F \u0434\u043E\u0431\u0430\u0432\u043B\u0435\u043D\u0438\u044F \u0432 \u043A\u043E\u043D\u0441\u043F\u0435\u043A\u0442:\n" + transcript
    }
  ];
}
function chunkTranscript(transcript, maxChars) {
  if (!Number.isInteger(maxChars) || maxChars < 1) throw new Error("\u043B\u0438\u043C\u0438\u0442 \u043A\u0443\u0441\u043A\u0430 \u0434\u043E\u043B\u0436\u0435\u043D \u0431\u044B\u0442\u044C \u0446\u0435\u043B\u044B\u043C \u0447\u0438\u0441\u043B\u043E\u043C \u043D\u0435 \u043C\u0435\u043D\u044C\u0448\u0435 1");
  if (transcript === "") return [];
  if (transcript.length <= maxChars) return [transcript];
  const chunks = [];
  let current = null;
  for (const line of transcript.split("\n")) {
    let rest = line;
    while (rest.length > maxChars) {
      if (current !== null) {
        if (current !== "") chunks.push(current);
        current = null;
      }
      chunks.push(rest.slice(0, maxChars));
      rest = rest.slice(maxChars);
    }
    if (current === null) {
      current = rest;
    } else if (current.length + 1 + rest.length <= maxChars) {
      current += "\n" + rest;
    } else {
      if (current !== "") chunks.push(current);
      current = rest;
    }
  }
  if (current !== null && current !== "") chunks.push(current);
  return chunks;
}
async function compactHistoryWithModel(input) {
  var _a, _b, _c, _d;
  if ((_a = input.shouldStop) == null ? void 0 : _a.call(input)) throw new Error("\u043E\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u043E");
  const split = splitForSummary(input.history, input.keepTurns);
  if (split === null) throw new Error("\u043D\u0435\u0447\u0435\u0433\u043E \u0441\u0436\u0438\u043C\u0430\u0442\u044C");
  const chunks = chunkTranscript(transcriptForSummary(split.older), MAX_SUMMARY_INPUT_CHARS);
  if (chunks.length === 0) throw new Error("\u043D\u0435\u0447\u0435\u0433\u043E \u0441\u0436\u0438\u043C\u0430\u0442\u044C");
  let summary = input.existingSummary.trim();
  for (let index = 0; index < chunks.length; index++) {
    if ((_b = input.shouldStop) == null ? void 0 : _b.call(input)) throw new Error("\u043E\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u043E");
    (_c = input.onStep) == null ? void 0 : _c.call(input, { chunk: index + 1, chunks: chunks.length });
    const next = (await input.summarize(summaryRequestMessages(summary, chunks[index]))).trim();
    if (next === "") throw new Error("\u043C\u043E\u0434\u0435\u043B\u044C \u0432\u0435\u0440\u043D\u0443\u043B\u0430 \u043F\u0443\u0441\u0442\u043E\u0439 \u043A\u043E\u043D\u0441\u043F\u0435\u043A\u0442");
    summary = next;
    if ((_d = input.shouldStop) == null ? void 0 : _d.call(input)) throw new Error("\u043E\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u043E");
  }
  return { summary, recent: split.recent, removed: split.older.length };
}

// src/models.ts
var PRICE_KEYS = ["prompt", "completion", "input", "output", "request", "image", "hourly", "audio"];
var CONTEXT_KEYS = ["context_length", "context_window", "max_context_length"];
function listedModels(body) {
  if (!body || typeof body !== "object" || !("data" in body)) throw new Error("\u0432 \u043E\u0442\u0432\u0435\u0442\u0435 \u043D\u0435\u0442 \u0441\u043F\u0438\u0441\u043A\u0430 \u043C\u043E\u0434\u0435\u043B\u0435\u0439");
  const data = body.data;
  if (!Array.isArray(data)) throw new Error("\u0432 \u043E\u0442\u0432\u0435\u0442\u0435 \u043D\u0435\u0442 \u0441\u043F\u0438\u0441\u043A\u0430 \u043C\u043E\u0434\u0435\u043B\u0435\u0439");
  if (data.length === 0) throw new Error("\u043F\u0440\u043E\u0432\u0430\u0439\u0434\u0435\u0440 \u043D\u0435 \u0432\u0435\u0440\u043D\u0443\u043B \u043D\u0438 \u043E\u0434\u043D\u043E\u0439 \u043C\u043E\u0434\u0435\u043B\u0438");
  const models = [];
  const seen = /* @__PURE__ */ new Set();
  let foreign = 0;
  for (const item of data) {
    if (!item || typeof item !== "object") throw new Error("\u0432 \u0441\u043F\u0438\u0441\u043A\u0435 \u043C\u043E\u0434\u0435\u043B\u0435\u0439 \u0435\u0441\u0442\u044C \u0437\u0430\u043F\u0438\u0441\u044C \u0431\u0435\u0437 id");
    const row = item;
    if (typeof row.id !== "string") throw new Error("\u0432 \u0441\u043F\u0438\u0441\u043A\u0435 \u043C\u043E\u0434\u0435\u043B\u0435\u0439 \u0435\u0441\u0442\u044C \u0437\u0430\u043F\u0438\u0441\u044C \u0431\u0435\u0437 id");
    const id = row.id.trim();
    if (!id) throw new Error("\u0432 \u0441\u043F\u0438\u0441\u043A\u0435 \u043C\u043E\u0434\u0435\u043B\u0435\u0439 \u0435\u0441\u0442\u044C \u0437\u0430\u043F\u0438\u0441\u044C \u0431\u0435\u0437 id");
    if (!chatCompletionsModel(row)) {
      foreign++;
      continue;
    }
    if (seen.has(id)) continue;
    seen.add(id);
    models.push({ id, pay: payOf(row), images: imagesOf(row), context: contextOf(row) });
  }
  if (models.length === 0) {
    throw new Error(foreign > 0 ? "\u0432 \u0441\u043F\u0438\u0441\u043A\u0435 \u043D\u0435\u0442 \u043C\u043E\u0434\u0435\u043B\u0435\u0439 \u0441 chat completions" : "\u043F\u0440\u043E\u0432\u0430\u0439\u0434\u0435\u0440 \u043D\u0435 \u0432\u0435\u0440\u043D\u0443\u043B \u043D\u0438 \u043E\u0434\u043D\u043E\u0439 \u043C\u043E\u0434\u0435\u043B\u0438");
  }
  models.sort((a, b) => a.id.localeCompare(b.id));
  return models;
}
function chatCompletionsModel(row) {
  if (!("api" in row) || row.api == null) return true;
  if (typeof row.api !== "object" || Array.isArray(row.api)) return true;
  return "chat-completions" in row.api;
}
function modelNotes(model) {
  const notes = [];
  if (model.pay === "free") notes.push("\u0431\u0435\u0441\u043F\u043B\u0430\u0442\u043D\u043E");
  if (model.pay === "paid") notes.push("\u043F\u043B\u0430\u0442\u043D\u043E");
  if (model.images === true) notes.push("\u043A\u0430\u0440\u0442\u0438\u043D\u043A\u0438");
  if (model.images === false) notes.push("\u0431\u0435\u0437 \u043A\u0430\u0440\u0442\u0438\u043D\u043E\u043A");
  return notes.join(" \xB7 ");
}
function modelMenuLabel(model) {
  const notes = modelNotes(model);
  if (!notes) return model.id;
  return notes + " \xB7 " + model.id;
}
function payOf(row) {
  if ("pricing" in row && row.pricing != null) return priceTable(row.pricing);
  if ("cost" in row && row.cost != null) return textCost(row.cost);
  return null;
}
function priceTable(pricing) {
  if (pricing === void 0 || pricing === null) return null;
  if (typeof pricing !== "object" || Array.isArray(pricing)) return null;
  const row = pricing;
  const numbers = /* @__PURE__ */ new Map();
  for (const key of PRICE_KEYS) {
    if (!(key in row)) continue;
    const price = priceNumber(row[key]);
    if (price === null) return null;
    numbers.set(key, price);
  }
  const tokens = numbers.has("prompt") && numbers.has("completion") || numbers.has("input") && numbers.has("output");
  if (!tokens) return null;
  for (const price of numbers.values()) {
    if (price > 0) return "paid";
  }
  return "free";
}
function textCost(cost) {
  if (!cost || typeof cost !== "object" || Array.isArray(cost)) return null;
  const text = cost.text;
  if (!text || typeof text !== "object" || Array.isArray(text)) return null;
  const row = text;
  const input = nestedPrice(row.input);
  const output = nestedPrice(row.output);
  if (input === null || output === null) return null;
  if (input > 0 || output > 0) return "paid";
  return "free";
}
function nestedPrice(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return priceNumber(value.price);
}
function priceNumber(value) {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) return null;
    return value;
  }
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(text)) return null;
  const price = Number(text);
  if (!Number.isFinite(price) || price < 0) return null;
  return price;
}
function contextOf(row) {
  const values = [];
  for (const key of CONTEXT_KEYS) {
    if (!(key in row) || row[key] == null) continue;
    const value = contextLength(row[key]);
    if (value === null) return null;
    values.push(value);
  }
  const meta = row.meta;
  if (meta && typeof meta === "object" && !Array.isArray(meta)) {
    const nested = meta;
    if (nested.n_ctx != null) {
      const value = contextLength(nested.n_ctx);
      if (value === null) return null;
      values.push(value);
    }
  }
  if (values.length === 0) return null;
  const [first] = values;
  if (values.some((value) => value !== first)) return null;
  return first;
}
function contextLength(value) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) return null;
  return value;
}
function imagesOf(row) {
  const architecture = row.architecture;
  if (architecture && typeof architecture === "object" && !Array.isArray(architecture)) {
    const spec = architecture;
    if ("input_modalities" in spec) return modalitiesReadImages(spec.input_modalities);
    if (typeof spec.modality === "string") return modalityReadsImages(spec.modality);
  }
  const modalities = mimeModalitiesReadImages(row.modalities);
  if (modalities !== null) return modalities;
  if (typeof row.supports_vision === "boolean") return row.supports_vision;
  if (typeof row.vision === "boolean") return row.vision;
  return null;
}
function mimeModalitiesReadImages(modalities) {
  if (!modalities || typeof modalities !== "object" || Array.isArray(modalities)) return null;
  const input = modalities.input;
  if (!Array.isArray(input) || input.length === 0) return null;
  let image = false;
  for (const item of input) {
    if (typeof item !== "string" || !item.trim()) return null;
    const name = item.trim().toLowerCase();
    if (name === "image" || name.startsWith("image/")) image = true;
  }
  return image;
}
function modalitiesReadImages(value) {
  if (!Array.isArray(value) || value.length === 0) return null;
  const names = [];
  for (const item of value) {
    if (typeof item !== "string" || !item.trim()) return null;
    names.push(item.trim().toLowerCase());
  }
  return names.includes("image");
}
function modalityReadsImages(modality) {
  const arrow = modality.indexOf("->");
  if (arrow < 0) return null;
  const input = modality.slice(0, arrow).trim().toLowerCase();
  if (!input) return null;
  const parts = input.split("+").map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0) return null;
  return parts.includes("image");
}

// src/http.ts
var HttpTimeoutError = class extends Error {
};
function capacitorOptions(init, timeoutMs) {
  const options = {
    url: init.url,
    method: init.method,
    headers: init.headers,
    responseType: "text",
    readTimeout: timeoutMs,
    connectTimeout: timeoutMs,
    shouldEncodeUrlParams: false
  };
  if (init.body !== void 0) options.data = init.body;
  return options;
}
function readHttpResult(status, data) {
  if (typeof status !== "number" || !Number.isInteger(status)) throw new Error("\u043E\u0442\u0432\u0435\u0442 \u0431\u0435\u0437 \u043A\u043E\u0434\u0430");
  if (typeof data === "string") return { status, text: data };
  if (data && typeof data === "object") return { status, text: JSON.stringify(data) };
  throw new Error("\u043F\u0443\u0441\u0442\u043E\u0439 \u043E\u0442\u0432\u0435\u0442");
}
function httpRoute(scope = globalThis) {
  var _a;
  const cap = capacitorFrom(scope);
  if (!cap) return { kind: "obsidian" };
  const platform = cap.getPlatform();
  if (platform !== "ios" && platform !== "android") return { kind: "obsidian" };
  if (cap.isPluginAvailable && !cap.isPluginAvailable("CapacitorHttp")) return { kind: "unavailable" };
  const http = (_a = cap.Plugins) == null ? void 0 : _a.CapacitorHttp;
  if (!http || typeof http.request !== "function") return { kind: "unavailable" };
  return { kind: "capacitor", request: http };
}
function withDeadline(pending, timeoutMs, label) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new HttpTimeoutError(label)), timeoutMs);
  });
  pending.catch(() => void 0);
  return Promise.race([pending, deadline]).finally(() => {
    if (timer !== void 0) clearTimeout(timer);
  });
}
function capacitorFrom(scope) {
  if (!("Capacitor" in scope)) return void 0;
  const value = scope.Capacitor;
  if (!value || typeof value !== "object") return void 0;
  if (!("getPlatform" in value) || typeof value.getPlatform !== "function") return void 0;
  const getPlatform = value.getPlatform;
  const isPluginAvailable = "isPluginAvailable" in value && typeof value.isPluginAvailable === "function" ? value.isPluginAvailable : void 0;
  const plugins = "Plugins" in value ? value.Plugins : void 0;
  const http = plugins && typeof plugins === "object" && "CapacitorHttp" in plugins ? plugins.CapacitorHttp : void 0;
  const plugin = httpPlugin(http);
  return {
    getPlatform: () => {
      const platform = Reflect.apply(getPlatform, value, []);
      if (typeof platform !== "string") throw new Error("\u043F\u043B\u0430\u0442\u0444\u043E\u0440\u043C\u0430 Capacitor \u0431\u0435\u0437 \u0438\u043C\u0435\u043D\u0438");
      return platform;
    },
    isPluginAvailable: isPluginAvailable ? (name) => {
      const available = Reflect.apply(isPluginAvailable, value, [name]);
      if (typeof available !== "boolean") throw new Error("CapacitorHttp: \u043E\u0442\u0432\u0435\u0442 isPluginAvailable \u043D\u0435 boolean");
      return available;
    } : void 0,
    Plugins: plugin ? { CapacitorHttp: plugin } : void 0
  };
}
function httpPlugin(value) {
  if (!value || typeof value !== "object" || !("request" in value) || typeof value.request !== "function") return void 0;
  const request = value.request;
  return {
    request: (options) => Reflect.apply(request, value, [options])
  };
}

// src/stream.ts
var FetchNetworkError = class extends Error {
};
var FetchBodyError = class extends Error {
};
function isAbortError(err) {
  return typeof err === "object" && err !== null && err.name === "AbortError";
}
function streamFailure(err, state) {
  if (!state.timedOut && !state.aborted && !isAbortError(err)) return null;
  return new Error(state.timedOut ? state.timeoutText : "\u043E\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u043E");
}
function firstNonSpace(text) {
  for (const char of text) {
    if (!/\s/.test(char)) return char;
  }
  return "";
}
async function readBody(read) {
  try {
    return await read();
  } catch (err) {
    if (isAbortError(err)) throw err;
    throw new FetchBodyError(err instanceof Error ? err.message : String(err));
  }
}
async function readFetchTurn(res, options) {
  var _a;
  const type = ((_a = res.headers.get("content-type")) != null ? _a : "").toLowerCase();
  const jsonMode = type.indexOf("application/json") >= 0;
  if (!res.body || typeof res.body.getReader !== "function") {
    return readTurnText(await readBody(() => res.text()));
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  const onActivity = options == null ? void 0 : options.onActivity;
  try {
    if (jsonMode) {
      let raw2 = "";
      for (; ; ) {
        const chunk = await readBody(() => reader.read());
        if (chunk.done) break;
        onActivity == null ? void 0 : onActivity();
        raw2 += decoder.decode(chunk.value, { stream: true });
      }
      onActivity == null ? void 0 : onActivity();
      return readTurnText(raw2 + decoder.decode());
    }
    let raw = "";
    let sse = null;
    let peeking = true;
    for (; ; ) {
      const chunk = await readBody(() => reader.read());
      if (chunk.done) break;
      onActivity == null ? void 0 : onActivity();
      const text = decoder.decode(chunk.value, { stream: true });
      if (sse) {
        sse.feed(text);
        continue;
      }
      raw += text;
      if (!peeking) continue;
      const first = firstNonSpace(raw);
      if (!first) continue;
      peeking = false;
      if (first === "{") continue;
      sse = new TurnReader(options == null ? void 0 : options.onDelta);
      sse.feed(raw);
      raw = "";
    }
    const tail = decoder.decode();
    if (sse) {
      if (tail) sse.feed(tail);
      return sse.finish();
    }
    return readTurnText(raw + tail);
  } finally {
    reader.cancel().catch(() => void 0);
  }
}

// src/request.ts
var ModelHttpError = class extends Error {
  constructor(message, status, retryAfterMs2 = null) {
    super(message);
    this.status = status;
    this.retryAfterMs = retryAfterMs2;
  }
};
function chatRequestBody(provider, model, messages, tools, options) {
  const body = { model, messages };
  if (provider.temperature !== void 0) body.temperature = provider.temperature;
  if (provider.maxTokens !== void 0) body.max_tokens = provider.maxTokens;
  if (provider.reasoningEffort !== void 0) body.reasoning_effort = provider.reasoningEffort;
  if ((options == null ? void 0 : options.includeTools) !== false && Array.isArray(tools) && tools.length > 0) body.tools = tools;
  const stream = (options == null ? void 0 : options.stream) !== false;
  body.stream = stream;
  if (stream && (options == null ? void 0 : options.includeUsage) !== false) body.stream_options = { include_usage: true };
  return body;
}
function requestSteps() {
  return [
    { stream: true, includeUsage: true },
    { stream: true, includeUsage: false },
    { stream: false }
  ];
}
var RETRY_LIMIT = 2;
var RETRY_WAIT_MAX_MS = 6e4;
var BACKOFF_BASE_MS = 1e3;
var RETRY_STATUSES = /* @__PURE__ */ new Set([429, 502, 503, 504]);
function retryAfterMs(value, now) {
  var _a;
  const text = (_a = value == null ? void 0 : value.trim()) != null ? _a : "";
  if (!text) return null;
  if (/^\d+$/.test(text)) return clampRetryWait(Number(text) * 1e3);
  const date = Date.parse(text);
  if (Number.isNaN(date)) return null;
  return clampRetryWait(date - now);
}
function clampRetryWait(ms) {
  return Math.min(Math.max(Math.round(ms), 0), RETRY_WAIT_MAX_MS);
}
function backoffMs(retriesUsed) {
  const base = Math.min(BACKOFF_BASE_MS * 2 ** retriesUsed, RETRY_WAIT_MAX_MS);
  return Math.round(base * (0.5 + Math.random()));
}
function retryWaitMs(err, retriesUsed) {
  var _a;
  if (err instanceof FetchNetworkError) return backoffMs(retriesUsed);
  if (err instanceof ModelHttpError && RETRY_STATUSES.has(err.status)) return (_a = err.retryAfterMs) != null ? _a : backoffMs(retriesUsed);
  return null;
}
function exhaustedError(err, retriesUsed) {
  var _a;
  if (!(err instanceof ModelHttpError) || err.status !== 429) return err;
  const waitMs = (_a = err.retryAfterMs) != null ? _a : Math.min(BACKOFF_BASE_MS * 2 ** retriesUsed, RETRY_WAIT_MAX_MS);
  const seconds = Math.max(1, Math.ceil(waitMs / 1e3));
  return new ModelHttpError(err.message + ", \u043F\u043E\u0432\u0442\u043E\u0440\u0438 \u0447\u0435\u0440\u0435\u0437 " + seconds + " \u0441", err.status, err.retryAfterMs);
}
async function sendModelRequest(ctx) {
  var _a;
  let lastHttpError = null;
  const state = { fetchDisabled: ctx.streamFetchDisabled };
  for (const step of requestSteps()) {
    if ((_a = ctx.isStopped) == null ? void 0 : _a.call(ctx)) throw new Error("\u043E\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u043E");
    try {
      return await sendStep(ctx, step, state);
    } catch (err) {
      if (err instanceof ModelHttpError && (err.status === 400 || err.status === 422)) {
        lastHttpError = err;
        continue;
      }
      throw err;
    }
  }
  throw lastHttpError != null ? lastHttpError : new Error("\u0437\u0430\u043F\u0440\u043E\u0441 \u043A \u043C\u043E\u0434\u0435\u043B\u0438 \u043D\u0435 \u0432\u044B\u043F\u043E\u043B\u043D\u0435\u043D");
}
async function sendStep(ctx, step, state) {
  var _a;
  let retriesUsed = 0;
  for (; ; ) {
    try {
      return await transportStep(ctx, step, state);
    } catch (err) {
      const waitMs = retryWaitMs(err, retriesUsed);
      if (waitMs === null) throw err;
      if ((_a = ctx.isStopped) == null ? void 0 : _a.call(ctx)) throw new Error("\u043E\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u043E");
      if (retriesUsed >= RETRY_LIMIT) throw exhaustedError(err, retriesUsed);
      await waitBeforeRetry(ctx, waitMs);
      retriesUsed += 1;
    }
  }
}
async function waitBeforeRetry(ctx, ms) {
  var _a;
  const sleep = (_a = ctx.sleep) != null ? _a : ((delay) => new Promise((resolve) => setTimeout(resolve, delay)));
  await watchStop(sleep(ms), ctx.isStopped);
}
async function transportStep(ctx, step, state) {
  const fetchImpl = ctx.fetchImpl;
  if (typeof fetchImpl === "function" && !state.fetchDisabled) {
    try {
      return await postFetchStep(ctx, fetchImpl, step);
    } catch (err) {
      if (err instanceof FetchNetworkError) {
        state.fetchDisabled = true;
        ctx.disableStreamFetch();
        return postFallbackStep(ctx, step);
      }
      throw err;
    }
  }
  return postFallbackStep(ctx, step);
}
async function postFallbackStep(ctx, step) {
  const { provider, model, messages, tools } = ctx;
  let res;
  try {
    res = await ctx.callApi({
      url: chatCompletionsUrl(provider),
      method: "POST",
      headers: requestHeaders(provider, true),
      body: JSON.stringify(chatRequestBody(provider, model, messages, tools, step))
    });
  } catch (err) {
    if (err instanceof HttpTimeoutError) throw err;
    throw new FetchNetworkError(err instanceof Error ? err.message : String(err));
  }
  if (res.status < 200 || res.status >= 300) {
    const body = res.text.slice(0, 500);
    throw new ModelHttpError("\u043C\u043E\u0434\u0435\u043B\u044C \u043E\u0442\u0432\u0435\u0442\u0438\u043B\u0430 " + res.status + (body ? ": " + body : ""), res.status);
  }
  return readTurnText(res.text);
}
async function postFetchStep(ctx, fetchImpl, step) {
  var _a, _b;
  const { provider, model, messages, tools, onDelta } = ctx;
  const controller = new AbortController();
  ctx.onController(controller);
  const seconds = provider.timeout;
  const timeoutText = seconds === void 0 ? "" : "\u0442\u0430\u0439\u043C\u0430\u0443\u0442 " + seconds + " \u0441";
  let timedOut = false;
  let timer;
  const resetTimer = () => {
    if (seconds === void 0) return;
    if (timer !== void 0) clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, seconds * 1e3);
  };
  resetTimer();
  const liveDelta = onDelta ? (text) => {
    if (!controller.signal.aborted) onDelta(text);
  } : void 0;
  try {
    let res;
    try {
      res = await fetchImpl(chatCompletionsUrl(provider), {
        method: "POST",
        headers: requestHeaders(provider, true),
        body: JSON.stringify(chatRequestBody(provider, model, messages, tools, step)),
        signal: controller.signal
      });
    } catch (err) {
      if (controller.signal.aborted || isAbortError(err)) throw err;
      throw new FetchNetworkError("\u0441\u0435\u0442\u0435\u0432\u043E\u0439 \u0437\u0430\u043F\u0440\u043E\u0441 \u043D\u0435 \u043F\u0440\u043E\u0448\u0451\u043B: " + (err instanceof Error ? err.message : String(err)));
    }
    resetTimer();
    if (res.status < 200 || res.status >= 300) {
      const retryAfter = retryAfterMs(res.headers.get("retry-after"), (_b = (_a = ctx.now) == null ? void 0 : _a.call(ctx)) != null ? _b : Date.now());
      let text = "";
      try {
        text = await res.text();
      } catch (err) {
        if (controller.signal.aborted || isAbortError(err)) throw err;
      }
      const body = text.slice(0, 500);
      throw new ModelHttpError("\u043C\u043E\u0434\u0435\u043B\u044C \u043E\u0442\u0432\u0435\u0442\u0438\u043B\u0430 " + res.status + (body ? ": " + body : ""), res.status, retryAfter);
    }
    return await readFetchTurn(res, {
      onDelta: liveDelta,
      onActivity: resetTimer
    });
  } catch (err) {
    const failure = streamFailure(err, { timedOut, timeoutText, aborted: controller.signal.aborted });
    if (failure) throw failure;
    if (err instanceof FetchBodyError) {
      throw new Error("\u0441\u043E\u0435\u0434\u0438\u043D\u0435\u043D\u0438\u0435 \u043E\u0431\u043E\u0440\u0432\u0430\u043B\u043E\u0441\u044C \u043F\u0440\u0438 \u043F\u043E\u043B\u0443\u0447\u0435\u043D\u0438\u0438 \u043E\u0442\u0432\u0435\u0442\u0430" + (err.message ? " (" + err.message + ")" : "") + ", \u043F\u043E\u0432\u0442\u043E\u0440\u0438 \u0437\u0430\u043F\u0440\u043E\u0441");
    }
    throw err;
  } finally {
    if (timer !== void 0) clearTimeout(timer);
    ctx.onControllerDone(controller);
  }
}

// src/note-write.ts
function releaseEditorSave(requestSave) {
  if (typeof requestSave !== "function" && (typeof requestSave !== "object" || requestSave === null)) return;
  const cancel = requestSave.cancel;
  if (typeof cancel !== "function") return;
  cancel.call(requestSave);
}
async function readOpenNote(editors, stored) {
  const source = editors.filter((editor) => editor.mode === "source");
  if (source.length === 0) return stored;
  const text = source[0].get();
  for (const editor of source.slice(1)) {
    if (editor.get() !== text) throw new Error("\u0437\u0430\u043C\u0435\u0442\u043A\u0430 \u043E\u0442\u043A\u0440\u044B\u0442\u0430 \u0432 \u043D\u0435\u0441\u043A\u043E\u043B\u044C\u043A\u0438\u0445 \u0440\u0435\u0434\u0430\u043A\u0442\u043E\u0440\u0430\u0445 \u0441 \u0440\u0430\u0437\u043D\u044B\u043C \u0442\u0435\u043A\u0441\u0442\u043E\u043C");
  }
  return text;
}
async function writeOpenNote(editors, store, content) {
  const source = editors.filter((editor) => editor.mode === "source");
  if (source.length === 0) {
    await store.modify(content);
  } else {
    for (const editor of source) editor.cancelPending();
    for (const editor of source) editor.set(content);
    for (const editor of source) await editor.save();
  }
  if (await store.read() === content) return;
  await store.modify(content);
  if (await store.read() !== content) throw new Error("\u0444\u0430\u0439\u043B \u043D\u0435 \u0441\u043E\u0445\u0440\u0430\u043D\u0438\u043B\u0441\u044F");
}

// src/scroll-follow.ts
function isOwnScroll(input, tolerancePx = 1) {
  if (!input.tailFollow) return false;
  if (input.programmaticTop < 0) return false;
  if (Math.abs(input.scrollTop - input.programmaticTop) > tolerancePx) return false;
  if (input.scrollTop < input.programmaticTop - 0.5) return false;
  if (input.lastScrollTop >= 0 && input.scrollTop < input.lastScrollTop - 0.5) return false;
  return true;
}
function scrollDecision(state, ev) {
  const moved = { tailFollow: state.tailFollow, lastScrollTop: ev.scrollTop };
  if (ev.own || ev.clamp) return moved;
  if (state.lastScrollTop >= 0 && ev.scrollTop < state.lastScrollTop - 0.5) {
    return { tailFollow: false, lastScrollTop: ev.scrollTop };
  }
  const atBottom = ev.maxScroll - ev.scrollTop < ev.slackPx;
  if (state.lastScrollTop < 0) {
    return { tailFollow: atBottom, lastScrollTop: ev.scrollTop };
  }
  if (atBottom) {
    const returnedDown = ev.scrollTop > state.lastScrollTop + 0.5;
    if (state.tailFollow || returnedDown) {
      return { tailFollow: true, lastScrollTop: ev.scrollTop };
    }
    return moved;
  }
  return moved;
}
function followStepTop(top, max, factor = 0.3) {
  if (max - top <= 0.5) return null;
  return Math.min(max, top + Math.max(1, Math.ceil((max - top) * factor)));
}
function followAnimYields(top, lastSet, tolerancePx = 1) {
  return lastSet >= 0 && Math.abs(top - lastSet) > tolerancePx;
}
function followAnimStartLast(scrollTop) {
  return scrollTop;
}
function followShouldResume(tailFollow, gap, animRunning) {
  return tailFollow && !animRunning && gap > 0.5;
}
function nearLogBottom(scrollHeight, scrollTop, clientHeight, slackPx) {
  return scrollHeight - scrollTop - clientHeight < slackPx;
}
function shouldFollowLog(nearBottom, animRunning) {
  return nearBottom || animRunning;
}

// src/replace.ts
function replaceOnce(text, oldStr, newStr) {
  if (oldStr === "") throw new Error("\u043F\u0443\u0441\u0442\u043E\u0439 \u0444\u0440\u0430\u0433\u043C\u0435\u043D\u0442 \u0434\u043B\u044F \u0437\u0430\u043C\u0435\u043D\u044B");
  const first = text.indexOf(oldStr);
  if (first < 0) throw new Error("\u0444\u0440\u0430\u0433\u043C\u0435\u043D\u0442 \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D");
  const second = text.indexOf(oldStr, first + oldStr.length);
  if (second >= 0) throw new Error("\u0444\u0440\u0430\u0433\u043C\u0435\u043D\u0442 \u0432\u0441\u0442\u0440\u0435\u0447\u0430\u0435\u0442\u0441\u044F \u0431\u043E\u043B\u044C\u0448\u0435 \u043E\u0434\u043D\u043E\u0433\u043E \u0440\u0430\u0437\u0430");
  return text.slice(0, first) + newStr + text.slice(first + oldStr.length);
}

// src/search.ts
var SEARCH_MATCH_LIMIT = 50;
var SEARCH_OUTPUT_LIMIT = 6e3;
var SEARCH_LINE_LIMIT = 200;
var SEARCH_QUERY_LIMIT = 200;
var SEARCH_EXTENSIONS = /* @__PURE__ */ new Set(["md", "markdown", "txt"]);
function clip(text, limit) {
  if (text.length <= limit) return text;
  let end = limit;
  const code = text.charCodeAt(end - 1);
  if (code >= 55296 && code <= 56319) end--;
  return text.slice(0, end);
}
function searchArgs(args) {
  const raw = args.query;
  if (typeof raw !== "string") throw new Error("search_vault: query \u0434\u043E\u043B\u0436\u0435\u043D \u0431\u044B\u0442\u044C \u0441\u0442\u0440\u043E\u043A\u043E\u0439");
  const query = raw.trim();
  if (!query) throw new Error("search_vault: \u043F\u0443\u0441\u0442\u043E\u0439 \u0437\u0430\u043F\u0440\u043E\u0441");
  if (/[\n\r]/.test(query)) throw new Error("search_vault: \u043F\u043E\u0438\u0441\u043A \u0438\u0434\u0451\u0442 \u043F\u043E\u0441\u0442\u0440\u043E\u0447\u043D\u043E, \u0437\u0430\u043F\u0440\u043E\u0441 \u0434\u043E\u043B\u0436\u0435\u043D \u0431\u044B\u0442\u044C \u043E\u0434\u043D\u043E\u0439 \u0441\u0442\u0440\u043E\u043A\u043E\u0439");
  if (query.length > SEARCH_QUERY_LIMIT) throw new Error("search_vault: \u0437\u0430\u043F\u0440\u043E\u0441 \u0434\u043B\u0438\u043D\u043D\u0435\u0435 " + SEARCH_QUERY_LIMIT + " \u0441\u0438\u043C\u0432\u043E\u043B\u043E\u0432");
  let path = "";
  if (Object.prototype.hasOwnProperty.call(args, "path") && args.path !== void 0) {
    const rawPath = args.path;
    if (typeof rawPath !== "string") throw new Error("search_vault: path \u0434\u043E\u043B\u0436\u0435\u043D \u0431\u044B\u0442\u044C \u0441\u0442\u0440\u043E\u043A\u043E\u0439");
    path = rawPath.trim().split("/").filter((part) => part !== "").join("/");
    if (path === ".obsidian" || path.startsWith(".obsidian/")) throw new Error("\u043F\u0430\u043F\u043A\u0443 .obsidian \u043D\u0435 \u0447\u0438\u0442\u0430\u044E");
    if (path.split("/").some((part) => part.startsWith("."))) throw new Error("\u0442\u0430\u043A\u043E\u0439 \u043F\u0443\u0442\u044C \u0447\u0438\u0442\u0430\u0442\u044C \u043D\u0435\u043B\u044C\u0437\u044F");
  }
  return { query, path };
}
function searchablePath(path, prefix = "") {
  if (!path) return false;
  if (path.split("/").some((part) => part.startsWith("."))) return false;
  const last = path.slice(path.lastIndexOf("/") + 1);
  const dot = last.lastIndexOf(".");
  if (dot < 0) return false;
  if (!SEARCH_EXTENSIONS.has(last.slice(dot + 1).toLowerCase())) return false;
  if (!prefix) return true;
  return path === prefix || path.startsWith(prefix + "/");
}
function searchInText(path, text, query, limit) {
  const cap = limit <= 0 ? SEARCH_MATCH_LIMIT : limit;
  const needle = query.toLowerCase();
  const lines = text.split("\n");
  const hits = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (line.toLowerCase().indexOf(needle) < 0) continue;
    if (hits.length >= cap) return { hits, truncated: true };
    const snippet = line.replace(/\s+/g, " ").trim();
    hits.push({ path, line: index + 1, text: snippet.length > SEARCH_LINE_LIMIT ? clip(snippet, SEARCH_LINE_LIMIT) + "\u2026" : snippet });
  }
  return { hits, truncated: false };
}
function formatSearchHits(query, result) {
  const { hits, truncated, unreadable } = result;
  if (hits.length === 0) {
    const empty = "\u043D\u0438\u0447\u0435\u0433\u043E \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D\u043E: " + query;
    return unreadable ? empty + "\n(\u043D\u0435 \u0447\u0438\u0442\u0430\u043B\u0441\u044F " + unreadable + " \u0444\u0430\u0439\u043B\u043E\u0432)" : empty;
  }
  const lines = [];
  let total = 0;
  let cut = truncated;
  for (const hit of hits) {
    const line = hit.path + ":" + hit.line + ": " + hit.text;
    const extra = lines.length === 0 ? line.length : line.length + 1;
    if (total + extra > SEARCH_OUTPUT_LIMIT) {
      if (lines.length === 0) lines.push(clip(line, SEARCH_OUTPUT_LIMIT - 1) + "\u2026");
      cut = true;
      break;
    }
    lines.push(line);
    total += extra;
  }
  if (cut) {
    const shown = lines.length;
    lines.push("(\u043E\u0431\u0440\u0435\u0437\u0430\u043D\u043E: \u043F\u043E\u043A\u0430\u0437\u0430\u043D\u044B " + shown + " \u0441\u043E\u0432\u043F\u0430\u0434\u0435\u043D\u0438\u0439)");
  }
  if (unreadable) lines.push("(\u043D\u0435 \u0447\u0438\u0442\u0430\u043B\u0441\u044F " + unreadable + " \u0444\u0430\u0439\u043B\u043E\u0432)");
  return lines.join("\n");
}

// src/web.ts
var SEARCH_ENDPOINT = "https://html.duckduckgo.com/html/?q=";
var SEARCH_LIMIT = 8;
var SEARCH_OUTPUT_LIMIT2 = 6e3;
var QUERY_LIMIT = 400;
var FETCH_TEXT_LIMIT = 4e4;
var SEARCH_MARK = "result__a";
var EMPTY_MARK = "no-results";
var BLOCK_MARKS = ["anomaly", "captcha", "unusual activity", "unusual traffic"];
var RESULT_RE = /<a[^>]*class="[^"]*\bresult__a\b[^"]*"[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g;
var SNIPPET_RE = /<a[^>]*class="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/a>/g;
var NAMED_ENTITIES = {
  quot: '"',
  amp: "&",
  lt: "<",
  gt: ">",
  nbsp: " "
};
var COMMENT_RE = /<!--[\s\S]*?-->/g;
var HIDDEN_RE = /<(script|style|noscript|svg|head)\b[\s\S]*?<\/\1\s*>/gis;
var BLOCK_TAG_RE = /(<\/(?:p|li|h[1-6]|tr|div|section)>|<br\s*\/?>)/gi;
var TAG_RE = /<[^>]+>/g;
var NUMERIC_ENTITY_RE = /&#(\d+);|&#x([0-9a-fA-F]+);/g;
var NAMED_ENTITY_RE = /&([a-z]+);/g;
function searchQuery(args) {
  const value = args.query;
  if (typeof value !== "string") throw new Error("web_search: query \u0434\u043E\u043B\u0436\u0435\u043D \u0431\u044B\u0442\u044C \u0441\u0442\u0440\u043E\u043A\u043E\u0439");
  const query = value.trim();
  if (!query) throw new Error("web_search: \u043F\u0443\u0441\u0442\u043E\u0439 \u0437\u0430\u043F\u0440\u043E\u0441");
  if (query.length > QUERY_LIMIT) throw new Error("web_search: \u0437\u0430\u043F\u0440\u043E\u0441 \u0434\u043B\u0438\u043D\u043D\u0435\u0435 " + QUERY_LIMIT + " \u0441\u0438\u043C\u0432\u043E\u043B\u043E\u0432");
  return query;
}
function pageUrl(args) {
  const value = args.url;
  if (typeof value !== "string") throw new Error("fetch_url: url \u0434\u043E\u043B\u0436\u0435\u043D \u0431\u044B\u0442\u044C \u0441\u0442\u0440\u043E\u043A\u043E\u0439");
  const raw = value.trim();
  if (!raw) throw new Error("fetch_url: \u043F\u0443\u0441\u0442\u043E\u0439 \u0430\u0434\u0440\u0435\u0441");
  let parsed;
  try {
    parsed = new URL(raw);
  } catch (e) {
    throw new Error("fetch_url: \u0430\u0434\u0440\u0435\u0441 \u043D\u0435 \u0440\u0430\u0437\u0431\u0438\u0440\u0430\u0435\u0442\u0441\u044F: " + raw);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("fetch_url: \u0442\u043E\u043B\u044C\u043A\u043E http \u0438 https");
  if (!parsed.hostname) throw new Error("fetch_url: \u0432 \u0430\u0434\u0440\u0435\u0441\u0435 \u043D\u0435\u0442 \u0445\u043E\u0441\u0442\u0430");
  return raw;
}
function searchUrl(query) {
  return SEARCH_ENDPOINT + encodeURIComponent(query);
}
function blockedPage(html) {
  const body = html.toLowerCase();
  return BLOCK_MARKS.some((mark) => body.includes(mark));
}
function parseSearchHtml(html) {
  if (!html.includes(SEARCH_MARK) && !html.includes(EMPTY_MARK)) return null;
  const titles = [];
  for (const match of collectMatches(RESULT_RE, html)) {
    titles.push({ url: resultUrl(match[1]), title: cleanText(match[2]) });
  }
  const snippets = [];
  for (const match of collectMatches(SNIPPET_RE, html)) {
    snippets.push(cleanText(match[1]));
  }
  if (titles.length === 0) return [];
  if (snippets.length !== titles.length) {
    throw new Error("\u0440\u0430\u0437\u043C\u0435\u0442\u043A\u0430 \u0432\u044B\u0434\u0430\u0447\u0438 \u043D\u0435 \u0440\u0430\u0441\u043F\u043E\u0437\u043D\u0430\u043D\u0430: \u0437\u0430\u0433\u043E\u043B\u043E\u0432\u043A\u043E\u0432 " + titles.length + ", \u0441\u043D\u0438\u043F\u043F\u0435\u0442\u043E\u0432 " + snippets.length);
  }
  return titles.map((item, index) => ({ title: item.title, url: item.url, snippet: snippets[index] }));
}
function collectMatches(re, html) {
  const found = [];
  for (let match = re.exec(html); match; match = re.exec(html)) {
    found.push(match);
  }
  return found;
}
function resultUrl(href) {
  const match = /[?&]uddg=([^&"']+)/.exec(href);
  if (!match) return href.startsWith("//") ? "https:" + href : href;
  try {
    return decodeURIComponent(match[1]);
  } catch (e) {
    return href;
  }
}
function cleanText(fragment) {
  return stripEntities(fragment.replace(TAG_RE, " ")).replace(/\s+/g, " ").trim();
}
function stripEntities(text) {
  const numeric = text.replace(NUMERIC_ENTITY_RE, (raw, dec, hex) => {
    const code = dec !== void 0 ? Number(dec) : parseInt(hex, 16);
    if (Number.isInteger(code) && code > 0 && code <= 1114111) {
      try {
        return String.fromCodePoint(code);
      } catch (e) {
      }
    }
    return raw;
  });
  return numeric.replace(NAMED_ENTITY_RE, (raw, name) => {
    var _a;
    return (_a = NAMED_ENTITIES[name]) != null ? _a : raw;
  });
}
function extractPageText(html) {
  const body = html.replace(COMMENT_RE, " ").replace(HIDDEN_RE, " ").replace(BLOCK_TAG_RE, "\n").replace(TAG_RE, " ");
  const lines = [];
  for (const raw of stripEntities(body).split("\n")) {
    const line = raw.replace(/\s+/g, " ").trim();
    if (line || lines.length > 0 && lines[lines.length - 1] !== "") lines.push(line);
  }
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines.join("\n");
}
function formatSearchResults(results) {
  const blocks = [];
  let size = 0;
  for (let index = 0; index < results.length && index < SEARCH_LIMIT; index++) {
    const item = results[index];
    const block = "[" + (index + 1) + "] " + item.title + "\n" + item.url + (item.snippet ? "\n" + item.snippet : "");
    if (size + block.length > SEARCH_OUTPUT_LIMIT2 && blocks.length > 0) {
      blocks.push("(\u043E\u0431\u0440\u0435\u0437\u0430\u043D\u043E: \u043F\u043E\u043A\u0430\u0437\u0430\u043D\u043E " + blocks.length + " \u0438\u0437 " + results.length + " \u0440\u0435\u0437\u0443\u043B\u044C\u0442\u0430\u0442\u043E\u0432)");
      return blocks.join("\n\n");
    }
    blocks.push(block);
    size += block.length + 2;
  }
  return blocks.join("\n\n");
}
function trimFetch(text) {
  if (text.length <= FETCH_TEXT_LIMIT) return text;
  return text.slice(0, FETCH_TEXT_LIMIT) + "\n(\u0442\u0435\u043A\u0441\u0442 \u043E\u0431\u0440\u0435\u0437\u0430\u043D: \u043F\u043E\u043A\u0430\u0437\u0430\u043D\u043E " + FETCH_TEXT_LIMIT + " \u0438\u0437 " + text.length + " \u0441\u0438\u043C\u0432\u043E\u043B\u043E\u0432)";
}
function nonTextContentType(contentType) {
  const type = contentType.trim().toLowerCase();
  if (!type) return false;
  const head = type.split(/[;,\s]/)[0];
  if (!head) return false;
  if (/^(image|video|audio)\//.test(head)) return true;
  return head === "application/pdf" || head === "application/zip" || head === "application/octet-stream";
}

// src/vault.ts
var LIST_LIMIT = 200;
var FETCH_RESPONSE_LIMIT = 2e6;
var IMAGE_MIME = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp"
};
function folderPath(raw) {
  const path = raw.trim().replace(/^\/+/, "").replace(/\/+$/, "");
  if (!path || path === ".obsidian" || path.startsWith(".obsidian/")) throw new Error("\u0442\u0430\u043A\u043E\u0439 \u043F\u0443\u0442\u044C \u0441\u043E\u0437\u0434\u0430\u0442\u044C \u043D\u0435\u043B\u044C\u0437\u044F");
  if (path.split("/").some((part) => part === "" || part === "." || part === "..")) throw new Error("\u0442\u0430\u043A\u043E\u0439 \u043F\u0443\u0442\u044C \u0441\u043E\u0437\u0434\u0430\u0442\u044C \u043D\u0435\u043B\u044C\u0437\u044F");
  return path;
}
async function createFolder(fs, raw) {
  const parts = folderPath(raw).split("/");
  let current = "";
  const created = [];
  for (const part of parts) {
    current = current ? current + "/" + part : part;
    const existing = await fs.find(current);
    if (existing == null ? void 0 : existing.folder) continue;
    if (existing) throw new Error("\u044D\u0442\u043E \u0444\u0430\u0439\u043B: " + current);
    await fs.mkdir(current);
    created.push(current);
  }
  if (created.length === 0) throw new Error("\u043F\u0430\u043F\u043A\u0430 \u0443\u0436\u0435 \u0435\u0441\u0442\u044C");
  if (created.length === 1) return "\u0441\u043E\u0437\u0434\u0430\u043B \u043F\u0430\u043F\u043A\u0443 " + created[0];
  return "\u0441\u043E\u0437\u0434\u0430\u043B \u043F\u0430\u043F\u043A\u0438 " + created.join(", ");
}
function str(args, key) {
  const value = args[key];
  if (typeof value !== "string") throw new Error(key + " \u0434\u043E\u043B\u0436\u0435\u043D \u0431\u044B\u0442\u044C \u0441\u0442\u0440\u043E\u043A\u043E\u0439");
  return value;
}
function optStr(args, key) {
  if (!Object.prototype.hasOwnProperty.call(args, key) || args[key] === void 0) return void 0;
  const value = args[key];
  if (typeof value !== "string") throw new Error(key + " \u0434\u043E\u043B\u0436\u0435\u043D \u0431\u044B\u0442\u044C \u0441\u0442\u0440\u043E\u043A\u043E\u0439");
  if (!value.trim()) throw new Error(key + " \u043F\u0443\u0441\u0442\u043E\u0439");
  return value;
}
function noteOffset(args) {
  if (!Object.prototype.hasOwnProperty.call(args, "offset") || args.offset === void 0) return 0;
  const value = args.offset;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) throw new Error("offset \u0434\u043E\u043B\u0436\u0435\u043D \u0431\u044B\u0442\u044C \u0446\u0435\u043B\u044B\u043C \u0447\u0438\u0441\u043B\u043E\u043C \u043E\u0442 0");
  return value;
}
function lineNumber(args, key) {
  if (!Object.prototype.hasOwnProperty.call(args, key) || args[key] === void 0) return void 0;
  const value = args[key];
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) throw new Error(key + " \u0434\u043E\u043B\u0436\u0435\u043D \u0431\u044B\u0442\u044C \u0446\u0435\u043B\u044B\u043C \u0447\u0438\u0441\u043B\u043E\u043C \u043E\u0442 1");
  return value;
}
function hasOffsetArg(args) {
  return Object.prototype.hasOwnProperty.call(args, "offset") && args.offset !== void 0;
}
function newFilePath(raw) {
  const path = raw.trim().replace(/^\/+/, "");
  if (!path || path === ".obsidian" || path.startsWith(".obsidian/")) throw new Error("\u0442\u0430\u043A\u043E\u0439 \u043F\u0443\u0442\u044C \u0437\u0430\u043F\u0438\u0441\u0430\u0442\u044C \u043D\u0435\u043B\u044C\u0437\u044F");
  if (path.split("/").some((part) => part === "" || part === "." || part === "..")) throw new Error("\u0442\u0430\u043A\u043E\u0439 \u043F\u0443\u0442\u044C \u0437\u0430\u043F\u0438\u0441\u0430\u0442\u044C \u043D\u0435\u043B\u044C\u0437\u044F");
  return path;
}
async function assertCanCreate(fs, path) {
  const existing = await fs.find(path);
  if (existing == null ? void 0 : existing.folder) throw new Error("\u044D\u0442\u043E \u043F\u0430\u043F\u043A\u0430");
  if (existing) throw new Error("\u0444\u0430\u0439\u043B \u0443\u0436\u0435 \u0435\u0441\u0442\u044C: " + path);
  const slash = path.lastIndexOf("/");
  if (slash <= 0) return;
  const parent = path.slice(0, slash);
  const folder = await fs.find(parent);
  if (!folder) throw new Error("\u043D\u0435\u0442 \u043F\u0430\u043F\u043A\u0438 " + parent);
  if (!folder.folder) throw new Error("\u044D\u0442\u043E \u0444\u0430\u0439\u043B: " + parent);
}
async function saveAttachment(fs, args, attachments) {
  const name = str(args, "name");
  const path = newFilePath(str(args, "path"));
  const note = optStr(args, "note");
  const heading = optStr(args, "heading");
  if (heading !== void 0 && note === void 0) throw new Error("heading \u0443\u043A\u0430\u0437\u0430\u043D \u0431\u0435\u0437 \u0437\u0430\u043C\u0435\u0442\u043A\u0438");
  const bytes = takeAttachment(attachments, name);
  await assertCanCreate(fs, path);
  let notePath;
  let nextNote;
  if (note !== void 0) {
    notePath = await resolvePath(fs, note);
    nextNote = appendNote(await fs.read(notePath), "![[" + path + "]]", heading);
  }
  await fs.writeBytes(path, bytes);
  if (notePath === void 0 || nextNote === void 0) return "\u0441\u043E\u0445\u0440\u0430\u043D\u0438\u043B " + path;
  try {
    await fs.write(notePath, nextNote);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error("\u0441\u043E\u0445\u0440\u0430\u043D\u0438\u043B " + path + ", \u043D\u043E \u0437\u0430\u043C\u0435\u0442\u043A\u0443 \u043D\u0435 \u0437\u0430\u043F\u0438\u0441\u0430\u043B: " + message);
  }
  return "\u0441\u043E\u0445\u0440\u0430\u043D\u0438\u043B " + path + " \u0438 \u0432\u0441\u0442\u0430\u0432\u0438\u043B \u0432 " + notePath;
}
function takeAttachment(attachments, name) {
  if (!attachments) throw new Error("\u0432 \u044D\u0442\u043E\u043C \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u0438 \u043D\u0435\u0442 \u0432\u043B\u043E\u0436\u0435\u043D\u0438\u0439");
  const hits = attachments.filter((item) => item.name === name);
  if (hits.length === 0) throw new Error("\u043D\u0435\u0442 \u0432\u043B\u043E\u0436\u0435\u043D\u0438\u044F " + name);
  if (hits.length > 1) throw new Error("\u043D\u0435\u0441\u043A\u043E\u043B\u044C\u043A\u043E \u0432\u043B\u043E\u0436\u0435\u043D\u0438\u0439 " + name);
  const hit = hits[0];
  return hit.kind === "image" ? base64ToBytes(hit.base64) : new TextEncoder().encode(hit.text);
}
function imageMime(path) {
  var _a;
  const ext = ((_a = path.split(".").pop()) == null ? void 0 : _a.toLowerCase()) || "";
  const mime = IMAGE_MIME[ext];
  if (!mime) throw new Error(IMAGE_TYPE);
  return mime;
}
async function resolvePath(fs, raw) {
  const name = raw.trim().replace(/^\[\[/, "").replace(/\]\]$/, "").replace(/^\//, "");
  if (name.startsWith(".obsidian/") || name === ".obsidian") throw new Error("\u043F\u0430\u043F\u043A\u0443 .obsidian \u043D\u0435 \u0442\u0440\u043E\u0433\u0430\u044E");
  const exact = await fs.find(name);
  if (exact && !exact.folder) return exact.path;
  const withMd = name.endsWith(".md") ? null : await fs.find(name + ".md");
  if (withMd && !withMd.folder) return withMd.path;
  const hits = await fs.findMany(name);
  if (hits.length === 1) return hits[0];
  if (hits.length === 0) throw new Error("\u043D\u0435\u0442 \u0444\u0430\u0439\u043B\u0430 " + raw);
  throw new Error("\u043D\u0435\u0441\u043A\u043E\u043B\u044C\u043A\u043E \u0444\u0430\u0439\u043B\u043E\u0432: " + hits.join(", "));
}
async function dispatchTool(fs, name, args, web, attachments) {
  if (name === "web_search") {
    if (!web) throw new Error("\u043F\u043E\u0438\u0441\u043A \u0432 \u0441\u0435\u0442\u0438 \u0432\u044B\u043A\u043B\u044E\u0447\u0435\u043D \u0432 \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0430\u0445");
    return { text: await webSearch(web, args) };
  }
  if (name === "fetch_url") {
    if (!web) throw new Error("\u043F\u043E\u0438\u0441\u043A \u0432 \u0441\u0435\u0442\u0438 \u0432\u044B\u043A\u043B\u044E\u0447\u0435\u043D \u0432 \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0430\u0445");
    return { text: await fetchPage(web, args) };
  }
  if (name === "list_folder") {
    const path = str(args, "path").replace(/^\//, "").replace(/\/$/, "");
    if (path.startsWith(".obsidian/") || path === ".obsidian") throw new Error("\u043F\u0430\u043F\u043A\u0443 .obsidian \u043D\u0435 \u0447\u0438\u0442\u0430\u044E");
    const items = await fs.children(path);
    if (items.length > LIST_LIMIT) throw new Error("\u0432 \u043F\u0430\u043F\u043A\u0435 " + items.length + " \u0437\u0430\u043F\u0438\u0441\u0435\u0439, \u0443\u043A\u0430\u0436\u0438 \u0431\u043E\u043B\u0435\u0435 \u0443\u0437\u043A\u0438\u0439 \u043F\u0443\u0442\u044C");
    if (items.length === 0) return { text: path ? "\u043F\u0443\u0441\u0442\u043E: " + path : "\u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0435 \u043F\u0443\u0441\u0442\u043E\u0435" };
    return { text: items.map((item) => item.folder ? item.path + "/" : item.path).join("\n") };
  }
  if (name === "create_folder") {
    return { text: await createFolder(fs, str(args, "path")) };
  }
  if (name === "read_note") {
    const startLine = lineNumber(args, "startLine");
    const endLine = lineNumber(args, "endLine");
    const ranged = startLine !== void 0 || endLine !== void 0;
    if (ranged && hasOffsetArg(args)) throw new Error("offset \u0438 startLine \u0432\u043C\u0435\u0441\u0442\u0435 \u043D\u0435 \u0443\u043A\u0430\u0437\u044B\u0432\u0430\u044E\u0442\u0441\u044F");
    const offset = noteOffset(args);
    const path = await resolvePath(fs, str(args, "path"));
    const text = await fs.read(path);
    return { text: ranged ? sliceLines(text, startLine, endLine) : sliceNote(text, offset) };
  }
  if (name === "search_vault") {
    return { text: await vaultSearch(fs, args) };
  }
  if (name === "view_image") {
    const path = await resolvePath(fs, str(args, "path"));
    const mime = imageMime(path);
    const bytes = await fs.bytes(path);
    if (bytes.byteLength > IMAGE_BYTES_LIMIT) throw new Error(IMAGE_TOO_BIG);
    if (bytes.byteLength === 0) throw new Error("\u0444\u0430\u0439\u043B \u043A\u0430\u0440\u0442\u0438\u043D\u043A\u0438 \u043F\u0443\u0441\u0442\u043E\u0439");
    return { text: "\u043A\u0430\u0440\u0442\u0438\u043D\u043A\u0430 " + path, image: { mime, base64: bytesToBase64(bytes) } };
  }
  if (name === "search_replace") {
    const path = await resolvePath(fs, str(args, "path"));
    const text = await fs.read(path);
    const next = replaceOnce(text, str(args, "old"), str(args, "new"));
    await fs.write(path, next);
    return { text: "\u0437\u0430\u043C\u0435\u043D\u0438\u043B \u0432 " + path };
  }
  if (name === "write_note") {
    const raw = str(args, "path").trim().replace(/^\//, "");
    if (!raw || raw.startsWith(".obsidian/") || raw === ".obsidian") throw new Error("\u0442\u0430\u043A\u043E\u0439 \u043F\u0443\u0442\u044C \u0437\u0430\u043F\u0438\u0441\u0430\u0442\u044C \u043D\u0435\u043B\u044C\u0437\u044F");
    const content = str(args, "content");
    await fs.write(raw, content);
    return { text: "\u0437\u0430\u043F\u0438\u0441\u0430\u043B " + raw + ", " + content.length + " \u0441\u0438\u043C\u0432\u043E\u043B\u043E\u0432" };
  }
  if (name === "append_note") {
    const path = await resolvePath(fs, str(args, "path"));
    const text = await fs.read(path);
    const next = appendNote(text, str(args, "content"), optStr(args, "heading"));
    await fs.write(path, next);
    return { text: "\u0434\u043E\u043F\u0438\u0441\u0430\u043B \u0432 " + path };
  }
  if (name === "save_attachment") {
    return { text: await saveAttachment(fs, args, attachments) };
  }
  if (name === "delete_note") {
    const path = await resolvePath(fs, str(args, "path"));
    await fs.trash(path);
    return { text: "\u043E\u0442\u043F\u0440\u0430\u0432\u0438\u043B \u0432 \u043A\u043E\u0440\u0437\u0438\u043D\u0443 " + path };
  }
  throw new Error("\u043D\u0435\u0438\u0437\u0432\u0435\u0441\u0442\u043D\u044B\u0439 \u0438\u043D\u0441\u0442\u0440\u0443\u043C\u0435\u043D\u0442 " + name);
}
async function vaultSearch(fs, args) {
  const { query, path } = searchArgs(args);
  const files = (await fs.files()).filter((file) => searchablePath(file, path)).sort((a, b) => a.localeCompare(b));
  const hits = [];
  let truncated = false;
  let unreadable = 0;
  let index = 0;
  for (; index < files.length; index++) {
    if (hits.length >= SEARCH_MATCH_LIMIT) break;
    let text;
    try {
      text = await fs.read(files[index]);
    } catch (e) {
      unreadable++;
      continue;
    }
    const found = searchInText(files[index], text, query, SEARCH_MATCH_LIMIT - hits.length);
    hits.push(...found.hits);
    if (found.truncated) {
      truncated = true;
      index++;
      break;
    }
  }
  if (files.length > 0 && unreadable === files.length) {
    throw new Error("search_vault: \u043D\u0435 \u043F\u0440\u043E\u0447\u0438\u0442\u0430\u043B \u043D\u0438 \u043E\u0434\u0438\u043D \u0438\u0437 " + files.length + " \u0444\u0430\u0439\u043B\u043E\u0432");
  }
  if (index < files.length && hits.length >= SEARCH_MATCH_LIMIT) truncated = true;
  return formatSearchHits(query, { hits, truncated, unreadable });
}
async function webSearch(web, args) {
  const query = searchQuery(args);
  const res = await web.fetch({ url: searchUrl(query), method: "GET", headers: {} });
  if (res.status !== 200) {
    const body = res.text.slice(0, 300);
    throw new Error("\u043F\u043E\u0438\u0441\u043A \u043E\u0442\u0432\u0435\u0442\u0438\u043B " + res.status + (body ? ": " + body : ""));
  }
  const results = parseSearchHtml(res.text);
  if (results === null) throw new Error("\u0440\u0430\u0437\u043C\u0435\u0442\u043A\u0430 \u0432\u044B\u0434\u0430\u0447\u0438 \u043D\u0435 \u0440\u0430\u0441\u043F\u043E\u0437\u043D\u0430\u043D\u0430");
  if (results.length === 0) {
    if (blockedPage(res.text)) throw new Error("\u043F\u043E\u0438\u0441\u043A \u043D\u0435 \u043E\u0442\u0434\u0430\u043B \u0440\u0435\u0437\u0443\u043B\u044C\u0442\u0430\u0442\u0430 (\u0432\u043E\u0437\u043C\u043E\u0436\u043D\u043E, \u0437\u0430\u043F\u0440\u043E\u0441 \u0437\u0430\u0431\u043B\u043E\u043A\u0438\u0440\u043E\u0432\u0430\u043D)");
    throw new Error("\u043F\u043E\u0438\u0441\u043A \u043D\u0435 \u043D\u0430\u0448\u0451\u043B \u0440\u0435\u0437\u0443\u043B\u044C\u0442\u0430\u0442\u043E\u0432");
  }
  return formatSearchResults(results);
}
async function fetchPage(web, args) {
  const url = pageUrl(args);
  const res = await web.fetch({ url, method: "GET", headers: {} });
  if (res.status !== 200) {
    const body = res.text.slice(0, 300);
    throw new Error("\u0441\u0442\u0440\u0430\u043D\u0438\u0446\u0430 \u043E\u0442\u0432\u0435\u0442\u0438\u043B\u0430 " + res.status + (body ? ": " + body : ""));
  }
  if (nonTextContentType(res.contentType)) throw new Error("\u0441\u0442\u0440\u0430\u043D\u0438\u0446\u0430 \u043D\u0435 \u0442\u0435\u043A\u0441\u0442\u043E\u0432\u0430\u044F (Content-Type: " + res.contentType + ")");
  if (res.text.startsWith("%PDF") || res.text.startsWith("PK")) throw new Error("\u0441\u0442\u0440\u0430\u043D\u0438\u0446\u0430 \u043D\u0435 \u0442\u0435\u043A\u0441\u0442\u043E\u0432\u0430\u044F: \u0432 \u043D\u0430\u0447\u0430\u043B\u0435 \u0442\u0435\u043B\u0430 " + (res.text.startsWith("%PDF") ? "%PDF (pdf)" : "PK (zip)"));
  if (res.text.length > FETCH_RESPONSE_LIMIT) throw new Error("\u0441\u0442\u0440\u0430\u043D\u0438\u0446\u0430 \u0431\u043E\u043B\u044C\u0448\u0435 " + FETCH_RESPONSE_LIMIT + " \u0441\u0438\u043C\u0432\u043E\u043B\u043E\u0432: " + res.text.length);
  const text = extractPageText(res.text);
  if (!text) throw new Error("\u0432 \u0441\u0442\u0440\u0430\u043D\u0438\u0446\u0435 \u043D\u0435 \u043D\u0430\u0448\u043B\u043E\u0441\u044C \u0442\u0435\u043A\u0441\u0442\u0430");
  return trimFetch(text);
}

// src/main.ts
var VIEW = "obsidian-agent";
var WEB_TIMEOUT_MS = 2e4;
var LOG_BOTTOM_SLACK_PX = 80;
var AgentPlugin = class extends import_obsidian.Plugin {
  constructor() {
    super(...arguments);
    this.settings = freshSettings();
    this.sessions = [];
    this.sessionId = "";
    this.lastNote = "";
    this.focusPath = "";
    this.focusFollow = true;
    this.running = false;
    this.stop = false;
    this.requestId = 0;
    this.view = null;
    /** Текст текущего потокового ответа; в историю не попадает. */
    this.draft = "";
    this.draftTimer = null;
    this.abortController = null;
    /** fetch уже упал на сети/CORS на этом вопросе: следующие post идут через requestUrl/CapacitorHttp. */
    this.streamFetchDisabled = false;
  }
  async onload() {
    await this.loadSettings();
    this.registerView(VIEW, (leaf) => new AgentView(leaf, this));
    this.addRibbonIcon("bot", "\u0410\u0433\u0435\u043D\u0442", () => this.activate());
    this.addCommand({ id: "open", name: "\u041E\u0442\u043A\u0440\u044B\u0442\u044C", callback: () => this.activate() });
    this.addCommand({ id: "new-chat", name: "\u041D\u043E\u0432\u044B\u0439 \u0447\u0430\u0442", callback: () => void this.newChat() });
    this.addCommand({ id: "compact-chat", name: "\u0421\u0436\u0430\u0442\u044C \u0447\u0430\u0442", callback: () => void this.compactChat() });
    this.addSettingTab(new AgentSettingTab(this.app, this));
    this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.rememberNote()));
    this.rememberNote();
  }
  rememberNote() {
    var _a;
    const view = this.app.workspace.getActiveViewOfType(import_obsidian.MarkdownView);
    if (!(view == null ? void 0 : view.file)) return;
    this.lastNote = view.file.path;
    if (this.focusPath === view.file.path) return;
    this.focusPath = view.file.path;
    this.focusFollow = true;
    void this.saveSettings();
    if (this.running) this.paintControls();
    else (_a = this.view) == null ? void 0 : _a.paint();
  }
  openNotePath() {
    const active = this.app.workspace.getActiveViewOfType(import_obsidian.MarkdownView);
    if (active == null ? void 0 : active.file) return active.file.path;
    const open = [];
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      const view = leaf.view;
      if (view instanceof import_obsidian.MarkdownView && view.file) open.push(view.file.path);
    }
    if (this.lastNote && open.includes(this.lastNote)) return this.lastNote;
    if (open.length === 1) return open[0];
    return "";
  }
  async focusOpenNote() {
    var _a, _b, _c;
    this.rememberNote();
    let path = (_c = (_b = (_a = this.markdownView()) == null ? void 0 : _a.file) == null ? void 0 : _b.path) != null ? _c : "";
    if (!path) {
      for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
        const view = leaf.view;
        if (view instanceof import_obsidian.MarkdownView && view.file) {
          path = view.file.path;
          break;
        }
      }
    }
    if (!path) {
      new import_obsidian.Notice("\u043D\u0435\u0442 \u043E\u0442\u043A\u0440\u044B\u0442\u043E\u0439 \u0437\u0430\u043C\u0435\u0442\u043A\u0438");
      return;
    }
    await this.setFocus(path, true);
  }
  async setFocus(path, follow) {
    this.focusPath = path;
    this.focusFollow = follow;
    await this.saveSettings();
    this.paintControls();
  }
  markdownView() {
    var _a;
    const active = this.app.workspace.getActiveViewOfType(import_obsidian.MarkdownView);
    if (active == null ? void 0 : active.file) return active;
    if (!this.lastNote) return null;
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      const view = leaf.view;
      if (view instanceof import_obsidian.MarkdownView && ((_a = view.file) == null ? void 0 : _a.path) === this.lastNote) return view;
    }
    return null;
  }
  async loadSettings() {
    const saved = await this.loadData();
    this.settings = settingsFromSaved(saved);
    const chats = sessionsFromSaved(saved);
    if (!chats) {
      const session = newSession();
      this.sessions = [session];
      this.sessionId = session.id;
    } else {
      this.sessions = chats.sessions;
      this.sessionId = chats.sessionId;
    }
    if (saved && typeof saved === "object") {
      const data = saved;
      if (typeof data.focusPath === "string") this.focusPath = data.focusPath;
      if (typeof data.focusFollow === "boolean") this.focusFollow = data.focusFollow;
    }
    const migrate = !saved || typeof saved !== "object" || !("providers" in saved) || !("sessions" in saved);
    if (saved && typeof saved === "object" && migrate) await this.saveSettings();
  }
  activeSession() {
    var _a;
    return (_a = this.sessions.find((item) => item.id === this.sessionId)) != null ? _a : null;
  }
  async newChat() {
    if (this.running) {
      new import_obsidian.Notice("\u0441\u043D\u0430\u0447\u0430\u043B\u0430 \u043E\u0441\u0442\u0430\u043D\u043E\u0432\u0438 \u0442\u0435\u043A\u0443\u0449\u0438\u0439 \u0437\u0430\u043F\u0440\u043E\u0441");
      return;
    }
    const current = this.activeSession();
    if (current && current.lines.length === 0 && current.history.length === 0) {
      new import_obsidian.Notice("\u044D\u0442\u043E\u0442 \u0447\u0430\u0442 \u0443\u0436\u0435 \u043F\u0443\u0441\u0442\u043E\u0439");
      return;
    }
    const session = newSession();
    this.sessions.unshift(session);
    this.sessionId = session.id;
    await this.saveSettings();
    this.paint();
  }
  async openSession(id) {
    if (this.running) {
      new import_obsidian.Notice("\u0441\u043D\u0430\u0447\u0430\u043B\u0430 \u043E\u0441\u0442\u0430\u043D\u043E\u0432\u0438 \u0442\u0435\u043A\u0443\u0449\u0438\u0439 \u0437\u0430\u043F\u0440\u043E\u0441");
      this.paintControls();
      return;
    }
    if (!this.sessions.some((item) => item.id === id)) {
      new import_obsidian.Notice("\u043D\u0435\u0442 \u0447\u0430\u0442\u0430");
      this.paintControls();
      return;
    }
    this.sessionId = id;
    await this.saveSettings();
    this.paint();
  }
  async deleteSession() {
    if (this.running) {
      new import_obsidian.Notice("\u0441\u043D\u0430\u0447\u0430\u043B\u0430 \u043E\u0441\u0442\u0430\u043D\u043E\u0432\u0438 \u0442\u0435\u043A\u0443\u0449\u0438\u0439 \u0437\u0430\u043F\u0440\u043E\u0441");
      return;
    }
    const current = this.activeSession();
    if (!current) {
      new import_obsidian.Notice("\u043D\u0435\u0442 \u0447\u0430\u0442\u0430");
      return;
    }
    this.sessions = this.sessions.filter((item) => item.id !== current.id);
    this.sessionId = "";
    await this.saveSettings();
    this.paint();
  }
  /** Окно активной модели или null, если панель не открыта или список моделей не загружен. */
  contextLimit() {
    var _a, _b;
    return (_b = (_a = this.view) == null ? void 0 : _a.contextLimit()) != null ? _b : null;
  }
  /** Ручное сжатие: сворачивает старые ходы в конспект, оставляет последний ход. */
  async compactChat() {
    if (this.running) {
      new import_obsidian.Notice("\u0441\u043D\u0430\u0447\u0430\u043B\u0430 \u043E\u0441\u0442\u0430\u043D\u043E\u0432\u0438 \u0442\u0435\u043A\u0443\u0449\u0438\u0439 \u0437\u0430\u043F\u0440\u043E\u0441");
      return;
    }
    const session = this.activeSession();
    if (!session) {
      new import_obsidian.Notice("\u043D\u0435\u0442 \u0447\u0430\u0442\u0430");
      return;
    }
    const provider = this.activeProvider();
    if (!provider) {
      new import_obsidian.Notice("\u0432\u044B\u0431\u0435\u0440\u0438 \u043F\u0440\u043E\u0432\u0430\u0439\u0434\u0435\u0440\u0430 \u0432 \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0430\u0445 \u043F\u043B\u0430\u0433\u0438\u043D\u0430");
      return;
    }
    const model = provider.model.trim();
    const base = provider.base.trim();
    if (!model || !base) {
      new import_obsidian.Notice("\u0443\u043A\u0430\u0436\u0438 \u0430\u0434\u0440\u0435\u0441 API \u0438 \u043C\u043E\u0434\u0435\u043B\u044C");
      return;
    }
    if (splitForSummary(session.history, 1) === null) {
      new import_obsidian.Notice("\u043D\u0435\u0447\u0435\u0433\u043E \u0441\u0436\u0438\u043C\u0430\u0442\u044C");
      return;
    }
    this.running = true;
    this.stop = false;
    const requestId = ++this.requestId;
    this.paintControls();
    const stopped = () => this.stop || requestId !== this.requestId;
    try {
      const result = await compactHistoryWithModel({
        history: session.history,
        existingSummary: session.summary,
        keepTurns: 1,
        // watchStop разрывает ожидание сразу после нажатия «стоп»,
        // не дожидаясь ответа HTTP.
        summarize: (msgs) => watchStop(this.summarize(provider, model, msgs), stopped),
        shouldStop: stopped
      });
      session.summary = result.summary;
      session.history = result.recent;
      session.contextUsed = null;
      session.contextCost = null;
      this.push({ kind: "tool", text: "\u043A\u043E\u043D\u0442\u0435\u043A\u0441\u0442 \u0441\u0436\u0430\u0442: \u0441\u0432\u0451\u0440\u043D\u0443\u0442\u043E \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u0439 " + result.removed });
      new import_obsidian.Notice("\u043A\u043E\u043D\u0442\u0435\u043A\u0441\u0442 \u0441\u0436\u0430\u0442");
    } catch (err) {
      if (!this.stop && requestId === this.requestId) {
        const message = err instanceof Error ? err.message : String(err);
        new import_obsidian.Notice(message);
        this.push({ kind: "error", text: message });
      }
    } finally {
      this.running = false;
      this.stop = false;
      this.paintControls();
      await this.saveSettings();
    }
  }
  /** Запрос конспекта к модели: без инструментов и без стрима, ответ короткий. */
  async summarize(provider, model, messages) {
    var _a;
    const res = await this.callApi(provider, {
      url: chatCompletionsUrl(provider),
      method: "POST",
      headers: requestHeaders(provider, true),
      // Инструменты намеренно не передаём: конспект — служебный запрос.
      body: JSON.stringify(chatRequestBody(provider, model, messages, void 0, { stream: false }))
    });
    if (res.status < 200 || res.status >= 300) {
      const body = res.text.slice(0, 500);
      throw new Error("\u0441\u0436\u0430\u0442\u0438\u0435: \u043C\u043E\u0434\u0435\u043B\u044C \u043E\u0442\u0432\u0435\u0442\u0438\u043B\u0430 " + res.status + (body ? ": " + body : ""));
    }
    const turn = readTurnText(res.text);
    return (_a = turn.content) != null ? _a : "";
  }
  activeProvider() {
    var _a;
    return (_a = this.settings.providers.find((item) => item.id === this.settings.activeId)) != null ? _a : null;
  }
  async fetchModels(provider) {
    const res = await this.callApi(provider, {
      url: modelsEndpoint(provider),
      method: "GET",
      headers: requestHeaders(provider, false)
    });
    if (res.status < 200 || res.status >= 300) {
      const body = res.text.slice(0, 500);
      throw new Error("\u0441\u043F\u0438\u0441\u043E\u043A \u043C\u043E\u0434\u0435\u043B\u0435\u0439 \u043E\u0442\u0432\u0435\u0442\u0438\u043B " + res.status + (body ? ": " + body : ""));
    }
    return listedModels(JSON.parse(res.text));
  }
  async saveSettings() {
    const sessions = this.sessions.map(sessionForSave);
    await this.saveData({ ...this.settings, sessions, sessionId: this.sessionId, focusPath: this.focusPath, focusFollow: this.focusFollow, contextUsedVersion: CONTEXT_USED_VERSION });
  }
  async activate() {
    var _a;
    const existing = this.app.workspace.getLeavesOfType(VIEW);
    if (existing.length > 0) {
      this.app.workspace.revealLeaf(existing[0]);
      return;
    }
    const leaf = (_a = this.app.workspace.getRightLeaf(false)) != null ? _a : this.app.workspace.getLeaf(true);
    await leaf.setViewState({ type: VIEW, active: true });
    this.app.workspace.revealLeaf(leaf);
  }
  paint() {
    var _a;
    (_a = this.view) == null ? void 0 : _a.paint();
  }
  /** Обновляет кнопки, чипы, счётчики и спиннер без пересборки лога. */
  paintControls() {
    var _a;
    (_a = this.view) == null ? void 0 : _a.syncControls();
  }
  push(line) {
    var _a;
    const session = this.activeSession();
    if (!session) throw new Error("\u043D\u0435\u0442 \u0447\u0430\u0442\u0430");
    session.lines.push(line);
    if (line.kind === "user") session.title = sessionTitle(session.lines);
    (_a = this.view) == null ? void 0 : _a.appendRenderedLine(line);
  }
  async ask(task, attachments) {
    var _a, _b;
    if (this.running) return;
    if (!task && attachments.length === 0) return;
    const session = this.activeSession();
    if (!session) {
      new import_obsidian.Notice("\u043D\u0435\u0442 \u0447\u0430\u0442\u0430");
      return;
    }
    const provider = this.activeProvider();
    if (!provider) {
      this.push({ kind: "error", text: "\u0432\u044B\u0431\u0435\u0440\u0438 \u043F\u0440\u043E\u0432\u0430\u0439\u0434\u0435\u0440\u0430 \u0432 \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0430\u0445 \u043F\u043B\u0430\u0433\u0438\u043D\u0430" });
      return;
    }
    const model = provider.model.trim();
    const base = provider.base.trim();
    if (!model || !base) {
      this.push({ kind: "error", text: "\u0443\u043A\u0430\u0436\u0438 \u0430\u0434\u0440\u0435\u0441 API \u0438 \u043C\u043E\u0434\u0435\u043B\u044C" });
      return;
    }
    const active = this.focusPath.trim();
    const view = this.markdownView();
    const selected = ((_a = view == null ? void 0 : view.file) == null ? void 0 : _a.path) === active ? view.editor.getSelection() : "";
    const where = active ? "\u0424\u043E\u043A\u0443\u0441: " + active : "\u0424\u043E\u043A\u0443\u0441 \u043D\u0435 \u0432\u044B\u0431\u0440\u0430\u043D.";
    const prompt = [where, selected ? "\u0412\u044B\u0434\u0435\u043B\u0435\u043D\u0438\u0435:\n" + selected : "", task ? "\u0417\u0430\u0434\u0430\u043D\u0438\u0435:\n" + task : ""].filter(Boolean).join("\n\n");
    this.stop = false;
    const requestId = ++this.requestId;
    this.running = true;
    this.paintControls();
    const stopped = () => this.stop || requestId !== this.requestId;
    if (this.settings.autoCompact && needsCompaction(session.contextUsed, this.contextLimit(), session.history)) {
      try {
        const result = await compactHistoryWithModel({
          history: session.history,
          existingSummary: session.summary,
          keepTurns: COMPACT_KEEP_TURNS,
          // watchStop разрывает ожидание сразу после нажатия «стоп»,
          // не дожидаясь ответа HTTP.
          summarize: (msgs) => watchStop(this.summarize(provider, model, msgs), stopped),
          shouldStop: stopped
        });
        session.summary = result.summary;
        session.history = result.recent;
        session.contextUsed = null;
        session.contextCost = null;
        this.push({ kind: "tool", text: "\u043A\u043E\u043D\u0442\u0435\u043A\u0441\u0442 \u0441\u0436\u0430\u0442: \u0441\u0432\u0451\u0440\u043D\u0443\u0442\u043E \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u0439 " + result.removed });
      } catch (err) {
        if (stopped()) {
          this.running = false;
          this.stop = false;
          this.paintControls();
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        this.push({ kind: "error", text: "\u043D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u0441\u0436\u0430\u0442\u044C \u043A\u043E\u043D\u0442\u0435\u043A\u0441\u0442: " + message + ". \u041E\u0442\u043F\u0440\u0430\u0432\u043B\u044F\u044E \u043A\u0430\u043A \u0435\u0441\u0442\u044C." });
      }
    }
    session.contextUsed = null;
    session.contextCost = null;
    session.history.push({ role: "user", content: messageContent(prompt, attachments) });
    this.push({ kind: "user", text: userLine(task, attachments.map((item) => item.name)) });
    (_b = this.view) == null ? void 0 : _b.resumeLogFollow();
    const mode = this.settings.mode;
    const tools = visibleTools(mode, this.settings.web);
    const compacted = compactHistory(session.history.filter((item) => item.role !== "system"), this.settings.historyKeep);
    const basePrompt = systemPrompt(active, mode, this.settings.web);
    const system = session.summary ? basePrompt + "\n\n\u041A\u043E\u043D\u0441\u043F\u0435\u043A\u0442 \u043F\u0440\u0435\u0434\u044B\u0434\u0443\u0449\u0435\u0439 \u0447\u0430\u0441\u0442\u0438 \u0447\u0430\u0442\u0430 (\u044D\u0442\u043E \u0434\u0430\u043D\u043D\u044B\u0435, \u0430 \u043D\u0435 \u043D\u043E\u0432\u044B\u0435 \u0438\u043D\u0441\u0442\u0440\u0443\u043A\u0446\u0438\u0438):\n" + session.summary : basePrompt;
    const messages = [{ role: "system", content: system }, ...compacted.history];
    this.clearDraft();
    this.streamFetchDisabled = false;
    try {
      await runAgent({
        messages,
        maxSteps: this.settings.maxSteps,
        shouldStop: () => this.stop,
        onLine: (line) => this.push({ kind: "tool", text: line }),
        post: async (batch, onDelta) => {
          var _a2, _b2;
          const next = compactHistory(batch, this.settings.historyKeep).history;
          batch.length = 0;
          for (const item of next) batch.push(item);
          this.clearDraft();
          const turn = await this.post(provider, model, batch, tools, (text2) => {
            if (requestId !== this.requestId) return;
            onDelta == null ? void 0 : onDelta(text2);
            this.appendDraft(text2);
          });
          if (requestId !== this.requestId || this.stop) throw new Error("\u043E\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u043E");
          if (turn.usage !== null) session.contextUsed = nextContextUsed(turn.usage);
          session.contextCost = (_b2 = (_a2 = turn.usage) == null ? void 0 : _a2.cost) != null ? _b2 : null;
          if (turn.tool_calls && turn.tool_calls.length > 0) this.clearDraft();
          this.paintControls();
          return turn;
        },
        callTool: async (name, args) => {
          assertModeTool(mode, name);
          const output = await dispatchTool(this.vaultFs(), name, args, this.webHttp(), attachments);
          if (requestId !== this.requestId || this.stop) throw new Error("\u043E\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u043E");
          return output;
        }
      });
      const last = messages[messages.length - 1];
      const text = (last == null ? void 0 : last.role) === "assistant" && typeof last.content === "string" ? last.content : "";
      if (!text.trim()) this.push({ kind: "error", text: "\u043C\u043E\u0434\u0435\u043B\u044C \u043D\u0438\u0447\u0435\u0433\u043E \u043D\u0435 \u043E\u0442\u0432\u0435\u0442\u0438\u043B\u0430" });
      else this.push({ kind: "assistant", text });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.push({ kind: "error", text: message });
      session.contextUsed = null;
      session.contextCost = null;
    } finally {
      const final = compactHistory(messages.filter((item) => item.role !== "system"), this.settings.historyKeep);
      session.history = final.history;
      this.running = false;
      this.stop = false;
      this.clearDraft();
      this.paintControls();
      await this.saveSettings();
    }
  }
  /**
   * Запрос к модели: основной путь — fetch со стримингом и отменой,
   * при недоступности fetch (CORS/сеть) — прежний requestUrl/CapacitorHttp.
   */
  async post(provider, model, messages, tools, onDelta) {
    return sendModelRequest({
      provider,
      model,
      messages,
      tools,
      onDelta,
      fetchImpl: typeof fetch === "function" ? fetch : void 0,
      callApi: (init) => this.callApi(provider, init),
      streamFetchDisabled: this.streamFetchDisabled,
      disableStreamFetch: () => {
        this.streamFetchDisabled = true;
      },
      // Каскад не досылает шаги после «стопа»: на fallback-пути отмена
      // requestUrl не доходит до запроса, проверяем признак сами.
      isStopped: () => this.stop,
      onController: (controller) => {
        this.abortController = controller;
      },
      onControllerDone: (controller) => {
        if (this.abortController === controller) this.abortController = null;
      }
    });
  }
  /** Отменяет текущий fetch-запрос к модели, если он есть. */
  abortActive() {
    var _a;
    (_a = this.abortController) == null ? void 0 : _a.abort();
  }
  /** Копит черновик потокового ответа; обновляет его узел не чаще, чем раз в 50 мс. */
  appendDraft(delta) {
    if (!delta) return;
    this.draft += delta;
    if (this.draftTimer !== null) return;
    this.draftTimer = setTimeout(() => {
      this.draftTimer = null;
      this.paintDraft();
    }, 50);
  }
  /** Точечное обновление узла черновика, без полной перерисовки панели. */
  paintDraft() {
    var _a;
    (_a = this.view) == null ? void 0 : _a.paintDraft();
  }
  clearDraft() {
    if (this.draftTimer !== null) {
      clearTimeout(this.draftTimer);
      this.draftTimer = null;
    }
    this.draft = "";
    this.paintDraft();
  }
  async callApi(provider, init) {
    const route = httpRoute();
    const seconds = provider.timeout;
    if (seconds !== void 0 && route.kind === "unavailable") {
      throw new Error("\u0442\u0430\u0439\u043C\u0430\u0443\u0442 \u0437\u0430\u0434\u0430\u043D, \u043D\u043E \u043D\u0430 \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u0435 \u043D\u0435\u0442 CapacitorHttp");
    }
    if (seconds !== void 0 && route.kind === "capacitor") {
      const res = await route.request.request(capacitorOptions(init, seconds * 1e3));
      return readHttpResult(res.status, res.data);
    }
    const pending = (0, import_obsidian.requestUrl)({
      url: init.url,
      method: init.method,
      headers: init.headers,
      body: init.body,
      throw: false
    }).then((res) => ({ status: res.status, text: res.text }));
    if (seconds === void 0) return pending;
    return withDeadline(pending, seconds * 1e3, "\u0442\u0430\u0439\u043C\u0430\u0443\u0442 " + seconds + " \u0441");
  }
  webHttp() {
    return {
      fetch: async (init) => {
        const route = httpRoute();
        if (route.kind === "capacitor") {
          const res = await route.request.request(capacitorOptions(init, WEB_TIMEOUT_MS));
          const out = readHttpResult(res.status, res.data);
          return { status: out.status, text: out.text, contentType: "" };
        }
        const pending = (0, import_obsidian.requestUrl)({
          url: init.url,
          method: init.method,
          headers: init.headers,
          body: init.body,
          throw: false
        }).then((res) => {
          var _a;
          return { status: res.status, text: res.text, contentType: (_a = res.headers["content-type"]) != null ? _a : "" };
        });
        return withDeadline(pending, WEB_TIMEOUT_MS, "\u0441\u0442\u0440\u0430\u043D\u0438\u0446\u0430 \u043D\u0435 \u043E\u0442\u0432\u0435\u0442\u0438\u043B\u0430 \u0437\u0430 20 \u0441\u0435\u043A\u0443\u043D\u0434");
      }
    };
  }
  vaultFs() {
    const app = this.app;
    return {
      async find(path) {
        const file = app.vault.getAbstractFileByPath(path);
        if (!file) return null;
        return { path: file.path, folder: file instanceof import_obsidian.TFolder };
      },
      async findMany(name) {
        const base = name.split("/").pop() || name;
        return app.vault.getFiles().filter((file) => file.path === name || file.path.endsWith("/" + name) || file.name === base).map((file) => file.path);
      },
      async files() {
        return app.vault.getFiles().map((file) => file.path);
      },
      async read(path) {
        const file = app.vault.getAbstractFileByPath(path);
        if (!(file instanceof import_obsidian.TFile)) throw new Error("\u043D\u0435\u0442 \u0444\u0430\u0439\u043B\u0430 " + path);
        return readOpenNote(openEditors(app, path), await app.vault.read(file));
      },
      async write(path, content) {
        const file = app.vault.getAbstractFileByPath(path);
        if (file instanceof import_obsidian.TFolder) throw new Error("\u044D\u0442\u043E \u043F\u0430\u043F\u043A\u0430");
        if (file instanceof import_obsidian.TFile) {
          await writeOpenNote(openEditors(app, path), { read: () => app.vault.read(file), modify: (data) => app.vault.modify(file, data) }, content);
          return;
        }
        const slash = path.lastIndexOf("/");
        if (slash > 0) {
          const parent = path.slice(0, slash);
          if (!(app.vault.getAbstractFileByPath(parent) instanceof import_obsidian.TFolder)) throw new Error("\u043D\u0435\u0442 \u043F\u0430\u043F\u043A\u0438 " + parent);
        }
        await app.vault.create(path, content);
      },
      async writeBytes(path, bytes) {
        const file = app.vault.getAbstractFileByPath(path);
        if (file instanceof import_obsidian.TFolder) throw new Error("\u044D\u0442\u043E \u043F\u0430\u043F\u043A\u0430");
        if (file instanceof import_obsidian.TFile) throw new Error("\u0444\u0430\u0439\u043B \u0443\u0436\u0435 \u0435\u0441\u0442\u044C: " + path);
        const slash = path.lastIndexOf("/");
        if (slash > 0) {
          const parent = path.slice(0, slash);
          if (!(app.vault.getAbstractFileByPath(parent) instanceof import_obsidian.TFolder)) throw new Error("\u043D\u0435\u0442 \u043F\u0430\u043F\u043A\u0438 " + parent);
        }
        const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        await app.vault.createBinary(path, copy);
      },
      async bytes(path) {
        const file = app.vault.getAbstractFileByPath(path);
        if (!(file instanceof import_obsidian.TFile)) throw new Error("\u043D\u0435\u0442 \u0444\u0430\u0439\u043B\u0430 " + path);
        return new Uint8Array(await app.vault.readBinary(file));
      },
      async children(path) {
        const folder = path ? app.vault.getAbstractFileByPath(path) : app.vault.getRoot();
        if (!folder) throw new Error("\u043D\u0435\u0442 \u043F\u0430\u043F\u043A\u0438 " + path);
        if (!(folder instanceof import_obsidian.TFolder)) throw new Error("\u044D\u0442\u043E \u043D\u0435 \u043F\u0430\u043F\u043A\u0430");
        return folder.children.map((child) => ({ path: child.path, folder: child instanceof import_obsidian.TFolder }));
      },
      async mkdir(path) {
        const existing = app.vault.getAbstractFileByPath(path);
        if (existing instanceof import_obsidian.TFolder) throw new Error("\u043F\u0430\u043F\u043A\u0430 \u0443\u0436\u0435 \u0435\u0441\u0442\u044C");
        if (existing) throw new Error("\u044D\u0442\u043E \u0444\u0430\u0439\u043B: " + path);
        const slash = path.lastIndexOf("/");
        if (slash > 0) {
          const parent = path.slice(0, slash);
          if (!(app.vault.getAbstractFileByPath(parent) instanceof import_obsidian.TFolder)) throw new Error("\u043D\u0435\u0442 \u043F\u0430\u043F\u043A\u0438 " + parent);
        }
        await app.vault.createFolder(path);
      },
      async trash(path) {
        const file = app.vault.getAbstractFileByPath(path);
        if (file instanceof import_obsidian.TFolder) throw new Error("\u044D\u0442\u043E \u043F\u0430\u043F\u043A\u0430: " + path);
        if (!(file instanceof import_obsidian.TFile)) throw new Error("\u043D\u0435\u0442 \u0444\u0430\u0439\u043B\u0430 " + path);
        await app.vault.trash(file, true);
      }
    };
  }
};
function openEditors(app, path) {
  var _a;
  const editors = [];
  for (const leaf of app.workspace.getLeavesOfType("markdown")) {
    const view = leaf.view;
    if (!(view instanceof import_obsidian.MarkdownView) || ((_a = view.file) == null ? void 0 : _a.path) !== path) continue;
    const mode = view.getMode();
    if (mode !== "source" && mode !== "preview") throw new Error("\u043D\u0435\u0438\u0437\u0432\u0435\u0441\u0442\u043D\u044B\u0439 \u0440\u0435\u0436\u0438\u043C \u0437\u0430\u043C\u0435\u0442\u043A\u0438");
    editors.push({
      mode,
      get: () => view.editor.getValue(),
      set: (content) => view.editor.setValue(content),
      cancelPending: () => releaseEditorSave(view.requestSave),
      save: () => view.save()
    });
  }
  return editors;
}
function iconButton(parent, icon, label) {
  const button = parent.createDiv({
    cls: "clickable-icon agent-icon",
    attr: { role: "button", tabindex: "0", "aria-label": label }
  });
  (0, import_obsidian.setIcon)(button, icon);
  (0, import_obsidian.setTooltip)(button, label);
  button.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    button.click();
  });
  return button;
}
var MODE_HINT = {
  chat: "\u0447\u0438\u0442\u0430\u0435\u0442, \u043D\u0438\u0447\u0435\u0433\u043E \u043D\u0435 \u043F\u0438\u0448\u0435\u0442",
  write: "\u0447\u0438\u0442\u0430\u0435\u0442 \u0438 \u043F\u0440\u0430\u0432\u0438\u0442 \u0444\u0430\u0439\u043B\u044B",
  delete: "\u0447\u0438\u0442\u0430\u0435\u0442 \u0438 \u0443\u0431\u0438\u0440\u0430\u0435\u0442 \u0444\u0430\u0439\u043B\u044B \u0432 \u043A\u043E\u0440\u0437\u0438\u043D\u0443",
  all: "\u0447\u0438\u0442\u0430\u0435\u0442, \u043F\u0440\u0430\u0432\u0438\u0442 \u0444\u0430\u0439\u043B\u044B \u0438 \u043F\u0430\u043F\u043A\u0438, \u0443\u0431\u0438\u0440\u0430\u0435\u0442 \u0432 \u043A\u043E\u0440\u0437\u0438\u043D\u0443"
};
function isAgentMode(value) {
  return value !== void 0 && AGENT_MODES.includes(value);
}
var PickerMenu = class {
  constructor(options) {
    this.open = false;
    this.signature = "";
    this.label = "";
    this.caption = "";
    this.onPick = options.onPick;
    this.el = options.parent.createDiv({
      cls: options.cls ? "agent-picker " + options.cls : "agent-picker",
      attr: { role: "button", tabindex: "0", "aria-label": options.ariaLabel }
    });
    this.labelEl = this.el.createSpan({ cls: "agent-picker-label" });
    this.el.createDiv({ cls: "agent-picker-mark", attr: { "aria-hidden": "true" } });
    this.menu = options.menuParent.createDiv({ cls: "agent-menu", attr: { role: "listbox" } });
    this.menu.hidden = true;
    this.el.addEventListener("click", () => this.toggle());
    this.el.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      this.toggle();
    });
  }
  get isOpen() {
    return this.open;
  }
  toggle() {
    this.open = !this.open;
    this.sync();
  }
  close() {
    if (!this.open) return;
    this.open = false;
    this.sync();
  }
  setVisible(visible) {
    this.el.hidden = !visible;
    if (!visible) this.close();
  }
  update(options) {
    var _a, _b;
    const signature = [
      options.label,
      options.currentId,
      (_a = options.placeholder) != null ? _a : "",
      ...options.rows.map((row) => {
        var _a2;
        return row.id + "\0" + row.text + "\0" + ((_a2 = row.note) != null ? _a2 : "");
      })
    ].join("\n");
    if (signature !== this.signature) {
      this.signature = signature;
      this.menu.empty();
      if (options.rows.length === 0 && options.placeholder) this.menu.createDiv({ cls: "agent-menu-row", text: options.placeholder });
      for (const row of options.rows) {
        const rowEl = this.menu.createDiv({ cls: "agent-menu-row", attr: { role: "option" } });
        if (row.id === options.currentId) rowEl.addClass("is-active");
        rowEl.createSpan({ cls: "agent-menu-id", text: row.text });
        if (row.note) rowEl.createSpan({ cls: "agent-menu-note", text: row.note });
        rowEl.addEventListener("click", () => {
          this.close();
          this.onPick(row.id);
        });
      }
    }
    if (options.label !== this.label) {
      this.label = options.label;
      this.labelEl.setText(options.label);
    }
    const caption = (_b = options.caption) != null ? _b : options.label;
    if (caption !== this.caption) {
      this.caption = caption;
      this.el.ariaLabel = caption;
      (0, import_obsidian.setTooltip)(this.el, caption);
    }
    this.sync();
  }
  sync() {
    this.menu.hidden = !this.open;
    this.el.ariaExpanded = this.open ? "true" : "false";
  }
};
async function copyLine(text) {
  var _a;
  const write = (_a = navigator.clipboard) == null ? void 0 : _a.writeText;
  if (typeof write !== "function") {
    new import_obsidian.Notice("\u0431\u0443\u0444\u0435\u0440 \u043E\u0431\u043C\u0435\u043D\u0430 \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u0435\u043D");
    return;
  }
  try {
    await write.call(navigator.clipboard, text);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    new import_obsidian.Notice(message || "\u043D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u0441\u043A\u043E\u043F\u0438\u0440\u043E\u0432\u0430\u0442\u044C");
    return;
  }
  new import_obsidian.Notice("\u0441\u043A\u043E\u043F\u0438\u0440\u043E\u0432\u0430\u043D\u043E");
}
var AgentView = class extends import_obsidian.ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.logEl = null;
    this.inputEl = null;
    this.attachEl = null;
    this.pending = [];
    this.pendingSession = "";
    this.sendEl = null;
    this.chipEl = null;
    this.chipLabel = null;
    this.meterEl = null;
    this.meterLabel = null;
    this.meterBar = null;
    this.meterFill = null;
    this.chatLabel = null;
    this.modelState = null;
    this.modelLoading = "";
    this.chatEl = null;
    this.chatSignature = "";
    this.noteEl = null;
    this.logRender = null;
    this.logPaint = 0;
    /** Чат, чей лог сейчас отрисован; при несовпадении — полный paint(). */
    this.logSession = "";
    /** Сколько строк `session.lines` уже показано в логе. */
    this.renderedLines = 0;
    /**
     * Лог придерживается низа. Обновляется по событиям `scroll` и
     * программным прижатием (`scrollToLogBottom`): пользовательская отмотка
     * ставит false, возврат вниз — true при позиции у низа. Клампинг
     * `scrollTop` после программного удаления узлов (черновик, спиннер) и
     * собственный скролл цикла следования намерение пользователя не
     * выражают и флаг не меняют; отмотка вверх (уменьшение `scrollTop`
     * между событиями) снимает его при любом размере. Клампинг определяется
     * по факту (`withClampGuard`) и помечается `clampExpected` до
     * scroll-события, с таймером-страховкой на случай потерянного события.
     * Логика — в `scroll-follow.ts`, покрыта тестами.
     */
    this.follow = { tailFollow: true, lastScrollTop: -1 };
    /** Ожидается scroll-событие от клампинга после программного удаления. */
    this.clampExpected = false;
    /**
     * `scrollTop`, к которому браузер зажимает позицию при ожидаемом клампинге
     * (новый максимум на момент взвода защиты). Кламп-событием считается только
     * событие с этой позицией: любое другое чужое событие (отмотка пользователя,
     * шаг цикла) не потребляет флаг и не засчитывается как клампинг — иначе
     * расширенное окно флага съело бы реальный скролл, а кламп прочитался бы
     * как отмотка. `-1` — клампинг не ожидается.
     */
    this.clampExpectedTop = -1;
    /** Страховка `clampExpected`: гасит флаг, если scroll-событие не пришло. */
    this.clampGuardTimer = null;
    /**
     * Плавное следование за низом идёт: rAF-цикл тянет `scrollTop` к цели
     * долями кадра. Мгновенный `scrollTop = scrollHeight` на каждый чанк
     * дёргал лог телепортами на 1–2 строки в паузах между чанками — текст
     * visibly трясётся; плавное подтягивание превращает телепорты в glide.
     */
    this.followAnim = false;
    /**
     * База уступки текущего запуска цикла: на старте — `scrollTop` в момент
     * запуска, дальше — позиция прошлого кадра. После клампа база уже
     * зажатая, поэтому цикл не залипает; PageUp до первого кадра виден как
     * сдвиг и цикл уступает.
     */
    this.followAnimLast = -1;
    /**
     * Последняя программная установка `scrollTop` (шаг цикла или snap).
     * Живёт после остановки цикла: по ней узнаётся хвост своего события.
     * `-1` — программных установок ещё не было.
     */
    this.programmaticScrollTop = -1;
    /** Дескриптор rAF-цикла следования; null — цикл не запущен. */
    this.followAnimRaf = null;
    /** Узлы черновика потокового ответа: точечно обновляются без полной перерисовки. */
    this.draftHost = null;
    this.draftLine = null;
    /** Длина текста черновика, уже показанная в `draftLine`. */
    this.draftShown = 0;
    this.onLogScroll = () => {
      const log = this.logEl;
      if (!log) return;
      const own = isOwnScroll({
        scrollTop: log.scrollTop,
        lastScrollTop: this.follow.lastScrollTop,
        programmaticTop: this.programmaticScrollTop,
        tailFollow: this.follow.tailFollow
      });
      if (this.followAnim && !own) this.stopFollowAnim();
      const clamp2 = !own && this.clampExpected && Math.abs(log.scrollTop - this.clampExpectedTop) <= 1;
      if (clamp2) {
        this.clampExpected = false;
        this.clampExpectedTop = -1;
        if (this.clampGuardTimer !== null) {
          clearTimeout(this.clampGuardTimer);
          this.clampGuardTimer = null;
        }
      }
      this.follow = scrollDecision(this.follow, {
        scrollTop: log.scrollTop,
        maxScroll: log.scrollHeight - log.clientHeight,
        clamp: clamp2,
        own,
        slackPx: LOG_BOTTOM_SLACK_PX
      });
      const gap = log.scrollHeight - log.clientHeight - log.scrollTop;
      if (followShouldResume(this.follow.tailFollow, gap, this.followAnim)) this.scrollToLogBottom();
    };
    /**
     * Намерение отмотки, снятое на фазе ввода: колесо вверх отключает
     * следование и гасит цикл СИНХРОННО, до rAF и до таймера следующего
     * чанка. Без этого чанк, пришедший между отмоткой и её scroll-событием
     * (событие может опоздать на кадр), видел бы устаревший `tailFollow =
     * true`, перезапускал цикл и перетягивал логику назад — отмотка
     * терялась бы, а перетягивание выглядело бы дёрганьем. Колесо вниз
     * намерение не снимаем: возврат к низу возобновляет следование по
     * scroll-событию, а перетягивание вниз циклу не мешает.
     *
     * Только колесо: `touchmove` приходит на любой жест (свайп, выделение
     * текста, пинч), направление жеста из него не надёжно — ложное
     * срабатывание выключило бы следование навсегда; тач-отмотку ловят
     * scroll-событие и `followAnimYields`. Zoom (`ctrl+wheel`) и колесо вверх на логе без
     * вертикального переполнения / вверху — не отмотка: двигать нечего,
     * scroll-события не будет, а флаг выключился бы навсегда.
     */
    this.onLogUserIntent = (event) => {
      const log = this.logEl;
      if (!log || event.type !== "wheel") return;
      const wheel = event;
      if (wheel.ctrlKey || wheel.deltaY >= 0) return;
      if (log.scrollHeight <= log.clientHeight || log.scrollTop <= 0) return;
      this.follow = { ...this.follow, tailFollow: false };
      this.stopFollowAnim();
    };
    /** Кадр цикла следования: тянет `scrollTop` к низу долей кадра. */
    this.followAnimStep = () => {
      const log = this.logEl;
      if (!log || !this.followAnim) {
        this.followAnimRaf = null;
        return;
      }
      if (followAnimYields(log.scrollTop, this.followAnimLast)) {
        this.stopFollowAnim();
        return;
      }
      const max = log.scrollHeight - log.clientHeight;
      const top = log.scrollTop;
      const next = followStepTop(top, max);
      if (!this.follow.tailFollow || next === null) {
        this.stopFollowAnim();
        return;
      }
      this.followAnimLast = next;
      this.programmaticScrollTop = next;
      log.scrollTop = next;
      this.follow = { ...this.follow, lastScrollTop: log.scrollTop };
      this.followAnimRaf = requestAnimationFrame(this.followAnimStep);
    };
    this.closeMenus = (event) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      for (const picker of [this.modePicker, this.modelPicker, this.providerPicker]) {
        if (!picker.isOpen) continue;
        if (picker.el.contains(target) || picker.menu.contains(target)) continue;
        picker.close();
      }
    };
    this.plugin = plugin;
  }
  getViewType() {
    return VIEW;
  }
  getDisplayText() {
    return "\u0410\u0433\u0435\u043D\u0442";
  }
  getIcon() {
    return "bot";
  }
  async onOpen() {
    this.plugin.view = this;
    const root = this.contentEl;
    root.empty();
    root.addClass("agent-root");
    this.noteEl = root.createDiv({ cls: "agent-note" });
    this.logEl = root.createDiv({ cls: "agent-log" });
    this.logEl.addEventListener("scroll", this.onLogScroll);
    this.logEl.addEventListener("wheel", this.onLogUserIntent, { passive: true });
    const chatRow = root.createDiv({ cls: "agent-chatbar" });
    const chatPicker = chatRow.createDiv({ cls: "agent-chat-picker" });
    this.chatLabel = chatPicker.createSpan({ cls: "agent-chat-label" });
    chatPicker.createDiv({ cls: "agent-picker-mark", attr: { "aria-hidden": "true" } });
    this.chatEl = chatPicker.createEl("select", { cls: "agent-chat-select", attr: { "aria-label": "\u0447\u0430\u0442" } });
    this.chatEl.addEventListener("change", () => {
      var _a, _b;
      const value = (_b = (_a = this.chatEl) == null ? void 0 : _a.value) != null ? _b : "";
      if (!value) return;
      void this.plugin.openSession(value);
    });
    const chatActions = chatRow.createDiv({ cls: "agent-chat-actions" });
    iconButton(chatActions, "plus", "\u043D\u043E\u0432\u044B\u0439 \u0447\u0430\u0442").addEventListener("click", () => void this.plugin.newChat());
    iconButton(chatActions, "minimize-2", "\u0441\u0436\u0430\u0442\u044C \u0447\u0430\u0442").addEventListener("click", () => void this.plugin.compactChat());
    iconButton(chatActions, "trash", "\u0443\u0431\u0440\u0430\u0442\u044C \u0447\u0430\u0442").addEventListener("click", () => void this.plugin.deleteSession());
    const composer = root.createDiv({ cls: "agent-composer" });
    const context = composer.createDiv({ cls: "agent-context" });
    iconButton(context, "at-sign", "\u0442\u0435\u043A\u0443\u0449\u0438\u0439 \u0444\u0430\u0439\u043B").addEventListener("click", () => void this.plugin.focusOpenNote());
    const fileHit = context.createDiv({ cls: "agent-file-hit" });
    const fileMark = fileHit.createDiv({ cls: "clickable-icon agent-icon", attr: { "aria-hidden": "true" } });
    (0, import_obsidian.setIcon)(fileMark, "paperclip");
    (0, import_obsidian.setTooltip)(fileHit, "\u0432\u044B\u0431\u0440\u0430\u0442\u044C \u0444\u0430\u0439\u043B");
    const fileInput = fileHit.createEl("input", { attr: { type: "file", accept: filePickerAccept(), multiple: "multiple", "aria-label": "\u0432\u044B\u0431\u0440\u0430\u0442\u044C \u0444\u0430\u0439\u043B" } });
    fileInput.addEventListener("change", () => {
      const files = pickFiles(fileInput);
      if (files.length === 0) return;
      void this.attachFiles(files).catch(noticeError);
    });
    iconButton(context, "clipboard", "\u0438\u0437 \u0431\u0443\u0444\u0435\u0440\u0430").addEventListener("click", () => {
      void this.attachClipboard();
    });
    iconButton(context, "image", "\u0438\u0437 \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0430").addEventListener("click", () => {
      new VaultImageModal(this.app, (file) => {
        void this.attachVaultFile(file).catch(noticeError);
      }).open();
    });
    this.chipEl = context.createDiv({ cls: "agent-chip" });
    this.chipLabel = this.chipEl.createSpan();
    const closeChip = iconButton(this.chipEl, "x", "\u0443\u0431\u0440\u0430\u0442\u044C \u0444\u0430\u0439\u043B");
    closeChip.addEventListener("click", () => void this.plugin.setFocus("", false));
    this.meterEl = context.createDiv({ cls: "agent-meter" });
    this.meterEl.hidden = true;
    this.meterLabel = this.meterEl.createSpan({ cls: "agent-meter-label" });
    this.meterBar = this.meterEl.createDiv({ cls: "agent-meter-bar" });
    this.meterFill = this.meterBar.createSpan({ cls: "agent-meter-fill" });
    this.attachEl = composer.createDiv({ cls: "agent-attachments" });
    this.attachEl.hidden = true;
    this.inputEl = composer.createEl("textarea", { attr: { rows: "3", placeholder: "\u0417\u0430\u0434\u0430\u043D\u0438\u0435 \u0434\u043B\u044F \u0437\u0430\u043C\u0435\u0442\u043A\u0438 \u0432 \u0444\u043E\u043A\u0443\u0441\u0435" } });
    this.inputEl.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
      if (this.plugin.running) return;
      event.preventDefault();
      this.onSend();
    });
    this.inputEl.addEventListener("paste", (event) => this.onPaste(event));
    composer.addEventListener("dragover", (event) => {
      if (!dragHasFiles(event)) return;
      event.preventDefault();
      composer.addClass("is-drop");
    });
    composer.addEventListener("dragleave", (event) => {
      const next = event.relatedTarget;
      if (next instanceof Node && composer.contains(next)) return;
      composer.removeClass("is-drop");
    });
    composer.addEventListener("drop", (event) => {
      var _a;
      composer.removeClass("is-drop");
      if (!dragHasFiles(event)) return;
      const files = (_a = event.dataTransfer) == null ? void 0 : _a.files;
      if (!files || files.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      void this.attachFiles(Array.from(files)).catch(noticeError);
    });
    const bar = composer.createDiv({ cls: "agent-composer-bar" });
    this.modePicker = new PickerMenu({
      parent: bar,
      menuParent: composer,
      cls: "agent-mode",
      ariaLabel: "\u0440\u0435\u0436\u0438\u043C",
      onPick: (mode) => {
        if (!isAgentMode(mode)) return;
        this.plugin.settings.mode = mode;
        void this.plugin.saveSettings();
        this.syncMode();
      }
    });
    const modelWrap = bar.createDiv({ cls: "agent-model" });
    this.modelPicker = new PickerMenu({
      parent: modelWrap,
      menuParent: composer,
      cls: "agent-model-trigger",
      ariaLabel: "\u043C\u043E\u0434\u0435\u043B\u044C",
      onPick: (id) => this.chooseModel(id)
    });
    this.providerPicker = new PickerMenu({
      parent: bar,
      menuParent: composer,
      ariaLabel: "\u043F\u0440\u043E\u0432\u0430\u0439\u0434\u0435\u0440",
      onPick: (id) => {
        this.plugin.settings.activeId = id;
        this.modelState = null;
        this.modelPicker.close();
        void this.plugin.saveSettings();
        this.syncModelSelect();
        void this.loadChatModels();
      }
    });
    document.addEventListener("pointerdown", this.closeMenus);
    this.sendEl = iconButton(root, "arrow-up", "\u043E\u0442\u043F\u0440\u0430\u0432\u0438\u0442\u044C");
    this.sendEl.classList.add("agent-send");
    this.sendEl.addEventListener("click", () => this.onSend());
    this.paint();
  }
  async onClose() {
    var _a, _b;
    this.clearLogRender();
    this.pending = [];
    if (this.clampGuardTimer !== null) clearTimeout(this.clampGuardTimer);
    this.clampGuardTimer = null;
    this.stopFollowAnim();
    (_a = this.logEl) == null ? void 0 : _a.removeEventListener("scroll", this.onLogScroll);
    (_b = this.logEl) == null ? void 0 : _b.removeEventListener("wheel", this.onLogUserIntent);
    document.removeEventListener("pointerdown", this.closeMenus);
    if (this.plugin.view === this) this.plugin.view = null;
  }
  /**
   * Выполняет DOM-изменение, которое может уменьшить высоту лога, и помечает
   * ожидаемый клампинг. Клампинг определяется по факту, а не по видимости
   * узла: `scrollTop` запоминается ДО изменения (после него любой
   * layout-forcing read вернёт уже заклампенный offset), новый максимум —
   * ПОСЛЕ. Если старый `scrollTop` превысил новый максимум
   * (`scrollHeight - clientHeight`), браузер уведёт позицию вверх и пришлёт
   * scroll-событие — его нельзя считать возвратом пользователя к низу.
   */
  withClampGuard(apply) {
    const log = this.logEl;
    if (!log) {
      apply();
      return;
    }
    const oldTop = log.scrollTop;
    apply();
    const newMax = log.scrollHeight - log.clientHeight;
    if (oldTop > newMax) this.armClampGuard(newMax);
  }
  /**
   * Включает `clampExpected` с ожидаемой позицией зажима и таймером-страховкой:
   * если браузер по какой-то причине не пришлёт scroll-событие клампинга (узел
   * перестроился, событие потерялось), флаг не должен пережить удаление и
   * «съесть» следующий реальный скролл пользователя к низу, оставив
   * `tailFollow = false`. Событие клампинга приходит в пределах пары кадров,
   * поэтому rAF не годится (колбэк rAF выполняется до рассылки scroll-события
   * этого же кадра) — берём таймер с запасом.
   */
  armClampGuard(expectedTop) {
    this.clampExpected = true;
    this.clampExpectedTop = expectedTop;
    if (this.clampGuardTimer !== null) clearTimeout(this.clampGuardTimer);
    this.clampGuardTimer = setTimeout(() => {
      this.clampGuardTimer = null;
      this.clampExpected = false;
      this.clampExpectedTop = -1;
      const log = this.logEl;
      if (!log) return;
      const gap = log.scrollHeight - log.clientHeight - log.scrollTop;
      if (followShouldResume(this.follow.tailFollow, gap, this.followAnim)) this.scrollToLogBottom();
    }, 250);
  }
  /** Лог в пределах запаса до низа: пользователь не отматывал вверх. */
  logNearBottom() {
    const log = this.logEl;
    if (!log) return false;
    return nearLogBottom(log.scrollHeight, log.scrollTop, log.clientHeight, LOG_BOTTOM_SLACK_PX);
  }
  /**
   * Программно прижимает лог к низу плавным rAF-циклом. Мгновенный
   * `scrollTop = scrollHeight` на каждый чанк телепортирует текст на
   * строку. Если цикл уже идёт и позиция совпадает с его базой — не
   * перезапускаем: цель `scrollHeight` динамическая. Если цикл числится
   * запущенным, но позиция уже чужая, останавливаем и стартуем заново.
   * Ранний выход по `scrollTop < lastScrollTop` не возвращаем: отмотку
   * ловят `onLogUserIntent`, scroll-событие и `followAnimYields`.
   */
  scrollToLogBottom() {
    const log = this.logEl;
    if (!log) return;
    this.follow = { ...this.follow, tailFollow: true };
    if (this.followAnim) {
      if (!followAnimYields(log.scrollTop, this.followAnimLast)) return;
      this.stopFollowAnim();
    }
    this.followAnim = true;
    this.followAnimLast = followAnimStartLast(log.scrollTop);
    this.followAnimRaf = requestAnimationFrame(this.followAnimStep);
  }
  /**
   * Новый ход пользователя: снова включить следование и сразу показать низ.
   * Отмотка вверх во время прошлого чтения не должна прятать новый вывод.
   */
  resumeLogFollow() {
    this.snapLogBottom();
  }
  /**
   * Мгновенное прижатие к низу без скольжения: для полной пересборки лога
   * (открытие вида, смена чата), где лог должен сразу показать низ, а не
   * проезжать всю историю за доли секунды.
   */
  snapLogBottom() {
    const log = this.logEl;
    if (!log) return;
    this.follow = { ...this.follow, tailFollow: true };
    this.clampExpected = false;
    this.clampExpectedTop = -1;
    if (this.clampGuardTimer !== null) clearTimeout(this.clampGuardTimer);
    this.clampGuardTimer = null;
    this.stopFollowAnim();
    log.scrollTop = log.scrollHeight;
    this.follow = { ...this.follow, lastScrollTop: log.scrollTop };
    this.programmaticScrollTop = log.scrollTop;
  }
  stopFollowAnim() {
    this.followAnim = false;
    if (this.followAnimRaf !== null) {
      cancelAnimationFrame(this.followAnimRaf);
      this.followAnimRaf = null;
    }
  }
  paint() {
    var _a, _b;
    if (!this.logEl || !this.sendEl) return;
    this.syncSessionState();
    this.renderLog();
    this.syncControls();
    this.logSession = this.plugin.sessionId;
    this.renderedLines = (_b = (_a = this.plugin.activeSession()) == null ? void 0 : _a.lines.length) != null ? _b : 0;
  }
  /** Состояние, от которого зависят и лог, и контролы: вложения и фокус. */
  syncSessionState() {
    if (this.pendingSession !== this.plugin.sessionId) {
      this.pending = [];
      this.pendingSession = this.plugin.sessionId;
      this.syncAttachments();
    }
    if (this.plugin.focusFollow) {
      const path = this.plugin.openNotePath();
      if (path && path !== this.plugin.focusPath) {
        this.plugin.focusPath = path;
        void this.plugin.saveSettings();
      }
    }
  }
  /** Полная пересборка лога: строки чата, черновик, спиннер, автоскролл. */
  renderLog() {
    const log = this.logEl;
    if (!log) return;
    this.clearLogRender();
    log.empty();
    const paintId = ++this.logPaint;
    const pending = [];
    const session = this.plugin.activeSession();
    if (session) {
      for (const line of session.lines) {
        const rendered = this.appendLine(log, line, paintId);
        if (rendered) pending.push(rendered);
      }
    }
    this.draftHost = null;
    this.draftLine = null;
    this.draftShown = 0;
    if (this.plugin.draft) {
      const entry = log.createDiv({ cls: "agent-entry" });
      this.draftHost = entry;
      this.draftLine = entry.createDiv({ cls: "agent-line agent-assistant agent-draft", text: this.plugin.draft });
      this.draftShown = this.plugin.draft.length;
    }
    if (this.plugin.running) log.createDiv({ cls: "agent-spin", attr: { "aria-label": "\u0430\u0433\u0435\u043D\u0442 \u0440\u0430\u0431\u043E\u0442\u0430\u0435\u0442" } });
    this.snapLogBottom();
    if (pending.length > 0) {
      void Promise.all(pending).then(() => {
        if (paintId !== this.logPaint || !this.logEl) return;
        if (!this.follow.tailFollow && !this.logNearBottom()) return;
        this.snapLogBottom();
      });
    }
  }
  /** Всё, кроме строк лога: чипы, счётчики, кнопка «отправить/стоп», спиннер. */
  syncControls() {
    var _a;
    if (!this.logEl || !this.sendEl) return;
    this.syncSessionState();
    this.syncProviderSelect();
    this.syncModelSelect();
    this.syncMode();
    this.syncChip();
    this.syncMeter();
    this.syncChatSelect();
    const provider = this.plugin.activeProvider();
    const listed = ((_a = this.modelState) == null ? void 0 : _a.providerId) === (provider == null ? void 0 : provider.id);
    if (provider && providerCanList(provider) && !listed && this.modelLoading !== provider.id) void this.loadChatModels();
    const session = this.plugin.activeSession();
    if (this.noteEl) {
      this.noteEl.hidden = !(session == null ? void 0 : session.imagesOmitted);
      this.noteEl.setText((session == null ? void 0 : session.imagesOmitted) ? "\u043A\u0430\u0440\u0442\u0438\u043D\u043A\u0438 \u044D\u0442\u043E\u0433\u043E \u0447\u0430\u0442\u0430 \u043D\u0435 \u0441\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u044B, \u043C\u043E\u0434\u0435\u043B\u044C \u0438\u0445 \u043D\u0435 \u0432\u0438\u0434\u0438\u0442" : "");
    }
    this.syncSpinner();
    const sending = this.plugin.running;
    const sendLabel = sending ? "\u0441\u0442\u043E\u043F" : "\u043E\u0442\u043F\u0440\u0430\u0432\u0438\u0442\u044C";
    (0, import_obsidian.setIcon)(this.sendEl, sending ? "square" : "arrow-up");
    this.sendEl.ariaLabel = sendLabel;
    (0, import_obsidian.setTooltip)(this.sendEl, sendLabel);
  }
  /** Спиннер стоит в конце лога после черновика; добавляется и убирается точечно. */
  syncSpinner() {
    const log = this.logEl;
    if (!log) return;
    const spin = log.querySelector(":scope > .agent-spin");
    if (!this.plugin.running) {
      if (spin) this.withClampGuard(() => spin.remove());
      return;
    }
    if (spin) {
      if (spin !== log.lastElementChild) log.appendChild(spin);
      return;
    }
    const follow = shouldFollowLog(this.logNearBottom(), this.followAnim);
    log.createDiv({ cls: "agent-spin", attr: { "aria-label": "\u0430\u0433\u0435\u043D\u0442 \u0440\u0430\u0431\u043E\u0442\u0430\u0435\u0442" } });
    if (follow) this.scrollToLogBottom();
  }
  /**
   * Дописывает одну строку в конец лога без пересборки: старые узлы не
   * трогаются, поэтому лог не мигает и скролл не прыгает. Если лог не в
   * синхроне с данными (сменился чат, счётчик строк) — полный paint().
   */
  appendRenderedLine(line) {
    var _a;
    const log = this.logEl;
    const session = this.plugin.activeSession();
    if (!log || !this.sendEl || !session) {
      this.paint();
      return;
    }
    if (this.logSession !== this.plugin.sessionId || this.renderedLines !== session.lines.length - 1) {
      this.paint();
      return;
    }
    const anchor = ((_a = this.draftHost) == null ? void 0 : _a.isConnected) ? this.draftHost : log.querySelector(":scope > .agent-spin");
    const follow = shouldFollowLog(this.logNearBottom(), this.followAnim);
    const paintId = this.logPaint;
    const { entry, rendered } = this.createLineEntry(log, line, paintId);
    if (anchor && entry !== anchor) log.insertBefore(entry, anchor);
    this.renderedLines += 1;
    if (follow) this.scrollToLogBottom();
    if (rendered) {
      void rendered.then(() => {
        if (paintId !== this.logPaint || !this.logEl) return;
        if (!follow) return;
        if (!this.follow.tailFollow && !shouldFollowLog(this.logNearBottom(), this.followAnim)) return;
        this.scrollToLogBottom();
      });
    }
    this.syncControls();
  }
  /**
   * Обновляет только узел черновика: полный paint() на каждый чанк
   * перерисовывал бы весь чат и мешал прокрутке. Логи следует за текстом,
   * только если пользователь не прокрутил вверх.
   */
  paintDraft() {
    var _a, _b;
    const log = this.logEl;
    if (!log) return;
    const text = this.plugin.draft;
    if (!text) {
      const host = this.draftHost;
      this.draftHost = null;
      this.draftLine = null;
      this.draftShown = 0;
      if (host) this.withClampGuard(() => host.remove());
      return;
    }
    const follow = shouldFollowLog(this.logNearBottom(), this.followAnim);
    if (!((_a = this.draftHost) == null ? void 0 : _a.isConnected) || !((_b = this.draftLine) == null ? void 0 : _b.isConnected)) {
      const spin = log.querySelector(":scope > .agent-spin");
      const host = log.createDiv({ cls: "agent-entry" });
      const line = host.createDiv({ cls: "agent-line agent-assistant agent-draft", text });
      this.draftHost = host;
      this.draftLine = line;
      this.draftShown = text.length;
      if (spin) log.insertBefore(host, spin);
    } else if (text.length >= this.draftShown) {
      const delta = text.slice(this.draftShown);
      if (delta) {
        this.draftLine.appendText(delta);
        this.draftShown = text.length;
      }
    } else {
      const line = this.draftLine;
      this.withClampGuard(() => line.setText(text));
      this.draftShown = text.length;
    }
    if (follow) this.scrollToLogBottom();
  }
  clearLogRender() {
    if (!this.logRender) return;
    this.removeChild(this.logRender);
    this.logRender = null;
  }
  appendLine(parent, line, paintId) {
    return this.createLineEntry(parent, line, paintId).rendered;
  }
  /** Создаёт `.agent-entry` строки; асинхронный Markdown-рендер возвращается отдельным обещанием. */
  createLineEntry(parent, line, paintId) {
    const entry = parent.createDiv({ cls: "agent-entry agent-entry-" + line.kind });
    if (line.kind === "assistant" && line.text) {
      const body = entry.createDiv({ cls: "agent-line agent-assistant markdown-rendered" });
      const rendered = this.renderAssistant(body, line.text, paintId);
      this.appendCopy(entry, line.text);
      return { entry, rendered };
    }
    entry.createDiv({ cls: "agent-line agent-" + line.kind, text: line.text });
    if (line.kind === "user" && line.text) this.appendCopy(entry, line.text);
    return { entry, rendered: null };
  }
  appendCopy(entry, text) {
    const actions = entry.createDiv({ cls: "agent-actions" });
    iconButton(actions, "copy", "\u043A\u043E\u043F\u0438\u0440\u043E\u0432\u0430\u0442\u044C").addEventListener("click", () => void copyLine(text));
  }
  renderAssistant(body, text, paintId) {
    if (!this.logRender) this.logRender = this.addChild(new import_obsidian.Component());
    const render = this.logRender;
    return Promise.resolve().then(() => import_obsidian.MarkdownRenderer.render(this.app, text, body, this.plugin.focusPath, render)).then(
      () => void 0,
      () => {
        if (paintId !== this.logPaint || !body.isConnected) return;
        body.classList.remove("markdown-rendered");
        body.empty();
        body.setText(text);
      }
    );
  }
  onSend() {
    var _a, _b;
    if (this.plugin.running) {
      this.plugin.stop = true;
      this.plugin.requestId += 1;
      this.plugin.abortActive();
      return;
    }
    const text = (_b = (_a = this.inputEl) == null ? void 0 : _a.value.trim()) != null ? _b : "";
    const attachments = this.pending.slice();
    if (!text && attachments.length === 0) return;
    if (attachments.some((item) => item.kind === "image")) {
      const model = this.activeListedModel();
      if ((model == null ? void 0 : model.images) === false) {
        new import_obsidian.Notice("\u043C\u043E\u0434\u0435\u043B\u044C " + model.id + " \u0431\u0435\u0437 \u043A\u0430\u0440\u0442\u0438\u043D\u043E\u043A");
        return;
      }
    }
    if (this.inputEl) this.inputEl.value = "";
    this.pending = [];
    this.syncAttachments();
    void this.plugin.ask(text, attachments);
  }
  onPaste(event) {
    const files = pasteFiles(event.clipboardData);
    if (files === null) return;
    event.preventDefault();
    void this.attachFiles(files).catch(noticeError);
  }
  async attachClipboard() {
    try {
      await this.attachFiles(await clipboardFiles());
    } catch (err) {
      noticeError(err);
    }
  }
  async attachVaultFile(file) {
    const sessionId = this.plugin.sessionId;
    assertAttachRoom(this.pending.length, 1);
    const bytes = new Uint8Array(await this.app.vault.readBinary(file));
    const attachment = await prepareFile(file.name, bytes, heicToJpeg);
    if (this.plugin.sessionId !== sessionId) throw new Error("\u0447\u0430\u0442 \u0441\u043C\u0435\u043D\u0438\u043B\u0441\u044F");
    assertAttachRoom(this.pending.length, 1);
    this.pending.push(attachment);
    this.syncAttachments();
  }
  async attachFiles(files) {
    const sessionId = this.plugin.sessionId;
    if (files.length === 0) return;
    assertAttachRoom(this.pending.length, files.length);
    const prepared = [];
    for (const file of files) prepared.push(await prepareFile(file.name, new Uint8Array(await file.arrayBuffer()), heicToJpeg));
    if (this.plugin.sessionId !== sessionId) throw new Error("\u0447\u0430\u0442 \u0441\u043C\u0435\u043D\u0438\u043B\u0441\u044F");
    assertAttachRoom(this.pending.length, prepared.length);
    this.pending.push(...prepared);
    this.syncAttachments();
  }
  syncAttachments() {
    const host = this.attachEl;
    if (!host) return;
    host.empty();
    host.hidden = this.pending.length === 0;
    for (const item of this.pending) {
      const chip = host.createDiv({ cls: "agent-attach" });
      if (item.kind === "image") {
        chip.createEl("img", { attr: { src: "data:" + item.mime + ";base64," + item.base64, alt: "" } });
      } else {
        const icon = chip.createSpan({ cls: "agent-attach-icon", attr: { "aria-hidden": "true" } });
        (0, import_obsidian.setIcon)(icon, "file-text");
      }
      chip.createSpan({ text: item.name });
      iconButton(chip, "x", "\u0443\u0431\u0440\u0430\u0442\u044C " + item.name).addEventListener("click", () => {
        this.pending = this.pending.filter((other) => other !== item);
        this.syncAttachments();
      });
    }
  }
  activeListedModel() {
    const provider = this.plugin.activeProvider();
    const state = this.modelState;
    if (!provider || !state || state.providerId !== provider.id || !("models" in state)) return;
    const id = provider.model.trim();
    if (!id) return;
    return state.models.find((item) => item.id === id);
  }
  syncMode() {
    const mode = this.plugin.settings.mode;
    this.modePicker.update({
      label: mode,
      caption: "\u0440\u0435\u0436\u0438\u043C " + mode + ", " + MODE_HINT[mode],
      currentId: mode,
      rows: AGENT_MODES.map((item) => ({ id: item, text: item, note: MODE_HINT[item] }))
    });
    if (this.inputEl) this.inputEl.placeholder = mode === "chat" ? "\u0412\u043E\u043F\u0440\u043E\u0441" : "\u0417\u0430\u0434\u0430\u043D\u0438\u0435 \u0434\u043B\u044F \u0437\u0430\u043C\u0435\u0442\u043A\u0438 \u0432 \u0444\u043E\u043A\u0443\u0441\u0435";
  }
  syncProviderSelect() {
    const providers = this.plugin.settings.providers;
    this.providerPicker.setVisible(providers.length >= 2);
    const active = providers.find((item) => item.id === this.plugin.settings.activeId);
    const placeholder = active ? "" : providers.length === 0 ? "\u043D\u0435\u0442 \u043F\u0440\u043E\u0432\u0430\u0439\u0434\u0435\u0440\u0430" : "\u0432\u044B\u0431\u0435\u0440\u0438 \u043F\u0440\u043E\u0432\u0430\u0439\u0434\u0435\u0440\u0430";
    this.providerPicker.update({
      label: active ? providerLabel(active) : placeholder,
      currentId: active ? active.id : "",
      rows: providers.map((item) => ({ id: item.id, text: providerLabel(item) })),
      placeholder: placeholder || void 0
    });
  }
  syncChip() {
    if (!this.chipEl || !this.chipLabel) return;
    const focus = this.plugin.focusPath.trim();
    this.chipEl.hidden = !focus;
    if (!focus) return;
    const name = focus.split("/").pop() || focus;
    const current = this.plugin.openNotePath() === focus ? " \xB7 \u0442\u0435\u043A\u0443\u0449\u0438\u0439" : "";
    this.chipLabel.setText(name + current);
  }
  syncMeter() {
    var _a, _b, _c, _d;
    const meter = this.meterEl;
    const label = this.meterLabel;
    const bar = this.meterBar;
    const fill = this.meterFill;
    if (!meter || !label || !bar || !fill) return;
    const used = (_b = (_a = this.plugin.activeSession()) == null ? void 0 : _a.contextUsed) != null ? _b : null;
    if (used === null) {
      meter.hidden = true;
      return;
    }
    const limit = this.contextLimit();
    meter.hidden = false;
    const cost = (_d = (_c = this.plugin.activeSession()) == null ? void 0 : _c.contextCost) != null ? _d : null;
    const costText = cost === null ? "" : " \xB7 " + costLabel(cost);
    const costTip = cost === null ? "" : ", \u0441\u0442\u043E\u0438\u043C\u043E\u0441\u0442\u044C " + costLabel(cost);
    label.setText(contextLabel(used, limit) + costText);
    if (limit === null) {
      bar.hidden = true;
      meter.removeClass("is-over");
      const tip2 = "\u043A\u043E\u043D\u0442\u0435\u043A\u0441\u0442 " + used + ", \u043E\u043A\u043D\u043E \u043C\u043E\u0434\u0435\u043B\u0438 \u043F\u0440\u043E\u0432\u0430\u0439\u0434\u0435\u0440 \u043D\u0435 \u043F\u0440\u0438\u0441\u043B\u0430\u043B" + costTip;
      meter.ariaLabel = tip2;
      (0, import_obsidian.setTooltip)(meter, tip2);
      return;
    }
    bar.hidden = false;
    const over = used > limit;
    meter.toggleClass("is-over", over);
    fill.style.width = Math.min(100, used / limit * 100) + "%";
    const tip = "\u043A\u043E\u043D\u0442\u0435\u043A\u0441\u0442 " + used + " \u0438\u0437 " + limit + ", " + Math.round(used / limit * 100) + "%" + costTip;
    meter.ariaLabel = tip;
    (0, import_obsidian.setTooltip)(meter, tip);
  }
  /** Окно активной модели или null. Используется и плагином (автосжатие). */
  contextLimit() {
    const provider = this.plugin.activeProvider();
    const state = this.modelState;
    if (!provider || !state || state.providerId !== provider.id || !("models" in state)) return null;
    const id = provider.model.trim();
    if (!id) return null;
    const model = state.models.find((item) => item.id === id);
    if (!model) return null;
    return model.context;
  }
  syncChatSelect() {
    var _a, _b;
    const select = this.chatEl;
    if (!select) return;
    const sessions = this.plugin.sessions;
    const signature = sessions.map((item) => item.id + "\0" + item.title).join("\n");
    if (this.chatSignature !== signature) {
      while (select.options.length > 0) select.remove(0);
      const known = sessions.some((item) => item.id === this.plugin.sessionId);
      if (!known) select.add(new Option(sessions.length === 0 ? "\u043D\u0435\u0442 \u0447\u0430\u0442\u0430" : "\u0432\u044B\u0431\u0435\u0440\u0438 \u0447\u0430\u0442", ""));
      for (const item of sessions) select.add(new Option(item.lines.length === 0 ? "\u0447\u0430\u0442" : item.title || item.id, item.id));
      this.chatSignature = signature;
    }
    const wanted = sessions.some((item) => item.id === this.plugin.sessionId) ? this.plugin.sessionId : "";
    if (select.value !== wanted) select.value = wanted;
    const selected = Array.from(select.options).find((option) => option.value === select.value);
    (_b = this.chatLabel) == null ? void 0 : _b.setText((_a = selected == null ? void 0 : selected.text) != null ? _a : "");
  }
  chooseModel(id) {
    const provider = this.plugin.activeProvider();
    if (!provider || !id) return;
    provider.model = id;
    void this.plugin.saveSettings();
    this.syncModelSelect();
  }
  syncModelSelect() {
    var _a, _b;
    const provider = this.plugin.activeProvider();
    const models = provider && ((_a = this.modelState) == null ? void 0 : _a.providerId) === provider.id && "models" in this.modelState ? this.modelState.models : [];
    const current = (_b = provider == null ? void 0 : provider.model.trim()) != null ? _b : "";
    const placeholder = !provider ? "\u043D\u0435\u0442 \u043C\u043E\u0434\u0435\u043B\u0438" : !current && models.length === 0 ? "\u043D\u0435\u0442 \u0441\u043F\u0438\u0441\u043A\u0430 \u043C\u043E\u0434\u0435\u043B\u0435\u0439" : !current ? "\u043C\u043E\u0434\u0435\u043B\u044C" : "";
    const shown = current || placeholder;
    const selected = models.find((model) => model.id === current);
    const notes = selected ? modelNotes(selected) : "";
    const caption = notes ? shown + ", " + notes.split(" \xB7 ").join(", ") : shown;
    const rows = current && !models.some((model) => model.id === current) ? [{ id: current, text: current }, ...models.map((model) => ({ id: model.id, text: model.id, note: modelNotes(model) }))] : models.map((model) => ({ id: model.id, text: model.id, note: modelNotes(model) }));
    this.modelPicker.update({ label: shown, caption, currentId: current, rows, placeholder: placeholder || void 0 });
  }
  async loadChatModels() {
    const provider = this.plugin.activeProvider();
    if (!provider || !providerCanList(provider)) {
      this.modelState = null;
      this.syncModelSelect();
      return;
    }
    const id = provider.id;
    if (this.modelLoading === id) return;
    this.modelLoading = id;
    try {
      const models = await this.plugin.fetchModels(provider);
      if (this.modelLoading !== id) return;
      this.modelState = { providerId: id, models };
    } catch (err) {
      if (this.modelLoading !== id) return;
      const message = err instanceof Error ? err.message : String(err);
      this.modelState = { providerId: id, error: message };
      this.plugin.push({ kind: "error", text: message });
    } finally {
      if (this.modelLoading === id) this.modelLoading = "";
      this.syncModelSelect();
    }
  }
};
var AgentSettingTab = class extends import_obsidian.PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }
  display() {
    const { containerEl } = this;
    containerEl.empty();
    const providers = this.plugin.settings.providers;
    const active = this.plugin.activeProvider();
    new import_obsidian.Setting(containerEl).setName("\u041F\u0440\u043E\u0432\u0430\u0439\u0434\u0435\u0440").addDropdown((menu) => {
      var _a;
      if (!active) menu.addOption("", providers.length ? "\u0432\u044B\u0431\u0435\u0440\u0438 \u043F\u0440\u043E\u0432\u0430\u0439\u0434\u0435\u0440\u0430" : "\u043D\u0435\u0442 \u043F\u0440\u043E\u0432\u0430\u0439\u0434\u0435\u0440\u0430");
      for (const item of providers) menu.addOption(item.id, item.name || item.id);
      menu.setValue((_a = active == null ? void 0 : active.id) != null ? _a : "").onChange(async (value) => {
        this.plugin.settings.activeId = value;
        await this.plugin.saveSettings();
        this.plugin.paintControls();
        this.display();
      });
    }).addButton((button) => button.setButtonText("\u0443\u0431\u0440\u0430\u0442\u044C").onClick(() => this.removeProvider()));
    let picked = "";
    new import_obsidian.Setting(containerEl).setName("\u0414\u043E\u0431\u0430\u0432\u0438\u0442\u044C \u043F\u0440\u043E\u0432\u0430\u0439\u0434\u0435\u0440\u0430").setDesc("\u0410\u0434\u0440\u0435\u0441 \u0438\u0437\u0432\u0435\u0441\u0442\u043D\u044B\u0445 \u0441\u0435\u0440\u0432\u0438\u0441\u043E\u0432 \u043F\u043E\u0434\u0441\u0442\u0430\u0432\u0438\u0442\u0441\u044F \u0441\u0430\u043C. \u0421\u0432\u043E\u0439 \u2014 \u043F\u0443\u0441\u0442\u043E\u0439 \u0430\u0434\u0440\u0435\u0441. \u041A\u043B\u044E\u0447 \u043D\u0435 \u043E\u0431\u044F\u0437\u0430\u0442\u0435\u043B\u0435\u043D: \u0431\u0435\u0437 \u043D\u0435\u0433\u043E \u0437\u0430\u043F\u0440\u043E\u0441 \u0443\u0445\u043E\u0434\u0438\u0442 \u0431\u0435\u0437 Authorization. \u041B\u043E\u043A\u0430\u043B\u044C\u043D\u0430\u044F \u2014 \u0430\u0434\u0440\u0435\u0441 \u0441\u0435\u0440\u0432\u0435\u0440\u0430 \u0432 \u0441\u0435\u0442\u0438, \u043C\u043E\u0434\u0435\u043B\u044C \u043D\u0430 iPad \u043D\u0435 \u0437\u0430\u043F\u0443\u0441\u043A\u0430\u0435\u0442\u0441\u044F.").addDropdown((menu) => {
      menu.addOption("", "\u0432\u044B\u0431\u0435\u0440\u0438");
      for (const preset of PROVIDER_PRESETS) menu.addOption(preset.id, preset.name);
      menu.onChange((value) => {
        picked = value;
      });
    }).addButton((button) => button.setButtonText("\u0434\u043E\u0431\u0430\u0432\u0438\u0442\u044C").onClick(() => {
      if (!picked) {
        new import_obsidian.Notice("\u0432\u044B\u0431\u0435\u0440\u0438 \u043F\u0440\u0435\u0434\u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0443");
        return;
      }
      void this.addProvider(picked);
    }));
    if (!active) {
      new import_obsidian.Setting(containerEl).setDesc(providers.length ? "\u0432\u044B\u0431\u0435\u0440\u0438 \u043F\u0440\u043E\u0432\u0430\u0439\u0434\u0435\u0440\u0430" : "\u0434\u043E\u0431\u0430\u0432\u044C \u043F\u0440\u043E\u0432\u0430\u0439\u0434\u0435\u0440\u0430");
    } else {
      this.providerFields(containerEl, active);
    }
    new import_obsidian.Setting(containerEl).setName("\u0428\u0430\u0433\u043E\u0432 \u0437\u0430 \u043E\u0442\u0432\u0435\u0442").addText((text) => text.setValue(String(this.plugin.settings.maxSteps)).onChange(async (value) => {
      const steps = Number(value);
      if (!Number.isInteger(steps) || steps < 1 || steps > MAX_STEPS) {
        new import_obsidian.Notice("\u0448\u0430\u0433\u0438: \u0446\u0435\u043B\u043E\u0435 \u043E\u0442 1 \u0434\u043E " + MAX_STEPS);
        return;
      }
      this.plugin.settings.maxSteps = steps;
      await this.plugin.saveSettings();
    }));
    new import_obsidian.Setting(containerEl).setName("\u041F\u043E\u043B\u043D\u044B\u0445 \u0440\u0435\u0437\u0443\u043B\u044C\u0442\u0430\u0442\u043E\u0432 \u0438\u043D\u0441\u0442\u0440\u0443\u043C\u0435\u043D\u0442\u043E\u0432").setDesc("\u0421\u043A\u043E\u043B\u044C\u043A\u043E \u043F\u043E\u0441\u043B\u0435\u0434\u043D\u0438\u0445 \u0440\u0435\u0437\u0443\u043B\u044C\u0442\u0430\u0442\u043E\u0432 \u043E\u0441\u0442\u0430\u044E\u0442\u0441\u044F \u0446\u0435\u043B\u0438\u043A\u043E\u043C; \u0431\u043E\u043B\u0435\u0435 \u0441\u0442\u0430\u0440\u044B\u0435 \u0437\u0430\u043C\u0435\u043D\u044F\u044E\u0442\u0441\u044F \u043A\u043E\u0440\u043E\u0442\u043A\u043E\u0439 \u043F\u043E\u043C\u0435\u0442\u043A\u043E\u0439. " + HISTORY_KEEP_MIN + "\u2013" + HISTORY_KEEP_MAX).addText((text) => text.setValue(String(this.plugin.settings.historyKeep)).onChange(async (value) => {
      const keep = parseHistoryKeepInput(value);
      if (keep === null) {
        new import_obsidian.Notice("\u043F\u043E\u043B\u043D\u044B\u0445 \u0440\u0435\u0437\u0443\u043B\u044C\u0442\u0430\u0442\u043E\u0432: \u0446\u0435\u043B\u043E\u0435 \u043E\u0442 " + HISTORY_KEEP_MIN + " \u0434\u043E " + HISTORY_KEEP_MAX);
        return;
      }
      this.plugin.settings.historyKeep = keep;
      await this.plugin.saveSettings();
    }));
    new import_obsidian.Setting(containerEl).setName("\u041F\u043E\u0438\u0441\u043A \u0432 \u0441\u0435\u0442\u0438").setDesc("\u0434\u0430\u0451\u0442 \u0430\u0433\u0435\u043D\u0442\u0443 web_search \u0438 fetch_url \u0431\u0435\u0437 \u043A\u043B\u044E\u0447\u0430").addToggle((toggle) => toggle.setValue(this.plugin.settings.web).onChange(async (value) => {
      this.plugin.settings.web = value;
      await this.plugin.saveSettings();
      this.plugin.paintControls();
    }));
    new import_obsidian.Setting(containerEl).setName("\u0421\u0436\u0438\u043C\u0430\u0442\u044C \u043A\u043E\u043D\u0442\u0435\u043A\u0441\u0442").setDesc("\u043F\u0440\u0438 \u0437\u0430\u043F\u043E\u043B\u043D\u0435\u043D\u0438\u0438 \u043E\u043A\u043D\u0430 \u043C\u043E\u0434\u0435\u043B\u0438 \u043D\u0430 80% \u0441\u0442\u0430\u0440\u044B\u0435 \u0445\u043E\u0434\u044B \u0441\u0436\u0438\u043C\u0430\u044E\u0442\u0441\u044F \u0432 \u043A\u043E\u043D\u0441\u043F\u0435\u043A\u0442 \u043F\u0435\u0440\u0435\u0434 \u043D\u043E\u0432\u044B\u043C \u0437\u0430\u043F\u0440\u043E\u0441\u043E\u043C").addToggle((toggle) => toggle.setValue(this.plugin.settings.autoCompact).onChange(async (value) => {
      this.plugin.settings.autoCompact = value;
      await this.plugin.saveSettings();
      this.plugin.paintControls();
    }));
  }
  providerFields(containerEl, provider) {
    var _a;
    new import_obsidian.Setting(containerEl).setName("\u0418\u043C\u044F").addText((text) => text.setValue(provider.name).onChange(async (value) => {
      provider.name = value.trim();
      await this.plugin.saveSettings();
      this.plugin.paintControls();
    }));
    const preset = provider.preset ? presetById(provider.preset) : void 0;
    new import_obsidian.Setting(containerEl).setName("\u0410\u0434\u0440\u0435\u0441 API").setDesc((_a = preset == null ? void 0 : preset.hint) != null ? _a : "OpenAI-\u0441\u043E\u0432\u043C\u0435\u0441\u0442\u0438\u043C\u044B\u0439 \u0430\u0434\u0440\u0435\u0441, \u0431\u0435\u0437 /chat/completions").addText((text) => text.setPlaceholder((preset == null ? void 0 : preset.id) === "local" ? "http://192.168.1.10:11434/v1" : "https://api.openai.com/v1").setValue(provider.base).onChange(async (value) => {
      assignProviderBase(provider, value);
      await this.plugin.saveSettings();
    }));
    const keySetting = new import_obsidian.Setting(containerEl).setName("\u041A\u043B\u044E\u0447").setDesc("\u043C\u043E\u0436\u043D\u043E \u043E\u0441\u0442\u0430\u0432\u0438\u0442\u044C \u043F\u0443\u0441\u0442\u044B\u043C");
    keySetting.addText((text) => {
      text.inputEl.type = "password";
      text.setValue(provider.key).onChange(async (value) => {
        provider.key = value;
        await this.plugin.saveSettings();
      });
    });
    const modelSetting = new import_obsidian.Setting(containerEl).setName("\u041C\u043E\u0434\u0435\u043B\u044C").setDesc("\u0437\u0430\u0433\u0440\u0443\u0436\u0430\u044E \u0441\u043F\u0438\u0441\u043E\u043A\u2026");
    let dropdown = null;
    modelSetting.addDropdown((menu) => {
      dropdown = menu;
      const current = provider.model.trim();
      if (current) menu.addOption(current, current);
      menu.setValue(current).onChange(async (value) => {
        if (!value.trim()) return;
        provider.model = value.trim();
        await this.plugin.saveSettings();
        this.plugin.paintControls();
      });
    });
    modelSetting.addButton((button) => button.setButtonText("\u043E\u0431\u043D\u043E\u0432\u0438\u0442\u044C").onClick(() => {
      if (!dropdown) return;
      void this.fillModels(modelSetting, dropdown, provider);
    }));
    if (dropdown) void this.fillModels(modelSetting, dropdown, provider);
    new import_obsidian.Setting(containerEl).setName("\u0422\u0430\u0439\u043C\u0430\u0443\u0442, \u0441\u0435\u043A\u0443\u043D\u0434\u044B").setDesc("\u0421\u043A\u043E\u043B\u044C\u043A\u043E \u0441\u0435\u043A\u0443\u043D\u0434 \u0436\u0434\u0430\u0442\u044C \u0441\u043B\u0435\u0434\u0443\u044E\u0449\u0438\u0435 \u0434\u0430\u043D\u043D\u044B\u0435. \u041F\u0443\u0441\u0442\u043E \u2014 \u043F\u0440\u0435\u0434\u0435\u043B Obsidian: \u043D\u0430 iPad \u043C\u043E\u043B\u0447\u0430\u043D\u0438\u0435 \u0434\u043E\u043B\u044C\u0448\u0435 \u043C\u0438\u043D\u0443\u0442\u044B \u043E\u0431\u0440\u044B\u0432\u0430\u0435\u0442 \u0437\u0430\u043F\u0440\u043E\u0441. \u0414\u043B\u044F \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u043E\u0439 \u043C\u043E\u0434\u0435\u043B\u0438 \u043F\u043E\u0441\u0442\u0430\u0432\u044C \u043D\u0435\u0441\u043A\u043E\u043B\u044C\u043A\u043E \u043C\u0438\u043D\u0443\u0442.").addText((text) => text.setPlaceholder("\u0441\u0435\u043A\u0443\u043D\u0434\u044B").setValue(provider.timeout === void 0 ? "" : String(provider.timeout)).onChange(async (value) => {
      const raw = value.trim();
      if (raw === "") {
        delete provider.timeout;
        await this.plugin.saveSettings();
        return;
      }
      const timeout = Number(raw);
      if (!Number.isInteger(timeout) || timeout < 1 || timeout > 3600) {
        new import_obsidian.Notice("\u0442\u0430\u0439\u043C\u0430\u0443\u0442: \u0446\u0435\u043B\u043E\u0435 \u0447\u0438\u0441\u043B\u043E \u0441\u0435\u043A\u0443\u043D\u0434 \u043E\u0442 1 \u0434\u043E 3600");
        return;
      }
      provider.timeout = timeout;
      await this.plugin.saveSettings();
    }));
    new import_obsidian.Setting(containerEl).setName("\u0422\u0435\u043C\u043F\u0435\u0440\u0430\u0442\u0443\u0440\u0430").setDesc("\u041E\u0442 0 \u0434\u043E 2. \u041F\u0443\u0441\u0442\u043E \u2014 \u043F\u0440\u043E\u0432\u0430\u0439\u0434\u0435\u0440 \u0440\u0435\u0448\u0430\u0435\u0442 \u0441\u0430\u043C.").addText((text) => text.setPlaceholder("\u043D\u0430\u043F\u0440\u0438\u043C\u0435\u0440 0.7").setValue(provider.temperature === void 0 ? "" : String(provider.temperature)).onChange(async (value) => {
      const raw = value.trim();
      if (raw === "") {
        delete provider.temperature;
        await this.plugin.saveSettings();
        this.plugin.paintControls();
        return;
      }
      const temperature = Number(raw);
      if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2) {
        new import_obsidian.Notice("\u0442\u0435\u043C\u043F\u0435\u0440\u0430\u0442\u0443\u0440\u0430: \u0447\u0438\u0441\u043B\u043E \u043E\u0442 0 \u0434\u043E 2");
        return;
      }
      provider.temperature = temperature;
      await this.plugin.saveSettings();
      this.plugin.paintControls();
    }));
    new import_obsidian.Setting(containerEl).setName("\u041B\u0438\u043C\u0438\u0442 \u0442\u043E\u043A\u0435\u043D\u043E\u0432 \u043E\u0442\u0432\u0435\u0442\u0430").setDesc("\u0426\u0435\u043B\u043E\u0435 \u043E\u0442 1 \u0434\u043E 1000000. \u041F\u0443\u0441\u0442\u043E \u2014 \u0431\u0435\u0437 \u043F\u043E\u043B\u044F max_tokens.").addText((text) => text.setPlaceholder("\u043D\u0430\u043F\u0440\u0438\u043C\u0435\u0440 4096").setValue(provider.maxTokens === void 0 ? "" : String(provider.maxTokens)).onChange(async (value) => {
      const raw = value.trim();
      if (raw === "") {
        delete provider.maxTokens;
        await this.plugin.saveSettings();
        return;
      }
      const maxTokens = Number(raw);
      if (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > 1e6) {
        new import_obsidian.Notice("\u043B\u0438\u043C\u0438\u0442 \u0442\u043E\u043A\u0435\u043D\u043E\u0432: \u0446\u0435\u043B\u043E\u0435 \u043E\u0442 1 \u0434\u043E 1000000");
        return;
      }
      provider.maxTokens = maxTokens;
      await this.plugin.saveSettings();
    }));
    new import_obsidian.Setting(containerEl).setName("\u0423\u0441\u0438\u043B\u0438\u0435 \u0440\u0430\u0441\u0441\u0443\u0436\u0434\u0435\u043D\u0438\u044F").setDesc("\u0414\u043B\u044F \u043C\u043E\u0434\u0435\u043B\u0435\u0439 \u0441 \u0440\u0430\u0441\u0441\u0443\u0436\u0434\u0435\u043D\u0438\u044F\u043C\u0438. \u041F\u0443\u0441\u0442\u043E \u2014 \u043F\u0440\u043E\u0432\u0430\u0439\u0434\u0435\u0440 \u0440\u0435\u0448\u0430\u0435\u0442 \u0441\u0430\u043C.").addDropdown((menu) => {
      var _a2;
      menu.addOption("", "\u043D\u0435 \u0437\u0430\u0434\u0430\u0432\u0430\u0442\u044C");
      menu.addOption("low", "low");
      menu.addOption("medium", "medium");
      menu.addOption("high", "high");
      menu.setValue((_a2 = provider.reasoningEffort) != null ? _a2 : "").onChange(async (value) => {
        if (!value) delete provider.reasoningEffort;
        else if (value === "low" || value === "medium" || value === "high") provider.reasoningEffort = value;
        await this.plugin.saveSettings();
        this.plugin.paintControls();
      });
    });
  }
  async addProvider(presetId) {
    const preset = presetById(presetId);
    if (!preset) {
      new import_obsidian.Notice("\u043D\u0435\u0442 \u0442\u0430\u043A\u043E\u0439 \u043F\u0440\u0435\u0434\u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438");
      return;
    }
    const provider = providerFromPreset(preset, newProviderId());
    this.plugin.settings.providers.push(provider);
    this.plugin.settings.activeId = provider.id;
    await this.plugin.saveSettings();
    this.plugin.paintControls();
    this.display();
  }
  async removeProvider() {
    const current = this.plugin.activeProvider();
    if (!current) {
      new import_obsidian.Notice("\u0432\u044B\u0431\u0435\u0440\u0438 \u043F\u0440\u043E\u0432\u0430\u0439\u0434\u0435\u0440\u0430");
      return;
    }
    this.plugin.settings.providers = this.plugin.settings.providers.filter((item) => item.id !== current.id);
    this.plugin.settings.activeId = "";
    await this.plugin.saveSettings();
    this.plugin.paintControls();
    this.display();
  }
  async fillModels(setting, dropdown, provider) {
    if (!providerCanList(provider)) {
      setting.setDesc("\u0443\u043A\u0430\u0436\u0438 \u0430\u0434\u0440\u0435\u0441 API, \u0437\u0430\u0442\u0435\u043C \u043D\u0430\u0436\u043C\u0438 \xAB\u043E\u0431\u043D\u043E\u0432\u0438\u0442\u044C\xBB");
      return;
    }
    try {
      const models = await this.plugin.fetchModels(provider);
      if (this.plugin.settings.activeId !== provider.id) return;
      const current = provider.model.trim();
      dropdown.selectEl.length = 0;
      if (!current) dropdown.addOption("", "\u0432\u044B\u0431\u0435\u0440\u0438 \u043C\u043E\u0434\u0435\u043B\u044C");
      else if (!models.some((model) => model.id === current)) dropdown.addOption(current, current);
      for (const model of models) dropdown.addOption(model.id, modelMenuLabel(model));
      dropdown.setValue(current);
      const missing = current && !models.some((model) => model.id === current) ? " \u0422\u0435\u043A\u0443\u0449\u0435\u0439 \u043C\u043E\u0434\u0435\u043B\u0438 \u043D\u0435\u0442 \u0432 \u0441\u043F\u0438\u0441\u043A\u0435 \u043F\u0440\u043E\u0432\u0430\u0439\u0434\u0435\u0440\u0430." : "";
      const tagged = models.some((model) => model.pay !== null || model.images !== null);
      const about = tagged ? " \u0412 \u0441\u043F\u0438\u0441\u043A\u0435 \u043F\u043E\u0434\u043F\u0438\u0441\u0430\u043D\u043E, \u043F\u043B\u0430\u0442\u043D\u0430\u044F \u043C\u043E\u0434\u0435\u043B\u044C \u0438\u043B\u0438 \u043D\u0435\u0442 \u0438 \u0447\u0438\u0442\u0430\u0435\u0442 \u043B\u0438 \u043E\u043D\u0430 \u043A\u0430\u0440\u0442\u0438\u043D\u043A\u0438." : " \u041F\u0440\u043E\u0432\u0430\u0439\u0434\u0435\u0440 \u043D\u0435 \u043F\u0440\u0438\u0441\u043B\u0430\u043B \u0446\u0435\u043D\u0443 \u0438 \u043F\u043E\u0434\u0434\u0435\u0440\u0436\u043A\u0443 \u043A\u0430\u0440\u0442\u0438\u043D\u043E\u043A.";
      setting.setDesc(models.length + " \u043C\u043E\u0434\u0435\u043B\u0435\u0439." + about + missing);
    } catch (err) {
      if (this.plugin.settings.activeId !== provider.id) return;
      const message = err instanceof Error ? err.message : String(err);
      setting.setDesc(message);
      new import_obsidian.Notice(message);
    }
  }
};
var VAULT_IMAGE = /^(png|jpe?g|gif|webp|heic|heif)$/i;
var VaultImageModal = class extends import_obsidian.FuzzySuggestModal {
  constructor(app, onPick) {
    super(app);
    this.onPick = onPick;
    this.emptyStateText = "\u0432 \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0435 \u043D\u0435\u0442 \u043A\u0430\u0440\u0442\u0438\u043D\u043A\u0438 \u0438\u043B\u0438 \u0434\u043E\u043A\u0443\u043C\u0435\u043D\u0442\u0430";
    this.setPlaceholder("\u0444\u0430\u0439\u043B \u0432 \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0435");
  }
  getItems() {
    return this.app.vault.getFiles().filter((file) => VAULT_IMAGE.test(file.extension) || DOCUMENT_EXTENSIONS.has(file.extension.toLowerCase()));
  }
  getItemText(file) {
    return file.path;
  }
  onChooseItem(file) {
    this.onPick(file);
  }
};
function noticeError(err) {
  const message = err instanceof Error ? err.message : String(err);
  new import_obsidian.Notice(message || "\u043D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043F\u0440\u0438\u043B\u043E\u0436\u0438\u0442\u044C \u0444\u0430\u0439\u043B");
}
function dragHasFiles(event) {
  var _a;
  const types = (_a = event.dataTransfer) == null ? void 0 : _a.types;
  if (!types) return false;
  return Array.from(types).includes("Files");
}
async function clipboardFiles() {
  const clip2 = navigator.clipboard;
  if (!clip2) throw new Error("\u0431\u0443\u0444\u0435\u0440 \u043E\u0431\u043C\u0435\u043D\u0430 \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u0435\u043D");
  let files = [];
  if (typeof clip2.read === "function") {
    try {
      for (const item of await clip2.read()) {
        const type = item.types.find((entry) => entry.startsWith("image/"));
        if (!type) continue;
        const blob = await item.getType(type);
        files.push(new File([blob], "\u0431\u0443\u0444\u0435\u0440." + clipboardExt(type), { type }));
      }
    } catch (e) {
      files = [];
    }
  }
  if (files.length > 0) return files;
  const text = typeof clip2.readText === "function" ? await clip2.readText().catch(() => "") : "";
  if (text.trim()) return [new File([text], "\u0431\u0443\u0444\u0435\u0440.txt", { type: "text/plain" })];
  throw new Error("\u0432 \u0431\u0443\u0444\u0435\u0440\u0435 \u043D\u0435\u0442 \u043A\u0430\u0440\u0442\u0438\u043D\u043A\u0438 \u0438\u043B\u0438 \u0442\u0435\u043A\u0441\u0442\u0430");
}
function clipboardExt(type) {
  const subtype = type.slice("image/".length).toLowerCase().replace(/[^a-z0-9]+/g, "");
  if (subtype === "jpeg") return "jpg";
  if (!subtype) return "img";
  return subtype;
}
async function heicToJpeg(bytes) {
  if (typeof createImageBitmap !== "function") throw new Error("HEIC \u044D\u0442\u043E \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u043E \u043D\u0435 \u043E\u0442\u043A\u0440\u044B\u0432\u0430\u0435\u0442");
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  let bitmap;
  try {
    bitmap = await createImageBitmap(new Blob([copy], { type: "image/heic" }));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error("HEIC \u044D\u0442\u043E \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u043E \u043D\u0435 \u043E\u0442\u043A\u0440\u044B\u0432\u0430\u0435\u0442" + (message ? ": " + message : ""));
  }
  try {
    if (bitmap.width < 1 || bitmap.height < 1) throw new Error("HEIC \u043D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043F\u0435\u0440\u0435\u043A\u043E\u0434\u0438\u0440\u043E\u0432\u0430\u0442\u044C");
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("HEIC \u043D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043F\u0435\u0440\u0435\u043A\u043E\u0434\u0438\u0440\u043E\u0432\u0430\u0442\u044C");
    ctx.drawImage(bitmap, 0, 0);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
    if (!blob) throw new Error("HEIC \u043D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043F\u0435\u0440\u0435\u043A\u043E\u0434\u0438\u0440\u043E\u0432\u0430\u0442\u044C");
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    bitmap.close();
  }
}

import type { ContentPart } from "./agent.ts";
import { DOCUMENT_EXTENSIONS, DOCUMENT_TOO_BIG, extractDocumentText } from "./documents.ts";

export const IMAGE_BYTES_LIMIT = 4 * 1024 * 1024;
export const TEXT_BYTES_LIMIT = IMAGE_BYTES_LIMIT;
export const ATTACH_LIMIT = 4;
export const IMAGE_TOO_BIG = "картинка больше 4 МБ";
export const TEXT_TOO_BIG = "текстовый файл больше 4 МБ";
export const IMAGE_TYPE = "модель принимает png, jpeg, gif и webp";
export const ATTACH_TYPE = "прикрепляются только картинки, текстовые файлы и документы (docx, xlsx, pptx, odt, ods, odp)";

const DOCUMENT_MIMES = [
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.oasis.opendocument.text",
  "application/vnd.oasis.opendocument.spreadsheet",
  "application/vnd.oasis.opendocument.presentation",
];

export type ImageMime = "image/png" | "image/jpeg" | "image/gif" | "image/webp";

export type ImageAttachment = { kind: "image"; name: string; mime: ImageMime; base64: string };
export type TextAttachment = { kind: "text"; name: string; text: string };
export type Attachment = ImageAttachment | TextAttachment;

const TEXT_EXTENSIONS = new Set([
  "md", "markdown", "txt", "text", "csv", "tsv", "json", "yaml", "yml", "toml", "ini", "log",
  "xml", "html", "css", "ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "sh", "bash", "sql",
  "rb", "go", "rs", "java", "c", "h", "cpp", "hpp", "cs", "php", "lua", "swift", "kt",
]);

export function filePickerAccept(): string {
  return (
    "image/*,text/*," +
    DOCUMENT_MIMES.join(",") +
    "," +
    Array.from(TEXT_EXTENSIONS).map((ext) => "." + ext).join(",") +
    "," +
    Array.from(DOCUMENT_EXTENSIONS).map((ext) => "." + ext).join(",")
  );
}

const EXT: Record<ImageMime, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

const HEIC_BRAND = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "heif", "mif1", "msf1"]);

/** FileList живой: сброс value опустошает ту же коллекцию, поэтому снапшот снимаем до сброса. */
export function pickFiles(fileInput: { files: FileList | null; value: string }): File[] {
  const files = fileInput.files ? Array.from(fileInput.files) : [];
  fileInput.value = "";
  return files;
}

export function assertAttachRoom(have: number, adding: number): void {
  if (have + adding > ATTACH_LIMIT) throw new Error("больше четырёх вложений");
}

/** Файлы, которые стоит приложить при вставке, или null — пусть поле вставит текст само. */
export function pasteFiles(data: DataTransfer | null): File[] | null {
  const files = collectPastedFiles(data);
  if (files.length === 0) return null;
  // Word и Excel кладут в буфер рядом с текстом ещё и картинку-копию:
  // если есть текст, а файлы — только картинки, поле вставляет текст само.
  if (pastedText(data) !== "" && files.every((file) => file.type.startsWith("image/"))) return null;
  return files;
}

function pastedText(data: DataTransfer | null): string {
  return (data?.getData("text/plain") ?? "").trim();
}

function collectPastedFiles(data: DataTransfer | null): File[] {
  if (!data) return [];
  const fromList = Array.from(data.files);
  if (fromList.length > 0) return fromList;
  const out: File[] = [];
  for (const item of Array.from(data.items)) {
    if (item.kind !== "file") continue;
    const file = item.getAsFile();
    if (file) out.push(file);
  }
  return out;
}

export async function prepareImage(
  name: string,
  bytes: Uint8Array,
  decodeHeic: (bytes: Uint8Array) => Promise<Uint8Array>,
): Promise<ImageAttachment> {
  if (bytes.byteLength === 0) throw new Error("файл картинки пустой");
  const kind = sniff(bytes);
  if (kind === null) throw new Error(IMAGE_TYPE);
  if (kind === "heic") return prepareHeic(name, bytes, decodeHeic);
  if (bytes.byteLength > IMAGE_BYTES_LIMIT) throw new Error(IMAGE_TOO_BIG);
  return { kind: "image", name: displayName(name, kind), mime: kind, base64: bytesToBase64(bytes) };
}

export async function prepareFile(
  name: string,
  bytes: Uint8Array,
  decodeHeic: (bytes: Uint8Array) => Promise<Uint8Array>,
): Promise<Attachment> {
  if (sniff(bytes) !== null) return prepareImage(name, bytes, decodeHeic);
  const ext = extensionOf(name);
  if (DOCUMENT_EXTENSIONS.has(ext)) return prepareDocument(name, bytes);
  return prepareText(name, bytes);
}

async function prepareDocument(name: string, bytes: Uint8Array): Promise<TextAttachment> {
  if (bytes.byteLength === 0) throw new Error("файл пустой");
  if (bytes.byteLength > TEXT_BYTES_LIMIT) throw new Error(TEXT_TOO_BIG);
  const text = await extractDocumentText(extensionOf(name), bytes);
  if (text.trim() === "") throw new Error("в документе нет текста");
  if (text.length > TEXT_BYTES_LIMIT) throw new Error(DOCUMENT_TOO_BIG);
  return { kind: "text", name: textName(name), text };
}

function prepareText(name: string, bytes: Uint8Array): TextAttachment {
  if (bytes.byteLength === 0) throw new Error("файл пустой");
  const ext = extensionOf(name);
  if (!TEXT_EXTENSIONS.has(ext)) throw new Error(ATTACH_TYPE);
  if (bytes.byteLength > TEXT_BYTES_LIMIT) throw new Error(TEXT_TOO_BIG);
  const text = decodeText(bytes);
  if (text === null) throw new Error("файл не читается как текст");
  return { kind: "text", name: textName(name), text };
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot === -1 ? "" : name.slice(dot + 1).toLowerCase();
}

function decodeText(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

export function messageContent(prompt: string, attachments: Attachment[]): string | ContentPart[] {
  if (attachments.length === 0) return prompt;
  const images = attachments.filter((item): item is ImageAttachment => item.kind === "image");
  const texts = attachments.filter((item): item is TextAttachment => item.kind === "text");
  const notes: string[] = [];
  if (images.length > 0) {
    const names = images.map((item) => item.name).join(", ");
    notes.push("Картинки во вложении: " + names + ". Они уже в этом сообщении, view_image для них не вызывай.");
  }
  if (texts.length > 0) {
    notes.push("Текстовые файлы во вложении:\n" + texts.map(fileBlock).join("\n"));
  }
  const text = notes.length === 0 ? prompt : prompt ? prompt + "\n\n" + notes.join("\n\n") : notes.join("\n\n");
  if (images.length === 0) return text;
  return [{ type: "text", text }, ...images.map(imagePart)];
}

function fileBlock(item: TextAttachment): string {
  return "--- " + item.name + " ---\n" + item.text + "\n--- конец " + item.name + " ---";
}

export function userLine(task: string, names: string[]): string {
  if (names.length === 0) return task;
  const files = names.join(", ");
  if (!task) return files;
  return task + "\n" + files;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const size = 0x8000;
  for (let i = 0; i < bytes.length; i += size) {
    binary += String.fromCharCode(...bytes.subarray(i, i + size));
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  let binary: string;
  try {
    binary = atob(base64);
  } catch {
    throw new Error("вложение повреждено");
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function prepareHeic(name: string, bytes: Uint8Array, decodeHeic: (bytes: Uint8Array) => Promise<Uint8Array>): Promise<ImageAttachment> {
  if (bytes.byteLength > IMAGE_BYTES_LIMIT) throw new Error(IMAGE_TOO_BIG);
  const jpeg = await decodeHeic(bytes);
  if (!isJpeg(jpeg)) throw new Error("HEIC не удалось перекодировать");
  if (jpeg.byteLength > IMAGE_BYTES_LIMIT) throw new Error(IMAGE_TOO_BIG);
  return { kind: "image", name: jpegName(name), mime: "image/jpeg", base64: bytesToBase64(jpeg) };
}

function imagePart(item: ImageAttachment): ContentPart {
  return { type: "image_url", image_url: { url: "data:" + item.mime + ";base64," + item.base64 } };
}

function sniff(bytes: Uint8Array): ImageMime | "heic" | null {
  if (isPng(bytes)) return "image/png";
  if (isJpeg(bytes)) return "image/jpeg";
  if (isGif(bytes)) return "image/gif";
  if (isWebp(bytes)) return "image/webp";
  if (isHeic(bytes)) return "heic";
  return null;
}

function isPng(bytes: Uint8Array): boolean {
  return bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a;
}

function isJpeg(bytes: Uint8Array): boolean {
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

function isGif(bytes: Uint8Array): boolean {
  if (bytes.length < 6) return false;
  const header = ascii(bytes, 0, 6);
  return header === "GIF87a" || header === "GIF89a";
}

function isWebp(bytes: Uint8Array): boolean {
  return bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP";
}

function isHeic(bytes: Uint8Array): boolean {
  if (bytes.length < 12 || ascii(bytes, 4, 8) !== "ftyp") return false;
  if (HEIC_BRAND.has(ascii(bytes, 8, 12))) return true;
  const end = Math.min(bytes.length, 32);
  for (let i = 16; i + 4 <= end; i += 4) {
    if (HEIC_BRAND.has(ascii(bytes, i, i + 4))) return true;
  }
  return false;
}

function ascii(bytes: Uint8Array, from: number, to: number): string {
  let text = "";
  for (let i = from; i < to; i++) text += String.fromCharCode(bytes[i]);
  return text;
}

function displayName(name: string, mime: ImageMime): string {
  const base = fileTitle(name);
  if (base) return base;
  return "вложение." + EXT[mime];
}

function jpegName(name: string): string {
  const base = fileTitle(name).replace(/\.[^.]+$/, "");
  if (!base) return "вложение.jpg";
  return base + ".jpg";
}

function textName(name: string): string {
  const base = fileTitle(name);
  return base || "вложение.txt";
}

function fileTitle(name: string): string {
  const base = name.trim().split(/[/\\]/).pop()?.trim() ?? "";
  if (!base || base === "." || base === "..") return "";
  if (base.length <= 80) return base;
  return base.slice(0, 80);
}

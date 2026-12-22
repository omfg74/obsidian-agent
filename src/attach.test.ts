import assert from "node:assert/strict";
import test from "node:test";
import { assertAttachRoom, filePickerAccept, messageContent, pasteFiles, pickFiles, prepareFile, prepareImage, userLine, type Attachment } from "./attach.ts";
import { stripImages } from "./chats.ts";
import type { ChatMessage } from "./agent.ts";

const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0x01, 0x02, 0x03]);

function failDecode(): Promise<Uint8Array> {
  throw new Error("декодер не нужен");
}

function ftyp(major: string, compatible = ""): Uint8Array {
  const bytes = new Uint8Array(compatible ? 20 : 12);
  bytes.set([0x66, 0x74, 0x79, 0x70], 4);
  bytes.set(Array.from(major).map((char) => char.charCodeAt(0)), 8);
  if (compatible) bytes.set(Array.from(compatible).map((char) => char.charCodeAt(0)), 16);
  return bytes;
}

// Фейк file input: .files отдаёт один и тот же список, сброс value очищает его на месте.
function filePicker(initial: File[]) {
  let list: File[] = initial.slice();
  const writes: string[] = [];
  return {
    writes,
    get files(): FileList | null {
      return list as unknown as FileList;
    },
    set value(next: string) {
      writes.push(next);
      if (next === "") list.length = 0;
    },
    select(files: File[]) {
      list = files.slice();
    },
  };
}

test("png становится вложением, heic-декодер не вызывается", async () => {
  const item = await prepareImage("папка/кадр.png", png, failDecode);
  assert.equal(item.name, "кадр.png");
  assert.equal(item.mime, "image/png");
  let binary = "";
  for (const byte of png) binary += String.fromCharCode(byte);
  assert.equal(item.base64, btoa(binary));
});

test("heic, heif и mif1 перекодируются в jpeg", async () => {
  for (const brand of ["heic", "heif", "mif1"]) {
    const item = await prepareImage("снимок." + brand, ftyp(brand), async () => jpeg);
    assert.equal(item.mime, "image/jpeg");
    assert.equal(item.name, "снимок.jpg");
  }
  const wrapped = await prepareImage("фото.HEIC", ftyp("isom", "heic"), async () => jpeg);
  assert.equal(wrapped.name, "фото.jpg");
  assert.equal(wrapped.mime, "image/jpeg");
});

test("gif и webp принимаются", async () => {
  const gif = Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
  const webp = new Uint8Array(12);
  webp.set([0x52, 0x49, 0x46, 0x46], 0);
  webp.set([0x57, 0x45, 0x42, 0x50], 8);
  assert.equal((await prepareImage("a.gif", gif, failDecode)).mime, "image/gif");
  assert.equal((await prepareImage("a.webp", webp, failDecode)).mime, "image/webp");
});

test("пустое имя буфера получает имя по типу", async () => {
  const item = await prepareImage("", jpeg, failDecode);
  assert.equal(item.name, "вложение.jpg");
});

test("чужой формат, пустой файл и слишком большой файл не прикладываются", async () => {
  await assert.rejects(() => prepareImage("a.avif", ftyp("avif"), failDecode), /png, jpeg, gif и webp/);
  await assert.rejects(() => prepareImage("a.png", new Uint8Array(), failDecode), /пустой/);
  const big = new Uint8Array(4 * 1024 * 1024 + 1);
  big.set(png);
  await assert.rejects(() => prepareImage("a.png", big, failDecode), /больше 4 МБ/);
});

test("битый результат перекодирования HEIC не становится картинкой", async () => {
  await assert.rejects(() => prepareImage("a.heic", ftyp("heic"), async () => png), /HEIC не удалось перекодировать/);
  await assert.rejects(() => prepareImage("a.heic", ftyp("heic"), async () => {
    throw new Error("устройство не открыло");
  }), /устройство не открыло/);
});

test("больше четырёх картинок не принимается", () => {
  assert.doesNotThrow(() => assertAttachRoom(3, 1));
  assert.throws(() => assertAttachRoom(3, 2), /четырёх/);
});

test("текст без вложений не меняется, с вложениями картинка уходит в сообщение", () => {
  assert.equal(messageContent("Задание:\nсмотри", []), "Задание:\nсмотри");
  const item: Attachment = { kind: "image", name: "кадр.png", mime: "image/png", base64: "aaaa" };
  const content = messageContent("Фокус: уг.md", [item]);
  assert.ok(Array.isArray(content));
  if (!Array.isArray(content)) return;
  assert.equal(content[0].type, "text");
  if (content[0].type !== "text") return;
  assert.match(content[0].text, /кадр\.png/);
  assert.match(content[0].text, /view_image для них не вызывай/);
  assert.deepEqual(content[1], { type: "image_url", image_url: { url: "data:image/png;base64,aaaa" } });
  const history: ChatMessage[] = [{ role: "user", content }];
  const stored = stripImages(history);
  assert.equal(stored.imagesOmitted, true);
  assert.equal(typeof stored.history[0].content, "string");
});

test("строка чата показывает задание и имена файлов", () => {
  assert.equal(userLine("что здесь", []), "что здесь");
  assert.equal(userLine("", ["кадр.png"]), "кадр.png");
  assert.equal(userLine("что здесь", ["кадр.png", "ещё.jpg"]), "что здесь\nкадр.png, ещё.jpg");
});

test("pickFiles снимает снапшот файлов до сброса value", () => {
  const input = filePicker([new File(["а"], "первый.png"), new File(["б"], "второй.png")]);
  const picked = pickFiles(input);
  assert.deepEqual(picked.map((file) => file.name), ["первый.png", "второй.png"]);
  assert.equal(input.files?.length, 0);
  assert.deepEqual(input.writes, [""]);
});

test("пустой выбор не даёт файлов, но сбрасывает поле", () => {
  const input = filePicker([]);
  assert.deepEqual(pickFiles(input), []);
  assert.deepEqual(input.writes, [""]);
});

test("повторный выбор того же файла снова возвращает его", () => {
  const file = new File(["данные"], "кадр.png");
  const input = filePicker([file]);
  assert.deepEqual(pickFiles(input).map((picked) => picked.name), ["кадр.png"]);
  input.select([file]);
  assert.deepEqual(pickFiles(input).map((picked) => picked.name), ["кадр.png"]);
  assert.deepEqual(input.writes, ["", ""]);
});

// Фейк DataTransfer: getData для text/plain, files и items с getAsFile.
function fakeData(opts: { text?: string; files?: File[] }): DataTransfer {
  const files = opts.files ?? [];
  const items = files.map((file) => ({ kind: "file", type: file.type, getAsFile: () => file }));
  return {
    getData: (type: string) => (type === "text/plain" ? opts.text ?? "" : ""),
    files,
    items,
  } as unknown as DataTransfer;
}

const textFile = new File(["заметка"], "заметка.txt", { type: "text/plain" });
const pdfFile = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], "док.pdf", { type: "application/pdf" });
const imageFile = new File([png], "кадр.png", { type: "image/png" });

test("pasteFiles: обычный текст без файлов поле вставляет само", () => {
  assert.equal(pasteFiles(fakeData({ text: "просто текст" })), null);
  assert.equal(pasteFiles(fakeData({ text: "текст", files: [] })), null);
  assert.equal(pasteFiles(null), null);
});

test("pasteFiles: Word и Excel кладут текст вместе с картинкой-копией — побеждает текст", () => {
  const data = fakeData({ text: "таблица скопирована", files: [imageFile] });
  assert.equal(pasteFiles(data), null);
  // Текст из одних пробелов текстом не считается: картинка-копия прикладывается.
  assert.deepEqual(pasteFiles(fakeData({ text: "  \n  ", files: [imageFile] })), [imageFile]);
});

test("pasteFiles: картинка без текста прикладывается", () => {
  const files = pasteFiles(fakeData({ files: [imageFile] }));
  assert.deepEqual(files, [imageFile]);
});

test("pasteFiles: настоящий файл вместе с текстом прикладывается, а не вставляется", () => {
  // Копия файла из Finder: Chromium может отдать и содержимое в text/plain.
  assert.deepEqual(pasteFiles(fakeData({ text: "заметка", files: [textFile] })), [textFile]);
  assert.deepEqual(pasteFiles(fakeData({ text: "отчёт", files: [imageFile, pdfFile] })), [imageFile, pdfFile]);
  assert.deepEqual(pasteFiles(fakeData({ files: [textFile] })), [textFile]);
});

test("pasteFiles: html и текст без файлов не мешают вставке текста", () => {
  const data = {
    getData: (type: string) => (type === "text/plain" ? "текст" : "<p>html</p>"),
    files: [],
    items: [{ kind: "string", type: "text/html", getAsFile: () => null }],
  } as unknown as DataTransfer;
  assert.equal(pasteFiles(data), null);
});

test("prepareFile прикладывает текст как текст, а картинку как картинку", async () => {
  const encoder = new TextEncoder();
  const note = await prepareFile("заметки/Эптех.md", encoder.encode("# заголовок\nтекст"), failDecode);
  assert.deepEqual(note, { kind: "text", name: "Эптех.md", text: "# заголовок\nтекст" });
  const picture = await prepareFile("кадр.png", png, failDecode);
  assert.equal(picture.kind, "image");
  assert.match(filePickerAccept(), /^image\/\*,text\/\*,/);
  assert.ok(filePickerAccept().includes(".md"));
});

test("prepareFile отвергает чужое расширение, бинарное содержимое, пустой и слишком большой файл", async () => {
  const encoder = new TextEncoder();
  await assert.rejects(() => prepareFile("архив.zip", encoder.encode("данные"), failDecode), /только картинки, текстовые/);
  await assert.rejects(() => prepareFile("обманка.md", Uint8Array.from([0x89, 0x50, 0x00, 0xff, 0xfe]), failDecode), /не читается как текст/);
  await assert.rejects(() => prepareFile("пустой.md", new Uint8Array(), failDecode), /пустой/);
  const big = new Uint8Array(4 * 1024 * 1024 + 1).fill(0x61);
  await assert.rejects(() => prepareFile("большой.txt", big, failDecode), /больше 4 МБ/);
});

test("текст файла уходит в сообщение текстом, картинка остаётся частью image_url", () => {
  const note: Attachment = { kind: "text", name: "Эптех.md", text: "# заголовок" };
  assert.equal(messageContent("читай", [note]), "читай\n\nТекстовые файлы во вложении:\n--- Эптех.md ---\n# заголовок\n--- конец Эптех.md ---");
  const picture: Attachment = { kind: "image", name: "кадр.png", mime: "image/png", base64: "aaaa" };
  const mixed = messageContent("", [picture, note]);
  assert.ok(Array.isArray(mixed));
  if (!Array.isArray(mixed)) return;
  assert.equal(mixed.length, 2);
  assert.equal(mixed[0].type, "text");
  if (mixed[0].type !== "text") return;
  assert.match(mixed[0].text, /кадр\.png/);
  assert.match(mixed[0].text, /--- Эптех\.md ---/);
  assert.deepEqual(mixed[1], { type: "image_url", image_url: { url: "data:image/png;base64,aaaa" } });
});

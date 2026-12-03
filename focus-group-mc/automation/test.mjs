import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import vm from "node:vm";
import { test } from "node:test";

// No real Google/OpenAI requests. Exercises the actual scanner functions with
// an in-memory Drive/Sheet adapter, including partial persistence recovery.
const source = readFileSync(new URL("./Code.gs", import.meta.url), "utf8");

class BlobFixture {
  constructor(text, name = "audio.webm") {
    this.text = text;
    this.name = name;
  }
  getBytes() {
    return [...Buffer.from(this.text)];
  }
  getDataAsString() {
    return this.text;
  }
  setName(name) {
    this.name = name;
    return this;
  }
  setContentType(type) {
    this.type = type;
    return this;
  }
}

class SheetFixture {
  constructor(headers) {
    this.rows = [[...headers]];
    this.failNextWrite = false;
  }
  getLastRow() {
    return this.rows.length;
  }
  getDataRange() {
    return { getValues: () => this.rows.map((row) => [...row]) };
  }
  getRange(row, column, count = 1, width = 1) {
    const sheet = this;
    const range = {
      setValues(values) {
        if (sheet.failNextWrite) {
          sheet.failNextWrite = false;
          throw new Error("simulated Sheet write interruption");
        }
        values.forEach((valuesRow, offset) => {
          sheet.rows[row - 1 + offset] ||= [];
          valuesRow.forEach((value, index) => {
            sheet.rows[row - 1 + offset][column - 1 + index] = value;
          });
        });
        return range;
      },
      getValues() {
        return Array.from({ length: count }, (_, offset) =>
          Array.from({ length: width }, (_, index) => sheet.rows[row - 1 + offset]?.[column - 1 + index] ?? "")
        );
      },
      setNumberFormat() {
        return range;
      },
      setVerticalAlignment() {
        return range;
      },
      setWrap() {
        return range;
      },
    };
    return range;
  }
}

function iterator(values) {
  let index = 0;
  return { hasNext: () => index < values.length, next: () => values[index++] };
}

function makeHarness({
  responseText = '{"text":"첫 번째입니다. 두 번째입니다.","languages":[{"code":"ko"}]}',
  responseCode = 200,
  transportFailure = false,
} = {}) {
  const files = new Map(),
    properties = { OPENAI_API_KEY: "test-fixture-not-a-real-key" };
  let calls = 0;
  const props = {
    getProperty: (key) => properties[key] || null,
    getProperties: () => ({ ...properties }),
    setProperty: (key, value) => {
      properties[key] = value;
    },
    setProperties: (values) => Object.assign(properties, values),
    deleteProperty: (key) => {
      delete properties[key];
    },
  };
  const context = vm.createContext({
    console,
    Date,
    Map,
    Set,
    Intl,
    PropertiesService: { getScriptProperties: () => props },
    SpreadsheetApp: { flush() {} },
    Utilities: {
      DigestAlgorithm: { MD5: "md5", SHA_256: "sha256" },
      Charset: { UTF_8: "utf8" },
      getUuid: randomUUID,
      computeDigest: (algorithm, data) => [
        ...createHash(algorithm)
          .update(typeof data === "string" ? data : Buffer.from(data))
          .digest(),
      ],
      newBlob: (text, mime, name) => new BlobFixture(text, name).setContentType(mime),
    },
    DriveApp: {
      getFileById: (id) => {
        if (!files.has(id)) throw new Error("missing Drive file");
        return files.get(id);
      },
    },
    UrlFetchApp: {
      fetch(url, options) {
        calls += 1;
        assert.equal(url, "https://api.openai.com/v1/audio/transcriptions");
        assert.equal(options.payload.model, "gpt-transcribe");
        assert.equal(options.payload.response_format, "json");
        assert.equal(options.payload["languages[]"], "ko");
        assert.equal(options.contentType, undefined, "let UrlFetchApp create the multipart boundary");
        if (transportFailure) throw new Error("simulated timeout after request transmission");
        return {
          getResponseCode: () => responseCode,
          getContentText: () => responseText,
          getAllHeaders: () => ({ "x-request-id": "request-fixture" }),
        };
      },
    },
  });
  vm.runInContext(source, context, { filename: "Code.gs" });
  const rawFiles = [],
    jsonFiles = [];
  const folder = (contents, id) => ({
    getId: () => id,
    getFilesByName: (name) => iterator(contents.filter((file) => file.getName() === name)),
    createFile(blob) {
      const file = {
        getId: () => file.id,
        id: randomUUID(),
        getName: () => blob.name,
        getSize: () => blob.getBytes().length,
        getBlob: () => blob,
        getUrl: () => "https://drive.google.com/file/d/" + file.id + "/view",
      };
      files.set(file.id, file);
      contents.push(file);
      return file;
    },
  });
  const ws = {
    settings: context.readSettings_(),
    raw: folder(rawFiles, "raw-folder"),
    transcripts: folder(jsonFiles, "json-folder"),
    registry: new SheetFixture(context.FGI_REGISTRY_HEADERS),
    sentences: new SheetFixture(context.FGI_SENTENCE_HEADERS),
  };
  const registry = context.loadRegistry_(ws.registry);
  function audio({ id = "audio-1", name = "FGI-001_MC-01.webm", text = "fake audio bytes", size, modified = "2026-12-01T10:00:00.000Z" } = {}) {
    const file = {
      getId: () => id,
      getName: () => name,
      getSize: () => size ?? Buffer.byteLength(text),
      getLastUpdated: () => new Date(modified),
      getMimeType: () => "audio/webm",
      getBlob: () => new BlobFixture(text, name),
    };
    files.set(id, file);
    rawFiles.push(file);
    return file;
  }
  return {
    ctx: context,
    ws,
    registry,
    audio,
    files,
    jsonFiles,
    properties,
    calls: () => calls,
    process: (file) => context.processFile_(file, ws, registry, { runId: "run-fixture" }),
  };
}

test("successful recording is saved once; same file revision does not call the API again", () => {
  const h = makeHarness(),
    file = h.audio();
  assert.equal(h.process(file).status, "completed");
  assert.equal(h.calls(), 1);
  assert.equal(h.jsonFiles.length, 1);
  assert.equal(h.ws.sentences.rows.length, 3);
  assert.equal(h.process(file).handled, false);
  assert.equal(h.calls(), 1);
  const envelope = JSON.parse(h.jsonFiles[0].getBlob().text);
  assert.equal(envelope.fileId, "audio-1");
  assert.equal(envelope.language, "ko");
  assert.equal(envelope.responseText, '{"text":"첫 번째입니다. 두 번째입니다.","languages":[{"code":"ko"}]}');
  assert.ok(h.ws.sentences.rows[1][6].endsWith(" "), "raw source whitespace is retained");
  assert.equal(h.ws.sentences.rows[1][9], "", "no invented timing");
  assert.equal(h.ws.sentences.rows[1][8], "", "no invented speaker");
});

test("identical bytes reuploaded under a different Drive ID reuse a completed response without mixing file identity", () => {
  const h = makeHarness();
  h.process(h.audio());
  h.process(h.audio({ id: "audio-2", name: "FGI-002_MC-02.webm" }));
  assert.equal(h.calls(), 1);
  assert.equal(h.jsonFiles.length, 2);
  const envelope = JSON.parse(h.jsonFiles[1].getBlob().text);
  assert.equal(envelope.fileId, "audio-2");
  assert.equal(envelope.fileName, "FGI-002_MC-02.webm");
  assert.ok(envelope.reusedFromJobKey.startsWith("audio-1:"));
  assert.ok(h.ws.sentences.rows[3][14].includes("audio-2"));
});

test("transport failure is uncertain and never silently retried", () => {
  const h = makeHarness({ transportFailure: true }),
    file = h.audio();
  assert.equal(h.process(file).status, "uncertain");
  assert.equal(h.process(file).handled, false);
  assert.equal(h.calls(), 1);
});

test("HTTP 408 is uncertain rather than an automatic paid retry", () => {
  const h = makeHarness({ responseCode: 408, responseText: '{"error":{"message":"timeout"}}' }),
    file = h.audio();
  assert.equal(h.process(file).status, "uncertain");
  h.process(file);
  assert.equal(h.calls(), 1);
});

test("HTTP 429 is deferred and bounded instead of immediately hammered", () => {
  const h = makeHarness({ responseCode: 429, responseText: '{"error":{"message":"rate limited"}}' }),
    file = h.audio();
  assert.equal(h.process(file).status, "retry");
  const rec = h.registry.byFile["audio-1"];
  assert.ok(new Date(rec.nextRetryAt).getTime() > Date.now());
  h.process(file);
  assert.equal(h.calls(), 1);
  rec.nextRetryAt = "2020-01-01T00:00:00.000Z";
  rec.attempts = 2;
  assert.equal(h.process(file).status, "failed");
  assert.equal(h.calls(), 2);
  h.process(file);
  assert.equal(h.calls(), 2);
});

test("malformed HTTP 200 output is preserved verbatim and blocks automatic re-request", () => {
  const h = makeHarness({ responseText: "not JSON: provider response retained" }),
    file = h.audio();
  assert.equal(h.process(file).status, "invalidResponse");
  assert.equal(h.jsonFiles.length, 1);
  assert.equal(JSON.parse(h.jsonFiles[0].getBlob().text).responseText, "not JSON: provider response retained");
  assert.equal(h.ws.sentences.rows.length, 1);
  h.process(file);
  assert.equal(h.calls(), 1);
});

test("recovery uses saved raw JSON and preserves existing reviewer changes", () => {
  const h = makeHarness(),
    file = h.audio();
  h.ws.sentences.failNextWrite = true;
  assert.equal(h.process(file).status, "rowsPending");
  assert.equal(h.jsonFiles.length, 1);
  assert.equal(h.process(file).status, "completed");
  assert.equal(h.calls(), 1);
  h.ws.sentences.rows[1][7] = "연구자가 검토해 수정한 문장";
  h.registry.byFile["audio-1"].status = "rowsPending";
  assert.equal(h.process(file).status, "completed");
  assert.equal(h.ws.sentences.rows[1][7], "연구자가 검토해 수정한 문장");
  assert.equal(h.ws.sentences.rows.length, 3);
  assert.equal(h.calls(), 1);
});

test("stale processing state without raw JSON requires review and does not send again", () => {
  const h = makeHarness(),
    file = h.audio();
  h.process(file);
  const record = h.registry.byFile["audio-1"];
  record.status = "processing";
  record.rawJsonFileId = "";
  h.jsonFiles.splice(0);
  assert.equal(h.process(file).status, "uncertain");
  assert.equal(h.calls(), 1);
});

test("oversize audio is never downloaded or transcribed by the scanner", () => {
  const h = makeHarness(),
    file = h.audio({ size: 25000001 });
  file.getBlob = () => {
    throw new Error("must not read oversized file");
  };
  assert.equal(h.process(file).status, "needsSplit");
  assert.equal(h.calls(), 0);
});

test("formula-looking text stays literal and long Unicode source survives Excel-safe splitting", () => {
  const h = makeHarness();
  assert.equal(h.ctx.safeCell_(' =HYPERLINK("example")'), '\' =HYPERLINK("example")');
  const text = "가".repeat(29999) + "😀" + "나".repeat(20000);
  const parts = h.ctx.excelTextParts_(text);
  assert.equal(parts.map((x) => x.text).join(""), text);
  assert.ok(parts.every((x) => x.text.length <= 30000));
  assert.ok(parts.every((x) => !/[\uD800-\uDBFF]$/.test(x.text)));
});

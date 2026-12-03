import assert from "node:assert/strict";
import { test } from "node:test";
import { AudioRecorder, recordingExtension } from "../recorder.js";

class MemoryStore {
  records = new Map();
  parts = new Map();
  failSequence = null;
  async open() {
    return this;
  }
  async putMetadata(metadata) {
    this.records.set(metadata.id, { ...metadata });
  }
  async appendChunk(chunk, metadata) {
    await new Promise((resolve) => setTimeout(resolve, 2));
    if (chunk.sequence === this.failSequence) throw new DOMException("Full disk", "QuotaExceededError");
    const parts = this.parts.get(chunk.recordingId) || new Map();
    parts.set(chunk.sequence, chunk);
    this.parts.set(chunk.recordingId, parts);
    await this.putMetadata(metadata);
  }
  async list(sessionId) {
    return [...this.records.values()].filter((record) => sessionId == null || record.sessionId === sessionId);
  }
  async metadata(id) {
    return this.records.get(id);
  }
  async chunks(id) {
    return [...(this.parts.get(id) || new Map()).values()];
  }
  async delete(id) {
    this.records.delete(id);
    this.parts.delete(id);
  }
}

class Track extends EventTarget {
  readyState = "live";
  stop() {
    this.readyState = "ended";
  }
  end() {
    this.readyState = "ended";
    this.dispatchEvent(new Event("ended"));
  }
}

class Stream {
  track = new Track();
  getTracks() {
    return [this.track];
  }
  getAudioTracks() {
    return [this.track];
  }
}

class FakeMediaRecorder extends EventTarget {
  static instances = [];
  static isTypeSupported(type) {
    return type.startsWith("audio/webm");
  }
  constructor(stream, options = {}) {
    super();
    this.stream = stream;
    this.mimeType = options.mimeType || "audio/webm";
    this.state = "inactive";
    this.finalData = "FINAL";
    FakeMediaRecorder.instances.push(this);
  }
  start(timeslice) {
    this.timeslice = timeslice;
    this.state = "recording";
    queueMicrotask(() => this.dispatchEvent(new Event("start")));
  }
  pause() {
    this.state = "paused";
    queueMicrotask(() => this.dispatchEvent(new Event("pause")));
  }
  resume() {
    this.state = "recording";
    queueMicrotask(() => this.dispatchEvent(new Event("resume")));
  }
  chunk(content) {
    const event = new Event("dataavailable");
    event.data = new Blob([content], { type: this.mimeType });
    this.dispatchEvent(event);
  }
  stop() {
    if (this.state === "inactive") throw new DOMException("Inactive", "InvalidStateError");
    this.state = "inactive";
    queueMicrotask(() => {
      this.chunk(this.finalData);
      this.dispatchEvent(new Event("stop"));
    });
  }
}

function environment() {
  globalThis.isSecureContext = true;
  globalThis.MediaRecorder = FakeMediaRecorder;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia: async () => new Stream(),
        enumerateDevices: async () => [
          { kind: "audioinput", deviceId: "mic-1", label: "Test microphone" },
          { kind: "audiooutput", deviceId: "speaker" },
        ],
      },
    },
  });
}

test("recording finalizes after the final chunk and serial storage writes", async () => {
  environment();
  let now = 1000;
  const storage = new MemoryStore();
  const recorder = new AudioRecorder({ storage, clock: () => now });
  const started = await recorder.start({ sessionId: "session-1", label: "FGI 1" });
  const media = FakeMediaRecorder.instances.at(-1);
  assert.equal(media.timeslice, 2000);
  media.chunk("FIRST");
  media.chunk("SECOND");
  now = 6000;
  const result = await recorder.stop();
  assert.equal(await result.blob.text(), "FIRSTSECONDFINAL");
  assert.equal(result.duration, 5);
  assert.equal(result.chunkCount, 3);
  assert.equal(result.persisted, true);
  assert.equal(result.status, "complete");
  assert.equal(recorder.status, "idle");
  assert.equal(recorder.currentRecordingId, null);
  assert.equal(media.stream.track.readyState, "ended");
  assert.equal((await storage.chunks(started.id)).length, 3);
  assert.equal((await recorder.listRecordings("session-1")).length, 1);
  assert.equal((await recorder.listRecordings("another-session")).length, 0);
  assert.equal(await (await recorder.getRecordingBlob(started.id)).text(), "FIRSTSECONDFINAL");
});

test("audio offsets exclude paused time and stay stable while paused", async () => {
  environment();
  let now = 0;
  const recorder = new AudioRecorder({ storage: new MemoryStore(), clock: () => now });
  await recorder.start({ sessionId: "timing" });
  now = 2500;
  await recorder.pause();
  assert.equal(recorder.status, "paused");
  assert.equal(recorder.currentTime, 2.5);
  now = 9000;
  assert.equal(recorder.currentTime, 2.5);
  await recorder.resume();
  now = 12000;
  const result = await recorder.stop();
  assert.equal(result.duration, 5.5);
});

test("quota failure stops recording and preserves failed chunks for immediate complete download", async () => {
  environment();
  const storage = new MemoryStore();
  storage.failSequence = 1;
  const recorder = new AudioRecorder({ storage });
  const errors = [];
  recorder.addEventListener("error", (event) => errors.push(event.detail));
  const saved = new Promise((resolve) => recorder.addEventListener("saved", (event) => resolve(event.detail), { once: true }));
  await recorder.start({ sessionId: "quota" });
  const media = FakeMediaRecorder.instances.at(-1);
  media.chunk("PERSISTED");
  media.chunk("MEMORY");
  const metadata = await saved;
  const result = await recorder.stop();
  assert.equal(metadata.needsDownload, true);
  assert.equal(metadata.persisted, false);
  assert.equal(metadata.status, "interrupted");
  assert.equal(await result.blob.text(), "PERSISTEDMEMORYFINAL");
  assert.equal(errors[0].code, "QuotaExceededError");
  assert.equal(recorder.status, "idle");
  const afterReload = new AudioRecorder({ storage });
  await assert.rejects(afterReload.getRecordingBlob(result.id), /일부 구간/);
});

test("unfinished metadata is marked recoverable and ordered chunks can be exported after reload", async () => {
  environment();
  const storage = new MemoryStore();
  const metadata = {
    id: "interrupted-1",
    sessionId: "old-session",
    label: "Interrupted",
    status: "recording",
    duration: 4,
    createdAt: "2026-12-03T00:00:00Z",
    mimeType: "audio/webm",
    chunkCount: 2,
    size: 6,
  };
  await storage.appendChunk({ recordingId: metadata.id, sequence: 1, data: new Blob(["two"]) }, metadata);
  await storage.appendChunk({ recordingId: metadata.id, sequence: 0, data: new Blob(["one"]) }, metadata);
  const recorder = new AudioRecorder({ storage });
  const records = await recorder.listRecordings("old-session");
  assert.equal(records[0].status, "interrupted");
  assert.equal(records[0].recovered, true);
  assert.equal(await (await recorder.getRecordingBlob(metadata.id)).text(), "onetwo");
  await recorder.deleteRecording(metadata.id);
  assert.deepEqual(await recorder.listRecordings("old-session"), []);
});

test("recording cannot be deleted while active and stopping releases the microphone", async () => {
  environment();
  const recorder = new AudioRecorder({ storage: new MemoryStore() });
  const recording = await recorder.start({ sessionId: "active" });
  await assert.rejects(recorder.deleteRecording(recording.id), /현재 녹음 중/);
  const media = FakeMediaRecorder.instances.at(-1);
  const saved = new Promise((resolve) => recorder.addEventListener("saved", resolve, { once: true }));
  media.stream.track.end();
  await saved;
  const result = await recorder.stop();
  assert.equal(result.interrupted, true);
  assert.equal(result.status, "interrupted");
  assert.equal(recorder.status, "idle");
});

test("permission denial and insecure pages fail clearly without an active recording", async () => {
  environment();
  navigator.mediaDevices.getUserMedia = async () => {
    throw new DOMException("Denied", "NotAllowedError");
  };
  const recorder = new AudioRecorder({ storage: new MemoryStore() });
  await assert.rejects(recorder.start({ sessionId: "denied" }), /마이크 사용이 허용되지 않았습니다/);
  assert.equal(recorder.status, "idle");
  assert.equal(recorder.currentRecordingId, null);
  globalThis.isSecureContext = false;
  await assert.rejects(recorder.start({ sessionId: "insecure" }), /HTTPS/);
});

test("microphone testing does not create recordings and can be released", async () => {
  environment();
  const storage = new MemoryStore();
  const recorder = new AudioRecorder({ storage });
  const devices = await recorder.testMicrophone();
  assert.equal(recorder.status, "testing");
  assert.deepEqual(devices, [{ deviceId: "mic-1", label: "Test microphone" }]);
  assert.equal(storage.records.size, 0);
  await recorder.releaseTest();
  assert.equal(recorder.status, "idle");
});

test("cancelling a pending permission request closes any stream returned later", async () => {
  environment();
  let provideStream;
  navigator.mediaDevices.getUserMedia = () =>
    new Promise((resolve) => {
      provideStream = resolve;
    });
  const recorder = new AudioRecorder({ storage: new MemoryStore() });
  const pending = recorder.start({ sessionId: "cancelled" });
  while (!provideStream) await Promise.resolve();
  await recorder.stop();
  const stream = new Stream();
  provideStream(stream);
  await pending;
  assert.equal(stream.track.readyState, "ended");
  assert.equal(recorder.status, "idle");
  assert.equal(recorder.currentRecordingId, null);
});

test("download extensions match the browser recording format", () => {
  assert.equal(recordingExtension("audio/mp4"), "m4a");
  assert.equal(recordingExtension("audio/ogg;codecs=opus"), "ogg");
  assert.equal(recordingExtension("audio/webm;codecs=opus"), "webm");
});

test("a native startup error preserves final data and settles without racing the finalizer", async () => {
  environment();
  class FailingMediaRecorder extends FakeMediaRecorder {
    start() {
      this.state = "recording";
      queueMicrotask(() => {
        const event = new Event("error");
        event.error = new DOMException("Encoder failed", "NotSupportedError");
        this.dispatchEvent(event);
        this.state = "inactive";
        this.chunk("RECOVERABLE");
        this.dispatchEvent(new Event("stop"));
      });
    }
  }
  globalThis.MediaRecorder = FailingMediaRecorder;
  const recorder = new AudioRecorder({ storage: new MemoryStore() });
  await assert.rejects(recorder.start({ sessionId: "startup-error" }), /지원하지 않습니다/);
  const records = await recorder.listRecordings("startup-error");
  assert.equal(records.length, 1);
  assert.equal(records[0].status, "interrupted");
  assert.equal(records[0].sessionId, "startup-error");
  assert.equal(await (await recorder.getRecordingBlob(records[0].id)).text(), "RECOVERABLE");
  assert.equal(recorder.status, "idle");
});

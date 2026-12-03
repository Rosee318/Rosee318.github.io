/**
 * Local-only audio recorder for Focus Group MC.
 *
 * new AudioRecorder()
 *   .start({ sessionId, label, deviceId? }) -> recording metadata
 *   .pause() / .resume() -> Promise<void>
 *   .stop() -> Promise<{ ...metadata, blob: Blob } | null>
 *   .testMicrophone({ deviceId? }) / .releaseTest()
 *   .listDevices(), .listRecordings(sessionId?), .getRecordingBlob(id), .deleteRecording(id)
 *
 * status: idle | requesting | testing | recording | paused | stopping
 * currentTime: seconds of captured audio, excluding explicit pauses.
 * currentRecordingId: active recording ID, or null once saved.
 * level: microphone input level from 0 to 1 (no audio is played).
 * Events: statechange, level, saved, error. Use event.detail.
 *
 * Chunks are written every approximately 2 seconds. Browser scheduling may delay
 * chunk delivery. A recovered interrupted recording contains only delivered chunks;
 * abrupt page/device shutdown can lose the final part or leave an unplayable container.
 * Nothing in this module sends audio or metadata over the network.
 */

const DATABASE = "focus-group-mc-audio-v1";
const ACTIVE_STATES = new Set(["recording", "paused"]);
const TYPES = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm", "audio/ogg;codecs=opus"];

export function recordingExtension(mimeType = "") {
  if (mimeType.includes("mp4")) return "m4a";
  if (mimeType.includes("ogg")) return "ogg";
  if (mimeType.includes("wav")) return "wav";
  return "webm";
}

function readableError(error, fallback = "녹음을 진행하지 못했습니다. 마이크와 브라우저 설정을 확인해 주세요.") {
  return (
    {
      NotAllowedError: "마이크 사용이 허용되지 않았습니다. 주소창의 사이트 설정에서 마이크를 허용한 뒤 다시 시도해 주세요.",
      SecurityError: "현재 페이지에서 마이크를 사용할 수 없습니다. HTTPS 앱 링크를 새 탭에서 열어 주세요.",
      NotFoundError: "사용할 수 있는 마이크가 없습니다. 마이크를 연결한 뒤 다시 시도해 주세요.",
      OverconstrainedError: "선택한 마이크를 사용할 수 없습니다. 다른 마이크를 선택해 주세요.",
      NotReadableError: "마이크를 열 수 없습니다. 다른 프로그램에서 사용 중인지 확인해 주세요.",
      AbortError: "마이크 연결이 중단되었습니다. 연결 상태를 확인한 뒤 다시 시도해 주세요.",
      QuotaExceededError: "기기 저장 공간이 부족합니다. 녹음을 종료했으며, 남아 있는 녹음 파일을 지금 내려받아 주세요.",
      NotSupportedError: "이 브라우저는 음성 녹음을 지원하지 않습니다. 최신 Chrome, Edge 또는 Safari에서 열어 주세요.",
    }[error?.name] || (error?.userMessage ? error.message : fallback)
  );
}

function userError(message, name = "RecorderError") {
  const error = new Error(message);
  error.name = name;
  error.userMessage = true;
  return error;
}

class IndexedRecordingStore {
  constructor() {
    this.pending = null;
  }

  async open() {
    if (this.pending) return this.pending;
    if (!globalThis.indexedDB) {
      throw userError("이 브라우저에서는 녹음 파일을 기기에 보관할 수 없습니다. 일반 브라우저 창에서 다시 열어 주세요.");
    }
    this.pending = new Promise((resolve, reject) => {
      const request = indexedDB.open(DATABASE, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        const recordings = db.createObjectStore("recordings", { keyPath: "id" });
        recordings.createIndex("sessionId", "sessionId", { unique: false });
        const chunks = db.createObjectStore("chunks", { keyPath: ["recordingId", "sequence"] });
        chunks.createIndex("recordingId", "recordingId", { unique: false });
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          this.pending = null;
        };
        resolve(db);
      };
      request.onerror = () => reject(request.error || new Error("IndexedDB open failed"));
      request.onblocked = () => reject(userError("저장소를 여는 중 다른 앱 탭과 충돌했습니다. 이 앱의 다른 탭을 닫고 다시 시도해 주세요."));
    }).catch((error) => {
      this.pending = null;
      throw error;
    });
    return this.pending;
  }

  async transaction(names, mode, run) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      let tx, result;
      try {
        tx = db.transaction(names, mode);
        tx.oncomplete = () => resolve(result?.result);
        tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction aborted"));
        tx.onerror = () => reject(tx.error || new Error("IndexedDB transaction failed"));
        result = run(tx);
      } catch (error) {
        try {
          tx?.abort();
        } catch (_) {
          /* Transaction may already be inactive. */
        }
        reject(error);
      }
    });
  }

  putMetadata(metadata) {
    return this.transaction(["recordings"], "readwrite", (tx) => tx.objectStore("recordings").put(metadata));
  }

  appendChunk(chunk, metadata) {
    return this.transaction(["recordings", "chunks"], "readwrite", (tx) => {
      tx.objectStore("chunks").put(chunk);
      return tx.objectStore("recordings").put(metadata);
    });
  }

  list(sessionId) {
    return this.transaction(["recordings"], "readonly", (tx) =>
      sessionId == null ? tx.objectStore("recordings").getAll() : tx.objectStore("recordings").index("sessionId").getAll(String(sessionId))
    );
  }

  metadata(id) {
    return this.transaction(["recordings"], "readonly", (tx) => tx.objectStore("recordings").get(id));
  }

  chunks(id) {
    return this.transaction(["chunks"], "readonly", (tx) => tx.objectStore("chunks").index("recordingId").getAll(id));
  }

  delete(id) {
    return this.transaction(["recordings", "chunks"], "readwrite", (tx) => {
      tx.objectStore("recordings").delete(id);
      return tx.objectStore("chunks").delete(IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]));
    });
  }
}

export class AudioRecorder extends EventTarget {
  constructor(options = {}) {
    super();
    this._store = options.storage || new IndexedRecordingStore();
    this._now = options.clock || (() => performance.now());
    this._state = "idle";
    this._elapsedMs = 0;
    this._segmentStart = null;
    this._current = null;
    this._media = null;
    this._stream = null;
    this._level = 0;
    this._writeQueue = Promise.resolve();
    this._volatileChunks = new Map();
    this._memoryMetadata = new Map();
    this._operation = 0;
    this._stopPromise = null;
    this._lastResult = null;
    this._storageFailed = false;
    this._recordingError = null;
    this._meterInterval = null;
    this._audioContext = null;
    this._wakeLock = null;
    this._lockRelease = null;
    this._visibilityListener = () => {
      if (globalThis.document?.visibilityState === "visible" && ACTIVE_STATES.has(this._state)) this._requestWakeLock();
    };
  }

  get status() {
    return this._state;
  }
  get currentTime() {
    return (this._elapsedMs + (this._segmentStart == null ? 0 : this._now() - this._segmentStart)) / 1000;
  }
  get currentRecordingId() {
    return this._current?.id || null;
  }
  get level() {
    return this._level;
  }

  _emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  _setState(state, extra = {}) {
    this._state = state;
    this._emit("statechange", { state, elapsed: this.currentTime, recordingId: this.currentRecordingId, ...extra });
  }

  _notifyError(error, extra = {}) {
    const message = readableError(error);
    this._emit("error", { message, code: error?.name || "RecorderError", recordingId: this.currentRecordingId, ...extra });
    return userError(message, error?.name || "RecorderError");
  }

  _checkSupport() {
    if (globalThis.isSecureContext === false)
      throw userError("녹음은 HTTPS 주소에서 사용할 수 있습니다. 배포된 앱 링크를 새 탭에서 열어 주세요.", "SecurityError");
    if (!globalThis.navigator?.mediaDevices?.getUserMedia || !globalThis.MediaRecorder)
      throw userError("이 브라우저는 음성 녹음을 지원하지 않습니다. 최신 Chrome, Edge 또는 Safari에서 열어 주세요.", "NotSupportedError");
  }

  async listDevices() {
    if (!globalThis.navigator?.mediaDevices?.enumerateDevices) return [];
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((device) => device.kind === "audioinput")
      .map((device, index) => ({ deviceId: device.deviceId, label: device.label || `마이크 ${index + 1}` }));
  }

  async _getStream(deviceId) {
    const audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    if (deviceId) audio.deviceId = { exact: deviceId };
    return navigator.mediaDevices.getUserMedia({ audio, video: false });
  }

  async testMicrophone({ deviceId } = {}) {
    if (ACTIVE_STATES.has(this._state) || this._state === "stopping") throw userError("녹음 중에는 마이크 테스트를 시작할 수 없습니다.");
    await this.releaseTest();
    const operation = ++this._operation;
    try {
      this._checkSupport();
      this._setState("requesting");
      const stream = await this._getStream(deviceId);
      if (operation !== this._operation) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      this._stream = stream;
      await this._startMeter(stream);
      this._setState("testing");
      for (const track of stream.getAudioTracks())
        track.addEventListener("ended", () => {
          if (this._state === "testing") {
            this._notifyError(userError("마이크 연결이 종료되었습니다. 연결 상태를 확인해 주세요."));
            this.releaseTest();
          }
        });
      return this.listDevices();
    } catch (error) {
      if (operation !== this._operation) return;
      await this._cleanup();
      this._setState("idle");
      throw this._notifyError(error);
    }
  }

  async releaseTest() {
    if (this._current || ACTIVE_STATES.has(this._state) || this._state === "stopping") return;
    ++this._operation;
    await this._cleanup();
    if (this._state !== "idle") this._setState("idle");
  }

  async _acquireTabLock() {
    if (!globalThis.navigator?.locks?.request) return;
    await new Promise((resolve, reject) => {
      navigator.locks
        .request("focus-group-mc-microphone", { mode: "exclusive", ifAvailable: true }, (lock) => {
          if (!lock) {
            reject(userError("이 앱의 다른 탭에서 녹음 중입니다. 해당 탭의 녹음을 먼저 종료해 주세요."));
            return;
          }
          return new Promise((release) => {
            this._lockRelease = release;
            resolve();
          });
        })
        .catch(reject);
    });
  }

  async start({ sessionId, label = "포커스그룹 녹음", deviceId } = {}) {
    if (this._current || ACTIVE_STATES.has(this._state) || this._state === "stopping")
      throw userError("이미 녹음 중입니다. 현재 녹음을 먼저 종료해 주세요.");
    if (!sessionId) throw userError("녹음을 저장할 세션을 먼저 만들어 주세요.");
    if (this._state === "requesting") throw userError("마이크 사용 권한을 확인 중입니다. 브라우저의 권한 창을 확인해 주세요.");
    await this.releaseTest();
    const operation = ++this._operation;
    this._elapsedMs = 0;
    this._segmentStart = null;
    this._recordingError = null;
    this._storageFailed = false;
    this._lastResult = null;
    this._writeQueue = Promise.resolve();
    this._stopPromise = null;
    this._stopResolve = null;
    try {
      this._checkSupport();
      this._setState("requesting");
      await this._store.open();
      await this._acquireTabLock();
      const stream = await this._getStream(deviceId);
      if (operation !== this._operation) {
        stream.getTracks().forEach((track) => track.stop());
        await this._cleanup();
        return;
      }
      this._stream = stream;
      const mimeType = TYPES.find((type) => MediaRecorder.isTypeSupported?.(type));
      const options = { audioBitsPerSecond: 96000 };
      if (mimeType) options.mimeType = mimeType;
      try {
        this._media = new MediaRecorder(stream, options);
      } catch (error) {
        if (error.name !== "NotSupportedError") throw error;
        this._media = new MediaRecorder(stream);
      }
      const now = new Date().toISOString();
      this._current = {
        id: globalThis.crypto?.randomUUID?.() || `audio-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        sessionId: String(sessionId),
        label: String(label),
        createdAt: now,
        updatedAt: now,
        mimeType: this._media.mimeType || mimeType || "audio/webm",
        duration: 0,
        size: 0,
        chunkCount: 0,
        status: "recording",
        persisted: true,
        interrupted: false,
        extension: recordingExtension(this._media.mimeType || mimeType),
      };
      this._memoryMetadata.set(this._current.id, { ...this._current });
      await this._store.putMetadata({ ...this._current });
      this._stopPromise = new Promise((resolve) => {
        this._stopResolve = resolve;
      });
      this._finalizing = false;
      const media = this._media;
      media.addEventListener("dataavailable", (event) => this._receiveChunk(event.data));
      media.addEventListener("pause", () => {
        if (!this._current || this._state === "stopping") return;
        this._freezeClock();
        this._current.status = "paused";
        this._setState("paused");
        this._queueMetadata();
      });
      media.addEventListener("resume", () => {
        if (!this._current || this._state === "stopping") return;
        this._segmentStart = this._now();
        this._current.status = "recording";
        this._setState("recording");
        this._queueMetadata();
      });
      media.addEventListener("error", (event) => {
        this._recordingError = readableError(event.error, "녹음에 문제가 발생했습니다. 저장된 구간을 확인해 주세요.");
        this._notifyError(event.error || userError("녹음에 문제가 발생했습니다. 저장된 구간을 내려받아 확인해 주세요."), { interrupted: true });
      });
      media.addEventListener("stop", () => this._finish());
      for (const track of stream.getAudioTracks())
        track.addEventListener("ended", () => {
          if (!ACTIVE_STATES.has(this._state)) return;
          this._recordingError = "마이크 연결이 종료되어 녹음을 중단했습니다.";
          this._notifyError(userError(this._recordingError), { interrupted: true });
          this.stop();
        });
      const started = new Promise((resolve, reject) => {
        const onError = (event) => reject(event.error || userError("녹음을 시작하지 못했습니다."));
        media.addEventListener("error", onError, { once: true });
        media.addEventListener(
          "start",
          () => {
            media.removeEventListener("error", onError);
            this._segmentStart = this._now();
            this._setState("recording");
            resolve();
          },
          { once: true }
        );
      });
      media.start(2000);
      await started;
      await this._startMeter(stream);
      globalThis.document?.addEventListener("visibilitychange", this._visibilityListener);
      this._requestWakeLock();
      return { ...this._current };
    } catch (error) {
      if (this._current && this._stopPromise) {
        this._recordingError = readableError(error);
        // A native startup error may still deliver audio and stop events. Let the
        // normal finalizer preserve them before clearing the active record.
        await this.stop();
      } else {
        if (this._current) {
          const failed = {
            ...this._current,
            status: "interrupted",
            interrupted: true,
            error: readableError(error),
            updatedAt: new Date().toISOString(),
          };
          this._memoryMetadata.set(failed.id, failed);
          try {
            await this._store.putMetadata(failed);
          } catch (_) {
            /* Keep memory copy for download. */
          }
        }
        this._current = null;
        this._segmentStart = null;
        await this._cleanup();
        this._media = null;
        this._setState("idle");
      }
      throw this._notifyError(error);
    }
  }

  _freezeClock() {
    if (this._segmentStart != null) {
      this._elapsedMs += this._now() - this._segmentStart;
      this._segmentStart = null;
    }
  }

  _snapshotMetadata() {
    const metadata = { ...this._current, duration: this.currentTime, updatedAt: new Date().toISOString() };
    this._memoryMetadata.set(metadata.id, metadata);
    return metadata;
  }

  _queueMetadata() {
    if (!this._current) return;
    const metadata = this._snapshotMetadata();
    this._writeQueue = this._writeQueue.then(() => this._store.putMetadata(metadata)).catch((error) => this._storageFault(error));
  }

  _receiveChunk(blob) {
    if (!blob?.size || !this._current) return;
    if (blob.type) {
      this._current.mimeType = blob.type;
      this._current.extension = recordingExtension(blob.type);
    }
    const chunk = { recordingId: this._current.id, sequence: this._current.chunkCount++, data: blob };
    this._current.size += blob.size;
    this._current.lastChunkAt = new Date().toISOString();
    let pending = this._volatileChunks.get(chunk.recordingId);
    if (!pending) {
      pending = new Map();
      this._volatileChunks.set(chunk.recordingId, pending);
    }
    pending.set(chunk.sequence, chunk);
    const metadata = this._snapshotMetadata();
    this._writeQueue = this._writeQueue
      .then(async () => {
        await this._store.appendChunk(chunk, metadata);
        pending.delete(chunk.sequence);
        if (!pending.size) this._volatileChunks.delete(chunk.recordingId);
      })
      .catch((error) => this._storageFault(error));
  }

  _storageFault(error) {
    if (this._storageFailed) return;
    this._storageFailed = true;
    const fallback = "녹음 파일을 기기에 저장하지 못했습니다. 녹음을 종료했으며, 현재 탭을 닫기 전에 녹음 파일을 내려받아 주세요.";
    this._notifyError(error?.name === "QuotaExceededError" ? error : userError(fallback), { needsDownload: true, storageFailure: true });
    if (ACTIVE_STATES.has(this._state)) queueMicrotask(() => this.stop());
  }

  async pause() {
    if (this._state !== "recording" || !this._media) return;
    return new Promise((resolve, reject) => {
      const done = () => {
        this._media?.removeEventListener("stop", stopped);
        resolve();
      };
      const stopped = () => resolve();
      this._media.addEventListener("pause", done, { once: true });
      this._media.addEventListener("stop", stopped, { once: true });
      try {
        this._media.pause();
      } catch (error) {
        this._media.removeEventListener("pause", done);
        this._media.removeEventListener("stop", stopped);
        reject(this._notifyError(error));
      }
    });
  }

  async resume() {
    if (this._state !== "paused" || !this._media) return;
    return new Promise((resolve, reject) => {
      const done = () => {
        this._media?.removeEventListener("stop", stopped);
        resolve();
      };
      const stopped = () => resolve();
      this._media.addEventListener("resume", done, { once: true });
      this._media.addEventListener("stop", stopped, { once: true });
      try {
        this._media.resume();
      } catch (error) {
        this._media.removeEventListener("resume", done);
        this._media.removeEventListener("stop", stopped);
        reject(this._notifyError(error));
      }
    });
  }

  async stop() {
    if (this._state === "testing" || (this._state === "requesting" && !this._current)) {
      await this.releaseTest();
      return null;
    }
    if (!this._current) return this._lastResult;
    if (this._state === "stopping") return this._stopPromise;
    this._freezeClock();
    this._setState("stopping");
    if (this._media?.state !== "inactive") {
      try {
        this._media.stop();
      } catch (error) {
        this._recordingError = readableError(error);
        this._notifyError(error, { interrupted: true });
        this._finish();
      }
    } else if (!this._finalizing) {
      // Native stop events are queued after dataavailable. Let that event run first.
      setTimeout(() => {
        if (!this._finalizing && this._current) this._finish();
      }, 100);
    }
    return this._stopPromise;
  }

  async _finish() {
    if (this._finalizing || !this._current) return;
    this._finalizing = true;
    this._freezeClock();
    this._setState("stopping");
    const id = this._current.id;
    await this._writeQueue;
    let metadata = {
      ...this._current,
      duration: this.currentTime,
      updatedAt: new Date().toISOString(),
      endedAt: new Date().toISOString(),
      status: this._recordingError || this._storageFailed ? "interrupted" : "complete",
      interrupted: Boolean(this._recordingError || this._storageFailed),
      persisted: !this._storageFailed,
      needsDownload: this._storageFailed,
      error: this._recordingError || (this._storageFailed ? "기기 저장 실패: 이 탭에서 지금 내려받아 주세요." : null),
    };
    this._memoryMetadata.set(id, metadata);
    try {
      await this._store.putMetadata(metadata);
    } catch (error) {
      this._storageFault(error);
      metadata = { ...metadata, persisted: false, needsDownload: true, status: "interrupted", interrupted: true };
      this._memoryMetadata.set(id, metadata);
    }
    let blob;
    try {
      blob = await this.getRecordingBlob(id);
    } catch (error) {
      this._notifyError(userError("녹음 파일을 읽지 못했습니다. 이 탭을 닫지 말고 다시 내려받기를 시도해 주세요."), { needsDownload: true });
      blob = null;
      metadata = { ...metadata, needsDownload: true, error: "파일 읽기 실패: 다시 내려받기 필요" };
      this._memoryMetadata.set(id, metadata);
    }
    this._lastResult = { ...metadata, blob };
    this._current = null;
    this._media = null;
    await this._cleanup();
    this._setState("idle", { recordingId: id, saved: true });
    this._emit("saved", { ...metadata });
    this._stopResolve?.(this._lastResult);
    return this._lastResult;
  }

  async listRecordings(sessionId) {
    let records;
    try {
      records = await this._store.list(sessionId == null ? undefined : String(sessionId));
    } catch (error) {
      if (!this._memoryMetadata.size) throw this._notifyError(error, { storageFailure: true });
      records = [];
      this._notifyError(userError("기기 보관함을 읽지 못했습니다. 현재 탭에 남아 있는 녹음 파일을 먼저 내려받아 주세요."), { storageFailure: true });
    }
    const merged = new Map(records.map((record) => [record.id, record]));
    for (const [id, record] of this._memoryMetadata) if (sessionId == null || record.sessionId === String(sessionId)) merged.set(id, record);
    return [...merged.values()]
      .map((record) => {
        if (record.id === this.currentRecordingId) return { ...record, status: this._state, duration: this.currentTime };
        if (ACTIVE_STATES.has(record.status))
          return {
            ...record,
            status: "interrupted",
            interrupted: true,
            recovered: true,
            error: "이전 녹음이 정상 종료되지 않았습니다. 마지막 저장 구간까지 복구되며 끝부분이 없거나 재생이 제한될 수 있습니다.",
          };
        return { ...record };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getRecordingBlob(id) {
    const memory = this._memoryMetadata.get(id);
    let metadata, chunks;
    try {
      [metadata, chunks] = await Promise.all([this._store.metadata(id), this._store.chunks(id)]);
    } catch (error) {
      // A partial memory-only export must never be presented as the complete recording.
      const pending = this._volatileChunks.get(id);
      if (!memory || !pending || pending.size !== memory.chunkCount) throw error;
      metadata = memory;
      chunks = [];
    }
    metadata = memory || metadata;
    if (!metadata) throw userError("녹음 파일을 찾을 수 없습니다.");
    const parts = new Map((chunks || []).map((chunk) => [chunk.sequence, chunk.data]));
    for (const [sequence, chunk] of this._volatileChunks.get(id) || []) parts.set(sequence, chunk.data);
    const ordered = [...parts.entries()].sort((a, b) => a[0] - b[0]);
    if (ordered.length !== metadata.chunkCount || ordered.some(([sequence], index) => sequence !== index)) {
      throw userError("녹음 파일의 일부 구간을 읽지 못했습니다. 이 탭을 닫지 말고 다시 내려받기를 시도해 주세요.");
    }
    return new Blob(
      ordered.map(([, data]) => data),
      { type: metadata.mimeType || "audio/webm" }
    );
  }

  async deleteRecording(id) {
    if (id === this.currentRecordingId) throw userError("현재 녹음 중인 파일은 삭제할 수 없습니다. 먼저 녹음을 종료해 주세요.");
    await this._store.delete(id);
    this._memoryMetadata.delete(id);
    this._volatileChunks.delete(id);
    if (this._lastResult?.id === id) this._lastResult = null;
  }

  async _startMeter(stream) {
    try {
      const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!Context) return;
      this._audioContext = new Context();
      const analyser = this._audioContext.createAnalyser();
      analyser.fftSize = 512;
      const source = this._audioContext.createMediaStreamSource(stream);
      source.connect(analyser);
      this._audioContext.resume().catch(() => {});
      const samples = new Uint8Array(analyser.fftSize);
      this._meterInterval = setInterval(() => {
        analyser.getByteTimeDomainData(samples);
        let sum = 0;
        for (const sample of samples) sum += ((sample - 128) / 128) ** 2;
        this._level = Math.min(1, Math.sqrt(sum / samples.length) * 4);
        this._emit("level", { level: this._level });
      }, 100);
    } catch (_) {
      /* Input meter support must not prevent audio capture. */
    }
  }

  async _requestWakeLock() {
    if (!globalThis.navigator?.wakeLock?.request || this._wakeLock || !ACTIVE_STATES.has(this._state)) return;
    try {
      const lock = await navigator.wakeLock.request("screen");
      if (!ACTIVE_STATES.has(this._state)) {
        await lock.release();
        return;
      }
      this._wakeLock = lock;
      lock.addEventListener("release", () => {
        if (this._wakeLock === lock) this._wakeLock = null;
      });
    } catch (_) {
      /* Users may need to keep their screen awake manually. */
    }
  }

  async _cleanup() {
    clearInterval(this._meterInterval);
    this._meterInterval = null;
    this._level = 0;
    this._emit("level", { level: 0 });
    const stream = this._stream;
    this._stream = null;
    stream?.getTracks().forEach((track) => track.stop());
    const audio = this._audioContext;
    this._audioContext = null;
    try {
      await audio?.close();
    } catch (_) {
      /* Context may already be closed. */
    }
    globalThis.document?.removeEventListener("visibilitychange", this._visibilityListener);
    const lock = this._wakeLock;
    this._wakeLock = null;
    try {
      await lock?.release();
    } catch (_) {
      /* Wake lock may already be released. */
    }
    this._lockRelease?.();
    this._lockRelease = null;
  }
}

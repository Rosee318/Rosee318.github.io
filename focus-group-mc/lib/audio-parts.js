/**
 * Local-only preparation of complete audio files for transcription.
 * Copy this file to dist/lib; the pinned dependency lives in dist/vendor.
 * No audio, metadata, API keys, or transcription requests leave the browser.
 *
 * Consume one yielded part at a time. Revoke old download URLs and release old
 * part objects before asking for the next part to bound output memory.
 */

export const AUDIO_PARTS_VERSION = "1";
export const AUDIO_PART_SECONDS = 300;
export const AUDIO_PART_SAMPLE_RATE = 16000;
export const AUDIO_PART_MAX_BYTES = 25000000;
const MEDIABUNNY_VERSION = "1.66.5";
let libraryPromise;

function abortError() {
  const error = new Error("파일 준비를 취소했습니다.");
  error.name = "AbortError";
  return error;
}

function checkAbort(signal) {
  if (signal?.aborted) throw abortError();
}

function preparationError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

async function loadLibrary() {
  if (!libraryPromise) {
    globalThis[Symbol.for("mediabunny:workerUrl")] = new URL("../vendor/mediabunny-1.66.5.worker.js", import.meta.url).href;
    libraryPromise = import("../vendor/mediabunny-1.66.5.mjs").catch((error) => {
      libraryPromise = null;
      throw error;
    });
  }
  return libraryPromise;
}

function sourceFormats(library) {
  // HLS is deliberately excluded: it can reference external network resources.
  return [
    library.MP4,
    library.QTFF,
    library.MATROSKA,
    library.WEBM,
    library.WAVE,
    library.OGG,
    library.FLAC,
    library.MP3,
    library.ADTS,
    library.MPEG_TS,
  ];
}

function validateFile(file) {
  if (typeof Blob !== "function" || !(file instanceof Blob)) {
    throw preparationError("invalid_file", "이 기기에 저장된 오디오 파일을 선택해 주세요.");
  }
  if (!file.size) throw preparationError("empty_file", "빈 오디오 파일은 준비할 수 없습니다.");
}

function boundedText(value, fallback) {
  return (
    String(value || fallback)
      .trim()
      .slice(0, 120) || fallback
  );
}

function filenameToken(value) {
  return (
    String(value)
      .normalize("NFC")
      .replace(/[^\p{L}\p{N}_-]+/gu, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "unknown"
  );
}

function createSessionId() {
  if (globalThis.crypto?.randomUUID) return "session-" + globalThis.crypto.randomUUID().slice(0, 12);
  return "session-" + Date.now().toString(36);
}

function report(callback, update) {
  if (typeof callback === "function") callback(update);
}

/** Capability hints only; inspectAudioFile checks the selected file's decoder. */
export function getAudioPreparationSupport() {
  return {
    supported: typeof Blob === "function" && typeof Promise === "function",
    webCodecsAvailable: typeof globalThis.AudioDecoder === "function",
    localOnly: true,
    partSeconds: AUDIO_PART_SECONDS,
    output: "WAV / PCM 16-bit / 16,000 Hz / mono",
  };
}

/** Exact input-file ranges, not sentence or speaker timestamps. */
export function planAudioParts(startSeconds, endSeconds, partDurationSeconds = AUDIO_PART_SECONDS) {
  if (!Number.isFinite(startSeconds) || startSeconds < 0 || !Number.isFinite(endSeconds) || endSeconds <= startSeconds) {
    throw preparationError("invalid_duration", "오디오의 재생 시간을 확인할 수 없습니다.");
  }
  if (!Number.isFinite(partDurationSeconds) || partDurationSeconds < 1 || partDurationSeconds > AUDIO_PART_SECONDS) {
    throw preparationError("invalid_part_duration", "파일 하나의 준비 구간은 1초 이상 5분 이하여야 합니다.");
  }
  const count = Math.ceil((endSeconds - startSeconds) / partDurationSeconds);
  if (count > 10000) throw preparationError("invalid_duration", "오디오 길이 정보가 너무 큽니다. 원본 파일을 확인해 주세요.");
  return Array.from({ length: count }, (_, index) => ({
    partIndex: index + 1,
    partCount: count,
    startSeconds: startSeconds + index * partDurationSeconds,
    endSeconds: Math.min(endSeconds, startSeconds + (index + 1) * partDurationSeconds),
  }));
}

async function openAudio(file, library, signal) {
  validateFile(file);
  checkAbort(signal);
  const input = new library.Input({ formats: sourceFormats(library), source: new library.BlobSource(file, { maxCacheSize: 4 * 1024 * 1024 }) });
  const disposeOnAbort = () => input.dispose();
  signal?.addEventListener("abort", disposeOnAbort, { once: true });
  try {
    const tracks = await input.getAudioTracks();
    checkAbort(signal);
    if (!tracks.length) throw preparationError("no_audio", "파일에서 오디오 트랙을 찾지 못했습니다.");
    if (tracks.length !== 1) {
      throw preparationError(
        "multiple_audio_tracks",
        "여러 오디오 트랙이 있는 파일입니다. 일부 트랙이 누락되지 않도록 데스크톱 준비 도구를 이용해 주세요."
      );
    }
    const track = tracks[0];
    const codec = await track.getCodec();
    if (!(await track.canDecode())) {
      throw preparationError(
        "unsupported_codec",
        "이 브라우저는 " + (codec || "해당") + " 오디오를 변환할 수 없습니다. 다른 최신 브라우저 또는 데스크톱 준비 도구를 이용해 주세요."
      );
    }
    const firstTimestamp = await track.getFirstTimestampOrNull();
    const endSeconds = await track.computeDuration();
    const startSeconds = Math.max(0, firstTimestamp ?? 0);
    checkAbort(signal);
    planAudioParts(startSeconds, endSeconds);
    return {
      input,
      track,
      codec,
      startSeconds,
      endSeconds,
      durationSeconds: endSeconds - startSeconds,
      sampleRate: await track.getSampleRate(),
      channels: await track.getNumberOfChannels(),
      dispose() {
        signal?.removeEventListener("abort", disposeOnAbort);
        input.dispose();
      },
    };
  } catch (error) {
    signal?.removeEventListener("abort", disposeOnAbort);
    input.dispose();
    if (signal?.aborted) throw abortError();
    if (error.code) throw error;
    throw preparationError(
      "unreadable_audio",
      "오디오 형식을 읽지 못했습니다. 원본이 정상 재생되는지 확인하거나 데스크톱 준비 도구를 이용해 주세요."
    );
  }
}

export async function inspectAudioFile(file, options = {}) {
  checkAbort(options.signal);
  const library = await loadLibrary();
  const opened = await openAudio(file, library, options.signal);
  try {
    return {
      name: file.name || "recording",
      size: file.size,
      codec: opened.codec,
      sampleRate: opened.sampleRate,
      channels: opened.channels,
      durationSeconds: opened.durationSeconds,
      startSeconds: opened.startSeconds,
      endSeconds: opened.endSeconds,
      partCount: planAudioParts(opened.startSeconds, opened.endSeconds, options.partDurationSeconds || AUDIO_PART_SECONDS).length,
    };
  } finally {
    opened.dispose();
  }
}

/**
 * Async generator yielding ONE finished, playable WAV plus its JSON sidecar.
 * UI flow: next() -> download links -> next(), with AbortController for cancel.
 * onProgress({ phase, partIndex, partCount, partProgress, totalProgress, ... }).
 * Do not run an unbounded for-await loop that retains every output Blob.
 */
export async function* prepareAudioParts(file, options = {}) {
  const { signal, onProgress } = options;
  validateFile(file);
  checkAbort(signal);
  report(onProgress, { phase: "inspecting", partIndex: 0, partCount: 0, totalProgress: 0 });
  const library = await loadLibrary();
  const opened = await openAudio(file, library, signal);
  let conversion = null;
  const cancelConversion = () => {
    if (conversion) void conversion.cancel().catch(() => {});
  };
  signal?.addEventListener("abort", cancelConversion, { once: true });
  try {
    const ranges = planAudioParts(opened.startSeconds, opened.endSeconds, options.partDurationSeconds || AUDIO_PART_SECONDS);
    const sessionId = boundedText(options.sessionId, createSessionId());
    const groupId = boundedText(options.groupId, "group-unspecified");
    const mcId = boundedText(options.mcId, "mc-unspecified");
    const sourceName = String(file.name || "recording");
    const sourceBase = sourceName.replace(/\.[^.]*$/, "") || "recording";
    const prefix = [groupId, mcId, sessionId, sourceBase].map(filenameToken).join("_");
    const source = {
      fileName: sourceName,
      size: file.size,
      mimeType: file.type || "",
      lastModified: Number.isFinite(file.lastModified) ? file.lastModified : null,
      audioStartSeconds: opened.startSeconds,
      audioEndSeconds: opened.endSeconds,
      durationSeconds: opened.durationSeconds,
      codec: opened.codec,
      sampleRate: opened.sampleRate,
      channels: opened.channels,
    };
    for (const range of ranges) {
      checkAbort(signal);
      const filename = prefix + "_part-" + String(range.partIndex).padStart(4, "0") + ".wav";
      const output = new library.Output({ format: new library.WavOutputFormat(), target: new library.BufferTarget() });
      let lastYield = 0;
      conversion = await library.Conversion.init({
        input: opened.input,
        output,
        tracks: "primary",
        video: { discard: true },
        audio: {
          codec: "pcm-s16",
          sampleRate: AUDIO_PART_SAMPLE_RATE,
          numberOfChannels: 1,
          forceTranscode: true,
          async process(sample) {
            checkAbort(signal);
            // PCM conversion can be CPU-bound: regularly yield for UI/cancel.
            const now = globalThis.performance?.now() ?? Date.now();
            if (now - lastYield > 24) {
              await new Promise((resolve) => setTimeout(resolve, 0));
              lastYield = globalThis.performance?.now() ?? Date.now();
              checkAbort(signal);
            }
            return sample;
          },
        },
        trim: { start: range.startSeconds, end: range.endSeconds },
        tags: {},
        showWarnings: false,
      });
      checkAbort(signal);
      if (!conversion.isValid || !conversion.utilizedTracks.includes(opened.track)) {
        throw preparationError("conversion_unavailable", "오디오 변환을 시작할 수 없습니다. 데스크톱 준비 도구를 이용해 주세요.");
      }
      conversion.onProgress = (progress) => {
        report(onProgress, {
          phase: "converting",
          ...range,
          filename,
          partProgress: Math.max(0, Math.min(1, progress)),
          totalProgress: (range.partIndex - 1 + Math.max(0, Math.min(1, progress))) / ranges.length,
        });
      };
      await conversion.execute();
      checkAbort(signal);
      const buffer = output.target.buffer;
      if (!(buffer instanceof ArrayBuffer) || buffer.byteLength <= 44 || buffer.byteLength > AUDIO_PART_MAX_BYTES) {
        throw preparationError("invalid_output_size", "준비된 오디오의 크기가 예상 범위를 벗어났습니다. 이 파일은 저장하지 않았습니다.");
      }
      const signature = new Uint8Array(buffer, 0, 12);
      if (String.fromCharCode(...signature.slice(0, 4)) !== "RIFF" || String.fromCharCode(...signature.slice(8, 12)) !== "WAVE") {
        throw preparationError("invalid_output", "완성된 WAV 헤더를 확인하지 못했습니다.");
      }
      const blob = new Blob([buffer], { type: "audio/wav" });
      const manifest = {
        schema: "focus-room-audio-part/v1",
        preparedAt: new Date().toISOString(),
        sessionId,
        groupId,
        mcId,
        recordingId: boundedText(options.recordingId, sessionId),
        fileName: filename,
        ...range,
        timeGranularity: "file_range",
        size: blob.size,
        mimeType: blob.type,
        sampleRate: AUDIO_PART_SAMPLE_RATE,
        channels: 1,
        bitsPerSample: 16,
        source,
        processing: { engine: "mediabunny", version: MEDIABUNNY_VERSION, localOnly: true, transcriptionPerformed: false },
      };
      const manifestFilename = filename.replace(/\.wav$/, ".metadata.json");
      conversion = null;
      report(onProgress, { phase: "ready", ...range, filename, partProgress: 1, totalProgress: range.partIndex / ranges.length });
      yield {
        blob,
        filename,
        ...range,
        manifest,
        manifestFilename,
        manifestBlob: new Blob([JSON.stringify(manifest, null, 2)], { type: "application/json" }),
      };
    }
    report(onProgress, { phase: "complete", partIndex: ranges.length, partCount: ranges.length, totalProgress: 1 });
  } catch (error) {
    if (signal?.aborted) throw abortError();
    throw error;
  } finally {
    signal?.removeEventListener("abort", cancelConversion);
    if (conversion) await conversion.cancel().catch(() => {});
    opened.dispose();
  }
}

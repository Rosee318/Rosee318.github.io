/**
 * Lossless transcription normalization and sentence-row preparation.
 *
 * This module performs no network requests and does not infer words, speakers,
 * punctuation, or timestamps. A model's segment is not necessarily a sentence.
 * Keep the original API response as the audit source alongside this projection.
 */

const SCHEMA = "focus-room-transcription/v1";
const SENTENCE_END = /[.!?。！？…][\s"'”’»」』)\]}]*$/u;
const CLOSING_MARK = /["'”’»」』)\]}]/u;
const TERMINAL_MARK = /[.!?。！？…]/u;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validTime(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/**
 * Accepts plain text, a JSON transcription, or a diarized/verbose JSON response.
 * `text` and every segment's `text` are retained verbatim, including whitespace.
 * Missing segment IDs receive local IDs; sourceSegmentId preserves API IDs.
 * Model speaker labels describe this recording only, not verified identities.
 */
export function normalizeTranscription(payload, options = {}) {
  if (isRecord(payload) && payload.schema === SCHEMA) return payload;
  const source = typeof payload === "string" ? { text: payload } : payload;
  if (!isRecord(source)) throw new TypeError("Transcription must be text or a JSON object.");
  if (source.text !== undefined && typeof source.text !== "string") {
    throw new TypeError("Transcription text must be a string.");
  }
  if (source.segments !== undefined && !Array.isArray(source.segments)) {
    throw new TypeError("Transcription segments must be an array.");
  }

  const warnings = [];
  const suppliedSegments = source.segments || [];
  const segments = suppliedSegments.map((segment, index) => {
    if (!isRecord(segment) || typeof segment.text !== "string") {
      throw new TypeError(`Transcription segment ${index} must contain text.`);
    }
    const timed = validTime(segment.start) && validTime(segment.end) && segment.end >= segment.start;
    if (!timed && (segment.start != null || segment.end != null)) {
      warnings.push({ code: "invalid_segment_timing", segmentIndex: index });
    }
    const sourceId = typeof segment.id === "string" || typeof segment.id === "number" ? segment.id : null;
    return {
      id: `segment-${index + 1}`,
      sourceSegmentId: sourceId,
      index,
      sourceType: "segment",
      text: segment.text,
      speaker: typeof segment.speaker === "string" && segment.speaker.length ? segment.speaker : null,
      start: timed ? segment.start : null,
      end: timed ? segment.end : null,
      sourceStart: segment.start ?? null,
      sourceEnd: segment.end ?? null,
      timeGranularity: timed ? "segment" : "unavailable",
    };
  });

  const segmentText = segments.map((segment) => segment.text).join("");
  const text = source.text === undefined ? segmentText : source.text;
  if (source.text === undefined && suppliedSegments.length === 0) {
    throw new TypeError("Transcription must contain text or text segments.");
  }
  if (source.text === undefined) warnings.push({ code: "full_text_derived_from_segments" });
  if (segments.length && source.text !== undefined && segmentText !== text) {
    // Both representations remain available. Do not silently rewrite either.
    warnings.push({ code: "full_text_differs_from_segment_concatenation" });
  }
  if (!segments.length && text.length) {
    segments.push({
      id: "full-text",
      sourceSegmentId: null,
      index: 0,
      sourceType: "full_text",
      text,
      speaker: null,
      start: null,
      end: null,
      sourceStart: null,
      sourceEnd: null,
      timeGranularity: "unavailable",
    });
  }

  const languages = Array.isArray(source.languages)
    ? source.languages.map((item) => (typeof item === "string" ? item : item?.code)).filter((code) => typeof code === "string")
    : typeof source.language === "string"
      ? [source.language]
      : [];
  return {
    schema: SCHEMA,
    model: typeof options.model === "string" ? options.model : typeof source.model === "string" ? source.model : null,
    text,
    textSource: source.text === undefined ? "segments" : "response",
    languages,
    duration: validTime(source.duration) ? source.duration : null,
    segments,
    warnings,
  };
}

/** Conservative fallback: punctuation only, not Korean grammatical inference. */
function punctuationSlices(text) {
  const slices = [];
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const mark = text[index];
    if (!TERMINAL_MARK.test(mark)) continue;
    // Do not split decimals, dotted hostnames, or dotted initials inside tokens.
    if (mark === "." && /[\p{L}\p{N}]/u.test(text[index - 1] || "") && /[\p{L}\p{N}]/u.test(text[index + 1] || "")) {
      continue;
    }
    let end = index + 1;
    while (end < text.length && TERMINAL_MARK.test(text[end])) end += 1;
    while (end < text.length && CLOSING_MARK.test(text[end])) end += 1;
    // Preserve quoted clauses such as “좋아요.”라고 말했습니다.
    if (end < text.length && !/\s/u.test(text[end]) && end > index + 1 && CLOSING_MARK.test(text[end - 1])) {
      index = end - 1;
      continue;
    }
    while (end < text.length && /\s/u.test(text[end])) end += 1;
    slices.push({ start, end });
    start = end;
    index = end - 1;
  }
  if (start < text.length) slices.push({ start, end: text.length });
  return slices;
}

function sentenceSlices(text, locale, method) {
  if (method !== "punctuation" && typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    try {
      const segmenter = new Intl.Segmenter(locale, { granularity: "sentence" });
      const slices = Array.from(segmenter.segment(text), (part) => ({ start: part.index, end: part.index + part.segment.length }));
      // A defensive invariant: locale segmentation must not discard source text.
      if (slices.map((slice) => text.slice(slice.start, slice.end)).join("") === text) {
        return { slices, method: "intl_sentence" };
      }
    } catch {
      // Older runtimes or unsupported locales can still export verbatim text.
    }
  }
  return { slices: punctuationSlices(text), method: "punctuation" };
}

/**
 * Produce reviewable sentence rows without inventing sentence-level timestamps.
 *
 * Every row repeats the SOURCE SEGMENT start/end, if available; these are NOT
 * exact times for that sentence. charStart/charEnd are UTF-16 offsets into the
 * source segment; rawText is its exact slice. text only trims outer whitespace
 * for an Excel display cell. A no-punctuation segment tail is marked segment_end
 * and needsReview=true. Segments and different speakers are never merged.
 *
 * options: { locale: "ko", method: "auto" | "punctuation" }
 */
export function splitSentenceRows(payload, options = {}) {
  const transcript = normalizeTranscription(payload);
  const locale = options.locale || "ko";
  const method = options.method || "auto";
  if (method !== "auto" && method !== "punctuation") throw new RangeError("Unknown sentence segmentation method.");
  const rows = [];
  for (const segment of transcript.segments) {
    if (!segment.text.trim()) continue;
    const result = sentenceSlices(segment.text, locale, method);
    const slices = [];
    for (const slice of result.slices) {
      if (!segment.text.slice(slice.start, slice.end).trim()) {
        if (slices.length) slices[slices.length - 1].end = slice.end;
      } else {
        slices.push({ start: slices.length ? slice.start : 0, end: slice.end });
      }
    }
    for (let index = 0; index < slices.length; index += 1) {
      const slice = slices[index];
      const rawText = segment.text.slice(slice.start, slice.end);
      const text = rawText.trim();
      const boundary = SENTENCE_END.test(text) ? "sentence" : "segment_end";
      rows.push({
        id: `${segment.id}:sentence-${index + 1}`,
        order: rows.length + 1,
        text,
        rawText,
        segmentId: segment.id,
        sourceSegmentId: segment.sourceSegmentId,
        segmentIndex: segment.index,
        sourceType: segment.sourceType,
        charStart: slice.start,
        charEnd: slice.end,
        offsetUnit: "utf16",
        speaker: segment.speaker,
        start: segment.start,
        end: segment.end,
        timeGranularity: segment.timeGranularity,
        boundary,
        needsReview: boundary === "segment_end",
        segmentationMethod: result.method,
      });
    }
  }
  return rows;
}

function subtitleTime(value) {
  const parts = value.replace(",", ".").split(":");
  if (parts.length !== 2 && parts.length !== 3) return null;
  const seconds = Number(parts.pop());
  const minutes = Number(parts.pop());
  const hours = parts.length ? Number(parts.pop()) : 0;
  if (!validTime(hours) || !Number.isInteger(hours) || minutes < 0 || minutes > 59 || seconds < 0 || seconds >= 60) return null;
  return hours * 3600 + minutes * 60 + seconds;
}

/**
 * Parse SRT/VTT cue timestamps without stripping markup or inferring speakers.
 * sourceText retains the complete imported subtitle file. Every cue text
 * retains its original line endings. Cue settings remain source metadata.
 * Returned segments can be passed directly to normalizeTranscription().
 */
export function parseSubtitle(text, format = "srt") {
  if (typeof text !== "string") throw new TypeError("Subtitle input must be text.");
  const kind = String(format).toLowerCase();
  if (kind !== "srt" && kind !== "vtt") throw new RangeError("Subtitle format must be srt or vtt.");
  const input = text.replace(/^\uFEFF/u, "");
  if (kind === "vtt" && !/^WEBVTT(?:[ \t][^\r\n]*)?(?:\r?\n|$)/u.test(input)) {
    throw new TypeError("A WebVTT file must begin with WEBVTT.");
  }
  const blocks = input.split(/\r?\n(?:[ \t]*\r?\n)+/u);
  const segments = [];
  const timing = /^[ \t]*((?:\d{2,}:)?\d{2}:\d{2}[.,]\d{3})[ \t]+-->[ \t]+((?:\d{2,}:)?\d{2}:\d{2}[.,]\d{3})(?:[ \t]+(.*))?$/u;
  for (let blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
    const block = blocks[blockIndex];
    if (!block.trim()) continue;
    if (kind === "vtt") {
      if (blockIndex === 0) {
        if (block.includes("-->")) throw new TypeError("A WebVTT header must be separated from cues by a blank line.");
        continue; // WEBVTT header and optional header metadata.
      }
      if (/^(?:NOTE(?:[ \t]|\r?\n|$)|(?:STYLE|REGION)(?:\r?\n|$))/u.test(block)) continue;
    }
    const lines = block.split(/\r?\n/u);
    const timingIndex = lines[0].includes("-->") ? 0 : 1;
    const match = timing.exec(lines[timingIndex] || "");
    if (!match) throw new TypeError("Subtitle cue " + (segments.length + 1) + " has an invalid timestamp line.");
    const start = subtitleTime(match[1]);
    const end = subtitleTime(match[2]);
    if (start === null || end === null || end < start) {
      throw new TypeError("Subtitle cue " + (segments.length + 1) + " has an invalid time range.");
    }
    const breaks = Array.from(block.matchAll(/\r?\n/gu));
    const payloadBreak = breaks[timingIndex];
    const payloadStart = payloadBreak ? payloadBreak.index + payloadBreak[0].length : block.length;
    segments.push({
      id: timingIndex ? lines[0] : "cue-" + (segments.length + 1),
      text: block.slice(payloadStart),
      start,
      end,
      sourceTimingLine: lines[timingIndex],
      sourceCueSettings: match[3] || "",
    });
  }
  return { ...(segments.length ? {} : { text: "" }), segments, sourceText: text, subtitleFormat: kind };
}

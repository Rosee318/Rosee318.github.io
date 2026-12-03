// Synthetic fixtures only. No real participant recordings or paid API requests.
import test from "node:test";
import assert from "node:assert/strict";
import { normalizeTranscription, parseSubtitle, splitSentenceRows } from "../lib/transcript.js";

test("plain Korean transcript creates sentence rows without fabricated timestamps", () => {
  const source = { text: "  첫 번째 질문입니다.  어떤 점이 좋으셨나요?\n마지막 메모", languages: [{ code: "ko" }] };
  const transcript = normalizeTranscription(source, { model: "gpt-transcribe" });
  const rows = splitSentenceRows(transcript);
  assert.equal(transcript.text, source.text);
  assert.deepEqual(transcript.languages, ["ko"]);
  assert.equal(transcript.model, "gpt-transcribe");
  assert.deepEqual(
    rows.map((row) => row.text),
    ["첫 번째 질문입니다.", "어떤 점이 좋으셨나요?", "마지막 메모"]
  );
  assert.equal(rows.map((row) => row.rawText).join(""), source.text);
  assert.ok(rows.every((row) => row.start === null && row.end === null && row.timeGranularity === "unavailable"));
  assert.equal(rows.at(-1).boundary, "segment_end");
  assert.equal(rows.at(-1).needsReview, true);
  const leadingBlankLines = "\n\n 첫 문장입니다.\n\n다음 문장입니다.\n";
  const blankLineRows = splitSentenceRows(leadingBlankLines);
  assert.ok(blankLineRows.every((row) => row.text));
  assert.equal(blankLineRows.map((row) => row.rawText).join(""), leadingBlankLines);
});

test("two sentences in one diarized segment retain the same source time range", () => {
  const transcript = normalizeTranscription({
    text: "좋았습니다. 다시 쓰고 싶어요.네, 알겠습니다.",
    segments: [
      { id: "a0", text: "좋았습니다. 다시 쓰고 싶어요.", start: 1.5, end: 8.25, speaker: "A" },
      { id: "b0", text: "네, 알겠습니다.", start: 8.5, end: 11, speaker: "B" },
    ],
  });
  const rows = splitSentenceRows(transcript);
  assert.equal(rows.length, 3);
  assert.deepEqual(
    rows.slice(0, 2).map((row) => [row.start, row.end, row.timeGranularity]),
    [
      [1.5, 8.25, "segment"],
      [1.5, 8.25, "segment"],
    ]
  );
  assert.deepEqual(
    rows.map((row) => row.speaker),
    ["A", "A", "B"]
  );
  assert.deepEqual(
    rows.map((row) => row.sourceSegmentId),
    ["a0", "a0", "b0"]
  );
  for (const segment of transcript.segments) {
    const group = rows.filter((row) => row.segmentId === segment.id);
    assert.equal(group.map((row) => row.rawText).join(""), segment.text);
    for (const row of group) assert.equal(segment.text.slice(row.charStart, row.charEnd), row.rawText);
  }
});

test("speaker changes and unfinished source segments are never silently merged", () => {
  const transcript = normalizeTranscription({
    segments: [
      { id: 0, text: "제가 생각하기에는", start: 0, end: 3, speaker: "A" },
      { id: 0, text: "동의합니다.", start: 2.5, end: 4, speaker: "B" },
    ],
  });
  const rows = splitSentenceRows(transcript);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].boundary, "segment_end");
  assert.notEqual(rows[0].segmentId, rows[1].segmentId);
  assert.equal(rows[0].sourceSegmentId, 0);
  assert.equal(rows[1].start, 2.5); // Preserve actual overlap, not a made-up sequence.
  assert.equal(transcript.text, "제가 생각하기에는동의합니다.");
});

test("fallback preserves decimals, dotted hostnames, quoted clauses, and Unicode", () => {
  const text = "가격은 3.5원입니다. 주소는 example.com입니다. 고객이 “좋아요.”라고 말했습니다. 😀 다음!\n끝";
  const rows = splitSentenceRows(text, { method: "punctuation" });
  assert.deepEqual(
    rows.map((row) => row.text),
    ["가격은 3.5원입니다.", "주소는 example.com입니다.", "고객이 “좋아요.”라고 말했습니다.", "😀 다음!", "끝"]
  );
  assert.equal(rows.map((row) => row.rawText).join(""), text);
  assert.ok(rows.every((row) => row.segmentationMethod === "punctuation"));
  for (const row of rows) assert.equal(text.slice(row.charStart, row.charEnd), row.rawText);
});

test("full response and segment text are preserved even when they disagree", () => {
  const transcript = normalizeTranscription({ text: "별도의 전체 원문입니다.", segments: [{ text: "세그먼트 원문입니다." }] });
  assert.equal(transcript.text, "별도의 전체 원문입니다.");
  assert.equal(transcript.segments[0].text, "세그먼트 원문입니다.");
  assert.ok(transcript.warnings.some((warning) => warning.code === "full_text_differs_from_segment_concatenation"));
});

test("invalid timing is retained as source metadata but is never reported as a valid range", () => {
  for (const [start, end] of [
    [4, 2],
    [-1, 2],
    [0, Infinity],
    ["0", 2],
    [0, undefined],
  ]) {
    const transcript = normalizeTranscription({ segments: [{ text: "검토가 필요합니다.", start, end }] });
    const [row] = splitSentenceRows(transcript);
    assert.equal(row.start, null);
    assert.equal(row.end, null);
    assert.equal(row.timeGranularity, "unavailable");
    assert.equal(transcript.segments[0].sourceStart, start ?? null);
    assert.equal(transcript.warnings[0].code, "invalid_segment_timing");
  }
});

test("silence is empty output; malformed inputs fail clearly", () => {
  assert.deepEqual(splitSentenceRows({ text: "", languages: [] }), []);
  assert.deepEqual(splitSentenceRows("  \n"), []);
  for (const value of [null, [], {}, { text: 42 }, { text: "x", segments: {} }, { segments: [{}] }]) {
    assert.throws(() => normalizeTranscription(value), TypeError);
  }
  assert.throws(() => splitSentenceRows("문장.", { method: "invent" }), RangeError);
});

test("normalization and sentence extraction do not mutate the supplied response", () => {
  const input = { text: "원문입니다.", duration: 12, segments: [{ id: "s", text: "원문입니다.", start: 1, end: 4 }] };
  const before = JSON.stringify(input);
  const normalized = normalizeTranscription(input);
  splitSentenceRows(normalized);
  assert.equal(JSON.stringify(input), before);
  assert.equal(normalizeTranscription(normalized), normalized);
});

test("SRT import retains exact cue text and uses cue ranges for sentence rows", () => {
  const source =
    "1\r\n00:00:01,250 --> 00:00:08,000\r\n첫 문장입니다. 두 번째입니다.\r\n줄바꿈\r\n\r\n2\r\n00:00:08,100 --> 00:00:10,000\r\n끝입니다.\r\n";
  const payload = parseSubtitle(source, "srt");
  assert.equal(payload.sourceText, source);
  assert.equal(payload.segments[0].text, "첫 문장입니다. 두 번째입니다.\r\n줄바꿈");
  const rows = splitSentenceRows(payload);
  assert.deepEqual(
    rows.slice(0, 2).map((row) => [row.start, row.end, row.timeGranularity]),
    [
      [1.25, 8, "segment"],
      [1.25, 8, "segment"],
    ]
  );
  assert.equal(rows.at(-1).sourceSegmentId, "2");
  assert.equal(rows.at(-1).speaker, null);
});

test("VTT import handles short timestamps, settings and metadata without guessing speakers", () => {
  const source =
    "WEBVTT\nKind: captions\n\nNOTE a source note\nignore me\n\nSTYLE\n::cue { color: lime; }\n\ncue-a\n00:01.000 --> 00:04.125 align:start\n<v Alice>안녕하세요.</v>\n\n00:04.125 --> 00:06.000\n다음입니다.";
  const payload = parseSubtitle(source, "vtt");
  assert.equal(payload.segments.length, 2);
  assert.equal(payload.segments[0].sourceCueSettings, "align:start");
  assert.equal(payload.segments[0].text, "<v Alice>안녕하세요.</v>");
  assert.equal(payload.segments[0].end, 4.125);
  assert.equal(normalizeTranscription(payload).segments[0].speaker, null);
  assert.equal(payload.sourceText, source);
});

test("subtitle malformed cue intervals fail clearly rather than silently dropping content", () => {
  assert.throws(() => parseSubtitle("no header", "vtt"), TypeError);
  assert.throws(() => parseSubtitle("WEBVTT\n00:00.000 --> 00:01.000\nmissing separator", "vtt"), TypeError);
  assert.throws(() => parseSubtitle("1\n00:00:08,000 --> 00:00:01,000\ninvalid", "srt"), TypeError);
  assert.throws(() => parseSubtitle("1\n00:61:00,000 --> 01:02:00,000\ninvalid", "srt"), TypeError);
  assert.throws(() => parseSubtitle("1\n00:00:00,000 --> 00:00:02,000\nvalid\n\nbroken cue", "srt"), TypeError);
  assert.deepEqual(parseSubtitle("WEBVTT\n", "vtt").segments, []);
});

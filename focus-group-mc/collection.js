import { normalizeTranscription, splitSentenceRows, parseSubtitle } from "./lib/transcript.js";
import { createXlsx } from "./lib/xlsx.js";

const $ = (selector) => document.querySelector(selector);
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const uid = () => crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
const REVIEW = ["미검토", "검토 중", "확인", "청취 재확인"];
const PAGE_SIZE = 40;
const DB_NAME = "focus-room-transcript-review-v1";
const BACKUP_FORMAT = "focus-room-transcript-review";
const MIME_XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
let documents = [],
  activeId = null,
  page = 0,
  search = "",
  reviewFilter = "all",
  storageOK = true,
  db = null,
  readonlyMode = false,
  toastTimer,
  importBusy = false,
  initialized = false,
  writesInFlight = 0;
const pending = new Map();
let audioIterator = null,
  audioAbort = null,
  audioPart = null,
  audioUrls = [],
  audioBusy = false,
  audioDownloads = { wav: false, json: false };

function notify(message, error = false) {
  const el = $("#collectionToast");
  el.textContent = message;
  el.classList.toggle("error", error);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), error ? 9000 : 4500);
}
function active() {
  return documents.find((doc) => doc.id === activeId) || null;
}
function filename(value, fallback = "FocusRoom") {
  return String(value || fallback)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .slice(0, 150);
}
function dateLabel(value) {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}
function timeLabel(seconds) {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return "";
  const n = Math.max(0, seconds),
    m = Math.floor(n / 60);
  return `${String(m).padStart(2, "0")}:${(n % 60).toFixed(1).padStart(4, "0")}`;
}
function download(blob, name) {
  const url = URL.createObjectURL(blob),
    a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
function openModal(title, content) {
  $("#collectionModalTitle").textContent = title;
  $("#collectionModalBody").innerHTML = content;
  if (!$("#collectionModal").open) $("#collectionModal").showModal();
}
function closeModal() {
  $("#collectionModal").close();
}
function canEdit() {
  if (!initialized) {
    notify("기기 자료를 불러오는 중입니다. 잠시 후 다시 시도해 주세요.");
    return false;
  }
  if (readonlyMode) {
    notify("다른 탭에서 자료를 편집하고 있습니다. 해당 탭을 닫고 이 화면을 새로 열어 주세요.", true);
    return false;
  }
  return true;
}
function storageWarning(message) {
  storageOK = false;
  $("#storageWarning").textContent = message;
  $("#storageWarning").hidden = false;
  $("#localSaveState").textContent = "기기 저장 실패 · 백업 필요";
  $("#localSaveState").classList.add("save-error");
}
function updateSaveStatus() {
  if (!storageOK) return;
  $("#localSaveState").classList.remove("save-error");
  $("#localSaveState").textContent = readonlyMode
    ? "다른 탭에서 편집 중 · 읽기 전용"
    : pending.size || writesInFlight
      ? "변경 내용 저장 중"
      : "현재 브라우저에 저장됨";
}
function openDatabase() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) {
      reject(new Error("이 브라우저에서 기기 저장소를 사용할 수 없습니다."));
      return;
    }
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("transcripts", { keyPath: "id" });
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onblocked = () => reject(new Error("다른 탭에서 저장소를 사용 중입니다."));
  });
}
function dbRequest(mode, operation) {
  return new Promise((resolve, reject) => {
    if (!db) {
      reject(new Error("기기 저장소를 사용할 수 없습니다."));
      return;
    }
    const tx = db.transaction("transcripts", mode),
      store = tx.objectStore("transcripts");
    let result;
    const request = operation(store);
    request.onsuccess = () => {
      result = request.result;
    };
    request.onerror = () => reject(request.error);
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(tx.error || new Error("저장이 중단되었습니다."));
    tx.onerror = () => reject(tx.error);
  });
}
async function writeDocument(doc) {
  writesInFlight++;
  updateSaveStatus();
  try {
    await dbRequest("readwrite", (store) => store.put(doc));
  } catch (error) {
    storageWarning("변경 내용을 기기에 저장하지 못했습니다. 현재 탭을 닫기 전에 검토본 JSON과 원본 전사 파일을 내려받아 주세요.");
  } finally {
    writesInFlight--;
    updateSaveStatus();
  }
}
function saveDocument(doc, immediate = false) {
  doc.updatedAt = new Date().toISOString();
  if (pending.has(doc.id)) clearTimeout(pending.get(doc.id));
  const write = async () => {
    pending.delete(doc.id);
    await writeDocument(doc);
    updateSaveStatus();
  };
  if (immediate) {
    pending.set(doc.id, null);
    return write();
  }
  pending.set(doc.id, setTimeout(write, 450));
  updateSaveStatus();
}
async function flush() {
  const list = [...pending.keys()];
  for (const id of list) {
    clearTimeout(pending.get(id));
    pending.delete(id);
    const doc = documents.find((d) => d.id === id);
    if (doc) await writeDocument(doc);
  }
  updateSaveStatus();
}
function readMetadata() {
  return {
    studyId: $("#importStudy").value.trim(),
    groupId: $("#importGroup").value.trim(),
    recorderId: $("#importRecorder").value.trim(),
    audioFilename: $("#importAudio").value.trim(),
  };
}
function importedMetadata(wrapper, entered) {
  const source = wrapper?.metadata && typeof wrapper.metadata === "object" ? { ...wrapper, ...wrapper.metadata } : wrapper || {};
  return {
    studyId: entered.studyId || String(source.studyId || ""),
    groupId: entered.groupId || String(source.groupId || ""),
    recorderId: entered.recorderId || String(source.recorderId || source.mcId || ""),
    audioFilename: entered.audioFilename || String(source.audioFilename || source.recordingFile || source.fileName || ""),
    model: typeof source.model === "string" ? source.model : "",
    sourceFileId: typeof (source.fileId || source.sourceFileId) === "string" ? source.fileId || source.sourceFileId : "",
    sourceNotes: "",
  };
}
function safeNormalize(payload, model = "") {
  if (payload && typeof payload === "object" && payload.schema === "focus-room-transcription/v1") {
    if (typeof payload.text !== "string" || !Array.isArray(payload.segments))
      throw new Error("정규화 전사 파일의 원문 또는 구간 형식이 올바르지 않습니다.");
    const ids = new Set();
    const segments = payload.segments.map((segment, index) => {
      if (
        !segment ||
        typeof segment.id !== "string" ||
        !segment.id ||
        ids.has(segment.id) ||
        typeof segment.text !== "string" ||
        segment.index !== index ||
        !["segment", "full_text"].includes(segment.sourceType)
      )
        throw new Error("정규화 전사의 구간 ID 또는 원문을 확인할 수 없습니다.");
      ids.add(segment.id);
      const timed =
        typeof segment.start === "number" &&
        Number.isFinite(segment.start) &&
        segment.start >= 0 &&
        typeof segment.end === "number" &&
        Number.isFinite(segment.end) &&
        segment.end >= segment.start;
      const untimed = segment.start === null && segment.end === null;
      if ((!timed && !untimed) || segment.timeGranularity !== (timed ? "segment" : "unavailable"))
        throw new Error("정규화 전사의 시간 범위가 올바르지 않습니다.");
      if (segment.sourceSegmentId !== null && typeof segment.sourceSegmentId !== "string" && typeof segment.sourceSegmentId !== "number")
        throw new Error("전사 원본 구간 ID 형식이 올바르지 않습니다.");
      return { ...segment, speaker: typeof segment.speaker === "string" ? segment.speaker : null };
    });
    // Stable segment IDs are the keys for saved sentence edits and review state.
    // Re-normalizing a full_text segment as an API segment changes those keys.
    return { ...payload, segments, model: model || payload.model || null };
  }
  return normalizeTranscription(payload, { model: model || payload?.model || undefined });
}
function makeDocument({ sourceName, sourceText, sourceBlob, sourceType, payload, metadata }) {
  const transcript = safeNormalize(payload, metadata.model),
    rows = splitSentenceRows(transcript).map((row) => ({
      ...row,
      original: row.rawText,
      edited: "",
      review: "미검토",
      notes: "",
      speaker: row.speaker || "",
      sourceSpeaker: row.speaker || "",
    }));
  if (!rows.length) throw new Error("검토할 전사 문장이 없습니다. 빈 파일인지 확인해 주세요.");
  return {
    id: uid(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    sourceName,
    sourceText,
    sourceBlob,
    sourceType,
    metadata: { ...metadata, model: transcript.model || metadata.model || "" },
    transcript,
    rows,
  };
}
async function bytesToBase64(blob) {
  const data = new Uint8Array(await blob.arrayBuffer());
  let encoded = "";
  for (let i = 0; i < data.length; i += 32768) encoded += String.fromCharCode(...data.subarray(i, i + 32768));
  return btoa(encoded);
}
function base64ToBlob(text, type) {
  const raw = atob(text),
    array = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) array[i] = raw.charCodeAt(i);
  return new Blob([array], { type: type || "text/plain" });
}
async function restoreBackup(payload) {
  if (payload.schemaVersion !== 1 || !Array.isArray(payload.documents)) throw new Error("지원하는 검토본 JSON 백업 형식이 아닙니다.");
  const restored = [];
  for (const item of payload.documents) {
    if (!item || !item.transcript || !Array.isArray(item.rows) || typeof item.sourceText !== "string")
      throw new Error("백업에 전사 원문 또는 검토 정보가 없습니다.");
    const metadata = importedMetadata(item.metadata || {}, {}),
      sourceBlob =
        typeof item.rawBase64 === "string"
          ? base64ToBlob(item.rawBase64, item.rawMime)
          : new Blob([item.sourceText], { type: item.rawMime || "text/plain" });
    metadata.sourceNotes = String(item.metadata?.sourceNotes || "");
    const doc = makeDocument({
      sourceName: String(item.sourceName || "원본 전사.txt"),
      sourceText: item.sourceText,
      sourceBlob,
      sourceType: String(item.sourceType || "검토본 복원"),
      payload: item.transcript,
      metadata,
    });
    const savedById = new Map(item.rows.map((r) => [r?.id, r]));
    if (item.rows.length !== doc.rows.length || savedById.size !== doc.rows.length)
      throw new Error("백업의 문장 수 또는 ID가 원문과 일치하지 않아 복원을 중단했습니다. 원본 백업 파일은 변경하지 않았습니다.");
    for (const row of doc.rows) {
      const saved = savedById.get(row.id);
      if (
        !saved ||
        saved.original !== row.original ||
        saved.segmentId !== row.segmentId ||
        saved.charStart !== row.charStart ||
        saved.charEnd !== row.charEnd
      )
        throw new Error("백업의 원문·문장 ID·구간 위치가 일치하지 않아 복원을 중단했습니다. 원본 백업 파일은 변경하지 않았습니다.");
      row.edited = String(saved.edited ?? "");
      row.notes = String(saved.notes ?? "");
      row.speaker = String(saved.speaker ?? "");
      row.review = REVIEW.includes(saved.review) ? saved.review : "미검토";
    }
    restored.push(doc);
  }
  return restored;
}
async function importFiles(files) {
  if (!canEdit() || importBusy) return;
  const list = [...files];
  if (!list.length) return;
  importBusy = true;
  $("#dropZone").setAttribute("aria-busy", "true");
  $("#transcriptFiles").disabled = true;
  const errors = [];
  let count = 0;
  const entered = readMetadata();
  for (const file of list) {
    try {
      const extension = file.name.split(".").pop().toLowerCase();
      if (!["json", "srt", "vtt", "txt"].includes(extension)) throw new Error("JSON, SRT, VTT, TXT 전사 파일만 불러올 수 있습니다.");
      if (file.size > 30 * 1024 * 1024) {
        const prefix = extension === "json" ? await file.slice(0, 2048).text() : "";
        if (!/"format"\s*:\s*"focus-room-transcript-review"/.test(prefix))
          throw new Error("일반 전사 파일은 30MB 이하로 나누어 주세요. 이 앱에서 만든 검토본 JSON 백업에는 이 제한을 적용하지 않습니다.");
      }
      const sourceText = await file.text();
      let payload,
        wrapper = {},
        sourceType;
      if (extension === "json") {
        wrapper = JSON.parse(sourceText);
        if (wrapper?.format === BACKUP_FORMAT) {
          const restored = await restoreBackup(wrapper);
          for (const doc of restored) {
            documents.push(doc);
            await saveDocument(doc, true);
            activeId = doc.id;
            count++;
          }
          continue;
        }
        payload = wrapper?.response ?? wrapper?.transcription ?? wrapper?.transcript ?? wrapper?.result ?? wrapper;
        sourceType = wrapper?.schema === "focus-room-drive-transcript/v1" ? "Google Drive 전사 결과" : "전사 JSON";
      } else if (extension === "srt" || extension === "vtt") {
        payload = parseSubtitle(sourceText, extension);
        sourceType = extension.toUpperCase() + " 자막";
      } else {
        payload = sourceText;
        sourceType = "텍스트 전사";
      }
      const doc = makeDocument({
        sourceName: file.name,
        sourceText,
        sourceBlob: file,
        sourceType,
        payload,
        metadata: importedMetadata(wrapper, entered),
      });
      documents.push(doc);
      await saveDocument(doc, true);
      activeId = doc.id;
      count++;
    } catch (error) {
      errors.push(`${file.name}: ${error.message || "파일을 읽지 못했습니다."}`);
    }
  }
  importBusy = false;
  $("#dropZone").removeAttribute("aria-busy");
  $("#transcriptFiles").disabled = readonlyMode;
  $("#transcriptFiles").value = "";
  page = 0;
  render();
  const result = $("#importResult");
  result.hidden = false;
  result.classList.toggle("has-errors", errors.length > 0);
  result.replaceChildren();
  const p = document.createElement("p");
  p.textContent = `${count}개 전사 파일을 불러왔습니다.${storageOK ? " 원문과 검토 내용은 이 브라우저에 보관됩니다." : " 기기 저장에 실패했으므로 백업을 내려받아 주세요."}`;
  result.append(p);
  if (errors.length) {
    const ul = document.createElement("ul");
    for (const error of errors) {
      const li = document.createElement("li");
      li.textContent = error;
      ul.append(li);
    }
    result.append(ul);
  }
  if (count) notify(`${count}개 전사 파일을 불러왔습니다.`);
  else if (errors.length) notify("불러오지 못한 파일의 안내를 확인해 주세요.", true);
}
function renderStats() {
  const rows = documents.flatMap((doc) => doc.rows),
    checked = rows.filter((row) => row.review === "확인").length;
  $("#fileTotal").innerHTML = `${documents.length}<small>개</small>`;
  $("#sentenceTotal").innerHTML = `${rows.length.toLocaleString("ko-KR")}<small>행</small>`;
  $("#reviewTotal").innerHTML = `${checked.toLocaleString("ko-KR")}<small>행</small>`;
  $("#indexCount").textContent = documents.length;
  $("#backupButton").disabled = !documents.length;
  $("#xlsxButton").disabled = !rows.length;
}
function renderIndex() {
  $("#recordingList").innerHTML = documents.length
    ? documents
        .map(
          (doc) =>
            `<button type="button" class="transcript-index-item ${doc.id === activeId ? "active" : ""}" data-select-document="${doc.id}" ${doc.id === activeId ? 'aria-current="true"' : ""}><span class="index-file-name">${esc(doc.metadata.audioFilename || doc.sourceName)}</span><span class="index-file-meta">${esc(doc.metadata.groupId || "그룹 미입력")} · ${esc(doc.metadata.recorderId || "MC 미입력")}</span><span class="index-file-count">${doc.rows.length}행 · 확인 ${doc.rows.filter((row) => row.review === "확인").length}</span></button>`
        )
        .join("")
    : '<p class="index-empty">불러온 파일이 없습니다.</p>';
}
function warnings(doc) {
  const messages = [];
  if (doc.transcript.warnings?.some((w) => w.code === "full_text_differs_from_segment_concatenation"))
    messages.push("원본 전체 전사문과 구간별 전사문이 다릅니다. 아래 표는 구간별 문장을 기준으로 하며, 원본 파일에 두 버전이 보존됩니다.");
  if (doc.transcript.warnings?.some((w) => w.code === "invalid_segment_timing"))
    messages.push("올바르지 않은 구간 시각은 비워 두었습니다. 원본 파일에서 시간을 확인해 주세요.");
  return messages;
}
function renderDetails() {
  const doc = active();
  if (!doc) return;
  const meta = doc.metadata;
  $("#recordingDetails").innerHTML =
    `<div class="recording-detail-top"><div><span class="source-type">${esc(doc.sourceType)}</span><h3>${esc(meta.audioFilename || doc.sourceName)}</h3><p>${esc(meta.studyId || "연구 ID 미입력")} <span>·</span> ${esc(meta.groupId || "그룹 미입력")} <span>·</span> ${esc(meta.recorderId || "MC 미입력")}</p></div><button class="button button-outline" type="button" data-edit-metadata="${doc.id}" ${readonlyMode ? "disabled" : ""}>정보 수정</button></div><dl class="recording-source"><div><dt>전사 원본</dt><dd>${esc(doc.sourceName)}</dd></div><div><dt>전사 모델</dt><dd>${esc(meta.model || "원본에 모델 정보 없음")}</dd></div><div><dt>불러온 시각</dt><dd>${esc(dateLabel(doc.createdAt))}</dd></div></dl><div class="recording-source-actions"><button class="text-button" type="button" data-download-original="${doc.id}">전사 원본 파일 다운로드</button><button class="text-button danger-text" type="button" data-delete-document="${doc.id}" ${readonlyMode ? "disabled" : ""}>이 기기에서 제거</button></div>${warnings(
      doc
    )
      .map((message) => `<p class="notice notice-warning">${esc(message)}</p>`)
      .join("")}`;
}
function filteredRows() {
  const doc = active();
  if (!doc) return [];
  const needle = search.toLocaleLowerCase();
  return doc.rows.filter(
    (row) =>
      (reviewFilter === "all" || (reviewFilter === "boundary" && row.needsReview) || row.review === reviewFilter) &&
      (!needle ||
        [row.original, row.edited, row.speaker, row.notes].some((value) =>
          String(value || "")
            .toLocaleLowerCase()
            .includes(needle)
        ))
  );
}
function renderRows() {
  const rows = filteredRows(),
    pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  page = Math.min(page, pages - 1);
  const visible = rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  $("#sentenceRows").innerHTML = visible.length
    ? visible
        .map(
          (row) =>
            `<article class="sentence-card" data-row-card="${esc(row.id)}"><div class="sentence-row-heading"><div><strong>${String(row.order).padStart(3, "0")}</strong><span>${esc(row.sourceSegmentId ?? row.segmentId)}</span>${row.start !== null ? `<span class="source-time">구간 ${timeLabel(row.start)}–${timeLabel(row.end)}</span>` : '<span class="source-time">시각 정보 없음</span>'}${row.needsReview ? '<span class="boundary-tag">문장 경계 확인</span>' : ""}</div><label><span class="sr-only">문장 ${row.order} 검토 상태</span><select class="review-status review-${row.review === "확인" ? "confirmed" : "pending"}" data-row="${esc(row.id)}" data-field="review" ${readonlyMode ? "disabled" : ""}>${REVIEW.map((value) => `<option ${value === row.review ? "selected" : ""}>${value}</option>`).join("")}</select></label></div><div class="sentence-text-grid"><section><h4>전사 원문</h4><p class="original-sentence">${esc(row.original)}</p></section><label><span>수정문 <small>필요한 부분만 별도로 기록</small></span><textarea data-row="${esc(row.id)}" data-field="edited" rows="3" placeholder="수정이 필요하면 입력하세요. 원문은 그대로 유지됩니다." ${readonlyMode ? "disabled" : ""}>${esc(row.edited)}</textarea></label></div><div class="sentence-meta-fields"><label>화자<input data-row="${esc(row.id)}" data-field="speaker" value="${esc(row.speaker)}" maxlength="100" placeholder="미확인" ${readonlyMode ? "disabled" : ""}></label><label>검토 메모<input data-row="${esc(row.id)}" data-field="notes" value="${esc(row.notes)}" maxlength="3000" placeholder="예: 청취 재확인, 질문 D3 관련" ${readonlyMode ? "disabled" : ""}></label></div></article>`
        )
        .join("")
    : '<div class="filtered-empty">현재 검색 조건에 맞는 문장이 없습니다.</div>';
  $("#pageLabel").textContent = rows.length ? `${page * PAGE_SIZE + 1}–${Math.min((page + 1) * PAGE_SIZE, rows.length)} / ${rows.length}행` : "0행";
  $("#previousPage").disabled = page === 0;
  $("#nextPage").disabled = page >= pages - 1;
}
function render() {
  if (!documents.some((doc) => doc.id === activeId)) activeId = documents[0]?.id || null;
  renderStats();
  renderIndex();
  $("#reviewEmpty").hidden = !!activeId;
  $("#reviewContent").hidden = !activeId;
  if (activeId) {
    renderDetails();
    renderRows();
  }
  updateSaveStatus();
}
function showManual() {
  if (!canEdit()) return;
  const metadata = readMetadata();
  openModal(
    "전사문 직접 입력",
    `<form id="manualTranscriptForm"><p class="dialog-intro">이미 전사한 텍스트를 붙여 넣으세요. 입력한 원문을 보존하고 문장별 검토 행을 만듭니다.</p><label class="form-label">전사 이름<input name="sourceName" required maxlength="150" value="${esc(metadata.groupId ? metadata.groupId + "_전사" : "직접입력_전사")}"></label><label class="form-label">전사 원문<textarea name="text" required rows="9" placeholder="전사 원문을 붙여 넣어 주세요."></textarea></label><p class="helper-text">직접 입력한 텍스트에는 시각·화자 정보가 자동으로 생기지 않습니다.</p><div class="modal-actions"><button type="button" class="button button-outline" data-close-collection-modal>취소</button><button type="submit" class="button button-primary">문장으로 불러오기</button></div></form>`
  );
}
function showMetadata(id) {
  if (!canEdit()) return;
  const doc = documents.find((doc) => doc.id === id);
  if (!doc) return;
  const m = doc.metadata;
  openModal(
    "전사 정보 수정",
    `<form id="metadataForm" data-id="${doc.id}"><div class="field-grid">${[
      ["studyId", "연구 ID"],
      ["groupId", "그룹 ID"],
      ["recorderId", "MC ID"],
      ["model", "전사 모델 · 알고 있을 때만"],
    ]
      .map(([key, label]) => `<label class="form-field">${label}<input name="${key}" maxlength="160" value="${esc(m[key])}"></label>`)
      .join(
        ""
      )}<label class="form-field full-width">원본 녹음 파일명<input name="audioFilename" maxlength="240" value="${esc(m.audioFilename)}" placeholder="모르면 비워 두세요."></label><label class="form-field full-width">자료 메모<textarea name="sourceNotes" rows="3" maxlength="5000">${esc(m.sourceNotes || "")}</textarea></label></div><p class="helper-text">전사 원본 파일과 기존 문장은 바뀌지 않습니다.</p><div class="modal-actions"><button class="button button-primary" type="submit">정보 저장</button></div></form>`
  );
}
async function backup() {
  await flush();
  const packed = [];
  for (const doc of documents) {
    const { sourceBlob, ...rest } = doc;
    packed.push({ ...rest, rawBase64: await bytesToBase64(sourceBlob || new Blob([doc.sourceText])), rawMime: sourceBlob?.type || "text/plain" });
  }
  download(
    new Blob([JSON.stringify({ format: BACKUP_FORMAT, schemaVersion: 1, exportedAt: new Date().toISOString(), documents: packed }, null, 2)], {
      type: "application/json",
    }),
    `FocusRoom_전사검토_${new Date().toISOString().slice(0, 10)}.json`
  );
  notify("원본 전사와 검토 내용을 포함한 JSON 백업을 내려받습니다. 음성 파일은 포함되지 않습니다.");
}
function exportTables() {
  const columns = [
    ["groupId", "그룹 ID", 16],
    ["recorderId", "MC ID", 14],
    ["audioFilename", "녹음 파일", 35],
    ["sentenceNo", "문장 번호", 12],
    ["segmentId", "원문 구간 ID", 20],
    ["speaker", "화자", 16],
    ["startSec", "원문 구간 시작(초)", 18],
    ["endSec", "원문 구간 끝(초)", 18],
    ["timeGranularity", "시간 단위", 18],
    ["original", "원문", 62],
    ["edited", "수정문", 62],
    ["review", "검토 상태", 16],
    ["notes", "메모", 42],
    ["sourceName", "전사 원본 파일", 38],
    ["documentId", "자료 ID", 42],
  ].map(([key, header, width]) => ({ key, header, width }));
  const rows = documents.flatMap((doc) =>
    doc.rows.map((row) => ({
      groupId: doc.metadata.groupId,
      recorderId: doc.metadata.recorderId,
      audioFilename: doc.metadata.audioFilename,
      sentenceNo: row.order,
      segmentId: row.sourceSegmentId ?? row.segmentId,
      speaker: row.speaker,
      startSec: row.start ?? "",
      endSec: row.end ?? "",
      timeGranularity: row.timeGranularity === "segment" ? "원본 구간 범위" : "시각 정보 없음",
      original: row.original,
      edited: row.edited,
      review: row.review,
      notes: [row.notes, row.needsReview ? "문장 경계 확인 필요" : ""].filter(Boolean).join(" / "),
      sourceName: doc.sourceName,
      documentId: doc.id,
    }))
  );
  const recordColumns = [
    ["studyId", "연구 ID", 20],
    ["groupId", "그룹 ID", 16],
    ["recorderId", "MC ID", 14],
    ["audioFilename", "녹음 파일", 38],
    ["sourceName", "전사 원본 파일", 38],
    ["sourceType", "자료 유형", 23],
    ["model", "전사 모델", 27],
    ["rowCount", "문장·구간 행 수", 18],
    ["confirmedCount", "검토 확인 행 수", 18],
    ["sourceFileId", "Drive 원본 파일 ID", 40],
    ["importedAt", "불러온 시각", 28],
    ["sourceNotes", "자료 메모", 55],
    ["documentId", "자료 ID", 42],
  ].map(([key, header, width]) => ({ key, header, width }));
  const recordRows = documents.map((doc) => ({
    ...doc.metadata,
    sourceName: doc.sourceName,
    sourceType: doc.sourceType,
    rowCount: doc.rows.length,
    confirmedCount: doc.rows.filter((row) => row.review === "확인").length,
    importedAt: doc.createdAt,
    documentId: doc.id,
  }));
  const guidance = [
    ["검토 범위", "현재 브라우저에 불러온 모든 전사 파일과 문장 행을 내보냈습니다. 화면의 검색·필터와 관계없이 전체를 포함합니다."],
    [
      "원문 보존",
      "원문 열은 전사 원본 구간의 문자 배열을 그대로 보존합니다. 수정문은 별도 열입니다. 원본 파일은 앱에서 별도로 내려받거나 검토본 JSON으로 백업하세요.",
    ],
    [
      "시간 정보",
      "시작·끝은 전사 원본 구간의 범위입니다. 같은 구간에서 분리한 문장에는 같은 시간이 반복될 수 있으며 문장별 정확한 발화 시각이 아닙니다. 원본에 없는 시각은 빈칸입니다.",
    ],
    [
      "문장 경계",
      "구두점·문장 분리 규칙으로 행을 나눴습니다. 문장 경계 확인 필요 표시는 문장 종결이 불분명한 구간입니다. 자동 분리와 전사의 정확성을 연구자가 확인해야 합니다.",
    ],
    ["화자", "화자 값은 원본 모델의 라벨 또는 연구자가 입력한 값입니다. 실제 참여자 신원과의 일치를 자동으로 보증하지 않습니다."],
    ["검토 상태", "모든 새 전사 행은 미검토로 시작합니다. 확인은 연구자가 직접 선택한 상태입니다."],
    [
      "파일 추적",
      "녹음 파일명이 비어 있으면 원본 녹음명 미입력 상태입니다. 각 행의 전사 원본 파일과 자료 ID로 녹음 목록 시트의 해당 자료를 찾을 수 있습니다. 자료 ID는 이 앱에서 부여한 식별자이며 Drive 파일 ID와는 다릅니다.",
    ],
    [
      "전체 원문과 구간 원문",
      "원본 JSON의 전체 text와 segments가 다르면 문장별 전사는 segments를 따릅니다. 두 표현은 내려받은 원본 파일과 검토본 JSON에 보존됩니다.",
    ],
    ["저장 방식", "이 파일에는 음성 데이터가 없습니다. 검토한 엑셀과 원본 음성·전사 파일을 연구 자료 폴더에 함께 보관하세요."],
    ["내보낸 시각", new Date().toISOString()],
  ];
  return [
    { name: "문장별 전사", columns, rows },
    { name: "녹음 목록", columns: recordColumns, rows: recordRows },
    {
      name: "안내",
      columns: [
        { key: "topic", header: "항목", width: 25 },
        { key: "content", header: "안내", width: 115 },
      ],
      rows: guidance,
    },
  ];
}
async function exportExcel() {
  if (!documents.length) return;
  const button = $("#xlsxButton");
  button.disabled = true;
  button.textContent = "엑셀 준비 중";
  try {
    await flush();
    const blob = createXlsx(exportTables(), { title: "Focus Room 문장별 전사 검토" });
    download(blob, `FocusRoom_문장별전사_${new Date().toISOString().slice(0, 10)}.xlsx`);
    notify("불러온 모든 전사문을 엑셀로 내려받습니다. 원본 전사 파일도 함께 보관해 주세요.");
  } catch (error) {
    notify(error.message || "엑셀 파일을 만들지 못했습니다.", true);
  } finally {
    button.textContent = "전체 문장 엑셀 다운로드";
    button.disabled = !documents.length;
  }
}

$("#transcriptFiles").addEventListener("change", (event) => importFiles(event.target.files));
$("#dropZone").addEventListener("click", () => {
  if (canEdit() && !importBusy) $("#transcriptFiles").click();
});
$("#dropZone").addEventListener("keydown", (event) => {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    if (canEdit() && !importBusy) $("#transcriptFiles").click();
  }
});
for (const type of ["dragenter", "dragover"])
  $("#dropZone").addEventListener(type, (event) => {
    event.preventDefault();
    if (!readonlyMode) $("#dropZone").classList.add("drag-over");
  });
for (const type of ["dragleave", "drop"])
  $("#dropZone").addEventListener(type, (event) => {
    event.preventDefault();
    $("#dropZone").classList.remove("drag-over");
    if (type === "drop") importFiles(event.dataTransfer.files);
  });
$("#manualButton").addEventListener("click", showManual);
$("#backupButton").addEventListener("click", () => backup().catch((error) => notify(error.message || "백업을 만들지 못했습니다.", true)));
$("#xlsxButton").addEventListener("click", exportExcel);
$("#sentenceSearch").addEventListener("input", (event) => {
  search = event.target.value;
  page = 0;
  renderRows();
});
$("#reviewFilter").addEventListener("change", (event) => {
  reviewFilter = event.target.value;
  page = 0;
  renderRows();
});
$("#previousPage").addEventListener("click", () => {
  page = Math.max(0, page - 1);
  renderRows();
  $("#reviewWorkspace").scrollIntoView({ block: "start" });
});
$("#nextPage").addEventListener("click", () => {
  page++;
  renderRows();
  $("#reviewWorkspace").scrollIntoView({ block: "start" });
});
$("#closeCollectionModal").addEventListener("click", closeModal);
$("#collectionModal").addEventListener("click", (event) => {
  if (event.target === $("#collectionModal")) {
    const r = event.target.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) closeModal();
  }
});
document.addEventListener("click", async (event) => {
  const button = event.target.closest("button");
  if (!button || button.disabled) return;
  if (button.dataset.selectDocument) {
    activeId = button.dataset.selectDocument;
    page = 0;
    render();
  }
  if (button.dataset.editMetadata) showMetadata(button.dataset.editMetadata);
  if (button.hasAttribute("data-close-collection-modal")) closeModal();
  if (button.dataset.downloadOriginal) {
    const doc = documents.find((d) => d.id === button.dataset.downloadOriginal);
    if (doc) download(doc.sourceBlob || new Blob([doc.sourceText]), filename(doc.sourceName, "원본전사.txt"));
  }
  if (button.dataset.deleteDocument && canEdit()) {
    const doc = documents.find((d) => d.id === button.dataset.deleteDocument);
    if (doc)
      openModal(
        "전사 검토 자료 제거",
        `<p><strong>${esc(doc.sourceName)}</strong>과 검토 내용을 이 브라우저에서 제거할까요?</p><p class="helper-text">Google Drive의 원본 파일에는 영향을 주지 않습니다. 필요한 검토본을 먼저 백업해 주세요.</p><div class="modal-actions"><button class="button button-outline" data-close-collection-modal>취소</button><button class="button button-danger" data-confirm-delete-document="${doc.id}">이 기기에서 제거</button></div>`
      );
  }
  if (button.dataset.confirmDeleteDocument && canEdit()) {
    const id = button.dataset.confirmDeleteDocument;
    if (pending.has(id)) {
      clearTimeout(pending.get(id));
      pending.delete(id);
    }
    try {
      await dbRequest("readwrite", (store) => store.delete(id));
    } catch (error) {
      if (db) {
        notify("기기 저장 자료를 제거하지 못했습니다. 다시 시도해 주세요.", true);
        return;
      }
    }
    documents = documents.filter((doc) => doc.id !== id);
    closeModal();
    render();
    notify("선택한 전사 검토 자료를 이 기기에서 제거했습니다.");
  }
});
function updateRow(event) {
  const input = event.target;
  if (!input.dataset.row || !input.dataset.field || !canEdit()) return;
  const doc = active(),
    row = doc?.rows.find((r) => r.id === input.dataset.row);
  if (!row) return;
  const field = input.dataset.field;
  if (!["edited", "notes", "speaker", "review"].includes(field)) return;
  if (field === "review" && !REVIEW.includes(input.value)) return;
  row[field] = input.value;
  if (field === "review") {
    input.classList.toggle("review-confirmed", input.value === "확인");
    input.classList.toggle("review-pending", input.value !== "확인");
  }
  saveDocument(doc);
  renderStats();
  renderIndex();
}
document.addEventListener("input", (event) => {
  if (event.target.matches("input[data-row],textarea[data-row]")) updateRow(event);
});
document.addEventListener("change", (event) => {
  if (event.target.matches("select[data-row]")) updateRow(event);
});
document.addEventListener("submit", async (event) => {
  const form = event.target;
  if (!["manualTranscriptForm", "metadataForm"].includes(form.id)) return;
  event.preventDefault();
  if (!canEdit()) return;
  const data = new FormData(form);
  if (form.id === "manualTranscriptForm") {
    try {
      const text = String(data.get("text") || "");
      if (!text.trim()) throw new Error("전사 원문을 입력해 주세요.");
      const name = String(data.get("sourceName") || "직접입력_전사").trim();
      const doc = makeDocument({
        sourceName: filename(name.endsWith(".txt") ? name : name + ".txt"),
        sourceText: text,
        sourceBlob: new Blob([text], { type: "text/plain;charset=utf-8" }),
        sourceType: "직접 입력한 전사",
        payload: text,
        metadata: { ...readMetadata(), model: "", sourceNotes: "" },
      });
      documents.push(doc);
      await saveDocument(doc, true);
      activeId = doc.id;
      page = 0;
      closeModal();
      render();
      notify("입력한 원문을 보존하고 문장별 검토 행을 만들었습니다.");
    } catch (error) {
      notify(error.message, true);
    }
  }
  if (form.id === "metadataForm") {
    const doc = documents.find((d) => d.id === form.dataset.id);
    if (doc) {
      for (const key of ["studyId", "groupId", "recorderId", "audioFilename", "model", "sourceNotes"])
        doc.metadata[key] = String(data.get(key) || "").trim();
      await saveDocument(doc, true);
      closeModal();
      render();
      notify("전사 정보를 저장했습니다.");
    }
  }
});
window.addEventListener("beforeunload", (event) => {
  if (
    pending.size ||
    writesInFlight ||
    (!storageOK && documents.length) ||
    audioBusy ||
    (audioPart && (!audioDownloads.wav || !audioDownloads.json))
  ) {
    event.preventDefault();
    event.returnValue = "";
  }
});

function clearAudioPart() {
  const oldUrls = audioUrls;
  audioUrls = [];
  setTimeout(() => oldUrls.forEach((url) => URL.revokeObjectURL(url)), 5000);
  audioPart = null;
  audioDownloads = { wav: false, json: false };
  $("#preparedPart").hidden = true;
  $("#preparedPart").replaceChildren();
}
function setAudioControls(running) {
  $("#prepareStart").disabled = running;
  $("#prepareAudioFile").disabled = running;
  $("#prepareGroup").disabled = running;
  $("#prepareMc").disabled = running;
  $("#prepareCancel").hidden = !running;
}
function audioProgress(update) {
  $("#prepareProgress").hidden = false;
  $("#prepareProgressBar").value = Math.max(0, Math.min(1, update.totalProgress || 0));
  $("#prepareProgressLabel").textContent =
    update.phase === "inspecting"
      ? "오디오 형식과 길이를 확인하고 있습니다."
      : update.phase === "converting"
        ? `${update.partIndex} / ${update.partCount} 파일 생성 중 · 전체 ${Math.round((update.totalProgress || 0) * 100)}%`
        : update.phase === "ready"
          ? `${update.partIndex} / ${update.partCount} 파일 준비됨`
          : update.phase === "complete"
            ? "모든 전사용 파일을 만들었습니다."
            : "파일 준비 중";
}
function renderAudioPart() {
  if (!audioPart) return;
  const part = audioPart;
  audioUrls = [
    URL.createObjectURL(part.blob),
    URL.createObjectURL(part.manifestBlob || new Blob([JSON.stringify(part.manifest, null, 2)], { type: "application/json" })),
  ];
  $("#preparedPart").hidden = false;
  $("#preparedPart").innerHTML =
    `<div class="prepared-part-heading"><div><span>전사용 파일 ${part.partIndex} / ${part.partCount}</span><h3>${esc(part.filename)}</h3><p>원본 구간 ${timeLabel(part.startSeconds)}–${timeLabel(part.endSeconds)} · ${(part.blob.size / 1000000).toFixed(2)} MB · WAV</p></div><span class="prepared-state">준비됨</span></div><div class="prepared-downloads"><a class="button button-primary" href="${audioUrls[0]}" download="${esc(part.filename)}" data-prepared-download="wav">WAV 다운로드</a><a class="button button-outline" href="${audioUrls[1]}" download="${esc(part.manifestFilename)}" data-prepared-download="json">구간 정보 JSON</a><button id="prepareNext" class="button button-outline" type="button" disabled>${part.partIndex === part.partCount ? "파일 준비 마치기" : "다음 파일 만들기"}</button></div><p id="preparedDownloadStatus" class="helper-text">두 파일을 모두 내려받은 뒤 다음 단계로 진행해 주세요. 실제 저장 여부는 브라우저 다운로드 목록에서 확인하세요.</p>`;
}
async function advanceAudio() {
  if (!audioIterator || audioBusy) return;
  if (audioPart && (!audioDownloads.wav || !audioDownloads.json)) {
    notify("현재 WAV와 구간 정보 JSON을 먼저 내려받아 주세요.");
    return;
  }
  const isLast = audioPart?.partIndex === audioPart?.partCount;
  if (!isLast) clearAudioPart();
  audioBusy = true;
  const nextButton = $("#prepareNext");
  if (nextButton) nextButton.disabled = true;
  try {
    const next = await audioIterator.next();
    if (next.done) {
      audioIterator = null;
      audioBusy = false;
      setAudioControls(false);
      $("#prepareProgressBar").value = 1;
      $("#prepareProgressLabel").textContent = "모든 전사용 파일을 만들었습니다. 다운로드한 WAV와 JSON을 원본 녹음 폴더에 함께 업로드하세요.";
      if (nextButton) {
        nextButton.disabled = true;
        nextButton.textContent = "파일 준비 완료";
      }
      notify("전사용 파일 준비를 마쳤습니다. 원본 음성도 별도로 보관해 주세요.");
      return;
    }
    audioPart = next.value;
    renderAudioPart();
  } catch (error) {
    audioIterator = null;
    setAudioControls(false);
    if (error.name === "AbortError") {
      $("#prepareProgressLabel").textContent = "파일 준비를 취소했습니다.";
    } else {
      $("#prepareError").hidden = false;
      $("#prepareError").textContent = error.message || "이 브라우저에서 파일을 만들지 못했습니다. 데스크톱 준비 도구를 사용해 주세요.";
      notify("오디오 파일 준비 안내를 확인해 주세요.", true);
    }
  } finally {
    audioBusy = false;
  }
}
async function cancelAudio() {
  const iterator = audioIterator;
  audioIterator = null;
  audioAbort?.abort();
  try {
    await iterator?.return();
  } catch {}
  audioBusy = false;
  clearAudioPart();
  setAudioControls(false);
  $("#prepareProgressLabel").textContent = "파일 준비를 취소했습니다. 이미 내려받은 파일은 유지됩니다.";
}
$("#audioPreparationForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (audioBusy || audioIterator) return;
  const file = $("#prepareAudioFile").files[0];
  if (!file) return;
  clearAudioPart();
  $("#prepareError").hidden = true;
  setAudioControls(true);
  audioAbort = new AbortController();
  try {
    const module = await import("./lib/audio-parts.js");
    const groupId = $("#prepareGroup").value.trim(),
      mcId = $("#prepareMc").value.trim();
    audioIterator = module.prepareAudioParts(file, {
      sessionId: "prep-" + uid().slice(0, 12),
      groupId,
      mcId,
      partDurationSeconds: 300,
      signal: audioAbort.signal,
      onProgress: audioProgress,
    });
    await advanceAudio();
  } catch (error) {
    setAudioControls(false);
    $("#prepareError").hidden = false;
    $("#prepareError").textContent = error.message || "파일 준비 기능을 불러오지 못했습니다.";
  }
});
$("#prepareCancel").addEventListener("click", cancelAudio);
document.addEventListener("click", (event) => {
  const el = event.target.closest("a[data-prepared-download],#prepareNext");
  if (!el) return;
  if (el.id === "prepareNext") {
    advanceAudio();
    return;
  }
  const kind = el.dataset.preparedDownload;
  audioDownloads[kind] = true;
  const next = $("#prepareNext");
  if (next) next.disabled = !(audioDownloads.wav && audioDownloads.json);
  const status = $("#preparedDownloadStatus");
  if (status)
    status.textContent =
      audioDownloads.wav && audioDownloads.json
        ? "두 파일의 다운로드를 요청했습니다. 다운로드 목록을 확인한 뒤 다음 단계로 진행하세요."
        : `${audioDownloads.wav ? "WAV" : "구간 정보 JSON"} 다운로드를 요청했습니다. 나머지 파일도 내려받아 주세요.`;
});

async function claimEditLock() {
  if (!navigator.locks?.request) return;
  await new Promise((resolve) => {
    navigator.locks
      .request("focus-room-transcript-review-edit", { ifAvailable: true }, async (lock) => {
        if (!lock) {
          readonlyMode = true;
          resolve();
          return;
        }
        resolve();
        await new Promise(() => {});
      })
      .catch(() => resolve());
  });
}
async function initialize() {
  await claimEditLock();
  try {
    db = await openDatabase();
    const saved = await dbRequest("readonly", (store) => store.getAll());
    documents = saved
      .filter((doc) => doc && Array.isArray(doc.rows) && doc.transcript && doc.metadata)
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  } catch (error) {
    storageWarning(
      "이 브라우저의 기기 저장소를 열지 못했습니다. 전사문 검토와 다운로드는 가능하지만, 탭을 닫기 전에 검토본 JSON과 원본 파일을 저장해 주세요."
    );
  }
  if (readonlyMode) {
    $("#manualButton").disabled = true;
    $("#transcriptFiles").disabled = true;
    $("#dropZone").setAttribute("aria-disabled", "true");
    $("#storageWarning").textContent =
      "다른 탭에서 전사 자료를 편집 중입니다. 이 화면은 읽기 전용으로 열었습니다. 해당 탭을 닫은 뒤 새로고침하면 편집할 수 있습니다.";
    $("#storageWarning").hidden = false;
  }
  initialized = true;
  render();
}
initialize().catch((error) => notify("전사 검토 화면을 준비하지 못했습니다. " + error.message, true));

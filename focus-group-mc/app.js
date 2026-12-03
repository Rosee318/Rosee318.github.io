import { GUIDE } from "./guide.js";
import { AudioRecorder, recordingExtension } from "./recorder.js";

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const esc = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const uid = () => crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
const KEY = "focus-room-mc:v1";
const DRIVE_UPLOAD_URL = "https://drive.google.com/drive/folders/1WH5-p21VEIy2U7iCX0vTw7nRhKgiIm5P";
const ALL_QUESTIONS = GUIDE.sections.flatMap((section) => section.questions.map((question) => ({ ...question, sectionId: section.id })));
const STATUS_LABELS = { done: "완료", covered: "앞서 다룸", na: "해당 없음", skipped: "미실시" };
const ICONS = {
  play: '<path d="m8 5 11 7-11 7z"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  mic: '<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  note: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M8 12h8M8 16h5"/>',
  bookmark: '<path d="M6 3h12v18l-6-4-6 4z"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  record: '<circle cx="12" cy="12" r="5" fill="currentColor" stroke="none"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M5 17v4h14v-4"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
};
const icon = (name) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ICONS.note}</svg>`;
const clock = (seconds) => {
  const n = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${Math.floor(n / 60)
    .toString()
    .padStart(2, "0")}:${(n % 60).toString().padStart(2, "0")}`;
};
const localDate = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};
const formatDate = (value) => {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
};
const bytes = (n) => (n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const safeFilename = (value) =>
  String(value || "FGI")
    .replace(/[^\p{L}\p{N}_-]/gu, "_")
    .slice(0, 65);
const recorder = new AudioRecorder();
let storageHealthy = true,
  saveTimeout,
  toastTimeout,
  tickCount = 0,
  modalUrls = [],
  libraryTab = "recordings",
  appReady = false;
let audioPreview = null,
  activeSectionSince = 0;
const unsafeAudio = new Map(),
  autoDownloadAttempts = new Set();
let canEdit = false;
async function claimWorkspace() {
  if (!navigator.locks?.request) return true;
  return new Promise((resolve) => {
    navigator.locks
      .request("focus-room-session-writer", { ifAvailable: true }, (lock) => {
        if (!lock) {
          resolve(false);
          return;
        }
        resolve(true);
        return new Promise(() => {});
      })
      .catch(() => resolve(false));
  });
}
function readOnlyNotice() {
  const n = document.createElement("div");
  n.className = "notice notice-warning";
  n.setAttribute("role", "alert");
  n.textContent =
    "다른 탭에서 Focus Room을 사용 중입니다. 기록이 덮어써지지 않도록 이 탭은 잠겨 있습니다. 기존 탭을 닫은 뒤 이 페이지를 새로고침해 주세요.";
  $("#mainContent").prepend(n);
  $$("button,input,select,textarea").forEach((el) => (el.disabled = true));
  $("#saveState").textContent = "다른 탭에서 사용 중";
}

function newSession(index = 1) {
  return {
    id: uid(),
    groupId: `FGI-${String(index).padStart(3, "0")}`,
    title: "가상면접 경험 탐색",
    date: localDate(),
    facilitator: "",
    observer: "",
    participants: [],
    version: "",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    questionId: "A1",
    questionStatus: {},
    notes: [],
    timeline: [],
    preflight: {},
    closing: {},
    comparisons: [],
    contrastRecords: {},
    elapsedMs: 0,
    sectionTimes: {},
    timerRunning: false,
    completed: false,
    draft: { text: "", participant: "", generation: "", evidence: "", anchor: null },
  };
}
function loadState() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const p = JSON.parse(raw);
      if (p.version === 1 && Array.isArray(p.sessions) && p.sessions.length) {
        p.sessions.forEach((s) => {
          s.timerRunning = false;
          s.draft ||= { text: "", participant: "", generation: "", evidence: "", anchor: null };
          s.sectionTimes ||= {};
          s.contrastRecords ||= {};
          s.comparisons ||= [];
          s.closing ||= {};
          s.preflight ||= {};
          s.timeline ||= [];
          s.notes ||= [];
          s.questionStatus ||= {};
        });
        if (!p.sessions.some((s) => s.id === p.activeId)) p.activeId = p.sessions[0].id;
        return p;
      }
    }
  } catch (error) {
    storageHealthy = false;
  }
  const first = newSession();
  return { version: 1, activeId: first.id, sessions: [first] };
}
let state = loadState(),
  session = state.sessions.find((s) => s.id === state.activeId),
  timerBase = Number(session.elapsedMs) || 0,
  timerStartedAt = null;
function currentQuestion() {
  return ALL_QUESTIONS.find((q) => q.id === session.questionId) || ALL_QUESTIONS[0];
}
function currentSection() {
  return GUIDE.sections.find((s) => s.id === currentQuestion().sectionId);
}
function elapsedMs() {
  return timerBase + (timerStartedAt ? Date.now() - timerStartedAt : 0);
}
function activeRecording() {
  return ["requesting", "recording", "paused", "stopping"].includes(recorder.status);
}
function snapshotTimer() {
  session.elapsedMs = elapsedMs();
  session.timerRunning = !!timerStartedAt;
}
function persist(immediate = false) {
  if (!canEdit) return;
  session.updatedAt = new Date().toISOString();
  snapshotTimer();
  if (saveTimeout) clearTimeout(saveTimeout);
  const write = () => {
    try {
      localStorage.setItem(KEY, JSON.stringify(state));
      storageHealthy = true;
      $("#saveState").textContent = "기기에 저장됨";
      $("#saveState").classList.remove("save-error");
    } catch (error) {
      storageHealthy = false;
      $("#saveState").textContent = "저장 실패 · 파일 내보내기 필요";
      $("#saveState").classList.add("save-error");
    }
  };
  if (immediate) write();
  else {
    $("#saveState").textContent = "저장 중";
    saveTimeout = setTimeout(write, 350);
  }
}
function notify(message, error = false) {
  const el = $("#toast");
  el.textContent = message;
  el.classList.toggle("toast-error", error);
  el.hidden = false;
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => (el.hidden = true), error ? 9000 : 4500);
}
function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
function closeModal() {
  const modal = $("#modal");
  if (modal.open) modal.close();
  audioPreview?.pause();
  audioPreview = null;
  for (const url of modalUrls) URL.revokeObjectURL(url);
  modalUrls = [];
}
function openModal(title, html, eyebrow = "FOCUS ROOM") {
  closeModal();
  $("#modalTitle").textContent = title;
  $("#modalEyebrow").textContent = eyebrow;
  $("#modalBody").innerHTML = html;
  $("#modal").showModal();
}
function anchorNow() {
  return {
    questionId: currentQuestion().id,
    sectionId: currentSection().id,
    sessionSeconds: Math.floor(elapsedMs() / 1000),
    recordingState: recorder.status,
    recordingId: recorder.status === "recording" ? recorder.currentRecordingId : null,
    audioSeconds: recorder.status === "recording" && recorder.currentRecordingId ? Math.round(recorder.currentTime * 10) / 10 : null,
    createdAt: new Date().toISOString(),
  };
}
function timeLabel(note) {
  return note.recordingId ? `녹음 ${clock(note.audioSeconds)}` : `세션 ${clock(note.sessionSeconds)}`;
}
function checkpointSection() {
  if (timerStartedAt) {
    const id = currentSection().id;
    session.sectionTimes[id] = (session.sectionTimes[id] || 0) + elapsedMs() - activeSectionSince;
    activeSectionSince = elapsedMs();
  }
}
function toggleTimer(force) {
  const shouldRun = typeof force === "boolean" ? force : !timerStartedAt;
  if (shouldRun && !timerStartedAt) {
    timerStartedAt = Date.now();
    activeSectionSince = elapsedMs();
    session.completed = false;
  } else if (!shouldRun && timerStartedAt) {
    checkpointSection();
    timerBase = elapsedMs();
    timerStartedAt = null;
  }
  persist();
  renderClock();
}
function renderClock() {
  $("#sessionClock").textContent = clock(elapsedMs() / 1000);
  $("#timerToggle").innerHTML = icon(timerStartedAt ? "pause" : "play");
  $("#timerToggle").setAttribute("aria-label", timerStartedAt ? "세션 타이머 일시정지" : "세션 타이머 시작");
  $("#timerStatus").textContent = timerStartedAt
    ? elapsedMs() > GUIDE.totalMinutes * 60000
      ? "권장 75분 초과"
      : "진행 중"
    : elapsedMs()
      ? "일시정지"
      : "시작 대기";
  const st = $("#sectionTimer");
  if (st) {
    const sec = currentSection();
    const spent = (session.sectionTimes[sec.id] || 0) + (timerStartedAt ? elapsedMs() - activeSectionSince : 0);
    st.textContent = `이 구간 ${clock(spent / 1000)} / ${sec.minutes}:00`;
    st.classList.toggle("overtime", spent > sec.minutes * 60000);
  }
  $("#recordClock").textContent = clock(recorder.currentTime);
}
function renderNav() {
  const q = currentQuestion();
  $("#phaseNav").innerHTML = GUIDE.sections
    .map((section) => {
      const count = section.questions.filter((q) => session.questionStatus[q.id]).length;
      return `<button class="phase-button ${q.sectionId === section.id ? "active" : ""} ${count === section.questions.length ? "complete" : ""}" data-phase="${section.id}" ${q.sectionId === section.id ? 'aria-current="step"' : ""}><span class="phase-letter">${count === section.questions.length ? icon("check") : section.id}</span><span class="phase-label">${esc(section.shortTitle)}<small>${section.startMinute}–${section.endMinute}분</small></span><span class="phase-done">${count}/${section.questions.length}</span></button>`;
    })
    .join("");
  const entries = Object.values(session.questionStatus);
  const handled = entries.length;
  $("#sideProgress").textContent = `${handled} / 31`;
  $("#sideProgressBar").style.width = `${(handled / 31) * 100}%`;
  $("#questionCount").textContent = handled;
  $("#progressSummary").textContent =
    `완료 ${entries.filter((x) => x.status === "done" || x.status === "covered").length} · 미실시 ${entries.filter((x) => x.status === "skipped").length}`;
  $("#headerGroup").textContent = session.groupId || "새 세션";
  $("#sessionName").textContent = session.title;
  $("#sessionPeople").textContent = session.participants.length
    ? `참여자 ${session.participants.length}명${session.facilitator ? " · 진행 " + session.facilitator : ""}`
    : "참여자 ID를 등록해 주세요";
}
function renderQuestion() {
  const question = currentQuestion(),
    section = currentSection(),
    index = section.questions.findIndex((q) => q.id === question.id),
    status = session.questionStatus[question.id];
  $("#questionPanel").innerHTML =
    `<div class="question-topline"><span class="phase-chip"><b>${section.id}</b> ${esc(section.title)}</span><span class="section-timer" id="sectionTimer"></span></div><div class="question-tabs" aria-label="${section.id} 구간 질문">${section.questions.map((q) => `<button class="question-tab ${q.id === question.id ? "active" : ""} ${session.questionStatus[q.id] ? "answered" : ""}" data-question="${q.id}" ${q.id === question.id ? 'aria-current="true"' : ""} aria-label="${q.id} 질문${session.questionStatus[q.id] ? " " + STATUS_LABELS[session.questionStatus[q.id].status] : ""}">${q.id}${session.questionStatus[q.id] ? icon("check") : ""}</button>`).join("")}</div><div class="question-content"><div class="question-kicker"><span>${question.id} ${section.id === "D" ? "선택 프로브" : "핵심 질문"}${question.title ? " · " + esc(question.title) : ""}</span><span class="question-position">${index + 1} / ${section.questions.length}</span></div><h2 class="question-text">${esc(question.text)}</h2>${question.probes.length ? `<div class="probe-box"><span class="label">이어서 물어볼 수 있어요</span><ul class="probe-list">${question.probes.map((p) => `<li>${esc(p)}</li>`).join("")}</ul></div>` : '<div class="probe-box probe-subtle"><span class="label">진행 포인트</span><p>구체적인 경험을 충분히 들은 뒤 다음 질문으로 이어가세요.</p></div>'}${status ? `<div class="status-pill status-${status.status === "skipped" ? "skip" : "done"}">${icon("check")}${STATUS_LABELS[status.status]}${status.reason ? " · " + esc(status.reason) : ""}<button class="text-button" data-action="reset-question">되돌리기</button></div>` : ""}</div><div class="moderator-tip"><span class="tip-icon">i</span><p>${esc(section.moderatorNote)}</p></div><div class="question-footer"><button class="button button-quiet" data-action="previous" ${ALL_QUESTIONS[0].id === question.id ? "disabled" : ""}>이전 질문</button><div class="action-row"><button class="button button-outline" data-action="question-status">진행 상태</button><button class="button button-primary" data-action="complete-question">${ALL_QUESTIONS.at(-1).id === question.id ? "완료 후 마무리" : "완료 후 다음"}</button></div></div>`;
  renderSupport();
  renderClock();
  renderNoteContext();
}
function renderSupport() {
  const section = currentSection();
  let body = "";
  if (section.id === "A")
    body = `<details class="support-card intro-script"><summary>시작할 때 읽어 주세요 <span>도입 안내문</span></summary><p class="script-text">“${esc(GUIDE.openingScript)}”</p></details><details class="support-card"><summary>시작 전 확인 <span>${Object.values(session.preflight).filter(Boolean).length} / ${GUIDE.preflight.length}</span></summary><div class="preflight-list">${GUIDE.preflight.map((x) => `<label class="check-row"><input type="checkbox" data-preflight="${x.id}" ${session.preflight[x.id] ? "checked" : ""}><span>${esc(x.label)}</span></label>`).join("")}</div></details>`;
  if (section.id === "D")
    body = `<div class="support-card"><div class="support-title"><div><h3>관찰 사건에서 시작하기</h3><p>관찰 사실과 참여자의 설명을 구분해 기록하세요.</p></div><button class="button button-outline" data-action="event-note">사건 기록</button></div><details><summary>${esc(GUIDE.observedEventExamplesLabel)}</summary><div class="example-list">${GUIDE.observedEventExamples.map((x) => `<div><strong>${esc(x.event)}</strong><p>${esc(x.probe)}</p></div>`).join("")}</div></details></div>`;
  if (section.id === "E")
    body = `<details class="support-card"><summary>연구자용 개념 <span>참여자에게 제시하지 않음</span></summary><p>${GUIDE.researcherConcepts.concepts.map(esc).join(" / ")}</p></details>`;
  if (section.id === "F") body = renderContrasts();
  if (section.id === "G")
    body = `<div class="support-card"><div class="support-title"><div><h3>세션 마무리</h3><p>녹음과 현장 메모를 파일로 보관하세요.</p></div><button class="button button-outline" data-action="finish-session">종료 확인</button></div><p class="helper-text">자료 처리 안내는 연구의 P-01에 따라 진행해 주세요.</p></div>`;
  if (["B", "C"].includes(section.id))
    body = `<div class="support-card subtle-card"><span class="eyebrow">MODERATOR'S NOTE</span><h3>${section.id === "C" ? "참여자의 언어로 먼저 듣기" : "경험의 맥락을 충분히 듣기"}</h3><p>${section.id === "C" ? "자발적으로 나온 이야기와 추가 질문 후 나온 이야기를 메모에서 구분해 주세요." : "일반적인 평가가 나오면 구체적인 상황과 실제 행동을 요청해 보세요."}</p></div>`;
  $("#phaseSupport").innerHTML = body;
}
function renderContrasts() {
  return `<div class="support-card"><div class="support-title"><div><h3>비교 항목 선택</h3><p>공통 항목과 추가 항목을 합쳐 2–3개를 선택하세요.</p></div><span class="count-pill">${session.comparisons.length} / 3</span></div><p class="notice">실제로 체험하지 않은 조건에 대한 예상임을 안내해 주세요.</p><div class="contrast-grid">${GUIDE.contrastPairs
    .map((pair) => {
      const selected = session.comparisons.find((c) => c.id === pair.id);
      return `<div class="contrast-card ${selected ? "selected" : ""}"><label class="check-row"><input type="checkbox" data-contrast="${pair.id}" ${selected ? "checked" : ""}><strong>${esc(pair.title)}</strong></label><div class="contrast-options"><span><b>A</b> ${esc(pair.a)}</span><span><b>B</b> ${esc(pair.b)}</span></div>${selected ? `<div class="form-row"><label>구분<select data-contrast-kind="${pair.id}"><option value="common" ${selected.kind === "common" ? "selected" : ""}>공통 항목</option><option value="additional" ${selected.kind === "additional" ? "selected" : ""}>추가 항목</option></select></label><label>제시 순서<select data-contrast-order="${pair.id}"><option value="AB" ${selected.order === "AB" ? "selected" : ""}>A 다음 B</option><option value="BA" ${selected.order === "BA" ? "selected" : ""}>B 다음 A</option></select></label></div><button class="button button-outline" data-present-contrast="${pair.id}">비교 제시 기록${selected.presentedAt ? " · 기록됨" : ""}</button>` : ""}</div>`;
    })
    .join(
      ""
    )}</div><label class="form-label">추가 메모 / 미실시 사유<textarea data-contrast-notes rows="2" placeholder="제시하지 않은 항목이나 실제 제시 순서를 기록할 수 있습니다.">${esc(session.contrastRecords.notes || "")}</textarea></label></div>`;
}
function navigate(questionId) {
  if (!ALL_QUESTIONS.some((q) => q.id === questionId)) return;
  checkpointSection();
  session.questionId = questionId;
  activeSectionSince = elapsedMs();
  session.timeline.push({ ...anchorNow(), type: "question-open" });
  persist();
  renderNav();
  renderQuestion();
  document.body.classList.remove("nav-open");
}
function statusQuestion(status, reason = "") {
  session.questionStatus[currentQuestion().id] = { status, reason, ...anchorNow() };
  persist();
  renderNav();
}
function nextQuestion() {
  const i = ALL_QUESTIONS.findIndex((q) => q.id === currentQuestion().id);
  if (i < ALL_QUESTIONS.length - 1) navigate(ALL_QUESTIONS[i + 1].id);
  else showFinish();
}
function renderDraft() {
  const d = session.draft;
  $("#noteText").value = d.text;
  $("#noteParticipant").innerHTML =
    '<option value="">선택 안 함</option>' + session.participants.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join("");
  $("#noteParticipant").value = d.participant;
  $("#noteGeneration").innerHTML =
    '<option value="">선택 안 함</option>' +
    GUIDE.generationMethods.map((x) => `<option value="${x.id}">${x.code} ${esc(x.label)}</option>`).join("");
  $("#noteGeneration").value = d.generation;
  $("#noteEvidence").innerHTML =
    '<option value="">선택 안 함</option>' + GUIDE.evidenceTypes.map((x) => `<option value="${x.id}">${esc(x.label)}</option>`).join("");
  $("#noteEvidence").value = d.evidence;
  renderNoteContext();
}
function renderNoteContext() {
  const a = session.draft.anchor;
  $("#noteContext").textContent = a ? `${a.questionId} · ${timeLabel(a)}에 메모 연결` : `${currentQuestion().id}에 메모 연결`;
}
function captureDraft() {
  if ($("#noteText").value.trim() && !session.draft.anchor) session.draft.anchor = anchorNow();
  session.draft.text = $("#noteText").value;
  session.draft.participant = $("#noteParticipant").value;
  session.draft.generation = $("#noteGeneration").value;
  session.draft.evidence = $("#noteEvidence").value;
  if (!session.draft.text.trim()) session.draft.anchor = null;
  persist();
  renderNoteContext();
}
function addNote(note) {
  session.notes.push({ id: uid(), kind: "note", participant: "", generation: "", evidence: "", ...anchorNow(), ...note });
  persist(true);
  renderNotes();
}
function noteCard(note, full = false) {
  const generation = GUIDE.generationMethods.find((x) => x.id === note.generation),
    evidence = GUIDE.evidenceTypes.find((x) => x.id === note.evidence);
  return `<article class="note-card ${note.kind === "bookmark" ? "bookmark-note" : ""}"><div class="note-meta"><b>${esc(note.questionId)}</b>${note.participant ? `<span>${esc(note.participant)}</span>` : ""}${note.recordingId ? `<button class="note-time text-button" data-play-note="${note.id}">${icon("play")}${clock(note.audioSeconds)}</button>` : `<span>${clock(note.sessionSeconds)}</span>`}</div><p class="note-text">${esc(note.text)}</p>${note.observation ? `<p class="helper-text"><b>관찰 사실</b> ${esc(note.observation)}</p>` : ""}${note.probe ? `<p class="helper-text"><b>확인 질문</b> ${esc(note.probe)}</p>` : ""}<div class="note-tags">${generation ? `<span class="tag">${generation.code} ${esc(generation.label)}</span>` : ""}${evidence ? `<span class="tag">${esc(evidence.label)}</span>` : ""}${note.kind === "bookmark" ? '<span class="tag">중요 지점</span>' : ""}</div>${full ? `<div class="action-row"><button class="text-button" data-edit-note="${note.id}">수정</button><button class="text-button danger-text" data-delete-note="${note.id}">삭제</button></div>` : ""}</article>`;
}
function renderNotes() {
  $("#noteCount").textContent = session.notes.length;
  $("#recentNotes").innerHTML = session.notes.length
    ? session.notes
        .slice(-4)
        .reverse()
        .map((n) => noteCard(n))
        .join("")
    : `<div class="empty-state"><div class="empty-icon">${icon("note")}</div><strong>아직 메모가 없어요</strong><p>기억하고 싶은 발언을 남겨 보세요.<br>질문과 시점이 함께 저장됩니다.</p></div>`;
}
function renderAll() {
  renderNav();
  renderQuestion();
  renderDraft();
  renderNotes();
  renderRecorder();
}
function showSetup() {
  openModal(
    "세션 설정",
    `<form id="setupForm"><p class="dialog-intro">진행 정보와 참여자 ID를 등록하세요. 실명 대신 연구용 ID를 사용할 수 있습니다.</p><div class="field-grid"><label class="form-field">Group ID<input name="groupId" value="${esc(session.groupId)}" required maxlength="50"></label><label class="form-field">일시<input name="date" type="datetime-local" value="${esc(session.date)}"></label><label class="form-field full-width">세션 이름<input name="title" value="${esc(session.title)}" maxlength="150" required></label><label class="form-field">진행자<input name="facilitator" value="${esc(session.facilitator)}" maxlength="80" placeholder="진행자 이름 또는 ID"></label><label class="form-field">기록자<input name="observer" value="${esc(session.observer)}" maxlength="80" placeholder="기록자 이름 또는 ID"></label><label class="form-field full-width">참여자 ID<textarea name="participants" rows="2" maxlength="2000" placeholder="P01, P02, P03 (쉼표 또는 줄바꿈으로 구분)">${esc(session.participants.join(", "))}</textarea></label><label class="form-field full-width">체험 버전 / 실험 조건<input name="version" value="${esc(session.version)}" maxlength="200" placeholder="실제 체험한 버전을 기록해 주세요"></label></div><div class="modal-actions"><button type="button" class="button button-quiet" data-close-modal>취소</button><button type="submit" class="button button-primary">설정 저장</button></div></form>`
  );
}
function showStatus() {
  const q = currentQuestion(),
    s = session.questionStatus[q.id];
  openModal(
    `${q.id} 진행 상태`,
    `<form id="questionStatusForm"><p class="dialog-intro">${esc(q.text)}</p><label class="form-label">상태<select name="status">${Object.entries(
      STATUS_LABELS
    )
      .map(([value, label]) => `<option value="${value}" ${s?.status === value ? "selected" : ""}>${label}</option>`)
      .join(
        ""
      )}</select></label><label class="form-label">사유 / 관련 질문<textarea name="reason" rows="3" maxlength="1500" placeholder="미실시 또는 해당 없음은 사유를 적어 주세요.">${esc(s?.reason || "")}</textarea></label><div class="modal-actions"><button class="button button-outline" type="submit" name="next" value="stay">상태 저장</button><button class="button button-primary" type="submit" name="next" value="next">저장 후 다음</button></div></form>`
  );
}
function showEvent() {
  openModal(
    "관찰 사건 기록",
    `<form id="eventForm"><p class="dialog-intro">직접 확인한 사실과 질문을 나누어 적으세요. 예시 사건은 실제 기록으로 자동 입력되지 않습니다.</p><div class="field-grid"><label class="form-field">사건 ID<input name="eventId" required maxlength="70" placeholder="예: OBS-01"></label><label class="form-field">참여자<select name="participant"><option value="">선택 안 함</option>${session.participants.map((p) => `<option>${esc(p)}</option>`).join("")}</select></label></div><label class="form-label">관찰 사실<textarea name="observation" rows="3" required maxlength="5000"></textarea></label><label class="form-label">확인 질문 / 응답 위치<textarea name="probe" rows="2" maxlength="3000"></textarea></label><label class="form-label">참여자의 설명 / 분석 메모<textarea name="text" rows="2" maxlength="5000" placeholder="관찰 사실과 분리해서 작성해 주세요"></textarea></label><div class="modal-actions"><button class="button button-primary" type="submit">사건 저장</button></div></form>`
  );
  $("#eventForm")._anchor = anchorNow();
}
function showHelp() {
  openModal(
    "진행자 도움말",
    `<p class="dialog-intro">${esc(GUIDE.studyTitle)}</p><div class="notice">앱은 진행자 화면입니다. 참여자에게 화면을 보여줄 때는 ‘질문 크게 보기’를 사용하세요.</div><h3>상황에 맞춰 대화 이어가기</h3><div class="rule-list">${GUIDE.decisionRules.map((r) => `<div><strong>${esc(r.situation)}</strong><p>${esc(r.action)}</p></div>`).join("")}</div><h3>녹음과 자료 저장</h3><ul class="help-list"><li>녹음 동의를 확인하고 ‘마이크 확인’으로 입력 신호를 확인한 뒤 시작하세요.</li><li>질문 이동과 메모 중에도 녹음은 계속됩니다. 화면 잠금이나 탭 닫기는 녹음을 중단시킬 수 있습니다.</li><li>녹음 일시정지와 세션 타이머는 별도입니다. 질문에 붙는 녹음 시각은 녹음 일시정지 시간을 제외합니다.</li><li>녹음은 마이크에 들어오는 소리입니다. 온라인 회의 상대방의 소리가 자동으로 포함되지는 않습니다.</li><li>브라우저 데이터 삭제 또는 기기 변경 시 기록이 사라질 수 있으므로 녹음과 메모를 각각 내려받아 보관하세요.</li><li>메모의 발언 생성 방식(E1–E4)은 E구간 질문 번호와 다른 분류입니다.</li><li>음성 전사와 화자 자동 구분은 제공하지 않습니다.</li></ul><a class="source-link" href="${esc(GUIDE.sourceUrl)}" target="_blank" rel="noopener noreferrer">P-06 원문 진행 가이드</a>`
  );
}
function showRecordConsent() {
  if (activeRecording()) return;
  openModal(
    "녹음 시작 전 확인",
    `<form id="recordConsentForm"><p class="dialog-intro">참여자에게 녹음 목적을 안내하고 동의를 확인한 뒤 시작해 주세요.</p><label class="check-row consent-check"><input type="checkbox" name="consent" required ${session.preflight["recording-consent"] ? "checked" : ""}><span>참여자의 녹음 동의를 확인했습니다.</span></label><p class="helper-text">브라우저에서 마이크 사용을 요청하면 허용해 주세요. 질문과 메모 화면을 이동해도 녹음은 유지됩니다.</p><div class="notice">녹음 중에는 이 탭을 열어 두고 화면 잠금을 피해주세요. 종료 후 녹음 파일을 내려받아 보관하세요.</div><div class="modal-actions"><button type="button" class="button button-quiet" data-close-modal>취소</button><button type="submit" class="button button-danger">동의 확인 후 녹음 시작</button></div></form>`
  );
}
async function startRecording() {
  closeModal();
  session.preflight["recording-consent"] = true;
  persist(true);
  try {
    await recorder.start({ sessionId: session.id, label: `${session.groupId} ${session.title}` });
    if (!timerStartedAt) toggleTimer(true);
    session.timeline.push({ ...anchorNow(), type: "recording-start" });
    persist();
    renderSupport();
    notify("녹음을 시작했습니다. 질문 이동과 메모를 계속하실 수 있습니다.");
  } catch (error) {
    notify(error.message || "녹음을 시작할 수 없습니다. 마이크 권한을 확인해 주세요.", true);
  }
  renderRecorder();
}
async function stopRecording() {
  if (!activeRecording()) return;
  $("#recordButton").disabled = true;
  try {
    const result = await recorder.stop();
    persist(true);
    notify(
      result?.persisted === false
        ? "기기 저장에 실패했습니다. 지금 녹음 파일을 다운로드해 주세요."
        : "녹음이 저장되었습니다. 보관함에서 재생하거나 다운로드할 수 있습니다.",
      result?.persisted === false
    );
    await showLibrary("recordings");
  } catch (error) {
    notify(error.message || "녹음 저장에 문제가 발생했습니다. 이 탭을 닫지 말고 다운로드를 확인해 주세요.", true);
  }
  renderRecorder();
}
function renderRecorder() {
  const s = recorder.status,
    busy = ["requesting", "stopping"].includes(s),
    recording = ["recording", "paused"].includes(s);
  $("#micBadge").innerHTML = icon("mic");
  $("#recordButton").disabled = busy;
  $("#recordButton").innerHTML =
    icon(recording ? "stop" : "record") +
    (s === "requesting" ? "마이크 연결 중" : s === "stopping" ? "녹음 저장 중" : recording ? "녹음 종료" : "녹음 시작");
  $("#recordPauseButton").hidden = !recording;
  $("#recordPauseButton").textContent = s === "paused" ? "녹음 재개" : "일시정지";
  $("#micTestButton").hidden = recording || busy;
  $("#micTestButton").textContent = s === "testing" ? "마이크 확인 종료" : "마이크 확인";
  $("#recordingStatus").textContent =
    s === "recording"
      ? "녹음 중"
      : s === "paused"
        ? "녹음 일시정지"
        : s === "testing"
          ? "마이크 확인 중"
          : busy
            ? "녹음 준비 / 저장 중"
            : "녹음 준비";
  $("#recordingHint").textContent =
    s === "recording"
      ? "현재 기기에 녹음 중 · 질문을 계속 진행하세요"
      : s === "paused"
        ? "재개하면 같은 녹음 파일에 이어집니다"
        : s === "testing"
          ? "말할 때 파형이 움직이는지 확인해 주세요"
          : "질문을 넘겨도 녹음은 계속됩니다";
  $(".recorder-bar").classList.toggle("is-recording", s === "recording");
  $(".recorder-bar").classList.toggle("is-testing", s === "testing");
  renderClock();
}
async function toggleMicTest() {
  try {
    if (recorder.status === "testing") {
      await recorder.releaseTest();
    } else {
      await recorder.testMicrophone();
      notify("마이크에 말해 보세요. 하단 파형이 움직이면 입력이 감지되고 있습니다.");
    }
    renderRecorder();
  } catch (error) {
    notify(error.message || "마이크를 사용할 수 없습니다.", true);
  }
}
async function sessionRecordings(s = session) {
  const ids = new Set([s.id, ...(s.recordingSessionIds || [])]);
  const linked = new Set(s.notes.map((n) => n.recordingId).filter(Boolean));
  const rows = await recorder.listRecordings();
  return rows.filter((r) => ids.has(r.sessionId) || linked.has(r.id));
}
async function showLibrary(tab = "recordings") {
  libraryTab = tab;
  let recordings = [];
  try {
    recordings = await sessionRecordings();
  } catch (error) {
    notify("저장된 녹음 목록을 불러오지 못했습니다.", true);
  }
  const tabs = `<div class="library-tabs" role="tablist" aria-label="보관함 종류"><button class="${tab === "recordings" ? "active" : ""}" data-library-tab="recordings" role="tab" aria-selected="${tab === "recordings"}">녹음 ${recordings.length}</button><button class="${tab === "notes" ? "active" : ""}" data-library-tab="notes" role="tab" aria-selected="${tab === "notes"}">메모 ${session.notes.length}</button><button class="${tab === "sessions" ? "active" : ""}" data-library-tab="sessions" role="tab" aria-selected="${tab === "sessions"}">세션 ${state.sessions.length}</button><button class="${tab === "exports" ? "active" : ""}" data-library-tab="exports" role="tab" aria-selected="${tab === "exports"}">내보내기</button></div>`;
  let content = "";
  if (tab === "recordings")
    content = `<p class="helper-text">${esc(session.groupId)} · 녹음은 이 기기의 브라우저에 저장됩니다. 파일로 내려받아 보관해 주세요.</p>${recordings.length ? recordings.map((r, i) => `<article class="record-card"><div class="record-meta"><span class="audio-icon">${icon("mic")}</span><div><h3>녹음 ${i + 1}${r.id === recorder.currentRecordingId ? " · 녹음 진행 중" : r.status === "interrupted" ? " · 중단된 녹음" : ""}</h3><p>${formatDate(r.createdAt)} · ${clock(r.duration)} · ${bytes(r.size || 0)} · ${esc((r.extension || "audio").toUpperCase())}</p></div></div>${r.needsDownload || r.persisted === false ? '<p class="notice notice-error">기기에 저장하지 못한 녹음입니다. 이 탭을 닫기 전에 다운로드하세요.</p>' : r.status === "interrupted" ? '<p class="notice notice-warning">마지막 저장 구간까지 복구한 녹음입니다. 전체 내용이 남았는지 재생하여 확인해 주세요.</p>' : ""}<div class="action-row"><button class="button button-outline" data-play-record="${esc(r.id)}" ${activeRecording() ? "disabled" : ""}>재생</button><button class="button button-primary" data-download-record="${esc(r.id)}" ${r.id === recorder.currentRecordingId ? "disabled" : ""}>${icon("download")}다운로드</button><button class="button button-outline" data-prepare-upload="${esc(r.id)}" ${activeRecording() ? "disabled" : ""}>Drive 제출 준비</button><button class="text-button danger-text" data-delete-record="${esc(r.id)}" ${r.id === recorder.currentRecordingId ? "disabled" : ""}>삭제</button></div><div id="audio-${esc(r.id)}"></div></article>`).join("") : `<div class="empty-state"><div class="empty-icon">${icon("mic")}</div><h3>저장된 녹음이 없습니다</h3><p>하단 ‘녹음 시작’으로 첫 녹음을 남겨 보세요.</p></div>`}`;
  if (tab === "notes")
    content = `<p class="helper-text">녹음 시간 버튼을 누르면 연결된 녹음의 해당 시점을 재생합니다.</p>${
      session.notes.length
        ? session.notes
            .slice()
            .reverse()
            .map((n) => noteCard(n, true))
            .join("")
        : '<div class="empty-state"><h3>아직 기록이 없습니다</h3><p>메모나 중요 지점을 남기면 이곳에서 확인할 수 있습니다.</p></div>'
    }`;
  if (tab === "sessions")
    content = `<div class="action-row"><button class="button button-primary" data-action="new-session" ${activeRecording() ? "disabled" : ""}>새 세션 만들기</button></div>${activeRecording() ? '<p class="notice">녹음을 종료한 후 다른 세션으로 이동할 수 있습니다.</p>' : ""}<div class="session-list">${state.sessions
      .slice()
      .reverse()
      .map(
        (s) =>
          `<div class="library-session ${s.id === session.id ? "selected" : ""}"><div><h3>${esc(s.groupId)} · ${esc(s.title)}</h3><p>${formatDate(s.date)} · 참여자 ${s.participants.length}명 · 메모 ${s.notes.length}개${s.completed ? " · 종료됨" : ""}</p></div><button class="button button-outline" data-switch-session="${s.id}" ${activeRecording() || s.id === session.id ? "disabled" : ""}>${s.id === session.id ? "현재 세션" : "열기"}</button></div>`
      )
      .join("")}</div>`;
  if (tab === "exports")
    content = `<p class="dialog-intro">메모·진행 기록과 음성은 각각 내려받습니다. JSON 백업에는 녹음 파일이 포함되지 않습니다.</p><div class="export-grid"><button class="export-card" data-export="csv">${icon("download")}<strong>메모 CSV</strong><span>엑셀에서 열 수 있는 발언·시점·분류 표</span></button><button class="export-card" data-export="report">${icon("note")}<strong>진행 보고서 HTML</strong><span>질문 상태, 현장 메모, 관찰 사건과 종료 확인</span></button><button class="export-card" data-export="json">${icon("download")}<strong>세션 백업 JSON</strong><span>세션 설정·메모·진행 상태 복원용 · 음성 제외</span></button><button class="export-card" data-action="import-session">${icon("note")}<strong>백업 가져오기</strong><span>JSON 파일을 새 세션으로 복원</span></button></div><input id="importFile" type="file" accept="application/json,.json" hidden><p class="notice">녹음 파일은 ‘녹음’ 탭에서 개별 다운로드하세요. 다른 기기로 이동하면 이 브라우저에 저장된 녹음은 자동으로 옮겨지지 않습니다.</p>`;
  openModal("기록 보관함", tabs + content, session.groupId || "SESSION ARCHIVE");
}
async function playRecording(id, at = 0, target = null) {
  if (activeRecording()) {
    notify("녹음을 종료한 뒤 재생할 수 있습니다. 재생 소리가 새 녹음에 섞이지 않도록 해주세요.");
    return;
  }
  try {
    const blob = await recorder.getRecordingBlob(id);
    if (!blob || !blob.size) throw new Error("이 기기에서 연결된 녹음 파일을 찾을 수 없습니다.");
    if (!target) {
      openModal("연결된 녹음 재생", `<p class="dialog-intro">${clock(at)} 지점부터 재생합니다.</p><div id="noteAudio"></div>`);
      target = $("#noteAudio");
    }
    const url = URL.createObjectURL(blob);
    modalUrls.push(url);
    audioPreview?.pause();
    const audio = document.createElement("audio");
    audio.controls = true;
    audio.preload = "metadata";
    audio.src = url;
    audio.className = "audio-player";
    const seek = () => {
      if (at > 0) {
        try {
          audio.currentTime = at;
        } catch (e) {}
      }
      audio.play().catch(() => {});
    };
    audio.addEventListener("loadedmetadata", seek, { once: true });
    target.replaceChildren(audio);
    audioPreview = audio;
  } catch (error) {
    notify(error.message || "녹음을 불러오지 못했습니다.", true);
  }
}
async function downloadRecording(id) {
  if (id === recorder.currentRecordingId) {
    notify("녹음을 종료하고 저장을 마친 뒤 다운로드해 주세요.");
    return;
  }
  try {
    const recordings = await sessionRecordings(),
      r = recordings.find((r) => r.id === id);
    const blob = await recorder.getRecordingBlob(id);
    if (!blob?.size) throw new Error("녹음 파일이 비어 있거나 찾을 수 없습니다.");
    download(blob, recordingFilename(r, blob));
    unsafeAudio.delete(id);
    renderAudioWarning();
  } catch (error) {
    notify(error.message, true);
  }
}
function recordingFilename(recording, blob) {
  const stamp = new Date(recording?.createdAt || Date.now()).toISOString().replace(/[:.]/g, "-");
  return `${safeFilename(session.groupId)}_${safeFilename(session.facilitator || "MC")}_${stamp}_${safeFilename(recording?.id || "audio").slice(0, 8)}.${recording?.extension || recordingExtension(blob?.type)}`;
}
async function showDriveUpload(id) {
  if (activeRecording()) {
    notify("녹음을 종료하고 저장을 마친 뒤 제출을 준비해 주세요.");
    return;
  }
  const recording = (await sessionRecordings()).find((item) => item.id === id);
  if (!recording) return notify("이 기기에서 녹음을 찾을 수 없습니다.", true);
  const name = recordingFilename(recording);
  openModal(
    "Drive에 녹음 모으기",
    `<p class="dialog-intro">녹음과 정보 파일을 내려받아 같은 업로드 폴더에 넣어 주세요. 이 버튼은 파일을 서버로 자동 전송하지 않습니다.</p><div class="support-card"><strong>${esc(name)}</strong><p>${esc(session.groupId)} · 진행자 ${esc(session.facilitator || "미입력")} · ${bytes(recording.size)} · ${clock(recording.duration)}</p></div>${recording.size > 25000000 ? '<p class="notice notice-warning">이 파일은 전사 서비스의 25 MB 제한을 넘습니다. 원본은 보관하고, 설정 안내의 분할 도구로 완전한 음성 파일을 나눈 뒤 업로드하세요.</p>' : '<p class="notice">Drive 업로드 완료 후 폴더에 파일이 나타나는지 확인하세요. 폴더 접근 권한과 자동 전사 연결이 각각 필요합니다.</p>'}<div class="action-row"><button class="button button-primary" data-download-record="${esc(id)}">녹음 다운로드</button><button class="button button-outline" data-download-metadata="${esc(id)}">정보 파일 다운로드</button><a class="button button-outline" href="${DRIVE_UPLOAD_URL}" target="_blank" rel="noopener noreferrer">업로드 폴더 열기</a></div><p class="helper-text">정보 파일에는 그룹·진행자·세션·녹음 식별자만 포함됩니다. 참여자 이름과 현장 메모는 포함하지 않습니다.</p><a href="./collection.html" target="_blank" rel="noopener noreferrer">전사·엑셀 작업실 열기</a>`,
    "GOOGLE DRIVE COLLECTION"
  );
}
async function downloadRecordingMetadata(id) {
  const recording = (await sessionRecordings()).find((item) => item.id === id);
  if (!recording) return notify("녹음 정보를 찾을 수 없습니다.", true);
  const filename = recordingFilename(recording);
  const metadata = {
    schema: "focus-room-recording-metadata/v1",
    groupId: session.groupId,
    mcId: session.facilitator || "",
    sessionId: session.id,
    recordingId: id,
    filename,
    createdAt: recording.createdAt,
    duration: recording.duration,
    mimeType: recording.mimeType,
  };
  download(new Blob([JSON.stringify(metadata, null, 2)], { type: "application/json" }), filename.replace(/\.[^.]+$/, "") + ".metadata.json");
}
function showFinish() {
  openModal(
    "세션 마무리",
    `<p class="dialog-intro">진행 상황을 확인하고 연구자료를 내려받아 주세요.</p>${activeRecording() ? '<div class="notice notice-warning">현재 녹음 중입니다. 녹음을 종료한 뒤 세션을 마무리할 수 있습니다.</div>' : ""}<div class="review-summary">질문 기록 <strong>${Object.keys(session.questionStatus).length} / 31</strong> · 메모 <strong>${session.notes.length}개</strong></div><details class="support-card"><summary>질문별 진행 상태 확인</summary><div class="question-list">${ALL_QUESTIONS.map((q) => `<div class="review-row"><b>${q.id}</b><span>${esc(q.text)}</span><span class="tag">${STATUS_LABELS[session.questionStatus[q.id]?.status] || "미기록"}</span></div>`).join("")}</div></details><div class="preflight-list">${GUIDE.closingChecklist.map((x) => `<label class="check-row"><input type="checkbox" data-closing="${x.id}" ${session.closing[x.id] ? "checked" : ""}><span>${esc(x.label)}</span></label>`).join("")}</div><div class="modal-actions"><button class="button button-outline" data-library-tab="exports">자료 내보내기</button><button class="button button-primary" data-action="end-session" ${activeRecording() ? "disabled" : ""}>세션 종료</button></div>`
  );
}
async function exports(type) {
  snapshotTimer();
  const recordings = await sessionRecordings().catch(() => []);
  const name = safeFilename(session.groupId);
  if (type === "json") {
    download(
      new Blob(
        [
          JSON.stringify(
            {
              format: "focus-room-session",
              schemaVersion: 1,
              exportedAt: new Date().toISOString(),
              guide: { version: GUIDE.version, url: GUIDE.sourceUrl },
              session: { ...session, timerRunning: false },
              recordings: recordings.map(({ blob, ...meta }) => meta),
              audioIncluded: false,
            },
            null,
            2
          ),
        ],
        { type: "application/json" }
      ),
      `${name}_session.json`
    );
  }
  if (type === "csv") {
    const header = [
      "기록 ID",
      "그룹 ID",
      "질문 ID",
      "참여자 ID",
      "종류",
      "기록 시각",
      "세션 경과 초",
      "녹음 ID",
      "녹음 시각",
      "녹음 경과 초",
      "발언 생성 방식",
      "근거 유형",
      "메모",
      "사건 ID",
      "관찰 사실",
      "확인 질문",
    ];
    const rows = session.notes.map((n) => [
      n.id,
      session.groupId,
      n.questionId,
      n.participant,
      n.kind,
      n.createdAt,
      n.sessionSeconds,
      n.recordingId || "",
      n.audioSeconds == null ? "" : clock(n.audioSeconds),
      n.audioSeconds ?? "",
      GUIDE.generationMethods.find((x) => x.id === n.generation)?.label || "",
      GUIDE.evidenceTypes.find((x) => x.id === n.evidence)?.label || "",
      n.text,
      n.eventId || "",
      n.observation || "",
      n.probe || "",
    ]);
    const cell = (v) => {
      let text = String(v ?? "");
      if (/^[\s]*[=+@-]/.test(text)) text = "'" + text;
      return '"' + text.replaceAll('"', '""') + '"';
    };
    download(
      new Blob(["\ufeff" + [header, ...rows].map((row) => row.map(cell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }),
      `${name}_notes.csv`
    );
  }
  if (type === "report") {
    const qRows = ALL_QUESTIONS.map(
      (q) =>
        `<tr><td>${q.id}</td><td>${esc(q.text)}</td><td>${STATUS_LABELS[session.questionStatus[q.id]?.status] || "미기록"}</td><td>${esc(session.questionStatus[q.id]?.reason || "")}</td></tr>`
    ).join("");
    const nRows = session.notes
      .map(
        (n) =>
          `<tr><td>${esc(n.questionId)}<br>${esc(n.participant)}</td><td>${timeLabel(n)}<br><small>${esc(n.recordingId || "녹음 연결 없음")}</small></td><td>${esc(n.text)}${n.observation ? "<br><b>관찰:</b> " + esc(n.observation) : ""}${n.probe ? "<br><b>확인:</b> " + esc(n.probe) : ""}</td><td>${esc(GUIDE.generationMethods.find((x) => x.id === n.generation)?.label || "미분류")}<br>${esc(GUIDE.evidenceTypes.find((x) => x.id === n.evidence)?.label || "미분류")}</td></tr>`
      )
      .join("");
    const html = `<!doctype html><html lang="ko"><meta charset="utf-8"><title>${esc(session.groupId)} 포커스그룹 진행 기록</title><style>body{font:16px/1.7 system-ui,sans-serif;color:#17263e;max-width:1100px;margin:48px auto;padding:0 24px}h1{font-size:30px}h2{margin-top:40px}table{border-collapse:collapse;width:100%;font-size:14px}th,td{border:1px solid #ccd4df;padding:10px;text-align:left;vertical-align:top;white-space:pre-wrap;overflow-wrap:anywhere}th{background:#edf2fa}small{font-size:11px}a{color:#335eea}@media print{body{margin:0}tr{break-inside:avoid}}</style><h1>${esc(session.groupId)} · ${esc(session.title)}</h1><p>${esc(GUIDE.studyTitle)}<br>일시: ${esc(session.date.replace("T", " "))}<br>진행자: ${esc(session.facilitator)} / 기록자: ${esc(session.observer)}<br>참여자: ${esc(session.participants.join(", "))}<br>체험 버전: ${esc(session.version)}<br>진행 시간: ${clock(session.elapsedMs / 1000)}</p><p>출처: <a href="${esc(GUIDE.sourceUrl)}">${esc(GUIDE.version)} 진행 가이드</a></p><h2>질문별 진행 기록</h2><table><thead><tr><th>ID</th><th>질문</th><th>상태</th><th>사유</th></tr></thead><tbody>${qRows}</tbody></table><h2>현장 메모 / 관찰 사건</h2><table><thead><tr><th>질문 / 참여자</th><th>연결 시점</th><th>기록</th><th>생성 방식 / 근거</th></tr></thead><tbody>${nRows || '<tr><td colspan="4">기록 없음</td></tr>'}</tbody></table><h2>비교 제시 기록</h2><ul>${
      session.comparisons
        .map((c) => {
          const p = GUIDE.contrastPairs.find((x) => x.id === c.id);
          return `<li>${esc(p?.title)} / ${c.kind === "common" ? "공통" : "추가"} / ${c.order === "BA" ? "B 다음 A" : "A 다음 B"} / ${c.presentedAt ? formatDate(c.presentedAt) : "제시 미기록"}</li>`;
        })
        .join("") || "<li>선택 없음</li>"
    }</ul><p>${esc(session.contrastRecords.notes || "")}</p><h2>종료 확인</h2><ul>${GUIDE.closingChecklist.map((c) => `<li>${session.closing[c.id] ? "☑" : "☐"} ${esc(c.label)}</li>`).join("")}</ul><h2>녹음 파일 목록</h2><ul>${recordings.map((r) => `<li>${esc(r.id)} / ${clock(r.duration)} / ${bytes(r.size || 0)} / ${esc(r.status)}</li>`).join("") || "<li>없음</li>"}</ul><p>이 보고서에는 음성 파일이 포함되어 있지 않습니다. 음성은 별도 보관하세요.</p></html>`;
    download(new Blob([html], { type: "text/html;charset=utf-8" }), `${name}_report.html`);
  }
  notify("다운로드를 요청했습니다. 브라우저의 다운로드 목록을 확인해 주세요.");
}
function normalizeImported(raw) {
  const obj = (x) => (x && typeof x === "object" && !Array.isArray(x) ? x : {});
  const text = (x, max = 5000) => String(x ?? "").slice(0, max);
  const num = (x) => (Number.isFinite(Number(x)) ? Math.max(0, Math.min(Number(x), 2592000000)) : 0);
  const validQuestion = (x) => (ALL_QUESTIONS.some((q) => q.id === x) ? x : "A1");
  const anchor = (x) => {
    x = obj(x);
    const question = validQuestion(x.questionId);
    return {
      questionId: question,
      sectionId: question[0],
      sessionSeconds: num(x.sessionSeconds),
      recordingId: typeof x.recordingId === "string" ? text(x.recordingId, 100) : null,
      audioSeconds: x.audioSeconds == null ? null : num(x.audioSeconds),
      createdAt: text(x.createdAt || new Date().toISOString(), 50),
      recordingState: text(x.recordingState, 30),
    };
  };
  const generation = (x) => (GUIDE.generationMethods.some((v) => v.id === x) ? x : "");
  const evidence = (x) => (GUIDE.evidenceTypes.some((v) => v.id === x) ? x : "");
  const fresh = newSession(state.sessions.length + 1);
  for (const key of ["title", "facilitator", "observer", "version", "createdAt"]) fresh[key] = text(raw[key] ?? fresh[key], 300);
  fresh.groupId = text(raw.groupId || "세션", 50) + " (복원)";
  if (typeof raw.date === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw.date)) fresh.date = raw.date;
  fresh.participants = [...new Set(raw.participants.map((x) => text(x, 80).trim()).filter(Boolean))].slice(0, 100);
  fresh.elapsedMs = num(raw.elapsedMs);
  fresh.questionId = validQuestion(raw.questionId);
  fresh.completed = raw.completed === true;
  fresh.notes = raw.notes
    .slice(0, 10000)
    .filter((x) => x && typeof x === "object")
    .map((n) => ({
      id: uid(),
      ...anchor(n),
      kind: ["note", "bookmark", "observation", "comparison"].includes(n.kind) ? n.kind : "note",
      text: text(n.text, 10000),
      participant: text(n.participant, 80),
      generation: generation(n.generation),
      evidence: evidence(n.evidence),
      eventId: text(n.eventId, 80),
      observation: text(n.observation),
      probe: text(n.probe),
      contrastId: text(n.contrastId, 80),
    }));
  for (const [id, v] of Object.entries(obj(raw.questionStatus))) {
    if (ALL_QUESTIONS.some((q) => q.id === id) && STATUS_LABELS[v?.status])
      fresh.questionStatus[id] = { ...anchor(v), status: v.status, reason: text(v.reason, 1500) };
  }
  for (const section of GUIDE.sections) fresh.sectionTimes[section.id] = num(obj(raw.sectionTimes)[section.id]);
  for (const item of GUIDE.preflight) fresh.preflight[item.id] = obj(raw.preflight)[item.id] === true;
  for (const item of GUIDE.closingChecklist) fresh.closing[item.id] = obj(raw.closing)[item.id] === true;
  fresh.comparisons = (Array.isArray(raw.comparisons) ? raw.comparisons : [])
    .filter((c) => c && GUIDE.contrastPairs.some((p) => p.id === c.id))
    .slice(0, 3)
    .map((c) => ({
      id: c.id,
      order: c.order === "BA" ? "BA" : "AB",
      kind: c.kind === "additional" ? "additional" : "common",
      presentedAt: c.presentedAt ? text(c.presentedAt, 50) : null,
    }));
  fresh.contrastRecords = { notes: text(obj(raw.contrastRecords).notes, 10000) };
  fresh.timeline = (Array.isArray(raw.timeline) ? raw.timeline : []).slice(0, 20000).map((t) => ({ ...anchor(t), type: text(t?.type, 80) }));
  const d = obj(raw.draft);
  fresh.draft = {
    text: text(d.text, 10000),
    participant: text(d.participant, 80),
    generation: generation(d.generation),
    evidence: evidence(d.evidence),
    anchor: d.anchor ? anchor(d.anchor) : null,
  };
  fresh.recordingSessionIds = [
    ...new Set(
      [raw.id, ...(Array.isArray(raw.recordingSessionIds) ? raw.recordingSessionIds : [])]
        .filter((x) => typeof x === "string")
        .map((x) => text(x, 100))
    ),
  ].slice(0, 100);
  return fresh;
}
async function importSession(file) {
  if (!file) return;
  if (activeRecording()) {
    notify("녹음을 종료한 뒤 가져올 수 있습니다.", true);
    return;
  }
  if (file.size > 10 * 1024 * 1024) {
    notify("10MB 이하의 JSON 백업을 선택해 주세요.", true);
    return;
  }
  try {
    const p = JSON.parse(await file.text()),
      s = p.session;
    if (p.format !== "focus-room-session" || p.schemaVersion !== 1 || !s || !Array.isArray(s.notes) || !Array.isArray(s.participants))
      throw new Error("Focus Room의 세션 백업 JSON 파일이 아닙니다.");
    const clean = normalizeImported(s);
    toggleTimer(false);
    state.sessions.push(clean);
    switchSession(clean.id);
    closeModal();
    notify("메모 초안을 포함해 세션을 복원했습니다. 같은 기기의 기존 녹음 연결은 유지됩니다. 다른 기기에는 음성 파일을 별도로 보관하세요.");
  } catch (error) {
    notify(error.message || "파일을 읽을 수 없습니다.", true);
  }
}
function switchSession(id) {
  if (activeRecording()) {
    notify("녹음을 종료한 뒤 세션을 변경해 주세요.", true);
    return;
  }
  toggleTimer(false);
  const next = state.sessions.find((s) => s.id === id);
  if (!next) return;
  session = next;
  state.activeId = id;
  timerBase = Number(session.elapsedMs) || 0;
  timerStartedAt = null;
  activeSectionSince = timerBase;
  session.timerRunning = false;
  persist(true);
  renderAll();
}
function showEditNote(id) {
  const n = session.notes.find((n) => n.id === id);
  if (!n) return;
  openModal(
    "메모 수정",
    `<form id="editNoteForm" data-id="${n.id}"><p class="helper-text">${esc(n.questionId)} · ${timeLabel(n)} · 연결 시점은 유지됩니다.</p><label class="form-label">메모<textarea name="text" rows="5" required maxlength="10000">${esc(n.text)}</textarea></label><div class="field-grid"><label class="form-field">참여자<input name="participant" value="${esc(n.participant)}" maxlength="80"></label><label class="form-field">발언 생성 방식<select name="generation"><option value="">선택 안 함</option>${GUIDE.generationMethods.map((x) => `<option value="${x.id}" ${x.id === n.generation ? "selected" : ""}>${x.code} ${esc(x.label)}</option>`).join("")}</select></label></div><label class="form-label">근거 유형<select name="evidence"><option value="">선택 안 함</option>${GUIDE.evidenceTypes.map((x) => `<option value="${x.id}" ${x.id === n.evidence ? "selected" : ""}>${esc(x.label)}</option>`).join("")}</select></label><div class="modal-actions"><button class="button button-primary" type="submit">수정 저장</button></div></form>`
  );
}

document.addEventListener("click", async (event) => {
  const el = event.target.closest("button,a[data-action]");
  if (!el || el.disabled) return;
  if (el.dataset.phase) {
    const sec = GUIDE.sections.find((s) => s.id === el.dataset.phase);
    navigate((sec.questions.find((q) => !session.questionStatus[q.id]) || sec.questions[0]).id);
  }
  if (el.dataset.question) navigate(el.dataset.question);
  if (el.hasAttribute("data-close-modal")) closeModal();
  if (el.dataset.libraryTab) await showLibrary(el.dataset.libraryTab);
  if (el.dataset.switchSession) {
    switchSession(el.dataset.switchSession);
    closeModal();
  }
  if (el.dataset.export) await exports(el.dataset.export);
  if (el.dataset.downloadRecord) await downloadRecording(el.dataset.downloadRecord);
  if (el.dataset.prepareUpload) await showDriveUpload(el.dataset.prepareUpload);
  if (el.dataset.downloadMetadata) await downloadRecordingMetadata(el.dataset.downloadMetadata);
  if (el.dataset.playRecord) await playRecording(el.dataset.playRecord, 0, document.getElementById("audio-" + el.dataset.playRecord));
  if (el.dataset.playNote) {
    const n = session.notes.find((n) => n.id === el.dataset.playNote);
    if (n) await playRecording(n.recordingId, n.audioSeconds || 0);
  }
  if (el.dataset.editNote) showEditNote(el.dataset.editNote);
  if (el.dataset.deleteNote) {
    const id = el.dataset.deleteNote;
    openModal(
      "메모 삭제",
      `<p>선택한 메모를 이 기기에서 삭제할까요? 녹음 파일은 유지됩니다.</p><div class="modal-actions"><button class="button button-outline" data-library-tab="notes">취소</button><button class="button button-danger" data-confirm-delete-note="${id}">메모 삭제</button></div>`
    );
  }
  if (el.dataset.confirmDeleteNote) {
    session.notes = session.notes.filter((n) => n.id !== el.dataset.confirmDeleteNote);
    persist(true);
    renderNotes();
    await showLibrary("notes");
  }
  if (el.dataset.deleteRecord) {
    openModal(
      "녹음 파일 삭제",
      `<p>이 녹음을 기기에서 삭제할까요? 먼저 다운로드했는지 확인해 주세요. 삭제하면 해당 녹음의 메모 재생 연결도 사용할 수 없습니다.</p><div class="modal-actions"><button class="button button-outline" data-library-tab="recordings">취소</button><button class="button button-danger" data-confirm-delete-record="${esc(el.dataset.deleteRecord)}">녹음 삭제</button></div>`
    );
  }
  if (el.dataset.confirmDeleteRecord) {
    try {
      await recorder.deleteRecording(el.dataset.confirmDeleteRecord);
      await showLibrary("recordings");
      notify("선택한 녹음을 삭제했습니다.");
    } catch (e) {
      notify(e.message, true);
    }
  }
  if (el.dataset.presentContrast) {
    const c = session.comparisons.find((c) => c.id === el.dataset.presentContrast),
      p = GUIDE.contrastPairs.find((p) => p.id === c.id);
    c.presentedAt = new Date().toISOString();
    addNote({
      kind: "comparison",
      text: `비교 제시: ${p.title} (${c.kind === "common" ? "공통" : "추가"}, ${c.order === "BA" ? "B 다음 A" : "A 다음 B"})\nA: ${p.a}\nB: ${p.b}`,
      generation: "generation-E4",
      evidence: "anticipated",
      contrastId: p.id,
    });
    renderSupport();
    notify("비교 제시 항목과 시점을 기록했습니다.");
  }
  switch (el.dataset.action) {
    case "previous": {
      const i = ALL_QUESTIONS.findIndex((q) => q.id === currentQuestion().id);
      if (i > 0) navigate(ALL_QUESTIONS[i - 1].id);
      break;
    }
    case "complete-question":
      statusQuestion("done");
      nextQuestion();
      break;
    case "question-status":
      showStatus();
      break;
    case "reset-question":
      delete session.questionStatus[currentQuestion().id];
      persist();
      renderNav();
      renderQuestion();
      break;
    case "event-note":
      showEvent();
      break;
    case "finish-session":
      showFinish();
      break;
    case "end-session":
      if (!activeRecording()) {
        toggleTimer(false);
        session.completed = true;
        persist(true);
        await showLibrary("exports");
        notify("세션을 종료했습니다. 녹음과 메모를 내려받아 주세요.");
      }
      break;
    case "new-session":
      if (!activeRecording()) {
        const fresh = newSession(state.sessions.length + 1);
        state.sessions.push(fresh);
        switchSession(fresh.id);
        showSetup();
      }
      break;
    case "import-session":
      $("#importFile")?.click();
      break;
  }
});
document.addEventListener("change", (event) => {
  const el = event.target;
  if (el.dataset.preflight) {
    session.preflight[el.dataset.preflight] = el.checked;
    persist();
  }
  if (el.dataset.closing) {
    session.closing[el.dataset.closing] = el.checked;
    persist();
  }
  if (el.dataset.contrast) {
    if (el.checked) {
      if (session.comparisons.length >= 3) {
        el.checked = false;
        notify("원문 가이드에 따라 비교 항목은 최대 3개까지 선택합니다.");
        return;
      }
      session.comparisons.push({ id: el.dataset.contrast, order: "AB", kind: "common" });
    } else session.comparisons = session.comparisons.filter((c) => c.id !== el.dataset.contrast);
    persist();
    renderSupport();
  }
  if (el.dataset.contrastOrder) {
    session.comparisons.find((c) => c.id === el.dataset.contrastOrder).order = el.value;
    persist();
  }
  if (el.dataset.contrastKind) {
    session.comparisons.find((c) => c.id === el.dataset.contrastKind).kind = el.value;
    persist();
  }
  if (el.id === "importFile") importSession(el.files[0]);
});
document.addEventListener("input", (event) => {
  if (event.target.hasAttribute("data-contrast-notes")) {
    session.contrastRecords.notes = event.target.value;
    persist();
  }
});
document.addEventListener("submit", async (event) => {
  const form = event.target;
  if (!["setupForm", "questionStatusForm", "eventForm", "recordConsentForm", "editNoteForm"].includes(form.id)) return;
  event.preventDefault();
  const data = new FormData(form);
  if (form.id === "setupForm") {
    for (const k of ["groupId", "title", "date", "facilitator", "observer", "version"]) session[k] = String(data.get(k) || "").trim();
    session.participants = [
      ...new Set(
        String(data.get("participants") || "")
          .split(/[,\n]/)
          .map((s) => s.trim())
          .filter(Boolean)
      ),
    ].slice(0, 100);
    persist(true);
    renderAll();
    closeModal();
    notify("세션 정보를 저장했습니다.");
  }
  if (form.id === "questionStatusForm") {
    const status = data.get("status"),
      reason = String(data.get("reason") || "").trim();
    if (["skipped", "na"].includes(status) && !reason) {
      notify("미실시 또는 해당 없음의 사유를 적어 주세요.", true);
      return;
    }
    statusQuestion(status, reason);
    closeModal();
    if (event.submitter?.value === "next") nextQuestion();
    else renderQuestion();
  }
  if (form.id === "eventForm") {
    addNote({
      ...form._anchor,
      kind: "observation",
      eventId: String(data.get("eventId")),
      participant: String(data.get("participant") || ""),
      observation: String(data.get("observation")),
      probe: String(data.get("probe") || ""),
      text: String(data.get("text") || "") || `관찰 사건 ${data.get("eventId")}`,
      evidence: "observed",
    });
    closeModal();
    notify("관찰 사건을 저장했습니다.");
  }
  if (form.id === "recordConsentForm") await startRecording();
  if (form.id === "editNoteForm") {
    const note = session.notes.find((n) => n.id === form.dataset.id);
    if (note) {
      for (const k of ["text", "participant", "generation", "evidence"]) note[k] = String(data.get(k) || "");
      note.editedAt = new Date().toISOString();
      persist(true);
      renderNotes();
      await showLibrary("notes");
    }
  }
});
$("#noteForm").addEventListener("submit", (event) => {
  event.preventDefault();
  captureDraft();
  const d = session.draft;
  if (!d.text.trim()) {
    notify("저장할 메모를 입력해 주세요.");
    $("#noteText").focus();
    return;
  }
  addNote({ ...d.anchor, text: d.text.trim(), participant: d.participant, generation: d.generation, evidence: d.evidence });
  session.draft = { text: "", participant: d.participant, generation: "", evidence: "", anchor: null };
  persist(true);
  renderDraft();
  notify("메모를 저장했습니다.");
});
for (const id of ["noteText", "noteParticipant", "noteGeneration", "noteEvidence"])
  $("#" + id).addEventListener(id === "noteText" ? "input" : "change", captureDraft);
$("#noteText").addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
    $("#noteForm").requestSubmit();
  }
});
$("#bookmarkButton").addEventListener("click", () => {
  addNote({ kind: "bookmark", text: "중요 지점", participant: $("#noteParticipant").value });
  notify("현재 질문과 시점을 표시했습니다. 보관함에서 메모를 덧붙일 수 있습니다.");
});
$("#setupButton").addEventListener("click", showSetup);
$("#helpButton").addEventListener("click", showHelp);
$("#libraryButton").addEventListener("click", () => showLibrary());
$("#allNotesButton").addEventListener("click", () => showLibrary("notes"));
$("#timerToggle").addEventListener("click", () => toggleTimer());
$("#closeModal").addEventListener("click", closeModal);
$("#menuButton").addEventListener("click", () => document.body.classList.toggle("nav-open"));
$("#modal").addEventListener("click", (e) => {
  if (e.target === $("#modal")) {
    const r = $("#modal").getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) closeModal();
  }
});
$("#modal").addEventListener("close", () => {
  if ($("#modal").open) return;
  audioPreview?.pause();
  audioPreview = null;
  for (const url of modalUrls) URL.revokeObjectURL(url);
  modalUrls = [];
});
$("#focusButton").addEventListener("click", () => {
  const on = document.body.classList.toggle("focus-mode");
  $("#focusButton").textContent = on ? "진행 화면으로" : "질문 크게 보기";
  $("#focusButton").setAttribute("aria-pressed", on);
});
$("#recordButton").addEventListener("click", () => (activeRecording() ? stopRecording() : showRecordConsent()));
$("#recordPauseButton").addEventListener("click", async () => {
  try {
    await (recorder.status === "paused" ? recorder.resume() : recorder.pause());
    renderRecorder();
  } catch (error) {
    notify(error.message, true);
  }
});
$("#micTestButton").addEventListener("click", toggleMicTest);
$("#waveform").innerHTML = Array.from({ length: 23 }, (_, i) => `<i style="--bar:${i % 7}"></i>`).join("");
recorder.addEventListener("statechange", () => {
  if (appReady) renderRecorder();
});
recorder.addEventListener("error", (e) => {
  notify(e.detail?.message || "녹음 오류가 발생했습니다.", true);
  renderRecorder();
});
recorder.addEventListener("level", (e) => {
  const level = Number(e.detail?.level) || 0;
  $$("#waveform i").forEach((bar, i) => {
    bar.style.transform = `scaleY(${Math.max(0.1, Math.min(1, 0.1 + level * (1.2 + Math.sin(i * 1.9 + Date.now() / 200) * 0.7)))})`;
  });
});
function renderAudioWarning() {
  const warning = $("#audioWarning");
  warning.hidden = unsafeAudio.size === 0;
  warning.querySelector("span").textContent = `기기에 저장하지 못한 녹음 ${unsafeAudio.size}개가 있습니다. 이 탭을 닫기 전에 파일을 내려받아 주세요.`;
}
recorder.addEventListener("saved", async (event) => {
  const meta = event.detail;
  if (!meta?.id) return;
  const owner = state.sessions.find((s) => s.id === meta.sessionId);
  if (owner && !owner.timeline.some((e) => e.type === "recording-stop" && e.recordingId === meta.id))
    owner.timeline.push({
      type: "recording-stop",
      recordingId: meta.id,
      audioSeconds: meta.duration,
      sessionSeconds: Math.floor((owner.id === session.id ? elapsedMs() : owner.elapsedMs) / 1000),
      createdAt: meta.endedAt || new Date().toISOString(),
      interrupted: !!meta.interrupted,
    });
  persist(true);
  if (meta.needsDownload || meta.persisted === false) {
    unsafeAudio.set(meta.id, meta.sessionId);
    renderAudioWarning();
    notify("녹음을 기기에 저장하지 못했습니다. 이 탭을 닫기 전에 녹음 파일을 다운로드해 주세요.", true);
    if (!autoDownloadAttempts.has(meta.id)) {
      autoDownloadAttempts.add(meta.id);
      try {
        const blob = await recorder.getRecordingBlob(meta.id);
        if (blob?.size)
          download(blob, `${safeFilename(owner?.groupId)}_복구_${meta.id.slice(0, 8)}.${meta.extension || recordingExtension(meta.mimeType)}`);
      } catch (error) {
        notify(error.message, true);
      }
    }
  }
});
$("#audioWarningButton").addEventListener("click", async () => {
  const first = unsafeAudio.entries().next().value;
  if (first) {
    if (session.id !== first[1] && !activeRecording()) switchSession(first[1]);
    await showLibrary("recordings");
  }
});
window.addEventListener("beforeunload", (event) => {
  persist(true);
  if (activeRecording() || !storageHealthy || unsafeAudio.size) {
    event.preventDefault();
    event.returnValue = "";
  }
});
window.addEventListener("pagehide", () => {
  checkpointSection();
  persist(true);
});
window.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") {
    checkpointSection();
    persist(true);
  }
});
setInterval(() => {
  renderClock();
  if (++tickCount % 5 === 0 && timerStartedAt) {
    checkpointSection();
    persist(true);
  }
}, 1000);
// Keep initialization inside an async function for the host site's JS minifier.
async function initializeWorkspace() {
  canEdit = await claimWorkspace();
  appReady = true;
  renderAll();
  if (!canEdit) {
    readOnlyNotice();
  } else if (!storageHealthy) notify("기기 저장 데이터를 읽지 못했습니다. 브라우저 저장 권한을 확인해 주세요.", true);
  else persist(true);
}
initializeWorkspace().catch(() => {
  notify("앱을 시작하지 못했습니다. 페이지를 새로고침하거나 다른 브라우저에서 다시 열어 주세요.", true);
});

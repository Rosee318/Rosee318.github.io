/**
 * Focus Room — private Google Drive → transcription → review Sheet → XLSX.
 * Install in an owner-controlled standalone Google Apps Script project.
 * No API keys or recordings are sent to the public website or its repository.
 * PUBLIC ENTRY POINTS: setupWorkspace, scanDriveFolder, exportReviewXlsx,
 * retryRequestedFiles, installProcessingTrigger, removeProcessingTrigger.
 * Run setupWorkspace explicitly. It never installs a trigger or changes sharing.
 */
var FGI_DEFAULTS = Object.freeze({
  FOLDER_ID: "1VvHhAIur_CL-SJ3LOTCmO4R2JTdCZxVC",
  RAW_FOLDER_ID: "1WH5-p21VEIy2U7iCX0vTw7nRhKgiIm5P",
  TRANSCRIPTS_FOLDER_ID: "1wFlon4A57Mrw-w9TZgcfKsZ2MAh6H8fk",
  EXPORTS_FOLDER_ID: "1gaKU3bZeQQszfAY2GVaaJxKw0XjzoYZI",
  TRANSCRIPTION_MODEL: "gpt-transcribe",
  TRANSCRIPTION_LANGUAGE: "ko",
  MAX_FILES_PER_RUN: 1,
  MAX_RUN_MS: 240000,
  MIN_FILE_AGE_SECONDS: 30,
  MAX_ATTEMPTS: 3,
  MAX_AUDIO_BYTES: 25000000,
  AUTO_EXPORT_XLSX: "true"
});
var FGI_REGISTRY_FIELDS = [
  "jobKey", "fileId", "fileName", "checksum", "size", "modifiedAt", "status", "attempts",
  "createdAt", "updatedAt", "startedAt", "nextRetryAt", "rawJsonFileId", "sentenceCount",
  "errorCode", "message", "clientRequestId", "apiRequestId", "model", "groupId", "mcId", "metadataFileId"
];
var FGI_REGISTRY_HEADERS = [
  "작업키", "Drive 파일 ID", "녹음 파일명", "MD5", "파일 바이트", "파일 변경 시각", "처리 상태", "요청 횟수",
  "발견 시각", "갱신 시각", "요청 시작 시각", "다음 재시도 시각", "원본 JSON 파일 ID", "문장 행 수",
  "오류 코드", "처리 안내", "클라이언트 요청 ID", "API 요청 ID", "모델", "그룹 ID", "MC ID", "메타데이터 파일 ID"
];
var FGI_SENTENCE_HEADERS = [
  "행 ID", "녹음 파일명", "그룹 ID", "MC ID", "문장 번호", "긴 문장 조각", "자동 전사 원문", "검토 수정문",
  "화자 (수동)", "원본 구간 시작 초", "원본 구간 종료 초", "시간 정밀도", "검토 상태", "검토 메모",
  "원본 녹음 URL", "원본 JSON URL", "문자 시작 (UTF-16)", "문자 끝 (UTF-16)", "전사 시각", "모델", "원본 구간 ID", "작업키"
];
var FGI_AUDIO_EXTENSIONS = /\.(flac|mp3|mp4|mpeg|mpga|m4a|ogg|wav|webm)$/i;
var FGI_XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

function setupWorkspace() {
  return withWorkspaceLock_(function () {
    var ws = ensureWorkspace_();
    var result = publicWorkspace_(ws);
    console.log(JSON.stringify(result));
    return result;
  });
}

/** One execution processes at most MAX_FILES_PER_RUN; no recursive trigger creation. */
function scanDriveFolder() {
  return withWorkspaceLock_(function () {
    var ws = ensureWorkspace_();
    var registry = loadRegistry_(ws.registry);
    var run = { runId: Utilities.getUuid(), started: Date.now(), handled: 0, completed: 0, skipped: 0, states: {}, errors: [] };
    var iterator = resumeIterator_(ws);
    while (iterator.hasNext()) {
      if (run.handled >= ws.settings.maxFiles || Date.now() - run.started >= ws.settings.maxRunMs) break;
      var file = iterator.next();
      if (!isAudioCandidate_(file)) { run.skipped += 1; continue; }
      if (Date.now() - file.getLastUpdated().getTime() < ws.settings.minFileAgeMs) { run.skipped += 1; continue; }
      try {
        var outcome = processFile_(file, ws, registry, run);
        if (outcome.handled) run.handled += 1;
        else run.skipped += 1;
        if (outcome.status === "completed" && outcome.handled) run.completed += 1;
        run.states[outcome.status] = (run.states[outcome.status] || 0) + 1;
      } catch (error) {
        run.handled += 1;
        run.errors.push({ fileId: file.getId(), message: redactError_(error) });
      }
    }
    saveIterator_(iterator, ws);
    var result = { runId: run.runId, handled: run.handled, completed: run.completed, skipped: run.skipped, states: run.states, errors: run.errors, spreadsheetUrl: ws.spreadsheet.getUrl() };
    if (run.completed > 0 && ws.settings.autoExport && Date.now() - run.started < ws.settings.maxRunMs) {
      try { result.export = exportXlsx_(ws); }
      catch (error) { result.exportError = redactError_(error); PropertiesService.getScriptProperties().setProperty("LAST_EXPORT_ERROR", result.exportError); }
    }
    var brief = { runId:result.runId,handled:result.handled,completed:result.completed,skipped:result.skipped,states:result.states,errors:result.errors.slice(0,2).map(function(item){return {fileId:item.fileId,message:item.message.slice(0,400)};}),spreadsheetUrl:result.spreadsheetUrl,export:result.export||null,exportError:result.exportError||"" };
    PropertiesService.getScriptProperties().setProperty("LAST_RUN_SUMMARY", JSON.stringify(brief));
    console.log(JSON.stringify(result));
    return result;
  });
}

/** Manual export includes reviewers' current edits; prior Excel snapshots are retained. */
function exportReviewXlsx() {
  return withWorkspaceLock_(function () {
    var result = exportXlsx_(ensureWorkspace_());
    console.log(JSON.stringify(result));
    return result;
  });
}

/**
 * Explicit retry of uncertain/failed files. Set RETRY_FILE_IDS to comma-separated
 * Drive IDs in Script Properties first. An uncertain retry may incur another API charge.
 * Completed work is never re-transcribed by this command.
 */
function retryRequestedFiles() {
  return withWorkspaceLock_(function () {
    var props = PropertiesService.getScriptProperties();
    var ids = String(props.getProperty("RETRY_FILE_IDS") || "").split(/[\s,]+/).filter(Boolean);
    if (!ids.length) throw new Error("Script Properties의 RETRY_FILE_IDS에 재시도할 Drive 파일 ID를 입력하세요.");
    var ws = ensureWorkspace_(), registry = loadRegistry_(ws.registry), count = 0;
    Object.keys(registry.byKey).forEach(function (key) {
      var record = registry.byKey[key];
      if (ids.indexOf(record.fileId) < 0 || record.status === "completed") return;
      if (record.status === "needsSplit" || record.status === "unsupported") return;
      record.status = "queued";
      record.attempts = 0;
      record.nextRetryAt = "";
      record.message = "관리자가 명시적으로 재시도를 요청했습니다. 불확실한 이전 요청은 중복 과금 가능성이 있습니다.";
      record.errorCode = "";
      saveRecord_(ws.registry, record, registry);
      count += 1;
    });
    props.deleteProperty("RETRY_FILE_IDS");
    props.deleteProperty("SCAN_CONTINUATION_TOKEN");
    props.deleteProperty("SCAN_CONTINUATION_FOLDER");
    return { requeued: count, nextStep: "scanDriveFolder 실행" };
  });
}

/** Optional, explicit installation. Requires ENABLE_AUTO_PROCESSING=true in Script Properties. */
function installProcessingTrigger() {
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty("ENABLE_AUTO_PROCESSING") !== "true") throw new Error("자동 처리를 켜려면 ENABLE_AUTO_PROCESSING을 true로 설정한 후 이 함수를 직접 실행하세요.");
  setupWorkspace();
  if (!props.getProperty("OPENAI_API_KEY")) throw new Error("OPENAI_API_KEY를 Script Properties에 먼저 입력하세요.");
  var existing = ScriptApp.getProjectTriggers().filter(function (trigger) { return trigger.getHandlerFunction() === "scanDriveFolder"; });
  if (existing.length) return { installed: true, existing: true, count: existing.length };
  var trigger = ScriptApp.newTrigger("scanDriveFolder").timeBased().everyMinutes(5).create();
  return { installed: true, triggerId: trigger.getUniqueId(), intervalMinutes: 5 };
}

function removeProcessingTrigger() {
  var removed = 0;
  ScriptApp.getProjectTriggers().forEach(function (trigger) {
    if (trigger.getHandlerFunction() === "scanDriveFolder") { ScriptApp.deleteTrigger(trigger); removed += 1; }
  });
  PropertiesService.getScriptProperties().setProperty("ENABLE_AUTO_PROCESSING", "false");
  return { removed: removed };
}

function withWorkspaceLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return { busy: true, message: "다른 실행이 처리 중입니다. 다음 실행에서 계속합니다." };
  try { return fn(); } finally { lock.releaseLock(); }
}

function readSettings_() {
  var properties = PropertiesService.getScriptProperties().getProperties();
  function read(name) { return properties[name] || FGI_DEFAULTS[name]; }
  function bounded(name, min, max) { return Math.min(max, Math.max(min, Number(read(name)) || FGI_DEFAULTS[name])); }
  return {
    rootId: read("FOLDER_ID"), rawId: read("RAW_FOLDER_ID"), transcriptsId: read("TRANSCRIPTS_FOLDER_ID"), exportsId: read("EXPORTS_FOLDER_ID"),
    spreadsheetId: properties.REVIEW_SPREADSHEET_ID || "", model: String(read("TRANSCRIPTION_MODEL")), language: String(read("TRANSCRIPTION_LANGUAGE") || ""),
    maxFiles: bounded("MAX_FILES_PER_RUN",1,5), maxRunMs: bounded("MAX_RUN_MS",30000,270000),
    minFileAgeMs: bounded("MIN_FILE_AGE_SECONDS",0,300) * 1000, maxAttempts: bounded("MAX_ATTEMPTS",1,5),
    maxAudioBytes: Math.min(25000000, Number(read("MAX_AUDIO_BYTES")) || 25000000), autoExport: String(read("AUTO_EXPORT_XLSX")) === "true"
  };
}

function ensureWorkspace_() {
  var settings = readSettings_(), props = PropertiesService.getScriptProperties();
  var root = DriveApp.getFolderById(settings.rootId);
  var raw = configuredFolder_(root, settings.rawId, "01_recordings", "RAW_FOLDER_ID");
  var transcripts = configuredFolder_(root, settings.transcriptsId, "02_transcripts", "TRANSCRIPTS_FOLDER_ID");
  var exports = configuredFolder_(root, settings.exportsId, "03_exports", "EXPORTS_FOLDER_ID");
  var spreadsheet;
  if (settings.spreadsheetId) spreadsheet = SpreadsheetApp.openById(settings.spreadsheetId);
  else {
    var matches = root.getFilesByName("FGI_문장별_전사_검토"), found = [];
    while (matches.hasNext()) { var candidate = matches.next(); if (candidate.getMimeType() === MimeType.GOOGLE_SHEETS) found.push(candidate); }
    if (found.length > 1) throw new Error("동일한 이름의 검토 시트가 여러 개입니다. REVIEW_SPREADSHEET_ID를 지정하세요.");
    spreadsheet = found.length ? SpreadsheetApp.openById(found[0].getId()) : SpreadsheetApp.create("FGI_문장별_전사_검토");
    props.setProperty("REVIEW_SPREADSHEET_ID", spreadsheet.getId());
    if (!found.length) {
      DriveApp.getFileById(spreadsheet.getId()).moveTo(root);
      var defaultSheet=spreadsheet.getSheets()[0];
      if(defaultSheet&&defaultSheet.getLastRow()===0)defaultSheet.setName("문장별 전사");
    }
  }
  var sentences = ensureSheet_(spreadsheet,"문장별 전사",FGI_SENTENCE_HEADERS);
  var registry = ensureSheet_(spreadsheet,"처리현황",FGI_REGISTRY_HEADERS);
  ensureReadmeSheet_(spreadsheet);
  return { settings: settings, root: root, raw: raw, transcripts: transcripts, exports: exports, spreadsheet: spreadsheet, sentences: sentences, registry: registry };
}

function configuredFolder_(root, id, name, property) {
  if (id) return DriveApp.getFolderById(id);
  var matches = root.getFoldersByName(name), found = [];
  while (matches.hasNext()) found.push(matches.next());
  if (found.length > 1) throw new Error(name + " 폴더가 여러 개입니다. " + property + "를 지정하세요.");
  var folder = found[0] || root.createFolder(name);
  PropertiesService.getScriptProperties().setProperty(property, folder.getId());
  return folder;
}

function ensureSheet_(spreadsheet, name, headers) {
  var sheet = spreadsheet.getSheetByName(name) || spreadsheet.insertSheet(name);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1,1,1,headers.length).setValues([headers]).setBackground("#19345b").setFontColor("#ffffff").setFontWeight("bold");
    sheet.setFrozenRows(1);
    sheet.setColumnWidths(1,headers.length,140);
    if (name === "문장별 전사") { sheet.setColumnWidths(7,2,420); sheet.setColumnWidth(14,280); }
  } else {
    var existing = sheet.getRange(1,1,1,headers.length).getValues()[0];
    if (existing.join("\u001f") !== headers.join("\u001f")) throw new Error(name + "의 헤더가 예상 구조와 다릅니다. 기존 자료를 덮어쓰지 않았습니다.");
  }
  return sheet;
}

function ensureReadmeSheet_(spreadsheet) {
  if (spreadsheet.getSheetByName("사용 안내")) return;
  var sheet = spreadsheet.insertSheet("사용 안내");
  var rows = [
    ["Focus Room 문장별 전사", "자동 전사 결과는 연구자가 원본 음성과 대조하여 검토합니다."],
    ["원본 보존", "원본 녹음은 녹음 폴더에, API 응답 전체는 JSON 폴더에 보관됩니다."],
    ["편집할 열", "문장별 전사의 검토 수정문, 화자(수동), 검토 상태, 검토 메모를 편집하세요. 재실행은 기존 행을 덮어쓰지 않습니다."],
    ["화자와 시각", "현재 기본 모델은 화자·타임스탬프를 반환하지 않습니다. 해당 값은 비어 있으며 추정하지 않습니다."],
    ["문장 분리", "문장 경계 기준으로 분리합니다. 구두점이 없는 끝부분과 매우 긴 문장은 추가 검토 대상으로 표시합니다."],
    ["큰 파일", "25,000,000바이트를 넘는 녹음은 needsSplit으로 남고 전송하지 않습니다. 독립 재생 가능한 파일로 나누어 업로드하세요."],
    ["uncertain", "요청의 처리 여부를 확인할 수 없습니다. 자동 재전송하지 않습니다. API 사용내역과 JSON 파일을 확인한 후 명시적으로 재시도하세요."],
    ["엑셀", "exportReviewXlsx 실행은 현재 검토 수정문을 포함한 진짜 .xlsx 스냅샷을 내보냅니다. 기존 엑셀은 유지됩니다."],
    ["수집 폴더", "MC에게 녹음 폴더 편집 권한을 별도로 부여하세요. 이 스크립트는 공유 범위를 바꾸지 않습니다."],
    ["출력 제외", "JSON 백업 파일, 메타데이터 sidecar, 일반 문서는 전사 대상으로 처리하지 않습니다."]
  ];
  sheet.getRange(1,1,rows.length,2).setValues(rows).setWrap(true);
  sheet.setColumnWidth(1,160);sheet.setColumnWidth(2,700);
  sheet.getRange(1,1,1,2).setBackground("#19345b").setFontColor("#ffffff").setFontWeight("bold");
}

function publicWorkspace_(ws) {
  return { rootFolderUrl: ws.root.getUrl(), recordingsFolderUrl: ws.raw.getUrl(), transcriptsFolderUrl: ws.transcripts.getUrl(), exportsFolderUrl: ws.exports.getUrl(), spreadsheetUrl: ws.spreadsheet.getUrl(), model: ws.settings.model, apiKeyConfigured: Boolean(PropertiesService.getScriptProperties().getProperty("OPENAI_API_KEY")), triggerInstalled: ScriptApp.getProjectTriggers().some(function(t){return t.getHandlerFunction()==="scanDriveFolder";}) };
}

function resumeIterator_(ws) {
  var props = PropertiesService.getScriptProperties(), token = props.getProperty("SCAN_CONTINUATION_TOKEN");
  if (token && props.getProperty("SCAN_CONTINUATION_FOLDER") === ws.raw.getId()) {
    try { return DriveApp.continueFileIterator(token); } catch (error) { props.deleteProperty("SCAN_CONTINUATION_TOKEN"); }
  }
  return ws.raw.getFiles();
}

function saveIterator_(iterator, ws) {
  var props = PropertiesService.getScriptProperties();
  if (iterator.hasNext()) props.setProperties({ SCAN_CONTINUATION_TOKEN: iterator.getContinuationToken(), SCAN_CONTINUATION_FOLDER: ws.raw.getId() });
  else { props.deleteProperty("SCAN_CONTINUATION_TOKEN"); props.deleteProperty("SCAN_CONTINUATION_FOLDER"); }
}

function isAudioCandidate_(file) {
  return FGI_AUDIO_EXTENSIONS.test(file.getName()) || /^audio\//.test(file.getMimeType());
}

function loadRegistry_(sheet) {
  var data = sheet.getDataRange().getValues(), registry = { byKey: {}, byFile: {} };
  for (var index=1;index<data.length;index+=1) {
    var record = { _row:index+1 };
    FGI_REGISTRY_FIELDS.forEach(function(key,column){record[key]=data[index][column];});
    if (!record.jobKey) continue;
    registry.byKey[record.jobKey]=record;
    var previous=registry.byFile[record.fileId];
    if(!previous || String(previous.updatedAt)<=String(record.updatedAt)) registry.byFile[record.fileId]=record;
  }
  return registry;
}

function saveRecord_(sheet, record, registry) {
  record.updatedAt = new Date().toISOString();
  if(!record._row)record._row=sheet.getLastRow()+1;
  var values=FGI_REGISTRY_FIELDS.map(function(key){return safeCell_(record[key]);});
  sheet.getRange(record._row,1,1,values.length).setNumberFormat("@").setValues([values]);
  SpreadsheetApp.flush();
  registry.byKey[record.jobKey]=record;
  registry.byFile[record.fileId]=record;
}

function recordFor_(description, checksum, metadata) {
  return { jobKey:description.fileId+":"+(checksum||"metadata:"+description.size+":"+description.modifiedAt), fileId:description.fileId, fileName:description.fileName, checksum:checksum||"", size:description.size, modifiedAt:description.modifiedAt, status:"queued",attempts:0,createdAt:new Date().toISOString(),updatedAt:"",startedAt:"",nextRetryAt:"",rawJsonFileId:"",sentenceCount:0,errorCode:"",message:"",clientRequestId:"",apiRequestId:"",model:"",groupId:metadata.groupId||"",mcId:metadata.mcId||"",metadataFileId:metadata.fileId||"" };
}

function processFile_(file, ws, registry, run) {
  var description = { fileId:file.getId(),fileName:file.getName(),size:file.getSize(),modifiedAt:file.getLastUpdated().toISOString() };
  var previous = registry.byFile[description.fileId];
  var sameSnapshot = previous && Number(previous.size)===description.size && previous.modifiedAt===description.modifiedAt;
  var keyConfigured = Boolean(PropertiesService.getScriptProperties().getProperty("OPENAI_API_KEY"));
  if(sameSnapshot && ["processing","uncertain","transcribed","rowsPending"].indexOf(previous.status)>=0) {
    var recovered = findRawTranscript_(previous,ws);
    if(recovered) { finalizeTranscript_(previous,recovered,ws,registry);return {handled:true,status:previous.status}; }
    if(previous.status!=="uncertain") { previous.status="uncertain";previous.errorCode="PREVIOUS_EXECUTION_INTERRUPTED";previous.message="이전 요청 결과를 확인할 수 없습니다. 원본 JSON/API 사용내역을 확인한 뒤 관리자 재시도가 필요합니다.";saveRecord_(ws.registry,previous,registry); }
    return {handled:false,status:"uncertain"};
  }
  if(sameSnapshot && shouldSkip_(previous,keyConfigured,Date.now())) return {handled:false,status:previous.status};
  var metadata=readSidecar_(file,ws.raw);
  if(!FGI_AUDIO_EXTENSIONS.test(description.fileName) || description.size>ws.settings.maxAudioBytes || description.size<=0) {
    var rejected=previous&&sameSnapshot?previous:recordFor_(description,"",metadata);
    rejected.status=description.size>ws.settings.maxAudioBytes?"needsSplit":!FGI_AUDIO_EXTENSIONS.test(description.fileName)?"unsupported":"emptyFile";
    rejected.message=rejected.status==="needsSplit"?"25,000,000바이트 이하의 독립 재생 가능한 파일로 분할 후 새 파일로 업로드하세요. 원본은 보존됩니다.":rejected.status==="unsupported"?"지원 형식: flac, mp3, mp4, mpeg, mpga, m4a, ogg, wav, webm. 확장자만 바꾸지 마세요.":"빈 파일은 전송하지 않았습니다.";
    saveRecord_(ws.registry,rejected,registry);return {handled:true,status:rejected.status};
  }
  var blob=file.getBlob().setName(description.fileName);
  var checksum=hexDigest_(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5,blob.getBytes()));
  var key=description.fileId+":"+checksum;
  var record=registry.byKey[key]||recordFor_(description,checksum,metadata);
  record.modifiedAt=description.modifiedAt;record.fileName=description.fileName;
  if(record.status==="completed"){saveRecord_(ws.registry,record,registry);return {handled:false,status:"completed"};}
  if(["processing","uncertain","transcribed","rowsPending"].indexOf(record.status)>=0){
    var existingRaw=findRawTranscript_(record,ws);
    if(existingRaw){finalizeTranscript_(record,existingRaw,ws,registry);return {handled:true,status:record.status};}
    record.status="uncertain";record.message="이 파일의 이전 요청 결과가 불확실합니다. 자동 재전송하지 않았습니다.";saveRecord_(ws.registry,record,registry);return {handled:false,status:"uncertain"};
  }
  if(shouldSkip_(record,keyConfigured,Date.now()))return {handled:false,status:record.status};
  var raw = findRawTranscript_(record,ws);
  if(raw){finalizeTranscript_(record,raw,ws,registry);return {handled:true,status:record.status};}
  var reused=reuseIdenticalTranscript_(record,metadata,ws,registry);
  if(reused){record.model=ws.settings.model;record.rawJsonFileId=reused.file.getId();finalizeTranscript_(record,reused,ws,registry);return {handled:true,status:record.status};}
  if(!keyConfigured){record.status="awaitingKey";record.message="관리자가 Script Properties에 OPENAI_API_KEY를 설정해야 합니다. 아직 음성을 외부로 전송하지 않았습니다.";saveRecord_(ws.registry,record,registry);return {handled:true,status:"awaitingKey"};}
  record.status="processing";record.attempts=Number(record.attempts||0)+1;record.startedAt=new Date().toISOString();record.clientRequestId=Utilities.getUuid();record.model=ws.settings.model;record.message="전사 요청 중";record.errorCode="";
  saveRecord_(ws.registry,record,registry);
  var response;
  try { response=transcribeAudio_(blob,ws.settings,record.clientRequestId); }
  catch(error){record.status="uncertain";record.errorCode="TRANSPORT_UNCERTAIN";record.message="전송/응답 중 중단되어 처리 여부를 확인할 수 없습니다. 자동 재전송하지 않습니다. "+redactError_(error);saveRecord_(ws.registry,record,registry);return {handled:true,status:record.status};}
  var http=response.getResponseCode();
  record.apiRequestId=headerValue_(response.getAllHeaders(),"x-request-id")||"";
  if(http<200||http>=300){
    var apiError=parseApiError_(response.getContentText());
    var retryable=http===429 || http>=500;
    record.status=http===408?"uncertain":retryable&&record.attempts<ws.settings.maxAttempts?"retry":"failed";
    record.errorCode="HTTP_"+http;
    record.message=apiError;
    if(record.status==="retry")record.nextRetryAt=new Date(Date.now()+retryDelayMs_(response,record.attempts)).toISOString();
    saveRecord_(ws.registry,record,registry);return {handled:true,status:record.status};
  }
  try {
    var responseText=response.getContentText(),payload=null,parseError="";
    try{payload=JSON.parse(responseText);}catch(error){parseError="응답이 JSON으로 해석되지 않습니다.";}
    var envelope={schema:"focus-room-drive-transcript/v1",jobKey:record.jobKey,fileId:record.fileId,fileName:record.fileName,checksum:record.checksum,size:record.size,transcribedAt:new Date().toISOString(),model:record.model,language:ws.settings.language,groupId:record.groupId,mcId:record.mcId,sourceMetadata:metadata.sourceMetadata||{},clientRequestId:record.clientRequestId,apiRequestId:record.apiRequestId,responseText:responseText,response:payload,parseError:parseError};
    var saved=saveRawTranscript_(record,envelope,ws);
    record.rawJsonFileId=saved.file.getId();record.status="transcribed";record.message="원본 전사 JSON 저장 완료";saveRecord_(ws.registry,record,registry);
    finalizeTranscript_(record,saved,ws,registry);
    return {handled:true,status:record.status};
  } catch(error) {
    record.status=record.rawJsonFileId?"rowsPending":"uncertain";record.errorCode="PERSIST_OR_PARSE_ERROR";record.message="API 응답 후 저장/행 생성 오류입니다. 보존된 JSON을 먼저 확인하며 자동 API 재전송하지 않습니다. "+redactError_(error);saveRecord_(ws.registry,record,registry);return {handled:true,status:record.status};
  }
}

function shouldSkip_(record,keyConfigured,now) {
  if(["completed","needsSplit","unsupported","emptyFile","failed","uncertain","invalidResponse"].indexOf(record.status)>=0)return true;
  if(record.status==="awaitingKey"&&!keyConfigured)return true;
  if(record.status==="retry"&&record.nextRetryAt&&new Date(record.nextRetryAt).getTime()>now)return true;
  return false;
}

function transcribeAudio_(blob,settings,clientRequestId) {
  var key=PropertiesService.getScriptProperties().getProperty("OPENAI_API_KEY");
  if(!key)throw new Error("OPENAI_API_KEY가 없습니다.");
  var payload={file:blob,model:settings.model,response_format:"json"};
  if(settings.language)payload["languages[]"]=settings.language;
  // Let UrlFetchApp build the multipart boundary. No hardcoded contentType.
  return UrlFetchApp.fetch("https://api.openai.com/v1/audio/transcriptions",{method:"post",headers:{Authorization:"Bearer "+key,"X-Client-Request-Id":clientRequestId},payload:payload,muteHttpExceptions:true,followRedirects:false});
}

function readSidecar_(file,folder) {
  var name=file.getName().replace(/\.[^.]+$/,"")+".metadata.json",iterator=folder.getFilesByName(name);
  if(!iterator.hasNext())return {};
  var sidecar=iterator.next();
  if(iterator.hasNext()||sidecar.getSize()>100000)return {};
  try {
    var source=JSON.parse(sidecar.getBlob().getDataAsString("UTF-8"));
    var session=source.session&&typeof source.session==="object"?source.session:{};
    var provenance={};
    ["sessionId","recordingId","sourceFilename","sourceFileName","sourceName","sourceLastModified"].forEach(function(key){if(typeof source[key]==="string")provenance[key]=source[key].slice(0,500);});
    ["partIndex","partCount","startSeconds","endSeconds","sourceSize","sourceLastModified"].forEach(function(key){if(typeof source[key]==="number"&&Number.isFinite(source[key])&&source[key]>=0)provenance[key]=source[key];});
    if(source.source&&typeof source.source==="object"){provenance.source={};["name","filename"].forEach(function(key){if(typeof source.source[key]==="string")provenance.source[key]=source.source[key].slice(0,500);});["size","lastModified"].forEach(function(key){if(typeof source.source[key]==="number"&&Number.isFinite(source.source[key])&&source.source[key]>=0)provenance.source[key]=source.source[key];});}
    provenance.groupId=boundedString_(source.groupId||session.groupId,100);provenance.mcId=boundedString_(source.mcId||source.moderatorId||session.facilitator,100);
    return {groupId:provenance.groupId,mcId:provenance.mcId,fileId:sidecar.getId(),sourceMetadata:provenance};
  }catch(error){return {};}
}

function transcriptFileName_(record){return "transcript_"+hexDigest_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,record.jobKey,Utilities.Charset.UTF_8))+".json";}

function findRawTranscript_(record,ws) {
  var files=[];
  if(record.rawJsonFileId){try{files.push(DriveApp.getFileById(record.rawJsonFileId));}catch(error){}}
  var iterator=ws.transcripts.getFilesByName(transcriptFileName_(record));
  while(iterator.hasNext())files.push(iterator.next());
  for(var index=0;index<files.length;index+=1){
    try{var envelope=JSON.parse(files[index].getBlob().getDataAsString("UTF-8"));if(envelope.schema==="focus-room-drive-transcript/v1"&&envelope.jobKey===record.jobKey&&(envelope.response||typeof envelope.responseText==="string")){return {file:files[index],envelope:envelope};}}catch(error){}
  }
  return null;
}

function saveRawTranscript_(record,envelope,ws) {
  var existing=findRawTranscript_(record,ws);if(existing)return existing;
  var blob=Utilities.newBlob(JSON.stringify(envelope,null,2),"application/json",transcriptFileName_(record));
  return {file:ws.transcripts.createFile(blob),envelope:envelope};
}

/** Reuse only a verified completed response with identical bytes, model and language. */
function reuseIdenticalTranscript_(record,metadata,ws,registry) {
  var keys=Object.keys(registry.byKey);
  for(var index=0;index<keys.length;index+=1){
    var candidate=registry.byKey[keys[index]];
    if(candidate.jobKey===record.jobKey||candidate.status!=="completed"||candidate.checksum!==record.checksum||Number(candidate.size)!==Number(record.size)||candidate.model!==ws.settings.model)continue;
    var original=findRawTranscript_(candidate,ws);
    if(!original||original.envelope.language!==ws.settings.language)continue;
    try{normalizeTranscription(original.envelope.response,{model:ws.settings.model});}catch(error){continue;}
    var envelope={schema:"focus-room-drive-transcript/v1",jobKey:record.jobKey,fileId:record.fileId,fileName:record.fileName,checksum:record.checksum,size:record.size,transcribedAt:original.envelope.transcribedAt,model:ws.settings.model,language:ws.settings.language,groupId:record.groupId,mcId:record.mcId,sourceMetadata:metadata.sourceMetadata||{},clientRequestId:"",apiRequestId:original.envelope.apiRequestId||"",responseText:original.envelope.responseText||JSON.stringify(original.envelope.response),response:original.envelope.response,reusedAt:new Date().toISOString(),reusedFromJobKey:candidate.jobKey,reusedFromRawJsonFileId:original.file.getId()};
    return saveRawTranscript_(record,envelope,ws);
  }
  return null;
}

function finalizeTranscript_(record,raw,ws,registry) {
  var normalized;
  try{normalized=normalizeTranscription(raw.envelope.response,{model:raw.envelope.model});}
  catch(error){record.rawJsonFileId=raw.file.getId();record.status="invalidResponse";record.errorCode="INVALID_SUCCESS_RESPONSE";record.message="성공 응답 원문은 JSON 파일에 보존했지만 전사 구조를 해석할 수 없습니다. 자동 API 재요청하지 않습니다. "+redactError_(error);saveRecord_(ws.registry,record,registry);return;}
  var rows=splitSentenceRows(normalized,{locale:ws.settings.language||"ko"});
  var projection=projectSentenceRows_(record,raw,rows);
  var ids=new Set();
  if(ws.sentences.getLastRow()>1)ws.sentences.getRange(2,1,ws.sentences.getLastRow()-1,1).getValues().forEach(function(row){ids.add(String(row[0]));});
  var pending=projection.filter(function(row){return !ids.has(String(row[0]));});
  while(pending.length){
    var batch=pending.splice(0,200),start=ws.sentences.getLastRow()+1;
    var range=ws.sentences.getRange(start,1,batch.length,FGI_SENTENCE_HEADERS.length);
    range.setNumberFormat("@").setValues(batch.map(function(row){return row.map(safeCell_);})).setVerticalAlignment("top");
    ws.sentences.getRange(start,7,batch.length,2).setWrap(true);
    SpreadsheetApp.flush();
  }
  record.rawJsonFileId=raw.file.getId();record.status="completed";record.sentenceCount=projection.length;record.errorCode="";record.nextRetryAt="";
  record.message=projection.length?(raw.envelope.reusedFromJobKey?"동일 오디오·모델·언어의 기존 응답 재사용 (추가 API 요청 없음). ":"")+"전사 원문 저장 및 문장 행 반영 완료. 화자·시각은 제공된 값만 표시합니다.":"API가 빈 전사문을 반환했습니다. 원본 음성을 확인하세요.";
  saveRecord_(ws.registry,record,registry);
}

function projectSentenceRows_(record,raw,rows) {
  var output=[],hash=transcriptFileName_(record).replace(/^transcript_|\.json$/g,"");
  rows.forEach(function(row){
    var parts=excelTextParts_(row.rawText);
    parts.forEach(function(part,index){
      var warning=[];if(row.needsReview)warning.push("문장 경계 확인 필요");if(parts.length>1)warning.push("엑셀 셀 길이 제한에 따라 같은 문장을 "+parts.length+"개 조각으로 분리");
      output.push([hash+":"+row.order+":"+(index+1),record.fileName,record.groupId,record.mcId,row.order,parts.length>1?(index+1)+"/"+parts.length:"",part.text,"",row.speaker||"",row.start===null?"":row.start,row.end===null?"":row.end,row.timeGranularity==="segment"?"원본 구간 (문장별 정확한 시각 아님)":"제공되지 않음","미검토",warning.join(" / "),"https://drive.google.com/file/d/"+record.fileId+"/view",raw.file.getUrl(),row.charStart+part.start,row.charStart+part.end,raw.envelope.transcribedAt,raw.envelope.model,row.sourceSegmentId===null?row.segmentId:row.sourceSegmentId,record.jobKey]);
    });
  });
  return output;
}

function excelTextParts_(text) {
  var parts=[],start=0;
  while(start<text.length){var end=Math.min(start+30000,text.length);if(end<text.length&&/[\uD800-\uDBFF]/.test(text[end-1]))end-=1;parts.push({start:start,end:end,text:text.slice(start,end)});start=end;}
  return parts.length?parts:[{start:0,end:0,text:""}];
}

function exportXlsx_(ws) {
  SpreadsheetApp.flush();
  var url="https://www.googleapis.com/drive/v3/files/"+encodeURIComponent(ws.spreadsheet.getId())+"/export?mimeType="+encodeURIComponent(FGI_XLSX_MIME);
  var response=UrlFetchApp.fetch(url,{headers:{Authorization:"Bearer "+ScriptApp.getOAuthToken()},muteHttpExceptions:true});
  if(response.getResponseCode()!==200)throw new Error("엑셀 내보내기 실패 (HTTP "+response.getResponseCode()+"). Drive export는 결과 10MB 제한이 있습니다. "+parseApiError_(response.getContentText()));
  var blob=response.getBlob(),content=blob.getBytes();
  if(content.length<4||content[0]!==80||content[1]!==75)throw new Error("반환된 파일이 XLSX ZIP 형식이 아닙니다. 파일을 저장하지 않았습니다.");
  var stamp=Utilities.formatDate(new Date(),"Asia/Seoul","yyyyMMdd_HHmmss_SSS");
  var file=ws.exports.createFile(blob.setContentType(FGI_XLSX_MIME).setName("FGI_문장별전사_"+stamp+".xlsx"));
  PropertiesService.getScriptProperties().setProperties({LAST_EXPORT_FILE_ID:file.getId(),LAST_EXPORT_AT:new Date().toISOString(),LAST_EXPORT_ERROR:""});
  return {fileId:file.getId(),url:file.getUrl(),name:file.getName(),mimeType:FGI_XLSX_MIME};
}

function safeCell_(value) {
  if(value===null||value===undefined)return "";
  if(typeof value==="number"&&Number.isFinite(value))return value;
  var text=String(value);
  return /^[\s]*[=+@-]/.test(text)?"'"+text:text;
}
function boundedString_(value,length){return value===null||value===undefined?"":String(value).slice(0,length);}
function hexDigest_(bytes){return bytes.map(function(value){return ((value+256)%256).toString(16).padStart(2,"0");}).join("");}
function headerValue_(headers,name){var match=Object.keys(headers||{}).find(function(key){return key.toLowerCase()===name.toLowerCase();});return match?String(headers[match]):"";}
function retryDelayMs_(response,attempt){var retryAfter=Number(headerValue_(response.getAllHeaders(),"retry-after"));return Math.min(3600000,Math.max(60000,Number.isFinite(retryAfter)&&retryAfter>0?retryAfter*1000:Math.pow(2,attempt)*60000));}
function parseApiError_(text){try{var payload=JSON.parse(text);return redactError_(payload.error&&payload.error.message||"API 요청이 실패했습니다.");}catch(error){return "API 요청이 실패했습니다. 응답 본문은 로그에 노출하지 않습니다.";}}
function redactError_(error){var message=String(error&&error.message||error||"알 수 없는 오류");var key=PropertiesService.getScriptProperties().getProperty("OPENAI_API_KEY");if(key)message=message.split(key).join("[REDACTED]");return message.replace(/sk-[A-Za-z0-9_-]+/g,"[REDACTED]").slice(0,2000);}

// The lossless normalization and sentence splitter are copied below from lib/transcript.js.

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
function normalizeTranscription(payload, options = {}) {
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
function splitSentenceRows(payload, options = {}) {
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

# Focus Room · Google Drive 전사 연결

여러 MC가 지정한 Drive 폴더에 녹음을 올리면, 소유자의 Google Apps Script가 파일을 하나씩 전사하고 문장별 검토 시트와 실제 `.xlsx` 파일을 만듭니다. 이 폴더의 코드를 저장하는 것만으로 자동 처리가 시작되지는 않습니다. Google 계정의 최초 승인과 소유자의 OpenAI API 키 설정이 필요합니다.

## 준비된 폴더

| 용도               | 경로                                                                                             |
| ------------------ | ------------------------------------------------------------------------------------------------ |
| 전체 작업 폴더     | [Focus Room 작업 폴더](https://drive.google.com/drive/folders/1VvHhAIur_CL-SJ3LOTCmO4R2JTdCZxVC) |
| MC 녹음 업로드     | [녹음 폴더](https://drive.google.com/drive/folders/1WH5-p21VEIy2U7iCX0vTw7nRhKgiIm5P)            |
| API 전사 원문 JSON | [전사 원문 폴더](https://drive.google.com/drive/folders/1wFlon4A57Mrw-w9TZgcfKsZ2MAh6H8fk)       |
| Excel 결과         | [엑셀 폴더](https://drive.google.com/drive/folders/1gaKU3bZeQQszfAY2GVaaJxKw0XjzoYZI)            |

스크립트는 공유 범위를 바꾸지 않습니다. MC가 업로드하려면 해당 Google 계정에 녹음 폴더 편집 권한이 있어야 합니다. 공개 앱 링크와 Drive 파일 접근 권한은 별개입니다.

## 소유자의 최초 연결

1. [Google Apps Script](https://script.google.com/home)의 새 프로젝트를 만듭니다. `Code.gs`에 이 폴더의 [Code.gs](Code.gs) 전체를 넣습니다.
2. 프로젝트 설정에서 **appsscript.json 매니페스트 파일 표시**를 켜고 [appsscript.json](appsscript.json)의 내용을 적용합니다. 시간대는 `Asia/Seoul`, 런타임은 V8입니다.
3. 프로젝트 설정의 **스크립트 속성**에 `OPENAI_API_KEY`를 추가합니다. 값은 소유자가 자신의 OpenAI API 프로젝트에서 발급한 키로 입력합니다. 키를 GitHub, 브라우저 앱, 공유 문서 또는 채팅에 넣지 않습니다. 스크립트 편집자는 속성을 읽을 수 있으므로 프로젝트 편집 권한도 제한합니다.
4. 함수 선택에서 `setupWorkspace`를 실행하고 Google의 Drive·Sheets·외부 요청 권한을 승인합니다. 이 단계는 기존 폴더를 확인하고 `FGI_문장별_전사_검토` 시트를 처음 한 번 만듭니다. 녹음 전송이나 예약 실행은 하지 않습니다. 실행 로그에 키 값 없이 생성된 시트 링크가 표시됩니다.
5. 동의와 자료 전송 범위를 확인한 짧은 테스트 녹음을 녹음 폴더에 올립니다. `scanDriveFolder`를 직접 실행하고 검토 시트의 **처리현황**, **문장별 전사**, 전사 JSON, 엑셀 폴더를 확인합니다. 전사 대상 음성은 이 실행부터 OpenAI API로 전송됩니다.
6. 정기 처리가 필요하면 스크립트 속성 `ENABLE_AUTO_PROCESSING`을 `true`로 설정하고 `installProcessingTrigger`를 한 번 실행합니다. 5분마다 한 파일씩 처리합니다. 정기 실행을 끄려면 `removeProcessingTrigger`를 실행합니다.

이 방식은 편집기에서 실행되는 비공개 소유자 작업입니다. **익명 웹앱 배포나 공개 `doPost` 주소는 필요하지 않습니다.** Google 로그인·권한 승인과 API 키 설정이 끝나기 전에는 실제 자동 전사를 사용할 수 없습니다.

## 긴 녹음 준비

API에 보내는 한 파일은 **25,000,000바이트 이하**여야 합니다. 큰 파일은 `needsSplit`으로 기록하고 전송하지 않습니다. 75분짜리 파일 한 개는 Apps Script 실행시간 제한도 넘길 수 있으므로, [독립 재생 가능한 오디오 분할 도구](../tools/prepare_audio.py)로 약 10분씩 나눈 뒤 올릴 수 있습니다.

```bash
python3 prepare_audio.py /path/audio.webm --group FGI-001 --mc MC-01
```

스크립트가 생성한 오디오 조각과 같은 이름의 `.metadata.json` 파일을 함께 올립니다. 원본 장시간 녹음은 별도로 보관합니다. 바이트를 임의로 자르거나 MediaRecorder의 중간 청크를 그대로 파일로 올리면 정상 재생되는 오디오가 아닐 수 있습니다.

스캐너는 **녹음 폴더 바로 안의 파일**만 처리합니다. 하위 폴더는 재귀 검색하지 않습니다. 지원 확장자는 `flac`, `mp3`, `mp4`, `mpeg`, `mpga`, `m4a`, `ogg`, `wav`, `webm`입니다. 확장자만 바꾸는 변환은 지원하지 않습니다.

## 결과와 검토

**문장별 전사**에는 파일명, 그룹 ID, MC ID, 문장 번호, 자동 전사 원문, 검토 수정문, 수동 화자, 출처 링크와 검토 상태가 들어갑니다. 그룹/MC ID는 선택적인 메타데이터에 실제로 제공된 값만 사용합니다. 없으면 빈칸으로 둡니다. 파일명만으로 사람이나 집단을 추정하지 않습니다.

현재 기본 요청은 `gpt-transcribe`, `response_format=json`입니다. 응답에 없는 화자나 타임스탬프는 만들어 넣지 않습니다. 문장 구분은 문장 경계 또는 구두점을 기준으로 하며, 불완전한 문장 끝은 검토 대상으로 표시합니다. Excel 셀 한도를 넘는 긴 문장은 같은 문장 번호의 여러 조각으로 나누고 표시하며, 전체 원문은 JSON에 남습니다.

**검토 수정문**, **화자 (수동)**, **검토 상태**, **검토 메모**를 수정할 수 있습니다. 재실행은 이미 존재하는 행 ID를 건너뛰므로 검토자의 수정을 덮어쓰지 않습니다. 원문 열과 처리현황의 작업키·상태·ID는 직접 바꾸지 마세요.

`exportReviewXlsx`를 실행하면 현재 검토 수정문을 포함한 `.xlsx` 스냅샷이 엑셀 폴더에 추가됩니다. 전사가 완료된 실행도 기본적으로 엑셀을 내보냅니다. 이전 엑셀은 유지되며, 음성 파일 자체는 엑셀에 포함되지 않습니다. Google Drive의 내보내기 결과가 10MB를 넘으면 별도 내보내기 오류로 남고, 이미 저장된 전사와 검토 시트는 유지됩니다.

## 중복 처리와 오류 복구

파일 ID와 음성 바이트의 MD5로 작업을 구분합니다. 같은 파일의 같은 내용은 다시 과금되는 전사 요청을 보내지 않습니다. 다른 Drive 파일 ID로 다시 올려도 MD5·크기·모델·언어가 모두 같고 완료된 원본 응답이 남아 있으면 해당 응답을 재사용합니다. 새 파일의 이름·그룹·MC·출처는 별도로 기록하며, 재사용 출처를 JSON에 남깁니다. 모델/언어가 다르거나 원본 응답을 확인할 수 없으면 새 요청이 필요합니다.

| 처리 상태                   | 의미와 대응                                                                                                        |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `awaitingKey`               | 키가 없어 음성을 전송하지 않았습니다. 소유자가 키를 설정한 후 다시 실행합니다.                                     |
| `processing`                | 전사 요청을 시작했습니다. 실행 도중 강제 종료되면 다음 실행에서 JSON 복구부터 시도합니다.                          |
| `completed`                 | 원본 응답 JSON과 문장 행이 저장되었습니다. 빈 전사문은 안내 메시지에 표시합니다.                                   |
| `retry`                     | 429 또는 서버 오류 응답입니다. 다음 실행에서 지수 간격을 두고 최대 3회 요청합니다.                                 |
| `uncertain`                 | 통신 중단 또는 408 응답 등으로 결과가 불확실합니다. 자동 재전송하지 않습니다. API 사용내역과 JSON을 확인합니다.    |
| `invalidResponse`           | 성공 응답 원문은 보존했지만 전사 구조를 해석하지 못했습니다. 원본 JSON을 확인하며 자동 API 재요청은 하지 않습니다. |
| `rowsPending`               | 원본 JSON은 있지만 문장 행 반영에 실패했습니다. 다음 실행에서 JSON으로 행을 복구하며 API에 다시 보내지 않습니다.   |
| `needsSplit`                | 파일이 너무 큽니다. 정상 재생 가능한 작은 파일로 나누어 새로 업로드합니다.                                         |
| `unsupported` / `emptyFile` | 지원하지 않는 형식 또는 빈 파일입니다. 원본을 확인합니다.                                                          |
| `failed`                    | 인증 오류, 잘못된 요청 또는 재시도 한도 도달입니다. 처리 안내를 확인합니다.                                        |

불확실하거나 실패한 파일을 확인한 뒤 재시도하려면 스크립트 속성 `RETRY_FILE_IDS`에 해당 Drive 파일 ID를 쉼표로 구분해 입력하고 `retryRequestedFiles`를 실행합니다. 그다음 `scanDriveFolder`를 실행합니다. **불확실했던 이전 요청이 이미 처리됐다면 재시도는 추가 과금을 일으킬 수 있습니다.** 완료된 파일은 이 명령으로 다시 전사하지 않습니다.

스크립트 간 중복 실행은 `LockService`로 막습니다. 먼저 원본 JSON을 보존한 후 문장 행을 추가하며, 중간에 중단된 실행은 기존 JSON/행 ID를 확인해 이어갑니다. 처리 이력은 시트에 저장하고 스크립트 속성에는 작은 설정과 실행 요약만 보관합니다.

## 설정값

기존 폴더 ID가 기본값으로 들어 있습니다. 아래 값을 스크립트 속성으로 지정하면 코드 수정 없이 적용됩니다.

| 속성                                                                       | 기본값/용도                                               |
| -------------------------------------------------------------------------- | --------------------------------------------------------- |
| `OPENAI_API_KEY`                                                           | 소유자가 직접 입력하는 API 키. 소스에 포함하지 않음       |
| `FOLDER_ID`, `RAW_FOLDER_ID`, `TRANSCRIPTS_FOLDER_ID`, `EXPORTS_FOLDER_ID` | 위의 확인된 폴더 ID                                       |
| `REVIEW_SPREADSHEET_ID`                                                    | 최초 생성 시 자동 저장. 기존 검토 시트를 재사용할 때 지정 |
| `TRANSCRIPTION_MODEL`                                                      | `gpt-transcribe`                                          |
| `TRANSCRIPTION_LANGUAGE`                                                   | `ko`; 요청에는 `languages[]` 필드로 전달                  |
| `MAX_FILES_PER_RUN`                                                        | `1` (허용 범위 1–5, 실행시간을 고려해 1 권장)             |
| `MAX_ATTEMPTS`                                                             | `3`                                                       |
| `AUTO_EXPORT_XLSX`                                                         | `true`; `false`이면 수동 내보내기만 실행                  |
| `ENABLE_AUTO_PROCESSING`                                                   | 명시적 트리거 설치에만 사용                               |

기본 Google Cloud 프로젝트에서 서비스 활성화 오류가 발생하면 해당 프로젝트의 Google Drive API 활성화 상태를 확인하세요. Apps Script에는 실행시간·URL Fetch·트리거 할당량이 있으므로 대량 녹음을 한 번에 처리하는 무제한 작업 서버로 사용하지 않습니다. 실행 요약의 `exportError` 또는 `LAST_EXPORT_ERROR`가 있으면 전사 성공과 엑셀 내보내기 성공을 구분해서 확인하세요.

## 검증 범위와 근거

저장된 코드는 로컬 구문 검사와 모의 API/저장소 테스트로 중복 방지, 불확실한 요청의 재전송 차단, JSON 복구, 검토값 보존, 긴 문장 처리와 수식 주입 방어를 검증합니다. 실제 계정의 권한 승인, 실제 음성 전사, 정기 트리거 및 실제 Drive XLSX 내보내기는 소유자 연결 후 첫 테스트에서 확인해야 합니다.

- [OpenAI 음성 전사 가이드](https://developers.openai.com/api/docs/guides/speech-to-text)
- [OpenAI 전사 API](https://developers.openai.com/api/reference/resources/audio/subresources/transcriptions/methods/create)
- [Google UrlFetchApp multipart 요청](https://developers.google.com/apps-script/reference/url-fetch/url-fetch-app)
- [Google LockService](https://developers.google.com/apps-script/reference/lock/lock-service)
- [Apps Script 할당량](https://developers.google.com/apps-script/guides/services/quotas)
- [Drive files.export](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/export)

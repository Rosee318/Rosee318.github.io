/**
 * Moderator guide transcribed from the user's P-06 source, accessed 2026-12-03.
 * Question text and probes retain source wording. UI-only IDs and short labels
 * distinguish records; generation-E1…E4 are NOT section E question IDs.
 * Hypothetical observation examples must never become observed participant data.
 */
export const GUIDE = {
  title: '반구조화 Probing FGI 진행 가이드',
  studyTitle: '가상 면접 시스템을 통한 말하기 능력 향상 과정 연구',
  subtitle: 'Semi-structured Interview Guide | 관찰 기반 경험 탐색 및 실험변수 발굴',
  sourceTitle: 'XR 실험',
  sourceUrl: 'https://docs.google.com/document/d/1Vj9QqDRZcZFNfv47G_JmjhKixKRaHku-o1V679a5E5A/edit?tab=t.nz768le473u8',
  sourceTabId: 't.nz768le473u8',
  version: 'P-06 v1.0',
  totalMinutes: 75,
  totalQuestions: 31,
  principles: [
    'PC 기반 가상면접 체험과 관찰 직후, 구체적인 경험에서 설계 속성·심리적 과정·행동 변화·경계조건을 탐색한다.',
    '공통 핵심 질문은 모든 집단에 적용하되 프로빙은 실제 사건과 발언에 맞게 선택한다.',
    '이론적 용어를 학생에게 먼저 제시하지 않는다.',
    '집단에 노출하기 어려운 개인자료·면접 실패 사례는 제외하거나 동의를 받아 별도 확인한다.',
    '학생에게 특정 행동이 좋거나 나쁘다고 평가하지 않는다.'
  ],
  openingScript: '방금 이용한 가상면접 서비스에 대해 이야기하겠습니다. 정답은 없으며 서로 다른 의견이 중요합니다. 다른 사람에게 동의할 필요는 없습니다. 개인적인 면접 답변이나 자기소개서 내용을 공개하지 않아도 되고, 답변을 원하지 않으면 건너뛸 수 있습니다. 다른 분의 발언을 외부에 공유하지 말아 주십시오. 다만 집단면접의 비밀보장을 완전히 보장할 수는 없습니다.',
  preflight: [
    { id: 'recording-consent', label: '녹음 동의 및 기기 확인' },
    { id: 'participant-ids', label: '참여자 ID 확인' },
    { id: 'observation-selection', label: '관찰 사건 선별표 수령' },
    { id: 'individual-recall', label: '개별 회상 완료 확인' },
    { id: 'contrast-order', label: '공통 대조 자극물 및 제시 순서 확인' }
  ],
  closingChecklist: [
    { id: 'phase-completion', label: 'A–G 진행 여부 및 미실시 사유 기록' },
    { id: 'experience-vs-expectation', label: '실제 경험과 가상 예상 구분' },
    { id: 'counterexamples', label: '반례·상반 의견 기록' },
    { id: 'transcript-links', label: '관찰 사건과 전사 위치 연결' },
    { id: 'individual-memos', label: '개별 메모 작성' },
    { id: 'post-session-meeting', label: 'P-07 사후회의에 전달' }
  ],
  sections: [
    {
      id: 'A',
      title: '도입 및 라포',
      shortTitle: '도입',
      minutes: 5,
      startMinute: 0,
      endMinute: 5,
      description: '안내, 라포',
      moderatorNote: '학생에게 특정 행동이 좋거나 나쁘다고 평가하지 않는다.',
      questions: [
        { id: 'A1', text: '현재 어떤 취업 준비를 하고 계십니까?', probes: ['희망 직무나 준비 단계는?'] },
        { id: 'A2', text: '이와 유사한 가상면접을 이용해 본 적이 있습니까?', probes: ['어떤 방식이었습니까?'] }
      ]
    },
    {
      id: 'B',
      title: '기존 면접 준비 맥락',
      shortTitle: '맥락',
      minutes: 10,
      startMinute: 5,
      endMinute: 15,
      description: '기존 면접 준비',
      moderatorNote: '공통 핵심 질문은 모든 집단에 적용하되 프로빙은 실제 사건과 발언에 맞게 선택한다.',
      questions: [
        { id: 'B1', text: '평소 취업면접을 어떻게 준비합니까?', probes: ['혼자 또는 타인의 도움?'] },
        { id: 'B2', text: '준비하면서 어떤 어려움이 있었습니까?', probes: ['구체적 상황은? 기존 방식의 한계는?'] },
        { id: 'B3', text: '자신의 준비 수준을 어떻게 판단합니까?', probes: ['문제점을 어떻게 발견합니까?'] }
      ]
    },
    {
      id: 'C',
      title: '자발적 경험 탐색',
      shortTitle: '자발적 경험',
      minutes: 10,
      startMinute: 15,
      endMinute: 25,
      description: '기억에 남은 경험과 차이',
      moderatorNote: 'C단계 종료 전까지 개인화·상호작용·피드백 등의 관심 영역을 선제적으로 제시하지 않는다. 자발적 언급과 추가 질문으로 유도된 응답을 구분한다.',
      questions: [
        { id: 'C1', text: '방금 경험 중 가장 기억에 남은 순간은 무엇입니까?', probes: ['언제, 어떤 일이 있었습니까?'] },
        { id: 'C2', text: '기존 준비 방식과 어떤 차이가 있었습니까?', probes: ['예상과 같거나 달랐던 점은?'] },
        { id: 'C3', text: '이번 경험은 면접 준비에 어떤 의미가 있었습니까?', probes: ['도움이 없거나 불편했던 점은?'] }
      ]
    },
    {
      id: 'D',
      title: '관찰 기반 심층 프로빙',
      shortTitle: '관찰 기반',
      minutes: 20,
      startMinute: 25,
      endMinute: 45,
      description: '사건 회상·행동 이유',
      moderatorNote: '관찰 사건은 평가하지 않고 중립적으로 제시한다. “결과 화면을 몇 차례 다시 열어보셨는데, 당시 어떤 일이 있었습니까?”처럼 사실에서 시작한다. 관찰자가 부재했던 구간은 추정하지 않는다.',
      questions: [
        { id: 'D1', title: '회상', text: '그 상황을 다시 떠올려 보면 어떤 일이 있었습니까?', probes: [] },
        { id: 'D2', title: '경험', text: '당시 어떤 생각이나 감정이 있었습니까?', probes: [] },
        { id: 'D3', title: '속성', text: '서비스의 어떤 부분이 그 경험과 관련되었습니까?', probes: [] },
        { id: 'D4', title: '과정', text: '그 순간 자신의 면접에 대해 어떤 판단을 했습니까?', probes: [] },
        { id: 'D5', title: '결과', text: '이후 실제로 달라진 행동이 있었습니까? 없었다면 어떠했습니까?', probes: [] },
        { id: 'D6', title: '대안 설명', text: '그 행동에 다른 이유도 있었습니까?', probes: [] },
        { id: 'D7', title: '집단 비교', text: '다른 분들은 비슷한 상황에서 어떻게 경험했습니까?', probes: [] }
      ]
    },
    {
      id: 'E',
      title: '영역별 보충 질문',
      shortTitle: '영역별 보충',
      minutes: 15,
      startMinute: 45,
      endMinute: 60,
      description: '개인화, 상호작용, 피드백 등',
      moderatorNote: '앞선 단계에서 충분히 다룬 영역은 반복하지 않는다. 다음 핵심 영역의 확인 여부를 표시하고, 기능이 없으면 해당 없음으로 기록한다.',
      questions: [
        { id: 'E1', title: '개인화', text: '본인의 자료를 활용한 면접 경험은 어떠했습니까?', probes: ['질문이 자신의 경험과 관련 있다고 느꼈습니까? 구체적인 장면은?'] },
        { id: 'E2', title: '상호작용', text: '질문을 받고 답변하는 과정은 어떠했습니까?', probes: ['이전 답변과 다음 질문 사이에 어떤 관계를 느꼈습니까?'] },
        { id: 'E3', title: '사실성', text: '실제 면접과 어떤 공통점과 차이가 있었습니까?', probes: ['어떤 요소가 그렇게 느끼게 했습니까? 실제 면접 경험이 없다면 기대와 비교해 주십시오.'] },
        { id: 'E4', title: '피드백', text: '결과와 수행정보를 확인하는 경험은 어떠했습니까?', probes: ['주목한 정보는? 이해·신뢰·활용이 어렵거나 도움이 안 된 정보는?'] },
        { id: 'E5', title: '자기성찰', text: '자신의 면접 방식에 대해 새롭게 발견한 것이 있습니까?', probes: ['그 전에는 어떻게 판단했습니까? 변화가 없었다면?'] },
        { id: 'E6', title: '정서', text: '면접 전·중·후 감정은 어떠했습니까?', probes: ['어떤 사건과 관련되었습니까?'] },
        { id: 'E7', title: '자기주도학습', text: '자발적으로 추가 활동을 했거나 하지 않은 이유는 무엇입니까?', probes: ['재응시, 답변 수정, 메모의 계기는?'] },
        { id: 'E8', title: '전이', text: '이후 실제 면접 준비에 무엇을 활용할 수 있거나 어렵습니까?', probes: ['어떤 조건이 필요합니까? 실제 행동과 예상은 구분.'] }
      ]
    },
    {
      id: 'F',
      title: '대조적 프로빙',
      shortTitle: '대조·경계',
      minutes: 10,
      startMinute: 60,
      endMinute: 70,
      description: '대안, 반례, 조건',
      moderatorNote: '아래에서 사전에 정한 공통 항목과 실제 경험에 연결되는 항목을 합쳐 2–3개만 제시한다. 자극물은 중립적으로 설명하고 순서를 집단별 교차 배정한다. 실제 체험하지 않은 조건임을 명시한다.',
      questions: [
        { id: 'F1', text: '두 방식에서 어떤 차이를 예상합니까?', probes: [] },
        { id: 'F2', text: '각각 어떤 상황에 적합합니까?', probes: [] },
        { id: 'F3', text: '어떤 방식이 오히려 부담이 될 수 있습니까?', probes: [] },
        { id: 'F4', text: '다른 대안이 있다면 무엇입니까?', probes: [] },
        { id: 'F5', text: '다르게 경험하거나 동의하지 않는 분이 있습니까?', probes: [] }
      ]
    },
    {
      id: 'G',
      title: '종료',
      shortTitle: '종료',
      minutes: 5,
      startMinute: 70,
      endMinute: 75,
      description: '핵심 요소 및 누락 확인',
      moderatorNote: '가능하면 개인별 핵심 요소 1–2개를 독립적으로 기록한다. 집단 합의나 효과크기로 해석하지 않는다. 연구 종료 및 자료 처리 안내는 P-01에 따라 실시한다.',
      questions: [
        { id: 'G1', text: '면접 역량 개발에 중요하다고 생각하는 요소는 무엇입니까?', probes: [] },
        { id: 'G2', text: '서비스가 효과적이지 않을 수 있는 상황은 무엇입니까?', probes: [] },
        { id: 'G3', text: '아직 이야기하지 않은 중요한 경험이 있습니까?', probes: [] }
      ]
    }
  ],
  observedEventExamplesLabel: '관찰 사건별 질문 예시 (가상)',
  observedEventExamples: [
    { id: 'example-1', event: '자료 입력 전 수정', probe: '어떤 이유로 자료를 수정했습니까? 질문에 대한 기대는 있었습니까?', isHypothetical: true },
    { id: 'example-2', event: '질문 후 응답 전 멈춤', probe: '그 순간 어떤 생각을 하고 있었습니까?', isHypothetical: true },
    { id: 'example-3', event: '추가 질문 후 답변 보완', probe: '추가 질문을 어떻게 이해했고 이후 어떻게 답변을 구성했습니까?', isHypothetical: true },
    { id: 'example-4', event: '결과 상세 화면 반복 확인', probe: '무엇을 확인했습니까? 이해·신뢰·활용에서 어떤 경험이 있었습니까?', isHypothetical: true },
    { id: 'example-5', event: '결과 후 자발적 재응시', probe: '다시 시작한 계기는? 실제로 무엇을 다르게 했습니까?', isHypothetical: true },
    { id: 'example-6', event: '결과를 바로 종료', probe: '어떤 이유에서 더 확인하지 않았습니까?', isHypothetical: true }
  ],
  researcherConcepts: {
    label: '연구자용 개념(참여자에게 제시하지 않음)',
    visibleFromSection: 'E',
    concepts: ['개인화·자기관련성', '반응 연계성', '사회적 실재감', '피드백 실행가능성·신뢰성', '자기성찰', '자기조절', '인지부하', '자기효능감', '지각된 전이']
  },
  contrastCaution: '아래에서 사전에 정한 공통 항목과 실제 경험에 연결되는 항목을 합쳐 2–3개만 제시한다. 자극물은 중립적으로 설명하고 순서를 집단별 교차 배정한다. 실제 체험하지 않은 조건임을 명시한다.',
  contrastSelection: { min: 2, max: 3 },
  contrastPairs: [
    { id: 'contrast-personalization', title: '개인화', a: '공통 면접 질문', b: '개인자료 기반 질문' },
    { id: 'contrast-interaction', title: '상호작용', a: '고정 후속 질문', b: '답변 연계 후속 질문' },
    { id: 'contrast-feedback', title: '피드백', a: '수행 결과·점수', b: '결과와 구체적 개선정보' },
    { id: 'contrast-reflection', title: '성찰 지원', a: '시스템 평가', b: '자기평가 후 시스템 평가' },
    { id: 'contrast-control', title: '학습자 통제', a: '고정 순서', b: '면접 유형·난이도 선택' },
    { id: 'contrast-response', title: '정서적 반응', a: '중립적 반응', b: '지지적 반응' }
  ],
  contrastRecordFields: [
    { id: 'commonItems', label: '공통 비교 항목' },
    { id: 'presentationOrder', label: '제시 순서' },
    { id: 'additionalItems', label: '추가 비교 항목' },
    { id: 'omissionReason', label: '미실시 사유' }
  ],
  decisionRules: [
    { id: 'concrete', situation: '추상적 평가', action: '구체적인 장면·행동을 요청' },
    { id: 'change', situation: '심리적 변화 주장', action: '변화가 있었는지, 이후 행동은 무엇인지 확인' },
    { id: 'causality', situation: '인과적 설명', action: '반복연습, 기존 경험 등 대안 설명 확인' },
    { id: 'consensus', situation: '다수 동의', action: '다른 경험 또는 반례 요청' },
    { id: 'disagreement', situation: '의견 불일치', action: '각 경험의 상황 차이를 비교' },
    { id: 'turn-taking', situation: '발언 독점 / 침묵', action: '다른 참여자에게 선택적으로 발언 기회 제공' },
    { id: 'sensitive', situation: '민감한 사건', action: '공개를 강요하지 않고 개별 확인 선택권 제공' }
  ],
  generationMethodsLabel: '발언 생성 방식',
  generationMethods: [
    { id: 'generation-E1', code: 'E1', label: '자발적' },
    { id: 'generation-E2', code: 'E2', label: '개방형 프로빙' },
    { id: 'generation-E3', code: 'E3', label: '영역 제시 후' },
    { id: 'generation-E4', code: 'E4', label: '비교 자극물 제시 후' }
  ],
  evidenceTypesLabel: '근거 유형',
  evidenceTypes: [
    { id: 'observed', label: '실제 관찰' },
    { id: 'recalled', label: '참여자 회상' },
    { id: 'anticipated', label: '향후 의도·가상 예상' }
  ],
  evidenceCaution: '생성 방식과 근거 유형을 혼동하지 않는다.',
  eventRecordFields: [
    { id: 'eventId', label: '사건 ID / 참여자' },
    { id: 'observation', label: '관찰 사실' },
    { id: 'responseLocation', label: '확인 질문 / 응답 위치' }
  ],
  analyticalMemoLabel: '잠정 속성·과정·결과 / 반례',
  methodologyNote: '방법론 근거: Kallio et al. (2016), doi:10.1111/jan.13031; Gale et al. (2013), doi:10.1186/1471-2288-13-117; Fetters et al. (2013), doi:10.1111/1475-6773.12117. 본 가이드는 연구목적에 맞게 구성한 초안으로 파일럿 이후 수정한다.'
};

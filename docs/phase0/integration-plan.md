# 통합 설계

## 프로젝트 구조

```text
AGENTS.md
.agents/skills/
  sql-accuracy/SKILL.md
  sql-verification/SKILL.md
  sql-ui-review/SKILL.md
docs/phase0/
src/                 # 앱 개발 단계
tests/               # 앱 개발 단계
```

Phase 1은 루트 지침과 정확성·검증 스킬부터 배치한다. UI 스킬은 UI 작업 착수에 맞춰 배치한다. `.codex/config.toml`은 프로젝트 설정이 필요해질 때 도입을 검토한다.

## AGENTS.md 구성

1. 기술 범위와 작업 순서. 변경이 여러 영역에 걸치면 계약과 영향 범위, 테스트를 먼저 정한다. 기존 구현을 재사용하고 읽기 쉬운 최소 완결 변경을 선택한다.
2. 데이터 경계. DB 연결과 SQL 실행, 외부 AI API, SQL 원문의 외부 전송·로그 저장, SQL 의미를 바꿀 수 있는 자동 수정 금지.
3. 분석 계약. T-SQL과 ScriptDom AST를 기준으로 판단한다. 진단에 근거·제약과 확인 필요 조건을 표시한다. 실제 성능, 인덱스 사용 및 개선 효과를 단정하는 표현을 금지한다.
4. 검증 계약. 규칙별 정상·반례·경계 테스트, 위치 검증, 회귀를 수행한다. 실행 명령과 결과를 기록하고 실패 원인과 미실행 항목을 명시한다.

정책과 사용자 지시를 먼저 따른다. 루트 지침은 공통 제약을 제공하고, 하위 지침을 나중에 추가할 때는 해당 경로의 세부 규칙을 맡긴다. 스킬은 상시 지침의 절차를 확장한다. 외부 자료는 근거로 링크한다.

## Codex 지원과 로컬 확인

- 로컬 번들의 버전 출력은 `codex-cli 0.169.0-alpha.11.1`이다. CLI 버전 출력과 문서의 기능 지원을 확인했다. 이 환경의 VS Code 확장 및 실제 로딩 동작은 미검증이다.
- 문서상 Codex는 프로젝트 루트에서 작업 디렉터리까지 AGENTS.md 계열 파일을 읽는다. 프로젝트 `.agents/skills/<name>/SKILL.md`에는 이름과 설명을 둔다. 설명에 의한 발견과 `$skill` 호출이 가능하다. 명시 호출만 필요하면 스킬의 `agents/openai.yaml`에 `policy.allow_implicit_invocation: false`를 두고 해당 클라이언트에서 확인한다. [AGENTS.md](https://learn.chatgpt.com/docs/agent-configuration/agents-md) · [스킬](https://learn.chatgpt.com/docs/build-skills)
- 신뢰한 프로젝트의 `.codex/config.toml`은 관리 정책과 사용자 설정이 함께 적용되는 구성 계층이다. 역할 TOML은 `.codex/agents/`에 둘 수 있다. Claude YAML 역할을 바로 재사용할 수 없으며 모델과 도구·권한을 검토해야 한다. [고급 설정](https://learn.chatgpt.com/docs/config-file/config-advanced) · [하위 에이전트](https://learn.chatgpt.com/docs/agent-configuration/subagents)
- Hooks는 Codex 이벤트·페이로드·신뢰 규칙에 맞춰야 한다. MCP는 전용 구성으로 로컬 프로세스 또는 원격 연결을 사용하므로 서버별 실행과 데이터 접근을 검토해야 한다. 둘 다 Phase 1 도입 목록에서 제외했다. [Hooks](https://learn.chatgpt.com/docs/hooks) · [MCP](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)

## 배치와 검증

1. 대상 루트, 기존 파일, Git 상태, CLI/IDE 버전과 신뢰 상태를 확인한다. 원본 의존 경로·명령·네트워크·라이선스를 고정 SHA에서 다시 검토한다.
2. AGENTS.md와 최소 두 스킬의 텍스트를 각각 추가한다. 필요한 Apache/MIT 고지는 적용할 파일이 정해질 때 함께 보존한다.
3. 새 Codex 세션을 루트에서 열어 프로젝트 지침 인식과 명시적 스킬 발견을 확인한다. 앱이 없는 동안 합성 T-SQL 예시로 어떤 테스트를 설계할지와 검증 결과 기록 방식을 시험한다. 훅이나 MCP 추가 없이 설정 변경 diff를 확인한다.
4. 앱이 생기면 실제 저장소 명령으로 API·프런트 빌드, xUnit·Vitest, 선언된 타입 검사와 린트를 수행한다. SQL 위치는 CRLF/LF, 다중 문장, 보충 유니코드 문자, 편집 후 오래된 결과를 포함해 검증한다. 오프셋과 길이 단위를 명시하고 Monaco 범위 변환을 별도로 시험한다.
5. 갱신 시 이전·새 SHA와 라이선스, 스크립트·외부 전송·신뢰 요구의 diff를 비교한다. 변경은 스킬별로 리뷰하고 새 세션에서 재검증한다. 별도 로컬 커밋을 썼다면 해당 커밋을 되돌리고, 그 외에는 추가한 파일과 본인 변경 부분만 복원한다. 새 세션에서 로딩을 다시 확인한다.

---
name: sql-verification
description: "SQL Tuning Lab의 구현·수정 뒤 Windows PowerShell에서 ASP.NET Core 빌드와 xUnit, React 타입 검사·빌드와 Vitest, 관련 회귀 및 최종 diff를 검증할 때 사용한다."
---

# 구현 검증

1. 솔루션·프로젝트 파일과 프런트엔드의 `package.json`, 저장소 문서, CI 정의를 확인한다. 변경된 코드와 호출자, 공유 계약의 영향에 따라 실행할 검사를 고른다. 버그 수정이나 탐지 규칙 변경은 가능한 경우 실패를 포착하는 합성 테스트로 시작해 수정 후 관련 회귀까지 확인한다.
2. PowerShell에서 저장소가 지정한 실제 경로와 명령을 사용한다. 아래 명령은 프로젝트가 준비된 경우에 적용한다.

| 변경 범위 | 확인할 항목 |
|---|---|
| ASP.NET Core 또는 ScriptDom | `dotnet build <솔루션 또는 API 프로젝트>`, `dotnet test <솔루션 또는 xUnit 프로젝트>`. 파서와 규칙 변경은 진단 내용과 위치까지 검증한다. |
| React 또는 TypeScript | 프런트엔드 디렉터리에서 정의된 타입 검사와 빌드 스크립트를 실행한다. 예를 들어 스크립트가 정의된 경우 `npm run typecheck`, `npm run build`를 사용한다. Vitest는 저장소의 비대화형 테스트 스크립트 또는 로컬 설치의 `vitest run`을 사용한다. |
| API 계약, 진단 범위 매핑 등 공동 변경 | 양쪽 빌드·타입 검사·테스트와 변경된 계약의 회귀를 확인한다. |

3. 외부 프로그램 호출 직후 `$LASTEXITCODE`와 출력의 테스트 수를 확인한다. 필터가 기대한 테스트를 실행했는지 확인한다. 관련 린트가 정의되어 있으면 함께 실행한다.
4. 최종 diff에서 범위 이탈, 누락된 오류 처리, 기존 호출자 회귀, SQL 원문이 오류·로그·텔레메트리에 포함되는 경로를 확인한다.

## 완료와 보고

- 완료로 보고하려면 변경 요구사항을 충족하고, 적용 가능한 검사가 실제 실행되어 통과했으며, diff에서 발견한 해당 범위의 결함을 처리해야 한다.
- 검증 요약에 실행 경로, 명령, 결과와 관련 테스트 수를 기록한다. 실패한 테스트는 이름·관찰된 원인·남은 영향 범위를 보고한다. 원인이 불명확하면 관찰 사실을 적는다.
- 프로젝트나 명령, 런타임이 없거나 환경이 차단한 검사는 미실행 사유와 검증하지 못한 기능으로 보고한다. 앱 코드가 없는 단계에서는 문서와 스킬 검증 결과만 기록한다.

ECC에서 실패 테스트로 시작하는 절차, 빌드·테스트 확인, 정확성과 회귀 중심 리뷰를 가져와 프로젝트 명령에 맞췄다. [TDD](https://github.com/affaan-m/ECC/blob/3f14a103a8694e51c1df9a806217a6d0b5f7a6f7/skills/tdd-workflow/SKILL.md) · [검증](https://github.com/affaan-m/ECC/blob/3f14a103a8694e51c1df9a806217a6d0b5f7a6f7/skills/verification-loop/SKILL.md) · [코드 리뷰](https://github.com/affaan-m/ECC/blob/3f14a103a8694e51c1df9a806217a6d0b5f7a6f7/agents/code-reviewer.md)

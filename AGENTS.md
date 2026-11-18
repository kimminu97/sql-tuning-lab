# SQL Tuning Lab 개발 규칙

이 프로젝트는 Windows에서 동작하는 로컬 T-SQL 정적 분석기다. 백엔드는 ASP.NET Core와 ScriptDom, 프런트엔드는 React·TypeScript, 테스트는 xUnit과 Vitest를 사용한다.

## 작업 흐름

1. 요구사항과 완료 기준을 확인한다. 관련 코드, 호출부, 테스트, 기존 변경을 살피고 영향 범위를 정한다.
2. 기존 구현과 의존성을 재사용해 요구사항을 충족하는 최소 변경을 구현한다. 불필요한 추상화와 범위 밖 정리를 피한다. 호환성, 예외 처리, 데이터 보호와 필요한 테스트를 변경 범위에 포함한다. 기존 파일과 사용자의 작업을 보존한다.
3. 변경 동작과 관련 회귀를 테스트한다.
4. 빌드와 정적 검사, 테스트 결과 및 최종 diff를 확인한다.
5. 변경 사항과 실제 실행 결과를 보고한다. 실패와 미실행 항목을 명시하고 확인한 범위에서만 성공으로 보고한다.

## 데이터 경계와 분석 계약

- DB에 연결하거나 SQL을 실행하거나 외부 AI API를 호출하지 않는다.
- 사용자 입력 SQL을 외부로 보내거나 로그에 저장하지 않는다. 재현과 테스트에는 합성 SQL을 사용한다.
- T-SQL 구문과 탐지 근거는 ScriptDom AST에 기반한다. 진단에는 근거와 분석의 한계를 담고, 정적 분석 결과를 실측 성능으로 표현하지 않는다. SQL을 자동 재작성하지 않는다.

## 프로젝트 스킬

- 파서, 탐지 규칙, 진단의 의미나 위치를 변경·리뷰할 때 `$sql-accuracy`를 사용한다. [정확성 스킬](.agents/skills/sql-accuracy/SKILL.md)
- 구현이나 수정의 완료 여부를 검사할 때 `$sql-verification`을 사용한다. [검증 스킬](.agents/skills/sql-verification/SKILL.md)

작업 흐름은 ECC의 계획 및 검증 원칙을, 변경 범위 규칙은 ponytail의 최소 완결 변경 원칙을 이 프로젝트에 맞게 정리했다. [Phase 0 인계](docs/phase0/phase1-handoff.md) · [ECC AGENTS.md](https://github.com/affaan-m/ECC/blob/3f14a103a8694e51c1df9a806217a6d0b5f7a6f7/AGENTS.md) · [ECC planner](https://github.com/affaan-m/ECC/blob/3f14a103a8694e51c1df9a806217a6d0b5f7a6f7/agents/planner.md) · [ponytail](https://github.com/DietrichGebert/ponytail/blob/96608e078b2d5ea607c5c3b8b5a54d1c1fba6846/skills/ponytail/SKILL.md)

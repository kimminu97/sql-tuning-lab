# Phase 1 인계

## 적용 파일과 출처

| 순서 | 파일 | 출처 및 범위 |
|---|---|---|
| 1 | `AGENTS.md` | 프로젝트 요구사항, [AGENTS.md](https://github.com/affaan-m/ECC/blob/3f14a103a8694e51c1df9a806217a6d0b5f7a6f7/AGENTS.md), [agents/planner.md](https://github.com/affaan-m/ECC/blob/3f14a103a8694e51c1df9a806217a6d0b5f7a6f7/agents/planner.md), [skills/ponytail/SKILL.md](https://github.com/DietrichGebert/ponytail/blob/96608e078b2d5ea607c5c3b8b5a54d1c1fba6846/skills/ponytail/SKILL.md). 상시 제약과 최소 완결 변경을 프로젝트 문장으로 작성. |
| 2 | `.agents/skills/sql-accuracy/SKILL.md` | 프로젝트 자체 지침. 파서 버전과 오류 처리 정책, AST 노드 근거, 문자열·주석 오탐, NULL 및 3값 논리, 위치와 제한사항 체크. |
| 3 | `.agents/skills/sql-verification/SKILL.md` | [skills/tdd-workflow/SKILL.md](https://github.com/affaan-m/ECC/blob/3f14a103a8694e51c1df9a806217a6d0b5f7a6f7/skills/tdd-workflow/SKILL.md) · [skills/verification-loop/SKILL.md](https://github.com/affaan-m/ECC/blob/3f14a103a8694e51c1df9a806217a6d0b5f7a6f7/skills/verification-loop/SKILL.md) · [agents/code-reviewer.md](https://github.com/affaan-m/ECC/blob/3f14a103a8694e51c1df9a806217a6d0b5f7a6f7/agents/code-reviewer.md). PowerShell과 ASP.NET/xUnit 및 React/Vitest에 맞춘 절차와 결과 양식. |
| 4 | `.agents/skills/sql-ui-review/SKILL.md` | UI 착수 시 [.agents/skills/impeccable/reference/critique-rubric.md](https://github.com/pbakaus/impeccable/blob/d41d9860b0094dcb68030657da63461212835aaa/.agents/skills/impeccable/reference/critique-rubric.md) · [.agents/skills/impeccable/reference/audit.md](https://github.com/pbakaus/impeccable/blob/d41d9860b0094dcb68030657da63461212835aaa/.agents/skills/impeccable/reference/audit.md)의 관련 기준만 이식. |

대상 스택은 Windows·PowerShell·VS Code·Codex, React/TypeScript/Vite/Tailwind/Monaco, ASP.NET Core Web API/ScriptDom, xUnit/Vitest다. 초기 DB는 없다. SDK·패키지 버전, 지원 T-SQL 방언 수준, 로컬 API 계약은 구현 전 확정한다. Phase 0에서 요청된 D: 경로는 존재하지 않아 문서를 현재 작업공간에 작성했다. Phase 1에서 결과를 적용할 루트를 먼저 확인한다.

## 다음 Codex 프롬프트

> SQL Tuning Lab Phase 1의 프로젝트 개발 지침을 적용해라. 먼저 요청된 `D:\workspace\sql-tuning-lab`와 현재 Codex 작업공간을 확인하고, 대상 루트를 명시한 뒤 기존 파일을 보존해라. Phase 0 문서의 고정 SHA와 라이선스를 참고해 루트 AGENTS.md, sql-accuracy, sql-verification을 텍스트로 작성해라. 스킬 설명에는 필요한 업무 범위를 명확히 두고, 명시 호출로 검증해라. 실제 UI 작업이 주어지면 sql-ui-review를 적용해라.
>
> 실제 DB 연결과 SQL 실행, 외부 AI API, SQL 원문 로그와 외부 전송, 의미 변경 자동 교정을 금지한다. ScriptDom AST, SQL 의미론, 진단 근거와 제약, 위치 정확성, 정상·반례·경계 테스트를 지침에 반영해라. 합성 SQL만 사용해 명시 호출과 지침 발견을 확인하고, 실행한 확인과 미검증 항목을 보고해라. 앱 초기화, 패키지 설치, 외부 번들, 훅, MCP는 별도 작업 범위에 둬라.

[선정표](skill-selection.md) · [적용·검증·복원 절차](integration-plan.md)

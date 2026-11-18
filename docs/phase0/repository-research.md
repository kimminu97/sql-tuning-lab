# 저장소 조사

2026-11-18 KST 기준. GitHub 공개 저장소의 기본 브랜치 루트와 README를 확인하고 GitHub 커넥터의 HEAD 조회로 커밋을 고정했다. 아래 파일 링크는 고정본이다. 표시 버전은 패키지 또는 플러그인 메타데이터이며 최신 릴리스 태그와의 일치는 미확인이다.

| 저장소 | 확인한 HEAD | 표시 버전 | 라이선스 |
|---|---|---|---|
| affaan-m/ECC | [`3f14a103a8694e51c1df9a806217a6d0b5f7a6f7`](https://github.com/affaan-m/ECC/commit/3f14a103a8694e51c1df9a806217a6d0b5f7a6f7) | ecc-universal 2.2.3 | MIT [LICENSE](https://github.com/affaan-m/ECC/blob/3f14a103a8694e51c1df9a806217a6d0b5f7a6f7/LICENSE) |
| DietrichGebert/ponytail | [`96608e078b2d5ea607c5c3b8b5a54d1c1fba6846`](https://github.com/DietrichGebert/ponytail/commit/96608e078b2d5ea607c5c3b8b5a54d1c1fba6846) | Codex 플러그인 5.3.3 | MIT [LICENSE](https://github.com/DietrichGebert/ponytail/blob/96608e078b2d5ea607c5c3b8b5a54d1c1fba6846/LICENSE) |
| pbakaus/impeccable | [`d41d9860b0094dcb68030657da63461212835aaa`](https://github.com/pbakaus/impeccable/commit/d41d9860b0094dcb68030657da63461212835aaa) | npm 4.9.2 | Apache-2.0 [LICENSE](https://github.com/pbakaus/impeccable/blob/d41d9860b0094dcb68030657da63461212835aaa/LICENSE) |
| cloudflare/security-audit-skill | [`c1c8a8c1471069fb0e188eeaff69b8e8db6564a8`](https://github.com/cloudflare/security-audit-skill/commit/c1c8a8c1471069fb0e188eeaff69b8e8db6564a8) | SHA 기준 | MIT [LICENSE](https://github.com/cloudflare/security-audit-skill/blob/c1c8a8c1471069fb0e188eeaff69b8e8db6564a8/LICENSE) |

## ECC

- 루트에는 다중 플랫폼 어댑터와 `agents/`, `commands/`, `rules/`, `skills/`, `hooks/`, `mcp-configs/`, `scripts/`, `tests/`, `workflows/`, `docs/`, `manifests/`, `plugins/`가 있다. 공식 README는 Codex 마켓플레이스와 플러그인 경로, 저장소에서 Codex를 여는 경로, 범용 패키지 경로를 안내한다. PowerShell 설치 진입점도 Node 설치 런타임으로 위임한다. [README.md](https://github.com/affaan-m/ECC/blob/3f14a103a8694e51c1df9a806217a6d0b5f7a6f7/README.md) · [install.ps1](https://github.com/affaan-m/ECC/blob/3f14a103a8694e51c1df9a806217a6d0b5f7a6f7/install.ps1) · [package.json](https://github.com/affaan-m/ECC/blob/3f14a103a8694e51c1df9a806217a6d0b5f7a6f7/package.json)
- 상위 지침은 테스트, 보안, 검증, 위임을 다룬다. 계획은 요구사항과 영향을 파악하고 작업을 단계화한다. 구현은 실패 테스트에서 시작해 통과 후 정리한다. 리뷰는 결함과 회귀를 우선한다. 검증은 빌드, 타입, 린트, 테스트, 보안, diff를 기록한다. 80% 기준은 업스트림 정책이다. [AGENTS.md](https://github.com/affaan-m/ECC/blob/3f14a103a8694e51c1df9a806217a6d0b5f7a6f7/AGENTS.md) · [agents/planner.md](https://github.com/affaan-m/ECC/blob/3f14a103a8694e51c1df9a806217a6d0b5f7a6f7/agents/planner.md) · [skills/tdd-workflow/SKILL.md](https://github.com/affaan-m/ECC/blob/3f14a103a8694e51c1df9a806217a6d0b5f7a6f7/skills/tdd-workflow/SKILL.md) · [agents/code-reviewer.md](https://github.com/affaan-m/ECC/blob/3f14a103a8694e51c1df9a806217a6d0b5f7a6f7/agents/code-reviewer.md) · [skills/verification-loop/SKILL.md](https://github.com/affaan-m/ECC/blob/3f14a103a8694e51c1df9a806217a6d0b5f7a6f7/skills/verification-loop/SKILL.md)
- Codex 프로젝트 TOML과 읽기 전용 리뷰 역할 예제가 있다. Claude 역할의 모델과 도구 메타데이터, 슬래시 명령, Bash 이벤트 매처와 Claude 경로를 참조하는 Node 훅은 별도 매핑이 필요하다. 전체 번들은 자동 실행과 외부 서비스 연결 면적이 커진다. MCP 템플릿의 서버별 명령과 데이터 흐름은 미검증이다. [.codex/config.toml](https://github.com/affaan-m/ECC/blob/3f14a103a8694e51c1df9a806217a6d0b5f7a6f7/.codex/config.toml) · [.codex/agents/reviewer.toml](https://github.com/affaan-m/ECC/blob/3f14a103a8694e51c1df9a806217a6d0b5f7a6f7/.codex/agents/reviewer.toml) · [hooks/hooks.json](https://github.com/affaan-m/ECC/blob/3f14a103a8694e51c1df9a806217a6d0b5f7a6f7/hooks/hooks.json)

## ponytail

- `skills/ponytail`이 핵심이며 `AGENTS.md`, `commands/`, `hooks/`와 플랫폼 어댑터를 제공한다. 기존 코드와 표준 라이브러리를 먼저 살피고, 호출부·테스트·픽스처까지 포함하는 가장 작은 완결 변경을 요구한다. 위험한 로직에는 테스트나 자체 점검을 요구한다. 벤치마크 결과는 해당 업스트림 환경의 측정이다. [README.md](https://github.com/DietrichGebert/ponytail/blob/96608e078b2d5ea607c5c3b8b5a54d1c1fba6846/README.md) · [skills/ponytail/SKILL.md](https://github.com/DietrichGebert/ponytail/blob/96608e078b2d5ea607c5c3b8b5a54d1c1fba6846/skills/ponytail/SKILL.md)
- Codex 플러그인 설치 안내는 새 세션과 두 라이프사이클 훅 신뢰를 요구하며 훅은 Node에 의존한다. 독립 SKILL.md는 검토 가능한 텍스트지만 항상 활성화되는 설명과 모드 전환이 프로젝트 지침과 중복된다. 짧은 코드보다 가독성, 예외 처리와 검증을 우선하는 한 문장으로 통합한다. [INSTALL.md](https://github.com/DietrichGebert/ponytail/blob/96608e078b2d5ea607c5c3b8b5a54d1c1fba6846/INSTALL.md) · [.codex-plugin/plugin.json](https://github.com/DietrichGebert/ponytail/blob/96608e078b2d5ea607c5c3b8b5a54d1c1fba6846/.codex-plugin/plugin.json) · [docs/agent-portability.md](https://github.com/DietrichGebert/ponytail/blob/96608e078b2d5ea607c5c3b8b5a54d1c1fba6846/docs/agent-portability.md)

## impeccable

- `skill/`의 디자인 워크플로, `.agents/skills/impeccable/`의 Codex용 스킬과 참조, `.codex/`, CLI·엔진·브라우저·플러그인 구성으로 나뉜다. README는 프로젝트 또는 전역 설치, Codex에서의 명시 호출 및 훅 승인을 안내한다. `layout`, `critique`, `audit`, `adapt`, `harden` 등은 단일 스킬의 작업 경로다. [README.md](https://github.com/pbakaus/impeccable/blob/d41d9860b0094dcb68030657da63461212835aaa/README.md) · [.agents/skills/impeccable/SKILL.md](https://github.com/pbakaus/impeccable/blob/d41d9860b0094dcb68030657da63461212835aaa/.agents/skills/impeccable/SKILL.md)
- React·Tailwind에 적용할 수 있는 평가 기준은 정보 위계, 키보드 접근, 반응형 레이아웃, 오류와 빈 상태다. Monaco와 분석 결과 간 범위 매핑은 프로젝트에서 검증한다. Windows 런처는 로컬 엔진 또는 다운로드 경로를 갖는다. README의 Live Apply는 조건에 따라 샌드박스를 우회한 CLI 호출로 넘어가며 HTML과 경로를 전달한다. Phase 1 후보는 수동 평가 기준으로 한정한다. [.agents/skills/impeccable/reference/audit.md](https://github.com/pbakaus/impeccable/blob/d41d9860b0094dcb68030657da63461212835aaa/.agents/skills/impeccable/reference/audit.md) · [.agents/skills/impeccable/reference/critique-rubric.md](https://github.com/pbakaus/impeccable/blob/d41d9860b0094dcb68030657da63461212835aaa/.agents/skills/impeccable/reference/critique-rubric.md) · [.agents/skills/impeccable/scripts/impeccable.cmd](https://github.com/pbakaus/impeccable/blob/d41d9860b0094dcb68030657da63461212835aaa/.agents/skills/impeccable/scripts/impeccable.cmd) · [NOTICE.md](https://github.com/pbakaus/impeccable/blob/d41d9860b0094dcb68030657da63461212835aaa/NOTICE.md)

## Cloudflare security-audit-skill

- 루트는 README, LICENSE, `skills/security-audit/`로 구성된다. 안내 모드와 명시 감사 요청용 전체 모드가 있다. 전체 모드는 정찰, 커버리지 기반 조사, 후보 판정, 구조화, 독립 확인, 보고를 분리한다. 기본 출력은 사용자 홈 아래다. [README.md](https://github.com/cloudflare/security-audit-skill/blob/c1c8a8c1471069fb0e188eeaff69b8e8db6564a8/README.md) · [skills/security-audit/SKILL.md](https://github.com/cloudflare/security-audit-skill/blob/c1c8a8c1471069fb0e188eeaff69b8e8db6564a8/skills/security-audit/SKILL.md)
- 전체 모드는 격리된 하위 에이전트, Node 내장 기능을 이용한 결과·커버리지 검증기와 대상 작업용 OS 샌드박스를 전제로 한다. 외부 네트워크 차단, 제한된 환경 및 자원, 지정된 쓰기 경로 등의 실행 조건이 있다. Windows 런타임 호환 및 모든 명령의 부작용은 미확인이다. 재사용 범위는 수동 방어 리뷰의 신뢰 경계와 근거 기록이다. [skills/security-audit/RECONNAISSANCE.md](https://github.com/cloudflare/security-audit-skill/blob/c1c8a8c1471069fb0e188eeaff69b8e8db6564a8/skills/security-audit/RECONNAISSANCE.md)

## 복사 및 확인 범위

MIT 세 저장소의 코드를 복사·변경할 경우 실질적 부분과 함께 저작권 및 허가문을 보존한다. Apache-2.0 자료를 배포할 경우 라이선스 사본, 변경 표시, 해당 고지와 NOTICE 귀속을 보존한다. 경로별 제3자 고지를 우선 확인한다. 이번 문서는 자체 표현으로 요약했다.

공개 GitHub 접근과 HEAD 및 인용된 파일은 확인했다. PowerShell의 GitHub API 직접 접근은 소켓 제한으로 실패해 커넥터를 사용했다. ECC의 별도 docs/INSTALL.md 및 docs/INSTALLATION.md 조회는 404였다. 확인한 설치 근거는 README와 설치 진입점이다. 전체 트리의 개별 파일, 모든 하위 의존성, 배포 패키지와 HEAD 간 일치, 스킬 검색과 훅 실행은 실증하지 않았다.

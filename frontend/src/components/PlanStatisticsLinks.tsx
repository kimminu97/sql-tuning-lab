import { useId, useLayoutEffect, useState, type ReactNode } from 'react';
import { planPosition } from '../report/planStatisticsReport';
import { linkStatus, linkStatusLabels, makeLink, planKindLabels, planKinds,
  type Correlation, type LinkEvidence, type PlanStatisticsLink } from '../statistics/planStatistics';
import { measurementSides, sideLabels, type MeasurementSide } from '../statistics/ssmsMeasurements';

const defaults: LinkEvidence = { kind: 'unknown', sameRun: false, capturedAt: '', note: '', includeOperator: false };

function LinkEditor({ side, model, confirm, clear }: {
  side: MeasurementSide; model: Correlation; confirm: (evidence: LinkEvidence) => void; clear: () => void;
}) {
  const [draft, setDraft] = useState(defaults);
  const id = useId();
  const [sameRunClaim, setSameRunClaim] = useState<PlanStatisticsLink | null>(null);
  const [operatorClaim, setOperatorClaim] = useState<PlanStatisticsLink | null>(null);
  const runs = model.evidence?.runs[side] ?? [];
  const plan = model.plans[side];
  const status = model.status[side];
  const available = !!plan?.statementKey && !!plan.planKey && runs.length > 0;
  const canAssertSameRun = draft.kind === 'actual' && runs.length === 1 && available;
  const sameRun = canAssertSameRun && linkStatus(sameRunClaim, plan, runs, model.sqlScope) === 'same-run';
  const includeOperator = !!operatorClaim && linkStatus(operatorClaim, plan, runs, model.sqlScope) === 'related';
  useLayoutEffect(() => {
    if (sameRunClaim && !sameRun) setSameRunClaim(null);
    if (operatorClaim && !includeOperator) setOperatorClaim(null);
  }, [sameRunClaim, sameRun, operatorClaim, includeOperator]);

  return <fieldset className="ssms-run">
    <legend>{sideLabels[side]} 연결 근거</legend>
    <p role="status">{linkStatusLabels[status]}</p>
    <p>{planPosition(plan)} · 확인된 회차 {runs.length}개</p>
    {!available && <p>선택한 Statement·QueryPlan과 확인한 SSMS 회차가 필요합니다.</p>}
    <details className="report-group">
      <summary>{sideLabels[side]} 사용자 확인 편집</summary>
      <div className="report-field-grid">
        <div className="report-field">
          <label htmlFor={id + '-kind'}>계획 수집 형태</label>
          <select id={id + '-kind'} value={draft.kind} onChange={event => setDraft({ ...draft, kind: event.target.value as LinkEvidence['kind'] })}>
            {planKinds.map(kind => <option value={kind} key={kind}>{planKindLabels[kind]}</option>)}
          </select>
        </div>
        <div className="report-field">
          <label htmlFor={id + '-time'}>수집 시각 (선택)</label>
          <input id={id + '-time'} type="datetime-local" value={draft.capturedAt} onChange={event => setDraft({ ...draft, capturedAt: event.target.value })} />
        </div>
        <div className="report-field">
          <label htmlFor={id + '-note'}>연결 확인 메모 (이 세션에서만 표시)</label>
          <textarea id={id + '-note'} rows={2} maxLength={1000} spellCheck={false} value={draft.note}
            onChange={event => setDraft({ ...draft, note: event.target.value })} />
        </div>
      </div>
      <label className="report-review">
        <input type="checkbox" disabled={!canAssertSameRun} checked={sameRun}
          onChange={event => setSameRunClaim(event.target.checked ? makeLink(plan, runs, model.sqlScope, { ...draft, sameRun: true }) : null)} />
        실제 계획과 확인한 단일 회차를 같은 실행에서 수집했습니다.
      </label>
      <label className="report-review">
        <input type="checkbox" disabled={!available || !plan?.operator} checked={includeOperator}
          onChange={event => setOperatorClaim(event.target.checked ? makeLink(plan, runs, model.sqlScope, { ...draft, includeOperator: true }) : null)} />
        현재 선택한 연산자를 검토 대상으로 기록합니다.
      </label>
    </details>
    <div className="report-actions">
      <button type="button" disabled={!available} onClick={() => confirm({ ...draft, sameRun, includeOperator })}>
        {sideLabels[side]} 현재 계획·회차 연결
      </button>
      {model.links[side] && <button type="button" onClick={() => {
        setSameRunClaim(null);
        setOperatorClaim(null);
        clear();
      }}>{sideLabels[side]} 연결 확인 해제</button>}
    </div>
  </fieldset>;
}

export function PlanStatisticsLinks({ model, restored, onLink, children }: {
  model: Correlation; restored: boolean; onLink: (side: MeasurementSide, evidence: LinkEvidence | null) => void; children: ReactNode;
}) {
  return <details className="report-group correlation-panel">
    <summary>실행계획 · SSMS 통합 분석</summary>
    <section aria-label="실행계획과 SSMS 통합 분석">
      <p>관계는 사용자가 확인합니다. 동일 실행 확인은 실제 계획과 확인한 단일 회차를 사용할 때 기록할 수 있습니다.</p>
      {restored && <p role="status">이전 SSMS 집계 · 현재 연결 재확인 필요. 원본 계획과 측정 메시지를 다시 입력하세요.</p>}
      <div className="report-field-grid">
        {measurementSides.map(side => <LinkEditor key={side} side={side} model={model}
          confirm={evidence => onLink(side, evidence)} clear={() => onLink(side, null)} />)}
      </div>
      <nav aria-label="통합 분석 상세 이동" className="report-actions">
        <a href="#comparison-heading">전후 그래프와 연산자 대응으로 이동</a>
        <a href="#ssms-heading">선택한 SSMS 회차와 IO 상세로 이동</a>
      </nav>
      {children}
    </section>
  </details>;
}

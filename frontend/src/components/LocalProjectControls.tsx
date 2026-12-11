
import { useEffect, useRef, useState } from 'react';
import type { AnalysisSnapshot } from '../project/analysisSnapshot';
import { makeProject, newProjectIdentity, projectBlob, projectFileName, projectTitle, readProject, ProjectError,
  type LocalProject, type ProjectDraft, type ProjectIdentity } from '../project/localProject';
import { downloadBlob } from '../downloadBlob';

export function LocalProjectControls({ project, draft, authoredAt, snapshot, enrichSnapshot, hasSessionWork, invalid, onOpen }: {
  project: LocalProject | null; draft: ProjectDraft; authoredAt: string; snapshot: AnalysisSnapshot | null;
  enrichSnapshot?: (snapshot: AnalysisSnapshot) => AnalysisSnapshot;
  hasSessionWork: boolean; invalid: boolean; onOpen: (project: LocalProject) => void;
}) {
  const [includeSnapshot, setIncludeSnapshot] = useState(project === null || project.content.snapshot !== null);
  const [showSave, setShowSave] = useState(false);
  const [review, setReview] = useState<string | null>(null);
  const [lastDownload, setLastDownload] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const [candidate, setCandidate] = useState<LocalProject | null>(null);
  const selectedSnapshot = includeSnapshot ? snapshot : null;
  const signature = JSON.stringify([projectTitle(draft.title), draft.purpose, draft.memo, draft.measurements, selectedSnapshot, draft.ssms]);
  const [baseline, setBaseline] = useState(signature);
  const dirty = baseline !== signature;
  const needsConfirmation = !!(project || hasSessionWork || dirty || lastDownload);
  const picker = useRef<HTMLInputElement>(null);
  const openPicker = useRef<HTMLButtonElement>(null);
  const saveToggle = useRef<HTMLButtonElement>(null);
  const keepProject = useRef<HTMLButtonElement>(null);
  const identity = useRef<ProjectIdentity | null>(project);
  const generation = useRef(0);

  useEffect(() => {
    if (project) openPicker.current?.focus();
    return () => { generation.current++; };
  }, [project]);
  useEffect(() => {
    if (!candidate) return;
    if (needsConfirmation) keepProject.current?.focus();
    else onOpen(candidate);
  }, [candidate, needsConfirmation, onOpen]);

  async function load(file: File) {
    const current = ++generation.current;
    setCandidate(null);
    setError('');
    setReading(true);
    try {
      const result = await readProject(file);
      if (generation.current === current) setCandidate(result);
    } catch (error) {
      if (generation.current === current)
        setError(error instanceof ProjectError ? error.message : '프로젝트 파일을 읽지 못했습니다.');
    } finally {
      if (generation.current === current) setReading(false);
    }
  }

  function cancelOpen() {
    setCandidate(null);
    openPicker.current?.focus();
  }

  function save() {
    if (review !== signature || invalid) return;
    setError('');
    try {
      const id = identity.current ?? newProjectIdentity(authoredAt);
      const now = new Date(Math.max(Date.now(), Date.parse(id.createdAt))).toISOString();
      const summary = selectedSnapshot && enrichSnapshot ? enrichSnapshot(selectedSnapshot) : selectedSnapshot;
      const result = makeProject(draft, id, summary, now);
      downloadBlob(projectBlob(result), projectFileName(result.projectTitle));
      identity.current = id;
      setLastDownload(now);
      setBaseline(signature);
      setReview(null);
      setShowSave(false);
      saveToggle.current?.focus();
    } catch (error) {
      setError(error instanceof ProjectError ? error.message : '프로젝트 다운로드를 준비하지 못했습니다.');
    }
  }

  return (
    <section className="report-group project-actions" aria-labelledby="project-heading">
      <h3 id="project-heading">로컬 프로젝트</h3>
      <p>현재 프로젝트 · <strong>{projectTitle(draft.title)}</strong></p>
      <p role="status">
        {lastDownload ? '마지막 다운로드 요청 · ' + lastDownload : project ? '파일에서 불러옴 · ' + project.updatedAt : '새 프로젝트'}
        {dirty && ' · 저장하지 않은 변경사항'}
      </p>
      <div className="report-actions">
        <button type="button" aria-expanded={showSave} ref={saveToggle}
          onClick={() => { setShowSave(value => !value); setReview(null); setError(''); }}>프로젝트 저장</button>
        <button ref={openPicker} type="button" onClick={() => picker.current?.click()}>프로젝트 불러오기</button>
        <input ref={picker} type="file" hidden accept=".sqltuning.json" aria-label="프로젝트 JSON 파일"
          onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void load(file);
          }} />
      </div>
      {showSave && <section className="project-save" aria-label="프로젝트 저장 확인">
        <p>제목, 분석 목적, 별도 메모, 실측 수치와 측정 조건을 저장합니다. 아래에서 자유 입력을 확인하세요.</p>
        <p>SQL·Showplan·스키마 원문은 저장되지 않습니다. 다시 분석하려면 원자료를 입력하세요.</p>
        {draft.ssms && <p>선택한 SSMS 집계 수치, 출처, 조건과 회차 선택 상태를 포함합니다.</p>}
        <ul className="project-notes">
          {[draft.purpose, draft.memo, draft.measurements.method, draft.measurements.context, draft.measurements.serverVersion,
            draft.measurements.dataScope, draft.measurements.changes].filter(Boolean).map((text, index) =>
            <li key={index} className="report-text">{text}</li>)}
        </ul>
        <label className="report-review">
          <input type="checkbox" checked={!!selectedSnapshot} disabled={!snapshot}
            onChange={e => { setIncludeSnapshot(e.target.checked); setReview(null); }} />
          분석 요약 스냅샷 포함
        </label>
        {selectedSnapshot && <p>포함할 요약은 {project?.content.snapshot === selectedSnapshot ? '저장된 프로젝트 기록' : '현재 분석'}입니다.</p>}
        <label className="report-review">
          <input type="checkbox" checked={review === signature} disabled={invalid}
            onChange={e => setReview(e.target.checked ? signature : null)} />
          저장할 작성 정보와 민감정보를 확인했습니다.
        </label>
        {invalid && <p className="error">측정 입력 오류를 수정한 뒤 저장하세요.</p>}
        <div className="report-actions">
          <button type="button" disabled={review !== signature || invalid} onClick={save}>프로젝트 JSON 다운로드</button>
        </div>
      </section>}
      {reading && <p role="status">프로젝트 파일을 검증하고 있습니다.</p>}
      {error && <p role="alert" className="error">{error}</p>}
      {candidate && needsConfirmation && <section className="project-replace" aria-label="프로젝트 교체 확인"
        onKeyDown={event => {
          if (event.key === 'Escape') { event.preventDefault(); cancelOpen(); }
        }}>
        <p><strong>{candidate.projectTitle}</strong> 프로젝트로 교체하면 현재 편집·분석 세션이 닫힙니다.</p>
        <div className="report-actions">
          <button type="button" onClick={() => onOpen(candidate)}>프로젝트 교체</button>
          <button ref={keepProject} type="button" onClick={cancelOpen}>불러오기 취소</button>
        </div>
      </section>}
    </section>
  );
}

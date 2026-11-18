import { ExecutionPlanPanel } from './components/ExecutionPlanPanel';
import { useCallback, useEffect, useRef, useState } from 'react';
import { analyzeSql } from './api/analysisApi';
import { AnalysisPanel, type AnalysisState } from './components/AnalysisPanel';
import { SqlEditor, type SqlEditorHandle } from './components/SqlEditor';

const initialSql = 'SELECT *\nFROM dbo.Orders;';

export default function App() {
  const [sql, setSql] = useState(initialSql);
  const [state, setState] = useState<AnalysisState>({ kind: 'idle' });
  const activeRequest = useRef<AbortController | null>(null);
  const editor = useRef<SqlEditorHandle>(null);

  useEffect(() => () => activeRequest.current?.abort(), []);

  const changeSql = useCallback((value: string) => {
    activeRequest.current?.abort();
    setSql(value);
    setState({ kind: 'idle' });
  }, []);

  async function analyze() {
    activeRequest.current?.abort();
    const controller = new AbortController();
    activeRequest.current = controller;
    setState({ kind: 'loading' });
    try {
      const result = await analyzeSql(sql, controller.signal);
      if (!controller.signal.aborted) setState({ kind: 'result', result });
    } catch (error) {
      if (!controller.signal.aborted) {
        const message = error instanceof Error ? error.message : 'SQL 분석 요청에 실패했습니다.';
        setState({ kind: 'error', message });
      }
    } finally {
      if (activeRequest.current === controller) activeRequest.current = null;
    }
  }

  return (
    <main className="mx-auto max-w-[1440px] px-5 py-8 md:px-10 md:py-12">
      <header className="intro">
        <h1>SQL Tuning Lab</h1>
        <p>T-SQL 정적 분석 · DB 연결 및 SQL 실행 없이 구문을 검사합니다.</p>
      </header>
      <div className="workspace grid gap-5 lg:grid-cols-[1.25fr_1fr]">
        <section className="panel min-w-0" aria-labelledby="editor-heading">
          <header className="panel-header">
            <h2 id="editor-heading">SQL 편집기</h2>
            <button className="analyze" type="button" onClick={analyze}
              disabled={!sql.trim() || state.kind === 'loading'}>
              {state.kind === 'loading' ? '분석 중…' : 'SQL 분석'}
            </button>
          </header>
          <SqlEditor initialSql={initialSql} onChange={changeSql} editorRef={editor} />
        </section>
        <AnalysisPanel state={state} onSelect={range => editor.current?.highlight(range)} />
      </div>
      <ExecutionPlanPanel />
    </main>
  );
}

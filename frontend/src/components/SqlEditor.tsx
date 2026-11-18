import { useEffect, useRef, type Ref } from 'react';
import { editor, Range } from 'monaco-editor';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import type { SqlRange } from '../types/analysis';

self.MonacoEnvironment = { getWorker: () => new EditorWorker() };

export interface SqlEditorHandle {
  highlight: (range: SqlRange) => void;
}

interface Props {
  initialSql: string;
  onChange: (sql: string) => void;
  editorRef: Ref<SqlEditorHandle>;
}

export function SqlEditor({ initialSql, onChange, editorRef }: Props) {
  const container = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const instance = editor.create(container.current!, {
      value: initialSql,
      language: 'sql',
      theme: 'vs-dark',
      ariaLabel: 'T-SQL 입력',
      automaticLayout: true,
      minimap: { enabled: false },
      fontSize: 15,
      lineHeight: 24,
      padding: { top: 14 },
      scrollBeyondLastLine: false,
    });
    const model = instance.getModel();
    const subscription = instance.onDidChangeModelContent(() => onChange(instance.getValue()));
    const handle: SqlEditorHandle = {
      highlight(range) {
        const selection = new Range(range.startLine, range.startColumn, range.endLine, range.endColumn);
        instance.setSelection(selection);
        instance.revealRangeInCenter(selection);
        instance.focus();
      },
    };
    if (typeof editorRef === 'function') editorRef(handle);
    else if (editorRef) editorRef.current = handle;

    return () => {
      if (typeof editorRef === 'function') editorRef(null);
      else if (editorRef) editorRef.current = null;
      subscription.dispose();
      instance.dispose();
      model?.dispose();
    };
  }, [editorRef, initialSql, onChange]);

  return <div ref={container} className="sql-editor" />;
}

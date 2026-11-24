import { useEffect, useRef, type Ref } from 'react';
import { editor, Range } from 'monaco-editor';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import type { SqlRange } from '../types/analysis';

self.MonacoEnvironment = { getWorker: () => new EditorWorker() };

export interface SqlEditorHandle {
  highlight: (range: SqlRange) => void;
  clearHighlight: () => void;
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
    let highlighted: Range | null = null;
    const subscription = instance.onDidChangeModelContent(() => {
      highlighted = null;
      onChange(instance.getValue());
    });
    const handle: SqlEditorHandle = {
      highlight(range) {
        const selection = new Range(range.startLine, range.startColumn, range.endLine, range.endColumn);
        highlighted = selection;
        if (!selection.equalsRange(instance.getSelection())) instance.setSelection(selection);
        instance.revealRangeInCenterIfOutsideViewport(selection, editor.ScrollType.Immediate);
        if (!instance.hasTextFocus()) instance.focus();
      },
      clearHighlight() {
        const selection = instance.getSelection();
        if (selection && highlighted?.equalsRange(selection)) instance.setPosition(selection.getPosition());
        highlighted = null;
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

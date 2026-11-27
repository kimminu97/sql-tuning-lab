import { useMemo, useState } from 'react';
import { edgeLabels } from '../procedureStructure';
import type { StructureEdge } from '../types/structure';

export const maxProcedureGraphNodes = 500;
const pageSize = 25;
const row = 48;
const edgeDashes: Readonly<Record<string, string>> = {
  read: '4 3', 'cte-read': '7 3', create: '1 4', drop: '9 3 1 3', ddl: '8 4',
  call: '12 3 3 3', cursor: '2 6', 'possible-result': '4 2 1 2', unresolved: '2 2 2 6',
};

export function ProcedureFlowGraph({ edges, actorsByKey, label, nodeType, navigate }: {
  edges: StructureEdge[]; actorsByKey: ReadonlySet<string>; label: (key: string) => string; nodeType: (key: string) => string;
  navigate: (key: string) => void;
}) {
  const [page, setPage] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const graph = useMemo(() => {
    const ids = new Set<string>();
    for (const edge of edges) { ids.add(edge.from); ids.add(edge.to); }
    const columns = [new Map<string, number>(), new Map<string, number>()];
    if (ids.size <= maxProcedureGraphNodes && edges.length <= 2500) {
      for (const id of ids) {
        const column = columns[Number(!actorsByKey.has(id))];
        column.set(id, column.size);
      }
    }
    return { size: ids.size, columns, types: new Set(edges.map(edge => edge.kind)) };
  }, [edges, actorsByKey]);
  const [actors, endpoints] = graph.columns;
  const hint = graph.size > maxProcedureGraphNodes
    ? `노드 ${graph.size}개가 표시 한도 ${maxProcedureGraphNodes}개를 넘습니다. 객체나 문장으로 범위를 좁히거나 관계 목록을 사용하세요.`
    : edges.length > 2500 ? '관계가 2,500개를 넘습니다. 범위를 좁히거나 관계 목록을 사용하세요.' : `노드 ${graph.size}개 · 관계 ${edges.length}개. 방향과 유형은 관계 목록에서도 확인할 수 있습니다.`;
  return <div className="structure-flow">
    <p role="status">{hint}</p>
    {edges.length === 0 && <p>이 범위에 표시할 관계가 없습니다.</p>}
    {actors.size > 0 && <details className="structure-graph" onToggle={event => setExpanded(event.currentTarget.open)}><summary>관계 그래프 열기</summary>
      {expanded && <>
        <p>관계 유형 · {[...graph.types].map(kind => edgeLabels[kind] ?? kind).join(' · ')}</p>
        <div className="structure-graph-scroll" tabIndex={0} aria-label="객체와 문장 데이터 흐름 그래프">
        <div className="structure-graph-canvas" style={{ height: Math.max(actors.size, endpoints.size) * row }}>
          <svg width="100%" height="100%" viewBox={`0 0 640 ${Math.max(actors.size, endpoints.size) * row}`}
            preserveAspectRatio="none" aria-hidden="true">
            {edges.map((edge, i) => {
              const originActor = actors.has(edge.from);
              const left = originActor ? actors.get(edge.from) : actors.get(edge.to);
              const right = originActor ? endpoints.get(edge.to) : endpoints.get(edge.from);
              if (left === undefined || right === undefined) return null;
              const y1 = left * row + row / 2;
              const y2 = right * row + row / 2;
              const end = originActor ? `M 438 ${y2 - 4} L 448 ${y2} L 438 ${y2 + 4}` :
                `M 202 ${y1 - 4} L 192 ${y1} L 202 ${y1 + 4}`;
              return <path key={i} d={`M 192 ${y1} C 294 ${y1} 346 ${y2} 448 ${y2} ${end}`}
                strokeDasharray={edgeDashes[edge.kind]}><title>{edgeLabels[edge.kind]}</title></path>;
            })}
          </svg>
          {graph.columns.map((column, i) => Array.from(column, ([node, pos]) =>
            <button key={node} type="button" className={`structure-graph-node structure-graph-col-${i}`}
              style={{ top: pos * row + 4 }} title={nodeType(node) + ' · ' + label(node)} onClick={() => navigate(node)}>
              <small aria-hidden="true">{nodeType(node)}</small><span>{label(node)}</span>
            </button>))}
        </div>
      </div></>}
    </details>}
    {edges.length > 0 && <>
      <h4>방향별 관계 목록</h4>
      <ul className="structure-rows">{edges.slice(page * pageSize, (page + 1) * pageSize).map((edge, i) =>
        <li key={i}><button type="button" onClick={() => navigate(edge.from)}>{label(edge.from)}</button>
          {' → '}<button type="button" onClick={() => navigate(edge.to)}>{label(edge.to)}</button>
          {' · '}{edgeLabels[edge.kind] ?? edge.kind}</li>)}</ul>
      <StructurePager count={edges.length} page={page} setPage={setPage} />
    </>}
  </div>;
}

export function StructurePager({ count, page, setPage, size = pageSize }: {
  count: number; page: number; setPage: (page: number) => void; size?: number;
}) {
  if (count <= size) return null;
  return <div className="plan-pages" aria-label="프로시저 구조 페이지">
    <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>이전 페이지</button>
    <span>{page * size + 1}–{Math.min((page + 1) * size, count)} / {count}</span>
    <button type="button" disabled={(page + 1) * size >= count} onClick={() => setPage(page + 1)}>다음 페이지</button>
  </div>;
}

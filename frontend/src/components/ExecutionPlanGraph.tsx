import { memo, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { PlanOperator, QueryPlan } from '../api/executionPlanApi';
import { missing, OperatorDetails, operatorName, showsCardinalityReview, type OperatorReview } from './ExecutionPlanTree';
import { layoutPlanGraph, nodeHeight, nodeWidth, preparePlanGraph, type GraphLayout } from './executionPlanGraphLayout';

export const maxGraphNodes = 500;
const padding = 20;
const zoomStep = 1.5;
const maxZoom = 2.5;
const keyboardPan = 80;

type View = { x: number; y: number; scale: number };
type Size = { width: number; height: number };

function fitView(layout: Size, size: Size): View {
  if (!size.width || !size.height) return { x: 0, y: 0, scale: 1 };
  const availableWidth = Math.max(1, size.width - 2 * padding);
  const availableHeight = Math.max(1, size.height - 2 * padding);
  const scale = Math.min(1, availableWidth / layout.width, availableHeight / layout.height);
  return { x: (size.width - layout.width * scale) / 2, y: (size.height - layout.height * scale) / 2, scale };
}

const GraphEdges = memo(function GraphEdges({ layout }: { layout: GraphLayout }) {
  return <svg className="plan-graph-edges" width={layout.width} height={layout.height} aria-hidden="true">
    {layout.edges.length > 0 &&
      <path d={layout.edges.map(edge => edge.path).join(' ')} vectorEffect="non-scaling-stroke" />}
  </svg>;
});

const GraphButton = memo(function GraphButton({ node, index, selected, focused }: {
  node: GraphLayout['nodes'][number]; index: number; selected: boolean; focused: boolean;
}) {
  const op = node.operator;
  const warningCount = op.warningKinds?.length ?? 0;
  const cardinalityReview = showsCardinalityReview(op);
  return <button type="button" className="plan-graph-node" data-graph-index={index}
    style={{ left: node.x, top: node.y, width: nodeWidth, height: nodeHeight }}
    tabIndex={focused ? 0 : -1} aria-pressed={selected}>
    <strong className="plan-graph-label" title={op.physicalOp ?? missing}>{op.physicalOp ?? missing}</strong>
    <span className="plan-graph-label" title={op.logicalOp ?? missing}>논리 {op.logicalOp ?? missing}</span>
    <span>NodeId {op.nodeId ?? missing}</span>
    <span className="plan-graph-label">예상 {op.estimateRows ?? missing} · 실제 {op.actualRows ?? missing}</span>
    {(warningCount > 0 || cardinalityReview) && <span className="plan-graph-flags">
      {warningCount > 0 && <span><span aria-hidden="true">⚠ </span>XML 경고 {warningCount}개</span>}
      {cardinalityReview && <span>행 수 차이 검토</span>}
    </span>}
    {!!op.planDiagnosticRules?.length && <span className="plan-graph-label plan-graph-diagnostics">
      {op.planDiagnosticRules.join(' · ')}
    </span>}
  </button>;
});

const GraphScene = memo(function GraphScene({ layout, selected, focus }: { layout: GraphLayout; selected: string; focus: string }) {
  return <>
    <GraphEdges layout={layout} />
    {layout.nodes.map((node, index) => <GraphButton key={node.key} node={node} index={index}
      selected={selected === node.key} focused={focus === node.key} />)}
  </>;
});

function GraphViewport({ layout, review, selectedOperatorKey, onSelectOperator }: {
  layout: GraphLayout; review?: OperatorReview; onSelectOperator?: (op: PlanOperator) => void;
  selectedOperatorKey?: string;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const hintId = useId();
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  const [manual, setManual] = useState<View | null>(null);
  const [internalSelection, setSelected] = useState(layout.nodes[0]);
  const externalSelection = useMemo(() => selectedOperatorKey
    ? layout.nodes.find(node => node.key === selectedOperatorKey) : undefined, [layout, selectedOperatorKey]);
  const selected = externalSelection ?? internalSelection;
  const [focus, setFocus] = useState(selected.key);
  const drag = useRef<{ pointerId: number; x: number; y: number; view: View } | null>(null);
  const fit = fitView(layout, size);
  const view = manual ?? fit;
  const minZoom = Math.min(fit.scale, 0.2);
  const op = selected.operator;

  useLayoutEffect(() => {
    const element = viewport.current!;
    function measure() {
      setSize({ width: element.clientWidth, height: element.clientHeight });
    }
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  function zoom(factor: number) {
    setManual(current => {
      const from = current ?? fit;
      const scale = Math.max(minZoom, Math.min(maxZoom, from.scale * factor));
      const ratio = scale / from.scale;
      return { scale, x: size.width / 2 + (from.x - size.width / 2) * ratio,
        y: size.height / 2 + (from.y - size.height / 2) * ratio };
    });
  }

  function center(node: GraphLayout['nodes'][number], scale: number): View {
    return { scale, x: size.width / 2 - (node.x + nodeWidth / 2) * scale,
      y: size.height / 2 - (node.y + nodeHeight / 2) * scale };
  }

  useLayoutEffect(() => {
    if (!selectedOperatorKey || !size.width) return;
    setFocus(selected.key);
    const left = view.x + selected.x * view.scale;
    const top = view.y + selected.y * view.scale;
    if (left < 0 || top < 0 || left + nodeWidth * view.scale > size.width ||
      top + nodeHeight * view.scale > size.height) setManual(center(selected, view.scale));
  }, [selectedOperatorKey, size.width, size.height]);

  function focusNode(node: GraphLayout['nodes'][number], keyboard: boolean) {
    setFocus(node.key);
    if (!keyboard || !size.width) return;
    const left = view.x + node.x * view.scale;
    const top = view.y + node.y * view.scale;
    if (left < 4 || top < 4 || left + nodeWidth * view.scale > size.width - 4 ||
      top + nodeHeight * view.scale > size.height - 4) setManual(center(node, view.scale));
  }

  function nodeIndex(target: EventTarget) {
    return Number((target as HTMLElement).closest<HTMLButtonElement>('button[data-graph-index]')?.dataset.graphIndex);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const index = nodeIndex(event.target);
    const node = layout.nodes[index];
    if (!node) return;
    if (event.shiftKey && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
      event.preventDefault();
      const x = event.key === 'ArrowLeft' ? keyboardPan : event.key === 'ArrowRight' ? -keyboardPan : 0;
      const y = event.key === 'ArrowUp' ? keyboardPan : event.key === 'ArrowDown' ? -keyboardPan : 0;
      setManual(current => {
        const from = current ?? fit;
        return { ...from, x: from.x + x, y: from.y + y };
      });
      return;
    }
    let next: number;
    switch (event.key) {
      case 'ArrowDown': next = index + 1; break;
      case 'ArrowUp': next = index - 1; break;
      case 'ArrowLeft': next = layout.nodes.findIndex(item => item.key === node.parent); break;
      case 'ArrowRight': next = layout.nodes.findIndex(item => item.key === node.children[0]); break;
      case 'Home': next = 0; break;
      case 'End': next = layout.nodes.length - 1; break;
      default: return;
    }
    event.preventDefault();
    viewport.current?.querySelector<HTMLButtonElement>(`[data-graph-index="${next}"]`)?.focus({ preventScroll: true });
  }

  function startPan(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !event.isPrimary || layout.nodes[nodeIndex(event.target)]) return;
    drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, view };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function movePan(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current;
    if (!start || start.pointerId !== event.pointerId) return;
    setManual({ scale: start.view.scale, x: start.view.x + event.clientX - start.x, y: start.view.y + event.clientY - start.y });
  }

  return (
    <section className="plan-graph" aria-label="실행계획 그래프">
      <div className="plan-graph-toolbar" role="group" aria-label="그래프 화면 제어">
        <button type="button" onClick={() => zoom(zoomStep)} disabled={view.scale >= maxZoom}>확대</button>
        <button type="button" onClick={() => zoom(1 / zoomStep)} disabled={view.scale <= minZoom}>축소</button>
        <button type="button" onClick={() => setManual(null)}>화면 맞춤</button>
        <button type="button" onClick={() => setManual(center(selected, 1))}>선택 노드 확대</button>
        <output aria-label="그래프 배율">{Number((view.scale * 100).toPrecision(3))}%</output>
      </div>
      <p id={hintId} className="plan-graph-hint">선은 XML의 부모·자식 관계를 표시합니다. 빈 공간을 끌거나 Shift+방향키로 화면을 이동하세요.
        Tab으로 들어가 방향키로 노드 사이를 이동하고 Enter로 선택합니다.</p>
      <div ref={viewport} className="plan-graph-viewport" role="group" aria-label="연산자 그래프" aria-describedby={hintId}
        onPointerDown={startPan} onPointerMove={movePan} onLostPointerCapture={() => { drag.current = null; }}
        onKeyDown={onKeyDown}
        onFocus={event => {
          const node = layout.nodes[nodeIndex(event.target)];
          if (node) focusNode(node, event.target.matches(':focus-visible'));
        }}
        onClick={event => {
          const node = layout.nodes[nodeIndex(event.target)];
          if (node) {
            setSelected(node);
            onSelectOperator?.(node.operator);
          }
        }}>
        <div className="plan-graph-stage" style={{ width: layout.width, height: layout.height,
          transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}>
          <GraphScene layout={layout} selected={selected.key} focus={focus} />
        </div>
      </div>
      <section className="plan-selected" aria-label="선택 연산자">
        <h4>{operatorName(op)} · NodeId {op.nodeId ?? missing}</h4>
        {showsCardinalityReview(op) && <p>행 수 차이 검토</p>}
        <OperatorDetails key={selected.key} op={op} review={review} />
      </section>
    </section>
  );
}

export function ExecutionPlanGraph({ plan, operators, review, selectedOperatorKey, onSelectOperator }: {
  plan: QueryPlan; operators: ReadonlyMap<string, PlanOperator>; review?: OperatorReview;
  selectedOperatorKey?: string;
  onSelectOperator?: (op: PlanOperator) => void;
}) {
  const graph = useMemo(() => {
    if (plan.operatorKeys.length > maxGraphNodes) return { kind: 'limit' } as const;
    const data = preparePlanGraph(plan, operators);
    return data.kind === 'ready' ? { kind: 'ready' as const, layout: layoutPlanGraph(data) } : data;
  }, [plan, operators]);

  if (graph.kind === 'limit')
    return <p role="status">그래프는 계획당 최대 {maxGraphNodes}개 연산자를 표시합니다. 이 계획은 목록 또는 계층 보기에서 탐색할 수 있습니다.</p>;
  if (graph.kind === 'invalid') return <p role="alert">그래프를 표시할 수 없습니다. {graph.reason}</p>;
  if (graph.layout.nodes.length === 0) return <p role="status">그래프에 표시할 연산자가 없습니다.</p>;
  return <GraphViewport layout={graph.layout} review={review}
    selectedOperatorKey={selectedOperatorKey} onSelectOperator={onSelectOperator} />;
}

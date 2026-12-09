import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import type { StructureEdge } from '../types/structure';
import { ProcedureFlowGraph } from './ProcedureFlowGraph';

afterEach(cleanup);

function flow(actors: number, endpoints: number, count: number) {
  const list = Array.from({ length: actors }, (_, index) => 'stmt-' + index);
  const edges = Array.from({ length: count }, (_, index): StructureEdge => {
    const statementKey = list[Math.floor(index / endpoints)];
    return { from: 'obj-' + index % endpoints, to: statementKey, kind: 'read', statementKey };
  });
  render(<ProcedureFlowGraph edges={edges} actorsByKey={new Set(list)}
    label={key => key} nodeType={() => 'test'} navigate={() => undefined} />);
}

test.each([499, 500, 501])('retains list totals at the %i-node graph boundary', nodes => {
  flow(1, nodes - 1, nodes - 1);
  expect(screen.getByRole('status').textContent).toContain(nodes + '개');
  expect(screen.queryByText('관계 그래프 열기') !== null).toBe(nodes <= 500);
  fireEvent.click(screen.getByRole('button', { name: '다음 페이지' }));
  expect(screen.getByText('26–50 / ' + (nodes - 1))).toBeTruthy();
});

test.each([2499, 2500, 2501])('retains list totals at the %i-edge graph boundary', count => {
  flow(101, 25, count);
  expect(screen.queryByText('관계 그래프 열기') !== null).toBe(count <= 2500);
  fireEvent.click(screen.getByRole('button', { name: '다음 페이지' }));
  expect(screen.getByText('26–50 / ' + count)).toBeTruthy();
});

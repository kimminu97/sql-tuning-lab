import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { rewriteStates, stateLabels, type GenerateRewrite, type RewriteOption, type RewriteState } from '../rewriteCandidates';
import type { Finding, SqlRange } from '../types/analysis';
import { FindingCard } from './FindingCard';

const pageSizes = [25, 50, 100] as const;
type Filters = { rule: string; severity: '' | Finding['severity']; order: 'position' | 'rule'; rewrite: '' | RewriteState };
type Entry = { finding: Finding; index: number; options?: RewriteOption[] };
const initialFilters: Filters = { rule: '', severity: '', order: 'position', rewrite: '' };

function filteredEntries(entries: Entry[], { rule, severity, order, rewrite }: Filters) {
  const filtered = rule || severity || rewrite ? entries.filter(({ finding, options }) =>
    (!rule || finding.ruleId === rule) && (!severity || finding.severity === severity) &&
    (!rewrite || options?.some(option => option.state === rewrite))) : entries;
  // The API already orders findings by source range. A stable sort preserves that order within each rule.
  return order === 'rule' ? [...filtered].sort((a, b) => a.finding.ruleId.localeCompare(b.finding.ruleId)) : filtered;
}

export function FindingList({ findings, onSelect, onClear, renderLink, options, generateRewrite }: {
  findings: Finding[];
  onSelect: (range: SqlRange) => void;
  options?: RewriteOption[];
  generateRewrite?: GenerateRewrite;
  onClear: () => void;
  renderLink?: (finding: Finding) => ReactNode;
}) {
  const [filters, setFilters] = useState(initialFilters);
  const [pageSize, setPageSize] = useState<number>(50);
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<number | null>(null);
  const entries = useMemo(() => {
    const byFinding = new Map<number, RewriteOption[]>();
    for (const option of options ?? []) {
      const group = byFinding.get(option.findingIndex);
      if (group) group.push(option); else byFinding.set(option.findingIndex, [option]);
    }
    return findings.map((finding, index) => ({ finding, index, options: byFinding.get(index) }));
  }, [findings, options]);
  const rules = useMemo(() => [...new Set(findings.map(finding => finding.ruleId))].sort(), [findings]);
  const filtered = useMemo(() => filteredEntries(entries, filters), [entries, filters]);
  const pages = Math.ceil(filtered.length / pageSize);
  const current = Math.min(page, Math.max(0, pages - 1));
  const start = current * pageSize;
  const end = Math.min(filtered.length, start + pageSize);
  const displayed = useMemo(() => filtered.slice(start, end), [filtered, start, end]);
  const compact = findings.length > pageSizes[1];
  const hasPageControls = findings.length > pageSizes[0];

  function changeFilters(next: Filters) {
    setFilters(next);
    const target = selected === null ? -1 : filteredEntries(entries, next).findIndex(entry => entry.index === selected);
    setPage(target < 0 ? 0 : Math.floor(target / pageSize));
    if (selected !== null && target < 0) {
      setSelected(null);
      onClear();
    }
  }

  function resize(size: number) {
    const index = selected === null ? start : filtered.findIndex(entry => entry.index === selected);
    setPage(Math.floor(Math.max(0, index) / size));
    setPageSize(size);
  }

  const activate = useCallback((index: number, finding: Finding) => {
    setSelected(index);
    onSelect(finding);
  }, [onSelect]);

  function pageButton(label: string, target: number, disabled: boolean) {
    return <button type="button" aria-disabled={disabled} onClick={() => { if (!disabled) setPage(target); }}>{label}</button>;
  }

  return <>
    <div className="finding-tools">
      <div className="finding-filters">
        <label>진단 규칙<select value={filters.rule} onChange={event => changeFilters({ ...filters, rule: event.target.value })}>
          <option value="">전체 규칙</option>
          {rules.map(rule => <option key={rule}>{rule}</option>)}
        </select></label>
        <label>심각도<select value={filters.severity}
          onChange={event => changeFilters({ ...filters, severity: event.target.value as Filters['severity'] })}>
          <option value="">전체 심각도</option><option value="warning">경고</option><option value="info">정보</option>
        </select></label>
        <label>정렬<select value={filters.order}
          onChange={event => changeFilters({ ...filters, order: event.target.value as Filters['order'] })}>
          <option value="position">원문 위치</option><option value="rule">규칙 ID 순</option>
        </select></label>
        {options && <label>개선 후보 상태<select value={filters.rewrite}
          onChange={event => changeFilters({ ...filters, rewrite: event.target.value as Filters['rewrite'] })}>
          <option value="">전체 개선 상태</option>
          {rewriteStates.map(key => <option key={key} value={key}>{stateLabels[key]}</option>)}
        </select></label>}
        {hasPageControls && <label>페이지당 진단<select value={pageSize} onChange={event => resize(Number(event.target.value))}>
          {pageSizes.map(size => <option key={size} value={size}>{size}개</option>)}
        </select></label>}
      </div>
      <p className="finding-range" role="status">
        <span>현재 표시 <strong>{filtered.length ? `${start + 1}–${end} / ${filtered.length}` : '0 / 0'}</strong></span>
        <span>페이지 {pages ? current + 1 : 0} / {pages}</span>
      </p>
      {hasPageControls && <div className="finding-pages" role="group" aria-label="진단 페이지 이동">
        {pageButton('첫 진단 페이지', 0, current === 0)}
        {pageButton('이전 진단 페이지', current - 1, current === 0)}
        {pageButton('다음 진단 페이지', current + 1, current + 1 >= pages)}
        {pageButton('마지막 진단 페이지', pages - 1, current + 1 >= pages)}
      </div>}
    </div>
    {displayed.length ? <ul className="findings">
      {displayed.map(({ finding, index, options: findingOptions }) => <FindingCard key={index} index={index} finding={finding}
        selected={selected === index} compact={compact} onSelect={activate} renderLink={renderLink} options={findingOptions}
        generateRewrite={generateRewrite} onLocate={onSelect} />)}
    </ul> : <p>필터에 해당하는 진단이 없습니다.</p>}
  </>;
}


import type { ReportDocument } from './reportDocument';
import type { ReportBlock } from './reportSources';

// Encode Markdown delimiters and characters used in automatic URL recognition.
const punctuation = /[!-/:-@[-\x60{-~]/g;
const entity = (character: string) => '&#' + character.charCodeAt(0) + ';';
const lines = (value: string) => value.split(/\r\n?|\n/);
const markdownLine = (line: string) => line.replace(punctuation, entity).replace(/^[ \t]+/, indentation =>
  Array.from(indentation, entity).join(''));
const markdownText = (value: string) => lines(value).map(markdownLine).join('  \n');
const markdownCell = (value: string) => lines(value).map(markdownLine).join('<br>');

function markdownBlock(block: ReportBlock) {
  switch (block.kind) {
    case 'text': return markdownText(block.text);
    case 'list': return block.items.map(item => '- ' + markdownCell(item)).join('\n');
    case 'table': {
      const row = (cells: string[]) => '| ' + cells.map(markdownCell).join(' | ') + ' |';
      return ['**' + markdownCell(block.caption) + '**', '', row(block.headers), row(block.headers.map(() => '---')),
        ...block.rows.map(row)].join('\n');
    }
  }
}

export function toMarkdown(report: ReportDocument) {
  return ['# ' + markdownCell(report.title), '작성 시각 (UTC) · ' + markdownCell(report.authoredAt),
    ...report.sections.map(section => ['## ' + markdownCell(section.title), ...section.blocks.map(markdownBlock)].join('\n\n')),
  ].join('\n\n') + '\n';
}

const htmlEntities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, char => htmlEntities[char]);
const htmlText = (value: string) => lines(value).map(escapeHtml).join('<br>');

function htmlBlock(block: ReportBlock) {
  switch (block.kind) {
    case 'text': return '<p>' + htmlText(block.text) + '</p>';
    case 'list': return '<ul>' + block.items.map(item => '<li>' + htmlText(item) + '</li>').join('') + '</ul>';
    case 'table': return '<table><caption>' + htmlText(block.caption) + '</caption><thead><tr>' +
      block.headers.map(header => '<th scope="col">' + htmlText(header) + '</th>').join('') + '</tr></thead><tbody>' +
      block.rows.map(row => '<tr>' + row.map((cell, index) => index === 0
        ? '<th scope="row">' + htmlText(cell) + '</th>' : '<td>' + htmlText(cell) + '</td>').join('') + '</tr>').join('') +
      '</tbody></table>';
  }
}

const printStyles = [
  ':root{color-scheme:light;font-family:system-ui,"Malgun Gothic",sans-serif;color:#14222b;background:#fff}',
  'body{margin:0}main{max-width:66rem;margin:0 auto;padding:1.5rem 1rem 3rem;overflow-wrap:anywhere}',
  'h1{font-size:2rem;margin:0 0 .5rem}h2{font-size:1.25rem}section{border-top:1px solid #c4d0d7;margin-top:1.4rem}',
  'table{border-collapse:collapse;width:100%;margin:1rem 0;text-align:left}caption{text-align:left;font-weight:bold;padding:.35rem 0}',
  'th,td{border-bottom:1px solid #c4d0d7;padding:.45rem;vertical-align:top}thead{background:#ecf3f5}',
  '@media print{@page{margin:14mm}main{padding:0}h2,caption{break-after:avoid}tr{break-inside:avoid}thead{display:table-header-group}}',
].join('\n');

export function toHtml(report: ReportDocument) {
  const sections = report.sections.map(section => '<section><h2>' + htmlText(section.title) + '</h2>\n' +
    section.blocks.map(htmlBlock).join('\n') + '\n</section>').join('\n');
  return '<!doctype html>\n<html lang="ko"><head><meta charset="utf-8">\n' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">\n' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">\n' +
    '<title>' + escapeHtml(report.title) + '</title><style>' + printStyles + '</style></head>\n<body><main>' +
    '<h1>' + htmlText(report.title) + '</h1><p>작성 시각 (UTC) · ' + escapeHtml(report.authoredAt) + '</p>\n' +
    sections + '\n</main></body></html>\n';
}

export function downloadReport(report: ReportDocument, format: 'md' | 'html') {
  const markdown = format === 'md';
  const blob = new Blob([markdown ? toMarkdown(report) : toHtml(report)], {
    type: markdown ? 'text/markdown;charset=utf-8' : 'text/html;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'sql-tuning-report.' + format;
  document.body.append(link);
  try { link.click(); } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

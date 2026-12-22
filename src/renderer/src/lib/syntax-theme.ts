import type { CSSProperties } from 'react'

/**
 * Prism theme for react-syntax-highlighter driven by the design-token CSS
 * variables, so it follows light/dark automatically.
 */
const base: CSSProperties = {
  color: 'var(--text-primary)',
  background: 'none',
  fontFamily: "'JetBrains Mono Variable', 'JetBrains Mono', 'SF Mono', Consolas, monospace",
  textAlign: 'left',
  whiteSpace: 'pre',
  wordSpacing: 'normal',
  wordBreak: 'normal',
  wordWrap: 'normal',
  tabSize: 2,
  hyphens: 'none',
}

const keyword: CSSProperties = { color: 'var(--syntax-keyword)' }
const string: CSSProperties = { color: 'var(--syntax-string)' }
const comment: CSSProperties = { color: 'var(--syntax-comment)', fontStyle: 'italic' }
const fn: CSSProperties = { color: 'var(--syntax-function)' }
const num: CSSProperties = { color: 'var(--syntax-number)' }
const op: CSSProperties = { color: 'var(--syntax-operator)' }

export const miraSyntaxTheme: Record<string, CSSProperties> = {
  'code[class*="language-"]': base,
  'pre[class*="language-"]': { ...base, overflow: 'auto' },
  comment,
  prolog: comment,
  doctype: comment,
  cdata: comment,
  punctuation: { color: 'var(--text-secondary)' },
  namespace: { opacity: 0.8 },
  property: fn,
  tag: keyword,
  boolean: num,
  number: num,
  constant: num,
  symbol: num,
  deleted: { color: 'var(--accent-red)' },
  selector: string,
  'attr-name': fn,
  string,
  char: string,
  builtin: fn,
  inserted: { color: 'var(--accent-green)' },
  operator: op,
  entity: op,
  url: string,
  variable: { color: 'var(--text-primary)' },
  atrule: keyword,
  'attr-value': string,
  function: fn,
  'class-name': fn,
  keyword,
  regex: num,
  important: { ...keyword, fontWeight: 600 },
  bold: { fontWeight: 600 },
  italic: { fontStyle: 'italic' },
}

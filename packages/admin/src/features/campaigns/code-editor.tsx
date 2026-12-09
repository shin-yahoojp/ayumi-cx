import { css } from '@codemirror/lang-css'
import { html } from '@codemirror/lang-html'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { tags } from '@lezer/highlight'
import { basicSetup } from 'codemirror'
import { useEffect, useId, useImperativeHandle, useRef, type Ref } from 'react'
import { cx } from '../../ui/index.js'

export interface CodeEditorHandle {
  insertAtCursor: (text: string) => boolean
}

export interface CodeEditorProps {
  label: string
  language: 'html' | 'css'
  value: string
  onChange: (value: string) => void
  readOnly?: boolean
  hint?: string
  error?: string | null
  maxLength: number
  bare?: boolean
  handle?: Ref<CodeEditorHandle>
}

function editability(readOnly: boolean) {
  return [EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]
}

export const CODE_EDITOR_ATTRIBUTE = 'data-code-editor'

const consoleTheme = EditorView.theme({
  '&': { color: 'var(--color-ink)', backgroundColor: 'var(--color-surface)', fontSize: '13px' },
  '.cm-scroller': { lineHeight: '20px', fontFamily: 'inherit' },
  '&.cm-focused': { outline: '3px solid var(--color-focus)', outlineOffset: '-1px' },
  '.cm-content': { caretColor: 'var(--color-ink)' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--color-ink)' },
  '.cm-gutters': {
    backgroundColor: 'var(--color-subtle)',
    color: 'var(--color-muted)',
    borderRight: '1px solid var(--color-line)',
  },
  '.cm-activeLine': { backgroundColor: 'var(--color-subtle)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--color-accent-soft)', color: 'var(--color-ink)' },
  '.cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
    backgroundColor: 'var(--color-accent-soft)',
  },
  '.cm-matchingBracket, &.cm-focused .cm-matchingBracket': {
    backgroundColor: 'var(--color-accent-soft)',
    outline: '1px solid var(--color-accent)',
  },
  '.cm-tooltip, .cm-panels': {
    backgroundColor: 'var(--color-surface)',
    color: 'var(--color-ink)',
    border: '1px solid var(--color-line)',
  },
  '.cm-tooltip-autocomplete ul li[aria-selected]': {
    backgroundColor: 'var(--color-accent)',
    color: 'var(--color-on-accent)',
  },
  '.cm-foldPlaceholder': {
    backgroundColor: 'var(--color-subtle)',
    color: 'var(--color-muted)',
    border: '1px solid var(--color-line)',
  },
})

const consoleHighlight = HighlightStyle.define([
  { tag: [tags.tagName, tags.angleBracket], color: 'var(--ay-code-tag)' },
  { tag: [tags.attributeName, tags.propertyName], color: 'var(--ay-code-attribute)' },
  { tag: [tags.string, tags.attributeValue], color: 'var(--ay-code-string)' },
  { tag: [tags.comment, tags.meta], color: 'var(--ay-code-comment)', fontStyle: 'italic' },
  { tag: [tags.keyword, tags.className, tags.definitionKeyword], color: 'var(--ay-code-keyword)' },
  { tag: [tags.number, tags.unit, tags.color, tags.atom], color: 'var(--ay-code-number)' },
  { tag: tags.invalid, color: 'var(--color-danger)', textDecoration: 'underline' },
])

export function CodeEditor({
  label,
  language,
  value,
  onChange,
  readOnly = false,
  hint,
  error,
  maxLength,
  bare = false,
  handle,
}: CodeEditorProps) {
  const id = useId()
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const onChangeRef = useRef(onChange)
  const editable = useRef(new Compartment())
  const attributes = useRef(new Compartment())
  const labelId = `${id}-label`
  const hintId = hint ? `${id}-hint` : undefined
  const errorId = error ? `${id}-error` : undefined
  const describedBy = [hintId, errorId].filter(Boolean).join(' ')

  useEffect(() => {
    onChangeRef.current = onChange
  }, [onChange])

  const initial = useRef({ value, language, readOnly, maxLength })

  useEffect(() => {
    const parent = host.current
    if (!parent) return undefined
    const { value: doc, language: mode, readOnly: locked, maxLength: limit } = initial.current
    const created = new EditorView({
      parent,
      state: EditorState.create({
        doc,
        extensions: [
          basicSetup,
          consoleTheme,
          syntaxHighlighting(consoleHighlight),
          mode === 'html' ? html({ autoCloseTags: false }) : css(),
          EditorView.lineWrapping,
          EditorState.changeFilter.of((transaction) => transaction.newDoc.length <= limit),
          editable.current.of(editability(locked)),
          attributes.current.of([]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChangeRef.current(update.state.doc.toString())
          }),
        ],
      }),
    })
    view.current = created
    return () => {
      created.destroy()
      view.current = null
    }
  }, [])

  useEffect(() => {
    view.current?.dispatch({
      effects: attributes.current.reconfigure(
        EditorView.contentAttributes.of({
          'aria-labelledby': labelId,
          'aria-multiline': 'true',
          ...(describedBy ? { 'aria-describedby': describedBy } : {}),
          spellcheck: 'false',
        }),
      ),
    })
  }, [labelId, describedBy])

  useEffect(() => {
    const current = view.current
    if (!current || current.state.doc.toString() === value) return
    current.dispatch({ changes: { from: 0, to: current.state.doc.length, insert: value } })
  }, [value])

  useEffect(() => {
    view.current?.dispatch({ effects: editable.current.reconfigure(editability(readOnly)) })
  }, [readOnly])

  useImperativeHandle(
    handle,
    () => ({
      insertAtCursor(text: string): boolean {
        const current = view.current
        if (!current || current.state.readOnly) return false
        const before = current.state.doc
        current.dispatch(current.state.replaceSelection(text))
        current.focus()
        return !current.state.doc.eq(before)
      },
    }),
    [],
  )

  return (
    <div className="flex flex-col gap-1">
      <span id={labelId} className={bare ? 'sr-only' : 'text-sm font-semibold text-ink'}>
        {label}
      </span>
      <div
        ref={host}
        {...{ [CODE_EDITOR_ATTRIBUTE]: language }}
        className={cx(
          'max-h-[24rem] min-h-60 overflow-auto bg-surface font-mono text-[13px]',
          bare ? '' : 'rounded-md border border-line-strong',
        )}
      />
      {hint ? (
        <p id={hintId} className="text-xs text-muted">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} className="text-xs font-semibold text-danger">
          {error}
        </p>
      ) : null}
    </div>
  )
}

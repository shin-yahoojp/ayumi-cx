import { EditorView } from '@codemirror/view'
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { CodeEditor } from '../../src/features/campaigns/code-editor.js'

describe('CodeEditor', () => {
  it('mounts CodeMirror with an accessible name and reports edits', () => {
    const onChange = vi.fn()
    render(<CodeEditor label="HTML" language="html" value="<p>a</p>" onChange={onChange} maxLength={50} />)
    const content = screen.getByRole('textbox', { name: 'HTML' })
    const view = EditorView.findFromDOM(content)
    expect(view?.state.doc.toString()).toBe('<p>a</p>')
    view?.dispatch({ changes: { from: 0, insert: 'x' } })
    expect(onChange).toHaveBeenCalledWith('x<p>a</p>')
  })
})

describe('CodeEditor in a box', () => {
  it('keeps its name for assistive technology when the label is not shown', () => {
    render(<CodeEditor bare label="CSS" language="css" value="a{}" onChange={vi.fn()} maxLength={50} />)
    expect(screen.getByText('CSS')).toHaveClass('sr-only')
    expect(screen.getByRole('textbox', { name: 'CSS' })).toBeInTheDocument()
  })

  it('does not accept edits while read-only', () => {
    render(<CodeEditor label="CSS" language="css" value="a{}" onChange={vi.fn()} maxLength={50} readOnly />)
    expect(screen.getByRole('textbox', { name: 'CSS' })).toHaveAttribute('aria-readonly', 'true')
  })
})

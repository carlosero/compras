import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { App } from './App'

describe('App', () => {
  it('shows the name and the four sections in the order of the store', () => {
    render(<App />)
    expect(screen.getByRole('heading', { name: 'Compras' })).toBeInTheDocument()
    const sections = within(screen.getByRole('list', { name: 'Secciones' })).getAllByRole(
      'listitem',
    )
    expect(sections.map((item) => item.textContent)).toEqual([
      'Produce',
      'Dairy',
      'Carnes',
      'Pasillos',
    ])
  })
})

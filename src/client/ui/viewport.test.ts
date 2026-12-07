import { afterEach, describe, expect, it } from 'vitest'
import { trackVisibleArea, visibleArea } from './viewport'

describe('visibleArea', () => {
  it('is the whole screen without a keyboard', () => {
    expect(visibleArea(800, { height: 800, offsetTop: 0, scale: 1 })).toEqual({
      top: 0,
      height: 800,
      keyboard: 0,
    })
  })

  it('leaves out what the keyboard covers', () => {
    expect(visibleArea(800, { height: 460.4, offsetTop: 0, scale: 1 })).toEqual({
      top: 0,
      height: 460,
      keyboard: 340,
    })
  })

  it('follows the page when the browser scrolls it above the keyboard (iOS)', () => {
    expect(visibleArea(800, { height: 450, offsetTop: 120, scale: 1 })).toEqual({
      top: 120,
      height: 450,
      keyboard: 230,
    })
  })

  it('takes a zoomed-in page for what it is, not for a keyboard', () => {
    expect(visibleArea(800, { height: 400, offsetTop: 100, scale: 2 })).toEqual({
      top: 0,
      height: 800,
      keyboard: 0,
    })
  })

  it('ignores less than a pixel (rounding)', () => {
    expect(visibleArea(800, { height: 799.6, offsetTop: 0, scale: 1 })).toEqual({
      top: 0,
      height: 800,
      keyboard: 0,
    })
  })
})

describe('trackVisibleArea', () => {
  const root = document.documentElement

  afterEach(() => {
    root.removeAttribute('style')
    root.removeAttribute('data-keyboard')
  })

  function fakeViewport(height: number) {
    return Object.assign(new EventTarget(), { height, offsetTop: 0, scale: 1 })
  }

  it('keeps the variables of the CSS in step with the keyboard', () => {
    const viewport = fakeViewport(800)
    const stop = trackVisibleArea({
      innerHeight: 800,
      visualViewport: viewport as unknown as VisualViewport,
      document,
    })
    expect(root.style.getPropertyValue('--keyboard-inset')).toBe('0px')
    expect(root.style.getPropertyValue('--visible-height')).toBe('800px')
    expect(root.hasAttribute('data-keyboard')).toBe(false)

    viewport.height = 500
    viewport.dispatchEvent(new Event('resize'))
    expect(root.style.getPropertyValue('--keyboard-inset')).toBe('300px')
    expect(root.style.getPropertyValue('--visible-height')).toBe('500px')
    expect(root.hasAttribute('data-keyboard')).toBe(true)

    viewport.offsetTop = 40
    viewport.dispatchEvent(new Event('scroll'))
    expect(root.style.getPropertyValue('--visible-top')).toBe('40px')
    expect(root.style.getPropertyValue('--keyboard-inset')).toBe('260px')

    stop()
    viewport.height = 800
    viewport.offsetTop = 0
    viewport.dispatchEvent(new Event('resize'))
    expect(root.style.getPropertyValue('--keyboard-inset')).toBe('260px')
  })

  it('does nothing in a browser without visualViewport', () => {
    const stop = trackVisibleArea({ innerHeight: 800, visualViewport: null, document })
    expect(root.style.getPropertyValue('--keyboard-inset')).toBe('')
    stop()
  })
})

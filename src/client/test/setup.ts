import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'

afterEach(() => {
  cleanup()
  // What the app keeps on the device (the account, its list) stays in its test.
  localStorage.clear()
})

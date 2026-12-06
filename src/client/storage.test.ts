import { describe, expect, it } from 'vitest'
import {
  accountKey,
  deviceStorage,
  forgetAccount,
  readJson,
  rememberAccount,
  rememberedAccount,
  writeJson,
} from './storage'
import { memoryStorage } from './test/storage'

const ANA = { id: 'cuenta-de-ana', email: 'ana@example.com' }
const LUIS = { id: 'cuenta-de-luis', email: 'luis@example.com' }

describe('what the device keeps', () => {
  it('remembers the last account that entered, and forgets it on leaving', () => {
    const storage = memoryStorage()
    expect(rememberedAccount(storage)).toBeNull()
    rememberAccount(ANA, storage)
    writeJson(storage, accountKey(ANA.id, 'list'), { revision: 3 })
    expect(rememberedAccount(storage)).toEqual(ANA)

    forgetAccount(ANA.id, storage)
    expect(rememberedAccount(storage)).toBeNull()
    expect(storage.contents()).toEqual({})
  })

  it('keeps only the account that entered last: what another one left goes', () => {
    const storage = memoryStorage({ 'otra-app': 'se queda' })
    rememberAccount(ANA, storage)
    writeJson(storage, accountKey(ANA.id, 'list'), { revision: 3 })
    writeJson(storage, accountKey(ANA.id, 'outbox'), [])
    rememberAccount(LUIS, storage)
    writeJson(storage, accountKey(LUIS.id, 'list'), { revision: 1 })
    rememberAccount(LUIS, storage)

    expect(storage.contents()).toEqual({
      'otra-app': 'se queda',
      'compras:v1:account': LUIS,
      'compras:v1:cuenta-de-luis:list': { revision: 1 },
    })
  })

  it('leaving with another account kept does not forget that one', () => {
    const storage = memoryStorage()
    rememberAccount(LUIS, storage)
    forgetAccount(ANA.id, storage)
    expect(rememberedAccount(storage)).toEqual(LUIS)
  })

  it('takes what cannot be read as nothing kept', () => {
    const storage = memoryStorage()
    storage.setItem('compras:v1:account', '{roto')
    expect(rememberedAccount(storage)).toBeNull()
    storage.setItem('compras:v1:account', JSON.stringify({ email: 'ana@example.com' }))
    expect(rememberedAccount(storage)).toBeNull()
  })

  it('works where the browser keeps nothing', () => {
    const full = memoryStorage()
    full.setItem = () => {
      throw new DOMException('Lleno.', 'QuotaExceededError')
    }
    expect(() => writeJson(full, 'x', 1)).not.toThrow()
    expect(() => rememberAccount(ANA, null)).not.toThrow()
    expect(() => forgetAccount(ANA.id, null)).not.toThrow()
    expect(rememberedAccount(null)).toBeNull()
    expect(readJson(null, 'x')).toBeNull()
    expect(deviceStorage()).toBe(localStorage)
  })
})

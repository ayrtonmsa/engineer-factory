import { assert } from './files.mjs'

export const supportedLocales = ['pt-BR', 'en']

export function normalizeLocale(value) {
  if (typeof value === 'string' && value.toLowerCase().startsWith('en')) return 'en'
  return 'pt-BR'
}

export function validateLocale(value) {
  assert(supportedLocales.includes(value), 'Selecione pt-BR ou en para o idioma.')
  return value
}

export function factoryLocale(store) {
  try {
    return normalizeLocale(store.get('settings', 'runtime')?.locale)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return 'pt-BR'
  }
}

export function proseLanguage(locale) {
  return normalizeLocale(locale) === 'en' ? 'English' : 'Portuguese'
}

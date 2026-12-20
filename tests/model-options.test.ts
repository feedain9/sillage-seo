import assert from 'node:assert/strict'
import test from 'node:test'
import {
  type Catalog,
  defaults,
  effortName,
  extendedEffort,
  fallbackCatalog,
  isEffort,
  isModelId,
  validateOptions,
} from '../src/model-options.ts'

const catalog: Catalog = {
  source: 'cli',
  models: [
    {
      id: 'gpt-test',
      label: 'GPT Test',
      isDefault: true,
      efforts: ['low', 'high', 'persistent'],
      defaultEffort: 'low',
    },
    { id: 'gpt-small', label: 'GPT Small', efforts: ['low'] },
    { id: 'gpt-fixed', label: 'GPT Fixed', efforts: [] },
  ],
}

test('la réflexion est propre au modèle et les choix périmés doivent être corrigés', () => {
  assert.deepEqual(validateOptions(catalog, defaults), defaults)
  for (const model of ['', 'gpt-test']) {
    const options = { model, effort: 'persistent' }
    assert.deepEqual(validateOptions(catalog, options), options)
  }
  for (const model of ['gpt-small', 'gpt-fixed']) {
    assert.throws(() => validateOptions(catalog, { model, effort: 'high' }), /Niveau de réflexion/)
    assert.deepEqual(validateOptions(catalog, { model, effort: '' }), { model, effort: '' })
  }
  assert.throws(() => validateOptions(catalog, { model: 'absent', effort: '' }), /Modèle indisponible/)
})

test('les choix par défaut restent disponibles sans catalogue et aucun niveau n’est inventé', () => {
  for (const id of ['codex', 'claude'] as const) {
    const fallback = fallbackCatalog(id)
    assert.deepEqual(validateOptions(fallback, defaults), defaults)
    assert.throws(() => validateOptions(fallback, { model: '', effort: 'high' }), /Niveau de réflexion/)
    assert.ok(fallback.models.every((row) => !row.efforts.length))
  }
  const fallback = fallbackCatalog('claude')
  assert.equal(validateOptions(fallback, { model: 'sonnet', effort: '' }).model, 'sonnet')
  assert.throws(
    () => validateOptions(fallback, { model: 'gpt-test', effort: '' }),
    /Modèle indisponible/,
  )
})

test('les niveaux de réflexion prolongés ont un libellé et un délai adaptés', () => {
  assert.equal(effortName('xhigh'), 'Très élevée')
  assert.equal(extendedEffort('high'), false)
  for (const level of ['xhigh', 'max', 'ultra', 'persistent']) assert.equal(extendedEffort(level), true)
})

test('les champs du modèle et de la réflexion refusent les options parasites', () => {
  for (const bad of [false, null, {}, 2, '--model', 'a\nb', 'x y', 'x'.repeat(121), 'é'])
    assert.equal(isModelId(bad), false)
  for (const bad of [false, null, 'constructor', 'toString', '__proto__', 'max\n', 'unknown'])
    assert.equal(isEffort(bad), false)
  assert.equal(isModelId('opus[1m]'), true)
  assert.throws(() => validateOptions(catalog, { model: '--help', effort: '' }), /invalides/)
})

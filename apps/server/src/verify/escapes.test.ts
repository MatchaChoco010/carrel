import assert from 'node:assert/strict'
import { test } from 'node:test'
import { repairLatexEscapes } from './escapes.ts'

test('エスケープとして読まれたコマンドの先頭を戻す(#347)', () => {
  assert.equal(repairLatexEscapes('$\u0008oldsymbol{x}$'), '$\\boldsymbol{x}$')
  assert.equal(repairLatexEscapes('$\u000crac{a}{b}$'), '$\\frac{a}{b}$')
  assert.equal(repairLatexEscapes('$\rho$'), '$\\rho$')
  assert.equal(repairLatexEscapes('&nbsp; $\triangleright$ と $\textbf{J}$'), '&nbsp; $\\triangleright$ と $\\textbf{J}$')
})

test('NUL はバックスラッシュに戻し、端末の制御列は消す(#347)', () => {
  assert.equal(repairLatexEscapes('$\u0000mu_C$'), '$\\mu_C$')
  assert.equal(repairLatexEscapes('a\u0000 b'), 'a b')
  assert.equal(repairLatexEscapes('$\u001b[1mσ\u001b[0m_\\perp$'), '$σ_\\perp$')
})

test('コマンドとして読めない制御文字と、行頭のタブはそのまま残す', () => {
  assert.equal(repairLatexEscapes('\tindented'), '\tindented')
  assert.equal(repairLatexEscapes('a\n\tb'), 'a\n\tb')
  assert.equal(repairLatexEscapes('a\tB'), 'a\tB')
  assert.equal(repairLatexEscapes('$$\nu(x)$$'), '$$\nu(x)$$')
})

import { assert, test } from 'orca/testing'
import { formatRelativeTime, getStrings, resolveLocale } from './i18n.ts'
import { allocateNextPort, RESERVED_MAIN_ORCA_PORT, validatePortCandidate } from './protocol.ts'
import { encodeQrMatrix, renderQrPng, renderQrPngDataUrl } from './qr.ts'

test('encodes QR matrices cleanly across short, real Orca pairing URL, and long payloads', () => {
  const shortMat = encodeQrMatrix('https://onorca.dev', 'L')
  assert.equal(shortMat.version, 2)
  assert.equal(shortMat.size, 25)
  assert.equal(shortMat.modules.length, 25 * 25)

  // Verify top-left 7x7 finder pattern border is dark
  for (let i = 0; i < 7; i += 1) {
    assert.equal(shortMat.modules[i], 1)
    assert.equal(shortMat.modules[6 * shortMat.size + i], 1)
  }

  // Real 344-byte Orca 1.4.326 mobile pairing URL
  const realOrcaUrl =
    'orca://pair?code=eyJ2IjoyLCJlbmRwb2ludCI6IndzOi8vMTkyLjE2OC42OC4xNjU6Njg5OCIsImRldmljZVRva2VuIjoiM2FlZjQ0NTcwZDNkODQwODQzYTAzOTFkNWY2NmE3YmJmYzE3NDM0NWU2ZDc4Mzk1IiwicHVibGljS2V5QjY0IjoicjhOeGVSWU5NM1VWaU03Tys3MUVGRXF6Z2F5VlZSUnRDYUo0S1NxOXNDQT0iLCJwYWlyZWREZXZpY2VJZCI6IjJiMjhjNzEyLWZiYjgtNDYwOC04NTQyLWZhZWMxYjY1Njc3YiIsInNjb3BlIjoibW9iaWxlIn0'
  const realMat = encodeQrMatrix(realOrcaUrl, 'L')
  assert.ok(realMat.version >= 11 && realMat.version <= 14)
  assert.equal(realMat.size, realMat.version * 4 + 17)

  // Long payload (617 bytes) & ECC M support
  const longMat = encodeQrMatrix(`orca://pair?code=${'A'.repeat(600)}`, 'L')
  assert.ok(longMat.version >= 15 && longMat.version <= 20)

  const eccMMat = encodeQrMatrix('orca://pair?code=medium-ecc-test', 'M')
  assert.equal(eccMMat.ecc, 'M')

  assert.throws(() => encodeQrMatrix(''), /empty/i)
  assert.throws(() => encodeQrMatrix('x'.repeat(2000)), /exceeds/i)
})

test('renders crisp PNG buffers with valid header, dimensions, and data URL encoding', () => {
  const payload = 'orca://pair?scope=mobile&code=sample-mobile-123'
  const mat = encodeQrMatrix(payload, 'L')
  const scale = 4
  const quietZone = 4
  const png = renderQrPng(payload, { scale, quietZone })

  // PNG magic signature
  assert.deepEqual(Array.from(png.subarray(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10])
  // IHDR chunk starts at byte 8 (len=13, type='IHDR')
  assert.equal(png.subarray(12, 16).toString('ascii'), 'IHDR')
  const expectedDim = (mat.size + quietZone * 2) * scale
  assert.equal(png.readUInt32BE(16), expectedDim)
  assert.equal(png.readUInt32BE(20), expectedDim)
  // Bit depth 8, grayscale color type 0
  assert.equal(png[24], 8)
  assert.equal(png[25], 0)
  // Ends with IEND chunk
  assert.equal(png.subarray(png.length - 8, png.length - 4).toString('ascii'), 'IEND')

  const dataUrl = renderQrPngDataUrl(payload)
  assert.ok(dataUrl.startsWith('data:image/png;base64,'))
  const decoded = Buffer.from(dataUrl.slice('data:image/png;base64,'.length), 'base64')
  assert.deepEqual(Array.from(decoded.subarray(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10])
})

test('resolves bilingual locale strings and validates port assignments', () => {
  assert.equal(resolveLocale('zh-CN'), 'zh')
  assert.equal(resolveLocale('zh-Hans'), 'zh')
  assert.equal(resolveLocale('ZH'), 'zh')
  assert.equal(resolveLocale('en-US'), 'en')
  assert.equal(resolveLocale('ja-JP'), 'en')
  assert.equal(resolveLocale(undefined), 'en')

  const en = getStrings('en')
  const zh = getStrings('zh')
  assert.equal(en.runningSummary(2, 3), '2/3 running')
  assert.equal(zh.runningSummary(2, 3), '2/3 运行中')
  assert.equal(formatRelativeTime(10_000, en, 15_000), 'just now')
  assert.equal(formatRelativeTime(0, zh, 120_000), '2 分钟前')

  const configs = [
    { id: 'a', name: 'Alpha', port: 6801 },
    { id: 'b', name: 'Beta', port: 6802 }
  ]
  assert.equal(allocateNextPort(configs), 6803)
  assert.deepEqual(validatePortCandidate(80, configs), { ok: false, code: 'range' })
  assert.deepEqual(validatePortCandidate(RESERVED_MAIN_ORCA_PORT, configs), {
    ok: false,
    code: 'reserved'
  })
  assert.deepEqual(validatePortCandidate(6801, configs), {
    ok: false,
    code: 'conflict',
    conflictName: 'Alpha'
  })
  // Editing Alpha keeps its own port valid
  assert.deepEqual(validatePortCandidate(6801, configs, 'a'), { ok: true })
})

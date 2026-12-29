// Zero-dependency ISO/IEC 18004 QR Code encoder (Versions 1-25, Byte mode, ECC L/M)
// and minimal PNG encoder using Node's built-in node:zlib.
import { deflateSync } from 'node:zlib'

export type QrEccLevel = 'L' | 'M'

export interface QrMatrix {
  version: number
  ecc: QrEccLevel
  size: number
  /** Row-major 0/1 module values (1 = dark, 0 = light), length = size * size. */
  modules: Uint8Array
}

export interface QrPngOptions {
  ecc?: QrEccLevel
  /** Pixels per QR module. Defaults to an integer scale yielding ~280-360px. */
  scale?: number
  /** Quiet zone width in modules on every side (ISO/IEC 18004 recommends >= 4). */
  quietZone?: number
}

const MIN_VERSION = 1
const MAX_VERSION = 25

// Alignment pattern center coordinates per version (ISO/IEC 18004 Annex E, V1..V25).
const ALIGNMENT_POSITIONS: ReadonlyArray<readonly number[]> = [
  [],
  [], // V1
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
  [6, 32, 58],
  [6, 34, 62],
  [6, 26, 46, 66],
  [6, 26, 48, 70],
  [6, 26, 50, 74],
  [6, 30, 54, 78],
  [6, 30, 56, 82],
  [6, 30, 58, 86],
  [6, 34, 62, 90],
  [6, 28, 50, 72, 94],
  [6, 26, 50, 74, 98],
  [6, 30, 54, 78, 102],
  [6, 28, 54, 80, 106],
  [6, 32, 58, 84, 110]
]

// ISO/IEC 18004 Table 9: [ecCodewordsPerBlock, totalBlocks] for V1..V25.
const ECC_BLOCKS_L: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [7, 1],
  [10, 1],
  [15, 1],
  [20, 1],
  [26, 1],
  [18, 2],
  [20, 2],
  [24, 2],
  [30, 2],
  [18, 4],
  [20, 4],
  [24, 4],
  [26, 4],
  [30, 4],
  [22, 6],
  [24, 6],
  [28, 6],
  [30, 6],
  [28, 7],
  [28, 8],
  [28, 8],
  [28, 9],
  [30, 9],
  [30, 10],
  [26, 12]
]

const ECC_BLOCKS_M: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [10, 1],
  [16, 1],
  [26, 1],
  [18, 2],
  [24, 2],
  [16, 4],
  [18, 4],
  [22, 4],
  [22, 5],
  [26, 5],
  [30, 5],
  [22, 8],
  [22, 9],
  [24, 9],
  [24, 10],
  [28, 10],
  [28, 11],
  [26, 13],
  [26, 14],
  [26, 16],
  [26, 17],
  [28, 17],
  [28, 18],
  [28, 20],
  [28, 21]
]

// Format bits: L = 01, M = 00
const ECC_FORMAT_BITS: Record<QrEccLevel, number> = {
  L: 1,
  M: 0
}

// GF(256) lookup tables for primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11D).
const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
{
  let x = 1
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x
    GF_LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255]!
  }
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1])
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1)
    const root = GF_EXP[i]!
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j]!
      next[j + 1] ^= gfMul(poly[j]!, root)
    }
    poly = next
  }
  return poly
}

function rsComputeRemainder(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGeneratorPoly(ecLen)
  const rem = new Uint8Array(ecLen)
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i]! ^ rem[0]!
    rem.copyWithin(0, 1)
    rem[ecLen - 1] = 0
    if (factor !== 0) {
      for (let j = 0; j < ecLen; j += 1) {
        rem[j] ^= gfMul(gen[j + 1]!, factor)
      }
    }
  }
  return rem
}

/** Exact raw data+EC module count for a given QR version. */
function getNumRawDataModules(version: number): number {
  let result = (16 * version + 128) * version + 64
  if (version >= 2) {
    const numAlign = Math.floor(version / 7) + 2
    result -= (25 * numAlign - 10) * numAlign - 55
    if (version >= 7) {
      result -= 36
    }
  }
  return result
}

function getTotalCodewords(version: number): number {
  return Math.floor(getNumRawDataModules(version) / 8)
}

function getDataCodewordsCount(version: number, ecc: QrEccLevel): number {
  const [ecPerBlock, numBlocks] = (ecc === 'M' ? ECC_BLOCKS_M : ECC_BLOCKS_L)[version]!
  return getTotalCodewords(version) - ecPerBlock * numBlocks
}

function getByteCapacity(version: number, ecc: QrEccLevel): number {
  const totalDataBits = getDataCodewordsCount(version, ecc) * 8
  const countBits = version < 10 ? 8 : 16
  return Math.floor((totalDataBits - 4 - countBits) / 8)
}

function appendBits(buf: number[], value: number, bitCount: number): void {
  for (let i = bitCount - 1; i >= 0; i -= 1) {
    buf.push((value >>> i) & 1)
  }
}

function buildDataCodewords(bytes: Uint8Array, version: number, ecc: QrEccLevel): Uint8Array {
  const dataCapacityBytes = getDataCodewordsCount(version, ecc)
  const dataCapacityBits = dataCapacityBytes * 8
  const bits: number[] = []

  // Mode indicator: Byte mode = 0100
  appendBits(bits, 0b0100, 4)
  // Character count indicator
  const countBits = version < 10 ? 8 : 16
  appendBits(bits, bytes.length, countBits)
  // Payload bytes
  for (let i = 0; i < bytes.length; i += 1) {
    appendBits(bits, bytes[i]!, 8)
  }
  // Terminator (up to 4 zero bits)
  const terminatorLen = Math.min(4, dataCapacityBits - bits.length)
  appendBits(bits, 0, terminatorLen)
  // Pad to byte boundary
  while (bits.length % 8 !== 0) {
    bits.push(0)
  }
  // Pad codewords 0xEC, 0x11 alternating
  const padBytes = [0xec, 0x11]
  let padIdx = 0
  while (bits.length < dataCapacityBits) {
    appendBits(bits, padBytes[padIdx % 2]!, 8)
    padIdx += 1
  }

  const out = new Uint8Array(dataCapacityBytes)
  for (let i = 0; i < dataCapacityBytes; i += 1) {
    let val = 0
    for (let b = 0; b < 8; b += 1) {
      val = (val << 1) | bits[i * 8 + b]!
    }
    out[i] = val
  }
  return out
}

function interleaveWithEcc(data: Uint8Array, version: number, ecc: QrEccLevel): Uint8Array {
  const [ecPerBlock, numBlocks] = (ecc === 'M' ? ECC_BLOCKS_M : ECC_BLOCKS_L)[version]!
  const totalCodewords = getTotalCodewords(version)
  const numLongBlocks = totalCodewords % numBlocks
  const numShortBlocks = numBlocks - numLongBlocks
  const shortBlockLen = Math.floor(totalCodewords / numBlocks)
  const shortDataLen = shortBlockLen - ecPerBlock

  const dataBlocks: Uint8Array[] = []
  const ecBlocks: Uint8Array[] = []
  let offset = 0

  for (let i = 0; i < numBlocks; i += 1) {
    const dataLen = i < numShortBlocks ? shortDataLen : shortDataLen + 1
    const block = data.subarray(offset, offset + dataLen)
    offset += dataLen
    dataBlocks.push(block)
    ecBlocks.push(rsComputeRemainder(block, ecPerBlock))
  }

  const result = new Uint8Array(totalCodewords)
  let outIdx = 0
  const maxDataLen = shortDataLen + (numLongBlocks > 0 ? 1 : 0)

  for (let col = 0; col < maxDataLen; col += 1) {
    for (let b = 0; b < numBlocks; b += 1) {
      if (col < dataBlocks[b]!.length) {
        result[outIdx++] = dataBlocks[b]![col]!
      }
    }
  }
  for (let col = 0; col < ecPerBlock; col += 1) {
    for (let b = 0; b < numBlocks; b += 1) {
      result[outIdx++] = ecBlocks[b]![col]!
    }
  }

  return result
}

function computeFormatBits(ecc: QrEccLevel, mask: number): number {
  const data = (ECC_FORMAT_BITS[ecc] << 3) | mask
  let rem = data
  for (let i = 0; i < 10; i += 1) {
    rem = (rem << 1) ^ ((rem >>> 9) * 0x537)
  }
  return ((data << 10) | rem) ^ 0x5412
}

function computeVersionBits(version: number): number {
  let rem = version
  for (let i = 0; i < 12; i += 1) {
    rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25)
  }
  return (version << 12) | rem
}

function applyMaskBit(mask: number, row: number, col: number): boolean {
  switch (mask) {
    case 0:
      return (row + col) % 2 === 0
    case 1:
      return row % 2 === 0
    case 2:
      return col % 3 === 0
    case 3:
      return (row + col) % 3 === 0
    case 4:
      return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0
    case 5:
      return ((row * col) % 2) + ((row * col) % 3) === 0
    case 6:
      return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0
    case 7:
      return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0
    default:
      return false
  }
}

function evaluatePenalty(modules: Uint8Array, size: number): number {
  let penalty = 0

  // Rule 1: Adjacent modules in row/column in same color (5+ in a row)
  for (let r = 0; r < size; r += 1) {
    let runColor = modules[r * size]!
    let runLen = 1
    for (let c = 1; c < size; c += 1) {
      const val = modules[r * size + c]!
      if (val === runColor) {
        runLen += 1
        if (runLen === 5) penalty += 3
        else if (runLen > 5) penalty += 1
      } else {
        runColor = val
        runLen = 1
      }
    }
  }
  for (let c = 0; c < size; c += 1) {
    let runColor = modules[c]!
    let runLen = 1
    for (let r = 1; r < size; r += 1) {
      const val = modules[r * size + c]!
      if (val === runColor) {
        runLen += 1
        if (runLen === 5) penalty += 3
        else if (runLen > 5) penalty += 1
      } else {
        runColor = val
        runLen = 1
      }
    }
  }

  // Rule 2: 2x2 blocks of same color
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const v = modules[r * size + c]!
      if (
        v === modules[r * size + c + 1]! &&
        v === modules[(r + 1) * size + c]! &&
        v === modules[(r + 1) * size + c + 1]!
      ) {
        penalty += 3
      }
    }
  }

  // Rule 3: Finder-like 1:1:3:1:1 pattern preceded or followed by 4 light modules
  const isPatternA = (get: (i: number) => number, start: number): boolean =>
    get(start) === 1 &&
    get(start + 1) === 0 &&
    get(start + 2) === 1 &&
    get(start + 3) === 1 &&
    get(start + 4) === 1 &&
    get(start + 5) === 0 &&
    get(start + 6) === 1 &&
    get(start + 7) === 0 &&
    get(start + 8) === 0 &&
    get(start + 9) === 0 &&
    get(start + 10) === 0

  const isPatternB = (get: (i: number) => number, start: number): boolean =>
    get(start) === 0 &&
    get(start + 1) === 0 &&
    get(start + 2) === 0 &&
    get(start + 3) === 0 &&
    get(start + 4) === 1 &&
    get(start + 5) === 0 &&
    get(start + 6) === 1 &&
    get(start + 7) === 1 &&
    get(start + 8) === 1 &&
    get(start + 9) === 0 &&
    get(start + 10) === 1

  for (let r = 0; r < size; r += 1) {
    const rowOff = r * size
    const get = (i: number) => modules[rowOff + i]!
    for (let c = 0; c <= size - 11; c += 1) {
      if (isPatternA(get, c) || isPatternB(get, c)) penalty += 40
    }
  }
  for (let c = 0; c < size; c += 1) {
    const get = (i: number) => modules[i * size + c]!
    for (let r = 0; r <= size - 11; r += 1) {
      if (isPatternA(get, r) || isPatternB(get, r)) penalty += 40
    }
  }

  // Rule 4: Balance of dark and light modules
  let dark = 0
  for (let i = 0; i < modules.length; i += 1) {
    dark += modules[i]!
  }
  const total = size * size
  const k = Math.floor(Math.abs(dark * 20 - total * 10) / total)
  penalty += k * 10

  return penalty
}

function drawFormatBits(modules: Uint8Array, isFunction: Uint8Array, size: number, ecc: QrEccLevel, mask: number): void {
  const bits = computeFormatBits(ecc, mask)
  const setFn = (r: number, c: number, dark: boolean) => {
    modules[r * size + c] = dark ? 1 : 0
    isFunction[r * size + c] = 1
  }

  // Copy 1: around top-left finder (MSB bit 14 at (8,0) -> LSB bit 0 at (0,8))
  for (let i = 0; i <= 5; i += 1) setFn(8, i, ((bits >>> (14 - i)) & 1) !== 0)
  setFn(8, 7, ((bits >>> 8) & 1) !== 0)
  setFn(8, 8, ((bits >>> 7) & 1) !== 0)
  setFn(7, 8, ((bits >>> 6) & 1) !== 0)
  for (let r = 0; r <= 5; r += 1) setFn(r, 8, ((bits >>> r) & 1) !== 0)

  // Copy 2: bottom-left (bits 14..8) + dark module + top-right (bits 7..0)
  for (let i = 0; i < 7; i += 1) setFn(size - 1 - i, 8, ((bits >>> (14 - i)) & 1) !== 0)
  setFn(size - 8, 8, true) // Always dark module
  for (let i = 0; i < 8; i += 1) setFn(8, size - 8 + i, ((bits >>> (7 - i)) & 1) !== 0)
}

function drawVersionBits(modules: Uint8Array, isFunction: Uint8Array, size: number, version: number): void {
  if (version < 7) return
  const bits = computeVersionBits(version)
  for (let i = 0; i < 18; i += 1) {
    const bit = ((bits >>> i) & 1) !== 0 ? 1 : 0
    const a = size - 11 + (i % 3)
    const b = Math.floor(i / 3)
    modules[a * size + b] = bit
    isFunction[a * size + b] = 1
    modules[b * size + a] = bit
    isFunction[b * size + a] = 1
  }
}

export function encodeQrMatrix(text: string, ecc: QrEccLevel = 'L'): QrMatrix {
  if (!text) {
    throw new Error('QR payload cannot be empty')
  }
  const bytes = new TextEncoder().encode(text)

  let version = 0
  for (let v = MIN_VERSION; v <= MAX_VERSION; v += 1) {
    if (bytes.length <= getByteCapacity(v, ecc)) {
      version = v
      break
    }
  }
  if (version === 0) {
    throw new Error(`QR payload (${bytes.length} bytes) exceeds version ${MAX_VERSION} capacity`)
  }

  const size = version * 4 + 17
  const modules = new Uint8Array(size * size)
  const isFunction = new Uint8Array(size * size)

  const setFn = (r: number, c: number, dark: boolean) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return
    modules[r * size + c] = dark ? 1 : 0
    isFunction[r * size + c] = 1
  }

  // Timing patterns
  for (let i = 0; i < size; i += 1) {
    setFn(6, i, i % 2 === 0)
    setFn(i, 6, i % 2 === 0)
  }

  // Finder patterns + 1-module white separators
  const drawFinder = (centerRow: number, centerCol: number) => {
    for (let dr = -4; dr <= 4; dr += 1) {
      for (let dc = -4; dc <= 4; dc += 1) {
        const dist = Math.max(Math.abs(dr), Math.abs(dc))
        const dark = dist !== 2 && dist !== 4
        setFn(centerRow + dr, centerCol + dc, dark)
      }
    }
  }
  drawFinder(3, 3)
  drawFinder(3, size - 4)
  drawFinder(size - 4, 3)

  // Alignment patterns
  const alignCoords = ALIGNMENT_POSITIONS[version]!
  for (let i = 0; i < alignCoords.length; i += 1) {
    for (let j = 0; j < alignCoords.length; j += 1) {
      const isCorner =
        (i === 0 && j === 0) ||
        (i === 0 && j === alignCoords.length - 1) ||
        (i === alignCoords.length - 1 && j === 0)
      if (isCorner) continue
      const cr = alignCoords[i]!
      const cc = alignCoords[j]!
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          setFn(cr + dr, cc + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1)
        }
      }
    }
  }

  // Reserve format & version info areas before data placement
  drawFormatBits(modules, isFunction, size, ecc, 0)
  drawVersionBits(modules, isFunction, size, version)

  // Encode data + Reed-Solomon ECC
  const dataCodewords = buildDataCodewords(bytes, version, ecc)
  const allCodewords = interleaveWithEcc(dataCodewords, version, ecc)

  // Place codeword bits in standard 2-column zig-zag order
  let bitIdx = 0
  const totalBits = allCodewords.length * 8
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5 // Skip vertical timing column
    for (let vert = 0; vert < size; vert += 1) {
      const upward = ((right + 1) & 2) === 0
      const r = upward ? size - 1 - vert : vert
      for (let j = 0; j < 2; j += 1) {
        const c = right - j
        if (isFunction[r * size + c] !== 0) continue
        let dark = 0
        if (bitIdx < totalBits) {
          dark = (allCodewords[bitIdx >>> 3]! >>> (7 - (bitIdx & 7))) & 1
        }
        modules[r * size + c] = dark
        bitIdx += 1
      }
    }
  }

  // Evaluate all 8 masks and choose lowest penalty
  let bestMask = 0
  let bestPenalty = Number.POSITIVE_INFINITY
  let bestModules = modules

  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = new Uint8Array(modules)
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        const idx = r * size + c
        if (isFunction[idx] === 0 && applyMaskBit(mask, r, c)) {
          candidate[idx] ^= 1
        }
      }
    }
    drawFormatBits(candidate, isFunction, size, ecc, mask)
    const penalty = evaluatePenalty(candidate, size)
    if (penalty < bestPenalty) {
      bestPenalty = penalty
      bestMask = mask
      bestModules = candidate
    }
  }

  drawFormatBits(bestModules, isFunction, size, ecc, bestMask)
  return { version, ecc, size, modules: bestModules }
}

// CRC32 table for PNG chunks
const CRC32_TABLE = new Uint32Array(256)
for (let n = 0; n < 256; n += 1) {
  let c = n
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  }
  CRC32_TABLE[n] = c >>> 0
}

function crc32(buf: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]!) & 0xff]! ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function makePngChunk(type: string, data: Uint8Array): Buffer {
  const typeBytes = Buffer.from(type, 'ascii')
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length, 0)
  typeBytes.copy(out, 4)
  Buffer.from(data.buffer, data.byteOffset, data.byteLength).copy(out, 8)
  const crcInput = out.subarray(4, 8 + data.length)
  out.writeUInt32BE(crc32(crcInput), 8 + data.length)
  return out
}

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

/** Encodes a QrMatrix into a crisp black-on-white PNG buffer (8-bit grayscale with white quiet zone). */
export function renderQrMatrixToPng(matrix: QrMatrix, options?: Omit<QrPngOptions, 'ecc'>): Buffer {
  const quietZone = Math.max(4, Math.floor(options?.quietZone ?? 4))
  const totalModules = matrix.size + quietZone * 2
  const scale = Math.max(
    1,
    Math.floor(options?.scale ?? Math.max(3, Math.floor(320 / totalModules)))
  )
  const width = totalModules * scale
  const height = width

  // Raw scanlines: 1 filter byte (0 = None) + width grayscale bytes per row
  const stride = 1 + width
  const raw = Buffer.alloc(stride * height, 0xff)

  for (let y = 0; y < height; y += 1) {
    raw[y * stride] = 0 // Filter type: None
  }

  for (let mr = 0; mr < matrix.size; mr += 1) {
    const pyStart = (mr + quietZone) * scale
    for (let mc = 0; mc < matrix.size; mc += 1) {
      if (matrix.modules[mr * matrix.size + mc] === 0) continue
      const pxStart = (mc + quietZone) * scale
      for (let dy = 0; dy < scale; dy += 1) {
        const rowOff = (pyStart + dy) * stride + 1 + pxStart
        raw.fill(0x00, rowOff, rowOff + scale)
      }
    }
  }

  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // Bit depth: 8
  ihdr[9] = 0 // Color type: 0 (Grayscale)
  ihdr[10] = 0 // Compression: deflate
  ihdr[11] = 0 // Filter: adaptive
  ihdr[12] = 0 // Interlace: none

  const idat = deflateSync(raw, { level: 9 })

  return Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', Buffer.alloc(0))
  ])
}

export function renderQrPng(text: string, options?: QrPngOptions): Buffer {
  const matrix = encodeQrMatrix(text, options?.ecc ?? 'L')
  return renderQrMatrixToPng(matrix, options)
}

export function renderQrPngDataUrl(text: string, options?: QrPngOptions): string {
  const png = renderQrPng(text, options)
  return `data:image/png;base64,${png.toString('base64')}`
}

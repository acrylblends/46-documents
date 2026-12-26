/**
 * The one font the PDF writer embeds: DejaVu Sans (see fonts/LICENSE_DEJAVU), which covers Latin Extended (Czech,
 * German) and Cyrillic (Russian). This file reads only the TrueType tables a PDF needs: the character map, the advance
 * widths and the vertical metrics. No dependency and no network; the font file is part of the Blend.
 */
import { readFileSync } from 'node:fs'

export interface TrueTypeFont {
  readonly bytes: Buffer
  readonly unitsPerEm: number
  readonly bbox: readonly [number, number, number, number]
  readonly ascender: number
  readonly descender: number
  readonly capHeight: number
  readonly numGlyphs: number
  /** The glyph id of a Unicode code point, or 0 when the font has no glyph for it. */
  glyphOf(codePoint: number): number
  /** The advance width of a glyph id in font units. */
  advance(glyphId: number): number
}

type Table = { offset: number; length: number }

const u16 = (data: Buffer, at: number): number => data.readUInt16BE(at)
const i16 = (data: Buffer, at: number): number => data.readInt16BE(at)
const u32 = (data: Buffer, at: number): number => data.readUInt32BE(at)

function parseCmap(data: Buffer, offset: number, length: number): ((codePoint: number) => number) | undefined {
  const end = Math.min(data.length, offset + length)
  if (offset + 4 > end) return undefined
  const format = u16(data, offset)
  if (format === 12) {
    if (offset + 16 > end) return undefined
    const groups = u32(data, offset + 12)
    const first = offset + 16
    if (first + groups * 12 > end) return undefined
    const starts: number[] = []
    const ends: number[] = []
    const glyphs: number[] = []
    for (let index = 0; index < groups; index += 1) {
      const at = first + index * 12
      starts.push(u32(data, at))
      ends.push(u32(data, at + 4))
      glyphs.push(u32(data, at + 8))
    }
    return (codePoint) => {
      let low = 0
      let high = starts.length - 1
      while (low <= high) {
        const mid = (low + high) >> 1
        const start = starts[mid] ?? 0
        const stop = ends[mid] ?? 0
        if (codePoint < start) high = mid - 1
        else if (codePoint > stop) low = mid + 1
        else return (glyphs[mid] ?? 0) + (codePoint - start)
      }
      return 0
    }
  }
  if (format === 4) {
    if (offset + 14 > end) return undefined
    const segCount = u16(data, offset + 6) >> 1
    if (segCount === 0) return undefined
    const endCodes = offset + 14
    const startCodes = endCodes + segCount * 2 + 2
    const deltas = startCodes + segCount * 2
    const rangeOffsets = deltas + segCount * 2
    if (rangeOffsets + segCount * 2 > end) return undefined
    return (codePoint) => {
      if (codePoint > 0xffff) return 0
      let low = 0
      let high = segCount - 1
      while (low < high) {
        const mid = (low + high) >> 1
        if (u16(data, endCodes + mid * 2) < codePoint) low = mid + 1
        else high = mid
      }
      const segment = low
      const stop = u16(data, endCodes + segment * 2)
      const start = u16(data, startCodes + segment * 2)
      if (codePoint < start || codePoint > stop) return 0
      const delta = i16(data, deltas + segment * 2)
      const rangeOffset = u16(data, rangeOffsets + segment * 2)
      if (rangeOffset === 0) return (codePoint + delta) & 0xffff
      const address = rangeOffsets + segment * 2 + rangeOffset + (codePoint - start) * 2
      if (address + 2 > end) return 0
      const glyph = u16(data, address)
      return glyph === 0 ? 0 : (glyph + delta) & 0xffff
    }
  }
  return undefined
}

function readCmap(data: Buffer, table: Table): (codePoint: number) => number {
  const base = table.offset
  const end = Math.min(data.length, table.offset + table.length)
  if (base + 4 > end) throw new Error('The font has no readable cmap table.')
  const count = u16(data, base + 2)
  type Candidate = { rank: number; lookup: (codePoint: number) => number }
  let best: Candidate | undefined
  for (let index = 0; index < count; index += 1) {
    const at = base + 4 + index * 8
    if (at + 8 > end) break
    const platform = u16(data, at)
    const encoding = u16(data, at + 2)
    const subtable = base + u32(data, at + 4)
    if (subtable + 4 > end) continue
    const format = u16(data, subtable)
    const length = format === 12 ? u32(data, subtable + 4) : u16(data, subtable + 2)
    let rank = 0
    if (format === 12) rank = platform === 3 && encoding === 10 ? 5 : 4
    else if (format === 4) rank = platform === 3 && encoding === 1 ? 3 : platform === 0 ? 2 : 1
    if (rank === 0 || (best !== undefined && rank <= best.rank)) continue
    const lookup = parseCmap(data, subtable, length)
    if (lookup !== undefined) best = { rank, lookup }
  }
  if (best === undefined) throw new Error('The font has no Unicode cmap subtable this writer can read.')
  return best.lookup
}

export function parseTrueType(bytes: Buffer): TrueTypeFont {
  if (bytes.length < 12) throw new Error('The font file is too short to be a TrueType font.')
  const count = u16(bytes, 4)
  if (12 + count * 16 > bytes.length) throw new Error('The font file is cut short before its table directory ends.')
  const tables = new Map<string, Table>()
  for (let index = 0; index < count; index += 1) {
    const at = 12 + index * 16
    const tag = bytes.toString('latin1', at, at + 4)
    tables.set(tag, { offset: u32(bytes, at + 8), length: u32(bytes, at + 12) })
  }
  const table = (tag: string): Table => {
    const found = tables.get(tag)
    if (found === undefined || found.offset + found.length > bytes.length) throw new Error(`The font file has no readable "${tag}" table.`)
    return found
  }

  const head = table('head')
  const hhea = table('hhea')
  const hmtx = table('hmtx')
  const maxp = table('maxp')
  const unitsPerEm = u16(bytes, head.offset + 18)
  const bbox: [number, number, number, number] = [
    i16(bytes, head.offset + 36),
    i16(bytes, head.offset + 38),
    i16(bytes, head.offset + 40),
    i16(bytes, head.offset + 42),
  ]
  const ascender = i16(bytes, hhea.offset + 4)
  const descender = i16(bytes, hhea.offset + 6)
  const numberOfHMetrics = u16(bytes, hhea.offset + 34)
  const numGlyphs = u16(bytes, maxp.offset + 4)

  let capHeight = Math.round(ascender * 0.79)
  const os2 = tables.get('OS/2')
  if (os2 !== undefined && os2.offset + os2.length <= bytes.length && os2.length >= 90 && u16(bytes, os2.offset) >= 2) {
    const value = i16(bytes, os2.offset + 88)
    if (value > 0) capHeight = value
  }

  const lookup = readCmap(bytes, table('cmap'))

  return {
    bytes,
    unitsPerEm: unitsPerEm > 0 ? unitsPerEm : 2048,
    bbox,
    ascender,
    descender,
    capHeight,
    numGlyphs,
    glyphOf: (codePoint) => lookup(codePoint),
    advance: (glyphId) => {
      if (glyphId < 0 || glyphId >= numGlyphs || numberOfHMetrics === 0) return 0
      const index = glyphId < numberOfHMetrics ? glyphId : numberOfHMetrics - 1
      const at = hmtx.offset + index * 4
      if (at + 2 > bytes.length) return 0
      return u16(bytes, at)
    },
  }
}

let loaded: TrueTypeFont | undefined

/** The bundled DejaVu Sans, parsed once per process. */
export function loadPdfFont(): TrueTypeFont {
  loaded ??= parseTrueType(readFileSync(new URL('./fonts/DejaVuSans.ttf', import.meta.url)))
  return loaded
}

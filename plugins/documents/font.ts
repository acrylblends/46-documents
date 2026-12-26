/**
 * The two fonts the PDF writer embeds: DejaVu Sans and DejaVu Sans Bold (see fonts/LICENSE_DEJAVU), which cover Latin
 * Extended (Czech, German, Spanish), Cyrillic (Russian, Ukrainian) and the signs a letter uses. This file reads the
 * TrueType tables a PDF needs (character map, advance widths, vertical metrics) and cuts a subset font program that
 * keeps only the glyphs a document uses (with the components of composite glyphs), so real bold can be embedded without
 * carrying the whole font. No dependency and no network; the font files are part of the Blend.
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

function tableDirectory(bytes: Buffer): Map<string, Table> {
  if (bytes.length < 12) throw new Error('The font file is too short to be a TrueType font.')
  const count = u16(bytes, 4)
  if (12 + count * 16 > bytes.length) throw new Error('The font file is cut short before its table directory ends.')
  const tables = new Map<string, Table>()
  for (let index = 0; index < count; index += 1) {
    const at = 12 + index * 16
    const tag = bytes.toString('latin1', at, at + 4)
    tables.set(tag, { offset: u32(bytes, at + 8), length: u32(bytes, at + 12) })
  }
  return tables
}

export function parseTrueType(bytes: Buffer): TrueTypeFont {
  const tables = tableDirectory(bytes)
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

/** The glyph ids of a composite glyph's components (empty for a simple glyph). */
function componentGlyphs(glyph: Buffer): number[] {
  if (glyph.length < 10 || glyph.readInt16BE(0) >= 0) return []
  const components: number[] = []
  let at = 10
  for (;;) {
    if (at + 4 > glyph.length) break
    const flags = glyph.readUInt16BE(at)
    components.push(glyph.readUInt16BE(at + 2))
    at += 4
    at += (flags & 0x0001) !== 0 ? 4 : 2 // ARG_1_AND_2_ARE_WORDS
    if ((flags & 0x0008) !== 0) at += 2 // WE_HAVE_A_SCALE
    else if ((flags & 0x0040) !== 0) at += 4 // WE_HAVE_AN_X_AND_Y_SCALE
    else if ((flags & 0x0080) !== 0) at += 8 // WE_HAVE_A_TWO_BY_TWO
    if ((flags & 0x0020) === 0) break // MORE_COMPONENTS
  }
  return components
}

function tableChecksum(bytes: Buffer): number {
  let sum = 0
  const padded = bytes.length % 4 === 0 ? bytes : Buffer.concat([bytes, Buffer.alloc(4 - (bytes.length % 4))])
  for (let at = 0; at < padded.length; at += 4) sum = (sum + padded.readUInt32BE(at)) >>> 0
  return sum
}

/**
 * A subset TrueType font program: the glyphs in `usedGlyphs` (plus .notdef, plus every component of a composite glyph),
 * keeping their original glyph ids so the PDF can use Identity-H and Identity CIDToGIDMap unchanged. The tables that
 * describe the character map, metrics and hinting are copied from the original font; glyphs not used get empty outlines.
 */
export function subsetTrueType(font: TrueTypeFont, usedGlyphs: Iterable<number>): Buffer {
  const data = font.bytes
  const tables = tableDirectory(data)
  const table = (tag: string): Table => {
    const found = tables.get(tag)
    if (found === undefined || found.offset + found.length > data.length) throw new Error(`The font has no readable "${tag}" table to subset.`)
    return found
  }
  const headTable = table('head')
  const maxpTable = table('maxp')
  const glyfTable = table('glyf')
  const locaTable = table('loca')
  const numGlyphs = u16(data, maxpTable.offset + 4)
  const locFormat = i16(data, headTable.offset + 50)

  const glyphOffsets: number[] = []
  for (let glyphId = 0; glyphId <= numGlyphs; glyphId += 1) {
    let value: number
    if (locFormat === 1) {
      const at = locaTable.offset + glyphId * 4
      if (at + 4 > locaTable.offset + locaTable.length) throw new Error('The font loca table ends too early.')
      value = u32(data, at)
    } else {
      const at = locaTable.offset + glyphId * 2
      if (at + 2 > locaTable.offset + locaTable.length) throw new Error('The font loca table ends too early.')
      value = u16(data, at) * 2
    }
    glyphOffsets.push(Math.min(value, glyfTable.length))
  }
  const glyphBytes = (glyphId: number): Buffer => {
    const start = glyphOffsets[glyphId] ?? 0
    const end = glyphOffsets[glyphId + 1] ?? start
    if (end <= start) return Buffer.alloc(0)
    return data.subarray(glyfTable.offset + start, glyfTable.offset + Math.min(end, glyfTable.length))
  }

  const needed = new Set<number>([0])
  const queue: number[] = []
  for (const glyphId of usedGlyphs) {
    if (Number.isInteger(glyphId) && glyphId >= 0 && glyphId < numGlyphs && !needed.has(glyphId)) {
      needed.add(glyphId)
      if (glyphId !== 0) queue.push(glyphId)
    }
  }
  while (queue.length > 0) {
    const glyphId = queue.pop() as number
    for (const component of componentGlyphs(glyphBytes(glyphId))) {
      if (component < numGlyphs && !needed.has(component)) {
        needed.add(component)
        queue.push(component)
      }
    }
  }

  const parts: Buffer[] = []
  const locations = new Array<number>(numGlyphs + 1).fill(0)
  let position = 0
  for (let glyphId = 0; glyphId < numGlyphs; glyphId += 1) {
    locations[glyphId] = position
    if (!needed.has(glyphId)) continue
    const glyph = glyphBytes(glyphId)
    if (glyph.length === 0) continue
    parts.push(glyph)
    position += glyph.length
    const pad = (4 - (position % 4)) % 4
    if (pad > 0) {
      parts.push(Buffer.alloc(pad))
      position += pad
    }
  }
  locations[numGlyphs] = position
  const glyf = Buffer.concat(parts)
  const loca = Buffer.alloc((numGlyphs + 1) * 4)
  for (let glyphId = 0; glyphId <= numGlyphs; glyphId += 1) loca.writeUInt32BE(locations[glyphId] ?? 0, glyphId * 4)

  const head = Buffer.from(data.subarray(headTable.offset, headTable.offset + headTable.length))
  head.writeUInt32BE(0, 8) // checkSumAdjustment, computed below
  head.writeInt16BE(1, 50) // long loca offsets (we write 32-bit offsets)

  const output: Array<{ tag: string; data: Buffer }> = [
    { tag: 'glyf', data: glyf },
    { tag: 'head', data: head },
    { tag: 'loca', data: loca },
  ]
  const copy = (tag: string): void => {
    const found = tables.get(tag)
    if (found !== undefined && found.offset + found.length <= data.length) {
      output.push({ tag, data: Buffer.from(data.subarray(found.offset, found.offset + found.length)) })
    }
  }
  copy('cmap')
  copy('OS/2')
  copy('hhea')
  copy('hmtx')
  copy('maxp')
  copy('cvt ')
  copy('fpgm')
  copy('prep')
  output.sort((left, right) => (left.tag < right.tag ? -1 : left.tag > right.tag ? 1 : 0))

  const count = output.length
  const maxPowerOfTwo = 2 ** Math.floor(Math.log2(count))
  const searchRange = maxPowerOfTwo * 16
  const entrySelector = Math.floor(Math.log2(maxPowerOfTwo))
  const rangeShift = count * 16 - searchRange
  let offset = 12 + count * 16
  const records: Buffer[] = []
  const payloads: Buffer[] = []
  const tableOffsets: number[] = []
  for (const entry of output) {
    const record = Buffer.alloc(16)
    record.write(entry.tag, 0, 4, 'latin1')
    record.writeUInt32BE(tableChecksum(entry.data), 4)
    record.writeUInt32BE(offset, 8)
    record.writeUInt32BE(entry.data.length, 12)
    records.push(record)
    tableOffsets.push(offset)
    const padded = entry.data.length % 4 === 0 ? entry.data : Buffer.concat([entry.data, Buffer.alloc(4 - (entry.data.length % 4))])
    payloads.push(padded)
    offset += padded.length
  }
  const header = Buffer.alloc(12)
  header.writeUInt32BE(0x00010000, 0)
  header.writeUInt16BE(count, 4)
  header.writeUInt16BE(searchRange, 6)
  header.writeUInt16BE(entrySelector, 8)
  header.writeUInt16BE(rangeShift, 10)
  const fontBytes = Buffer.concat([header, ...records, ...payloads])
  let total = 0
  for (let at = 0; at < fontBytes.length; at += 4) total = (total + fontBytes.readUInt32BE(at)) >>> 0
  const headIndex = output.findIndex((entry) => entry.tag === 'head')
  const headOffset = tableOffsets[headIndex] ?? 0
  if (headIndex !== -1) fontBytes.writeUInt32BE((0xb1b0afba - total) >>> 0, headOffset + 8)
  return fontBytes
}

let loaded: TrueTypeFont | undefined
let loadedBold: TrueTypeFont | undefined

/** The bundled DejaVu Sans, parsed once per process. */
export function loadPdfFont(): TrueTypeFont {
  loaded ??= parseTrueType(readFileSync(new URL('./fonts/DejaVuSans.ttf', import.meta.url)))
  return loaded
}

/** The bundled DejaVu Sans Bold, parsed once per process. */
export function loadPdfBoldFont(): TrueTypeFont {
  loadedBold ??= parseTrueType(readFileSync(new URL('./fonts/DejaVuSans-Bold.ttf', import.meta.url)))
  return loadedBold
}

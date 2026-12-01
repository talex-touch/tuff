/**
 * Land and sea on a 2.5° grid: 144 columns eastward from 180°W, 72 rows southward from 90°N,
 * one bit per cell, most significant bit westmost. Each string is one row in base64.
 *
 * Rasterised from Natural Earth's 1:110m land polygons (public domain), as published in
 * world-atlas 2.0.2 (ISC): a cell is land when at least 4 of 9 points spread across it are.
 * Rows south of 84°S are land throughout, because that polygon stops short of the pole.
 */
const ROWS: readonly string[] = [
  'AAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAA/////AAAAAAAAAAAAA',
  'AAAAED/f//8AB8AAAAAAAAAA',
  'AAAB6Z8P//8AAAAAgAH4AAAA',
  'AAADwC8Af/8AAAAGAH/8AAAA',
  'AEADfm/wP/wAAHgEG/////gA',
  'fAAAP+Tr4B///ADwlAAAAAAA',
  'HAAAAAPl4H//+AKAAAAAAAAA',
  'A/////YcHwGAH3//////////',
  'A////+BwDgAAPn////////74',
  'AOD//+B+AAAAPj///////4GA',
  'AAAf//h/AAACHP///////gOA',
  'AAAP//7/gAAPH////////4MA',
  'AAAH////wAAD/////////8AA',
  'AAAD///84AAD/////////wAA',
  'AAAD///+AAAB///3/////gAA',
  'AAAD///wAAAB6+Hv/////MAA',
  'AAAD///gAAAPh/73////8IAA',
  'AAAB///AAAAPAN/3////IIAA',
  'AAAB///AAAAE8Bf/////kwAA',
  'AAAA//+AAAAH+AP/////BgAA',
  'AAAAf/8AAAAP/u//////gAAA',
  'AAAAP8EAAAAf///v////gAAA',
  'AAAAD4EAAAA////z////AAAA',
  'AAAAB4AAAAA///3+H//+gAAA',
  'AAAAA4jAAAB///7/D+foAAAA',
  'AAAAA9gQAAB///7+B8fgAAAA',
  'AAAAAPgAAAB///94B4PggAAA',
  'AAAAAA4AAAB////gAwHwgAAA',
  'AAAAAAY4AAA////QAwFgQAAA',
  'AAAAAAF/AAA////wAIEAYAAA',
  'AAAAAAB/gAAf///wAICCAAAA',
  'AAAAAAB/8AAAH//gAAGGAAAA',
  'AAAAAAD/8AAAD//AAAHOAAAA',
  'AAAAAAD//AAAD/+AAADOhAAA',
  'AAAAAAD//4AAD/8AAABAh8AA',
  'AAAAAAD//8AAB/8AAAAgAeAA',
  'AAAAAAD//8AAB/8AAAAAAIAA',
  'AAAAAAB//4AAB/8AAAAAAAAA',
  'AAAAAAB//4AAB/8QAAAADkAA',
  'AAAAAAA//4AAD/8wAAAAfsAA',
  'AAAAAAAP/wAAB/wwAAAAf+AA',
  'AAAAAAAP/wAAB/xgAAAD//AA',
  'AAAAAAAP/AAAA/xgAAAH//gA',
  'AAAAAAAP+AAAA/gAAAAH//gA',
  'AAAAAAAf8AAAA/gAAAAD//gA',
  'AAAAAAAf8AAAAfAAAAAD//gA',
  'AAAAAAAf4AAAAeAAAAADw/gA',
  'AAAAAAAfgAAAAAAAAAAAAPAA',
  'AAAAAAAfgAAAAAAAAAAAACAC',
  'AAAAAAA+AAAAAAAAAAAAACAE',
  'AAAAAAA8AAAAAAAAAAAAAAAY',
  'AAAAAAA4AAAAAAAAAAAAAAAQ',
  'AAAAAAA4AAAAAAAAAAAAAAAA',
  'AAAAAAA4AAAAAAAAAAAAAAAA',
  'AAAAAAAYAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAGAAAAAAAOAADMBgAA',
  'AAAAAAAGAAAAAAT/8f////wA',
  'AAAAAAA+AAAF////5//////w',
  'AAAHgf//AAA////////////w',
  'AAf////wAAP////////////A',
  'AX/////ADj/////////////A',
  'AB//////HH////////////+A',
  'AB/////////////////////g',
  '////////////////////////',
  '////////////////////////',
]

/** Grid columns, 2.5° of longitude each. */
export const LAND_COLUMNS = 144
/** Grid rows, 2.5° of latitude each. */
export const LAND_ROWS = 72

let cells: Uint8Array | undefined

/** One byte per cell, 1 on land, row by row from the north-west corner. Decoded on first use. */
export function landCells(): Uint8Array {
  if (cells)
    return cells
  const decoded = new Uint8Array(LAND_COLUMNS * LAND_ROWS)
  ROWS.forEach((row, r) => {
    const bytes = atob(row)
    for (let b = 0; b < bytes.length; b++) {
      const byte = bytes.charCodeAt(b)
      for (let bit = 0; bit < 8; bit++)
        decoded[r * LAND_COLUMNS + b * 8 + bit] = (byte >> (7 - bit)) & 1
    }
  })
  cells = decoded
  return decoded
}

/**
 * How much of the ground around a point is land, 0 to 1: the four nearest cell centres blended
 * bilinearly. Longitude wraps; latitude clamps at the poles.
 */
export function landCoverage(lat: number, lon: number): number {
  const grid = landCells()
  const x = (lon + 180) / 2.5 - 0.5
  const y = Math.min(LAND_ROWS - 1, Math.max(0, (90 - lat) / 2.5 - 0.5))
  const x0 = Math.floor(x)
  const y0 = Math.min(LAND_ROWS - 2, Math.floor(y))
  const fx = x - x0
  const fy = y - y0
  const c0 = ((x0 % LAND_COLUMNS) + LAND_COLUMNS) % LAND_COLUMNS
  const c1 = (c0 + 1) % LAND_COLUMNS
  const top = y0 * LAND_COLUMNS
  const bottom = top + LAND_COLUMNS
  const north = grid[top + c0]! * (1 - fx) + grid[top + c1]! * fx
  const south = grid[bottom + c0]! * (1 - fx) + grid[bottom + c1]! * fx
  return north * (1 - fy) + south * fy
}

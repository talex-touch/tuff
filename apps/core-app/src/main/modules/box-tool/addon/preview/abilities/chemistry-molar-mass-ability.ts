import type {
  PreviewAbilityResult,
  PreviewAbilitySafetyPolicy,
  PreviewCardPayload
} from '@talex-touch/utils'
import type { PreviewAbilityContext } from '../preview-ability'
import { BasePreviewAbility } from '../preview-ability'

const MAX_INPUT_LENGTH = 100
const MAX_GROUP_DEPTH = 12
const MAX_ATOM_MULTIPLIER = 10_000

interface ElementInfo {
  symbol: string
  atomicNumber: number
  mass: number
  nameEn: string
  nameZh: string
}

/** Standard IUPAC atomic weights (g/mol) for all 118 elements. */
const ELEMENTS_LIST: readonly ElementInfo[] = [
  { symbol: 'H', atomicNumber: 1, mass: 1.008, nameEn: 'Hydrogen', nameZh: '氢' },
  { symbol: 'He', atomicNumber: 2, mass: 4.0026, nameEn: 'Helium', nameZh: '氦' },
  { symbol: 'Li', atomicNumber: 3, mass: 6.94, nameEn: 'Lithium', nameZh: '锂' },
  { symbol: 'Be', atomicNumber: 4, mass: 9.0122, nameEn: 'Beryllium', nameZh: '铍' },
  { symbol: 'B', atomicNumber: 5, mass: 10.81, nameEn: 'Boron', nameZh: '硼' },
  { symbol: 'C', atomicNumber: 6, mass: 12.011, nameEn: 'Carbon', nameZh: '碳' },
  { symbol: 'N', atomicNumber: 7, mass: 14.007, nameEn: 'Nitrogen', nameZh: '氮' },
  { symbol: 'O', atomicNumber: 8, mass: 15.999, nameEn: 'Oxygen', nameZh: '氧' },
  { symbol: 'F', atomicNumber: 9, mass: 18.998, nameEn: 'Fluorine', nameZh: '氟' },
  { symbol: 'Ne', atomicNumber: 10, mass: 20.18, nameEn: 'Neon', nameZh: '氖' },
  { symbol: 'Na', atomicNumber: 11, mass: 22.99, nameEn: 'Sodium', nameZh: '钠' },
  { symbol: 'Mg', atomicNumber: 12, mass: 24.305, nameEn: 'Magnesium', nameZh: '镁' },
  { symbol: 'Al', atomicNumber: 13, mass: 26.982, nameEn: 'Aluminium', nameZh: '铝' },
  { symbol: 'Si', atomicNumber: 14, mass: 28.085, nameEn: 'Silicon', nameZh: '硅' },
  { symbol: 'P', atomicNumber: 15, mass: 30.974, nameEn: 'Phosphorus', nameZh: '磷' },
  { symbol: 'S', atomicNumber: 16, mass: 32.06, nameEn: 'Sulfur', nameZh: '硫' },
  { symbol: 'Cl', atomicNumber: 17, mass: 35.45, nameEn: 'Chlorine', nameZh: '氯' },
  { symbol: 'Ar', atomicNumber: 18, mass: 39.948, nameEn: 'Argon', nameZh: '氩' },
  { symbol: 'K', atomicNumber: 19, mass: 39.098, nameEn: 'Potassium', nameZh: '钾' },
  { symbol: 'Ca', atomicNumber: 20, mass: 40.078, nameEn: 'Calcium', nameZh: '钙' },
  { symbol: 'Sc', atomicNumber: 21, mass: 44.956, nameEn: 'Scandium', nameZh: '钪' },
  { symbol: 'Ti', atomicNumber: 22, mass: 47.867, nameEn: 'Titanium', nameZh: '钛' },
  { symbol: 'V', atomicNumber: 23, mass: 50.942, nameEn: 'Vanadium', nameZh: '钒' },
  { symbol: 'Cr', atomicNumber: 24, mass: 51.996, nameEn: 'Chromium', nameZh: '铬' },
  { symbol: 'Mn', atomicNumber: 25, mass: 54.938, nameEn: 'Manganese', nameZh: '锰' },
  { symbol: 'Fe', atomicNumber: 26, mass: 55.845, nameEn: 'Iron', nameZh: '铁' },
  { symbol: 'Co', atomicNumber: 27, mass: 58.933, nameEn: 'Cobalt', nameZh: '钴' },
  { symbol: 'Ni', atomicNumber: 28, mass: 58.693, nameEn: 'Nickel', nameZh: '镍' },
  { symbol: 'Cu', atomicNumber: 29, mass: 63.546, nameEn: 'Copper', nameZh: '铜' },
  { symbol: 'Zn', atomicNumber: 30, mass: 65.38, nameEn: 'Zinc', nameZh: '锌' },
  { symbol: 'Ga', atomicNumber: 31, mass: 69.723, nameEn: 'Gallium', nameZh: '镓' },
  { symbol: 'Ge', atomicNumber: 32, mass: 72.63, nameEn: 'Germanium', nameZh: '锗' },
  { symbol: 'As', atomicNumber: 33, mass: 74.922, nameEn: 'Arsenic', nameZh: '砷' },
  { symbol: 'Se', atomicNumber: 34, mass: 78.971, nameEn: 'Selenium', nameZh: '硒' },
  { symbol: 'Br', atomicNumber: 35, mass: 79.904, nameEn: 'Bromine', nameZh: '溴' },
  { symbol: 'Kr', atomicNumber: 36, mass: 83.798, nameEn: 'Krypton', nameZh: '氪' },
  { symbol: 'Rb', atomicNumber: 37, mass: 85.468, nameEn: 'Rubidium', nameZh: '铷' },
  { symbol: 'Sr', atomicNumber: 38, mass: 87.62, nameEn: 'Strontium', nameZh: '锶' },
  { symbol: 'Y', atomicNumber: 39, mass: 88.906, nameEn: 'Yttrium', nameZh: '钇' },
  { symbol: 'Zr', atomicNumber: 40, mass: 91.224, nameEn: 'Zirconium', nameZh: '锆' },
  { symbol: 'Nb', atomicNumber: 41, mass: 92.906, nameEn: 'Niobium', nameZh: '铌' },
  { symbol: 'Mo', atomicNumber: 42, mass: 95.95, nameEn: 'Molybdenum', nameZh: '钼' },
  { symbol: 'Tc', atomicNumber: 43, mass: 98, nameEn: 'Technetium', nameZh: '锝' },
  { symbol: 'Ru', atomicNumber: 44, mass: 101.07, nameEn: 'Ruthenium', nameZh: '钌' },
  { symbol: 'Rh', atomicNumber: 45, mass: 102.91, nameEn: 'Rhodium', nameZh: '铑' },
  { symbol: 'Pd', atomicNumber: 46, mass: 106.42, nameEn: 'Palladium', nameZh: '钯' },
  { symbol: 'Ag', atomicNumber: 47, mass: 107.87, nameEn: 'Silver', nameZh: '银' },
  { symbol: 'Cd', atomicNumber: 48, mass: 112.41, nameEn: 'Cadmium', nameZh: '镉' },
  { symbol: 'In', atomicNumber: 49, mass: 114.82, nameEn: 'Indium', nameZh: '铟' },
  { symbol: 'Sn', atomicNumber: 50, mass: 118.71, nameEn: 'Tin', nameZh: '锡' },
  { symbol: 'Sb', atomicNumber: 51, mass: 121.76, nameEn: 'Antimony', nameZh: '锑' },
  { symbol: 'Te', atomicNumber: 52, mass: 127.6, nameEn: 'Tellurium', nameZh: '碲' },
  { symbol: 'I', atomicNumber: 53, mass: 126.9, nameEn: 'Iodine', nameZh: '碘' },
  { symbol: 'Xe', atomicNumber: 54, mass: 131.29, nameEn: 'Xenon', nameZh: '氙' },
  { symbol: 'Cs', atomicNumber: 55, mass: 132.91, nameEn: 'Caesium', nameZh: '铯' },
  { symbol: 'Ba', atomicNumber: 56, mass: 137.33, nameEn: 'Barium', nameZh: '钡' },
  { symbol: 'La', atomicNumber: 57, mass: 138.91, nameEn: 'Lanthanum', nameZh: '镧' },
  { symbol: 'Ce', atomicNumber: 58, mass: 140.12, nameEn: 'Cerium', nameZh: '铈' },
  { symbol: 'Pr', atomicNumber: 59, mass: 140.91, nameEn: 'Praseodymium', nameZh: '镨' },
  { symbol: 'Nd', atomicNumber: 60, mass: 144.24, nameEn: 'Neodymium', nameZh: '钕' },
  { symbol: 'Pm', atomicNumber: 61, mass: 145, nameEn: 'Promethium', nameZh: '钷' },
  { symbol: 'Sm', atomicNumber: 62, mass: 150.36, nameEn: 'Samarium', nameZh: '钐' },
  { symbol: 'Eu', atomicNumber: 63, mass: 151.96, nameEn: 'Europium', nameZh: '铕' },
  { symbol: 'Gd', atomicNumber: 64, mass: 157.25, nameEn: 'Gadolinium', nameZh: '钆' },
  { symbol: 'Tb', atomicNumber: 65, mass: 158.93, nameEn: 'Terbium', nameZh: '铽' },
  { symbol: 'Dy', atomicNumber: 66, mass: 162.5, nameEn: 'Dysprosium', nameZh: '镝' },
  { symbol: 'Ho', atomicNumber: 67, mass: 164.93, nameEn: 'Holmium', nameZh: '钬' },
  { symbol: 'Er', atomicNumber: 68, mass: 167.26, nameEn: 'Erbium', nameZh: '铒' },
  { symbol: 'Tm', atomicNumber: 69, mass: 168.93, nameEn: 'Thulium', nameZh: '铥' },
  { symbol: 'Yb', atomicNumber: 70, mass: 173.05, nameEn: 'Ytterbium', nameZh: '镱' },
  { symbol: 'Lu', atomicNumber: 71, mass: 174.97, nameEn: 'Lutetium', nameZh: '镥' },
  { symbol: 'Hf', atomicNumber: 72, mass: 178.49, nameEn: 'Hafnium', nameZh: '铪' },
  { symbol: 'Ta', atomicNumber: 73, mass: 180.95, nameEn: 'Tantalum', nameZh: '钽' },
  { symbol: 'W', atomicNumber: 74, mass: 183.84, nameEn: 'Tungsten', nameZh: '钨' },
  { symbol: 'Re', atomicNumber: 75, mass: 186.21, nameEn: 'Rhenium', nameZh: '铼' },
  { symbol: 'Os', atomicNumber: 76, mass: 190.23, nameEn: 'Osmium', nameZh: '锇' },
  { symbol: 'Ir', atomicNumber: 77, mass: 192.22, nameEn: 'Iridium', nameZh: '铱' },
  { symbol: 'Pt', atomicNumber: 78, mass: 195.08, nameEn: 'Platinum', nameZh: '铂' },
  { symbol: 'Au', atomicNumber: 79, mass: 196.97, nameEn: 'Gold', nameZh: '金' },
  { symbol: 'Hg', atomicNumber: 80, mass: 200.59, nameEn: 'Mercury', nameZh: '汞' },
  { symbol: 'Tl', atomicNumber: 81, mass: 204.38, nameEn: 'Thallium', nameZh: '铊' },
  { symbol: 'Pb', atomicNumber: 82, mass: 207.2, nameEn: 'Lead', nameZh: '铅' },
  { symbol: 'Bi', atomicNumber: 83, mass: 208.98, nameEn: 'Bismuth', nameZh: '铋' },
  { symbol: 'Po', atomicNumber: 84, mass: 209, nameEn: 'Polonium', nameZh: '钋' },
  { symbol: 'At', atomicNumber: 85, mass: 210, nameEn: 'Astatine', nameZh: '砹' },
  { symbol: 'Rn', atomicNumber: 86, mass: 222, nameEn: 'Radon', nameZh: '氡' },
  { symbol: 'Fr', atomicNumber: 87, mass: 223, nameEn: 'Francium', nameZh: '钫' },
  { symbol: 'Ra', atomicNumber: 88, mass: 226, nameEn: 'Radium', nameZh: '镭' },
  { symbol: 'Ac', atomicNumber: 89, mass: 227, nameEn: 'Actinium', nameZh: '锕' },
  { symbol: 'Th', atomicNumber: 90, mass: 232.04, nameEn: 'Thorium', nameZh: '钍' },
  { symbol: 'Pa', atomicNumber: 91, mass: 231.04, nameEn: 'Protactinium', nameZh: '镤' },
  { symbol: 'U', atomicNumber: 92, mass: 238.03, nameEn: 'Uranium', nameZh: '铀' },
  { symbol: 'Np', atomicNumber: 93, mass: 237, nameEn: 'Neptunium', nameZh: '镎' },
  { symbol: 'Pu', atomicNumber: 94, mass: 244, nameEn: 'Plutonium', nameZh: '钚' },
  { symbol: 'Am', atomicNumber: 95, mass: 243, nameEn: 'Americium', nameZh: '镅' },
  { symbol: 'Cm', atomicNumber: 96, mass: 247, nameEn: 'Curium', nameZh: '锔' },
  { symbol: 'Bk', atomicNumber: 97, mass: 247, nameEn: 'Berkelium', nameZh: '锫' },
  { symbol: 'Cf', atomicNumber: 98, mass: 251, nameEn: 'Californium', nameZh: '锎' },
  { symbol: 'Es', atomicNumber: 99, mass: 252, nameEn: 'Einsteinium', nameZh: '锿' },
  { symbol: 'Fm', atomicNumber: 100, mass: 257, nameEn: 'Fermium', nameZh: '镄' },
  { symbol: 'Md', atomicNumber: 101, mass: 258, nameEn: 'Mendelevium', nameZh: '钔' },
  { symbol: 'No', atomicNumber: 102, mass: 259, nameEn: 'Nobelium', nameZh: '锘' },
  { symbol: 'Lr', atomicNumber: 103, mass: 266, nameEn: 'Lawrencium', nameZh: '铹' },
  { symbol: 'Rf', atomicNumber: 104, mass: 267, nameEn: 'Rutherfordium', nameZh: '𬬻' },
  { symbol: 'Db', atomicNumber: 105, mass: 268, nameEn: 'Dubnium', nameZh: '𬭊' },
  { symbol: 'Sg', atomicNumber: 106, mass: 269, nameEn: 'Seaborgium', nameZh: '𬭳' },
  { symbol: 'Bh', atomicNumber: 107, mass: 270, nameEn: 'Bohrium', nameZh: '𬭛' },
  { symbol: 'Hs', atomicNumber: 108, mass: 277, nameEn: 'Hassium', nameZh: '𬭶' },
  { symbol: 'Mt', atomicNumber: 109, mass: 278, nameEn: 'Meitnerium', nameZh: '鿏' },
  { symbol: 'Ds', atomicNumber: 110, mass: 281, nameEn: 'Darmstadtium', nameZh: '𫟼' },
  { symbol: 'Rg', atomicNumber: 111, mass: 282, nameEn: 'Roentgenium', nameZh: '𬬭' },
  { symbol: 'Cn', atomicNumber: 112, mass: 285, nameEn: 'Copernicium', nameZh: '鿔' },
  { symbol: 'Nh', atomicNumber: 113, mass: 286, nameEn: 'Nihonium', nameZh: '鿭' },
  { symbol: 'Fl', atomicNumber: 114, mass: 289, nameEn: 'Flerovium', nameZh: '𫓧' },
  { symbol: 'Mc', atomicNumber: 115, mass: 290, nameEn: 'Moscovium', nameZh: '镆' },
  { symbol: 'Lv', atomicNumber: 116, mass: 293, nameEn: 'Livermorium', nameZh: '𫟷' },
  { symbol: 'Ts', atomicNumber: 117, mass: 294, nameEn: 'Tennessine', nameZh: '鿬' },
  { symbol: 'Og', atomicNumber: 118, mass: 294, nameEn: 'Oganesson', nameZh: '鿫' }
]

const ELEMENTS_BY_SYMBOL = new Map<string, ElementInfo>(
  ELEMENTS_LIST.map((element) => [element.symbol, element])
)

/** Common unsubscripted inorganic compounds safe to recognize without an explicit command prefix. */
const BARE_UNSUBSCRIPTED_COMPOUNDS = new Set([
  'NaCl',
  'NaOH',
  'HCl',
  'KOH',
  'KCl',
  'HBr',
  'HI',
  'HF',
  'KBr',
  'NaF',
  'LiF',
  'LiCl',
  'LiOH',
  'CaO',
  'MgO',
  'FeO',
  'CuO',
  'ZnO',
  'AgCl',
  'AgBr',
  'AgI',
  'BaO',
  'SiC',
  'BN',
  'CO',
  'NO',
  'CH3COOH'
])

const EXPLICIT_PREFIX_PATTERN =
  /^(?:molar\s*mass|molecular\s*(?:weight|mass)|mw|formula|chem|分子量|摩尔质量|相对分子质量|化学式)(?:\s*[:：]\s*|\s+)(.+)$/i

export interface ParsedChemicalFormula {
  formula: string
  counts: Map<string, number>
  molarMass: number
  totalAtoms: number
  hillFormula: string
  composition: Array<{
    element: ElementInfo
    count: number
    subtotalMass: number
    massPercent: number
  }>
}

function mergeCounts(
  target: Map<string, number>,
  source: Map<string, number>,
  multiplier: number
): boolean {
  for (const [symbol, count] of source) {
    const next = (target.get(symbol) ?? 0) + count * multiplier
    if (!Number.isSafeInteger(next) || next > 1_000_000) return false
    target.set(symbol, next)
  }
  return true
}

function parseFormulaSegment(segment: string): Map<string, number> | null {
  const input = segment.trim()
  if (!input) return null

  let index = 0
  let leadingCoeff = 1

  if (/^\d/.test(input)) {
    let end = 0
    while (end < input.length && /\d/.test(input[end])) end += 1
    leadingCoeff = Number.parseInt(input.slice(0, end), 10)
    if (
      !Number.isSafeInteger(leadingCoeff) ||
      leadingCoeff <= 0 ||
      leadingCoeff > MAX_ATOM_MULTIPLIER
    ) {
      return null
    }
    index = end
  }

  const readNumber = (): number | null => {
    const start = index
    while (index < input.length && /\d/.test(input[index])) {
      index += 1
    }
    if (index === start) return 1
    const parsed = Number.parseInt(input.slice(start, index), 10)
    if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > MAX_ATOM_MULTIPLIER) {
      return null
    }
    return parsed
  }

  const parseGroup = (expectedClose: string | null, depth: number): Map<string, number> | null => {
    if (depth > MAX_GROUP_DEPTH) return null
    const counts = new Map<string, number>()

    while (index < input.length) {
      const ch = input[index]
      if (expectedClose && ch === expectedClose) {
        index += 1
        return counts.size > 0 ? counts : null
      }
      if (ch === ')' || ch === ']') {
        return null
      }

      if (ch === '(' || ch === '[') {
        const closeChar = ch === '(' ? ')' : ']'
        index += 1
        const inner = parseGroup(closeChar, depth + 1)
        if (!inner) return null
        const mult = readNumber()
        if (mult === null || !mergeCounts(counts, inner, mult)) return null
        continue
      }

      if (ch >= 'A' && ch <= 'Z') {
        let symbol = ch
        index += 1
        if (index < input.length && input[index] >= 'a' && input[index] <= 'z') {
          symbol += input[index]
          index += 1
        }
        if (!ELEMENTS_BY_SYMBOL.has(symbol)) {
          return null
        }
        const count = readNumber()
        if (count === null) return null
        const next = (counts.get(symbol) ?? 0) + count
        if (next > 1_000_000) return null
        counts.set(symbol, next)
        continue
      }

      return null
    }

    if (expectedClose !== null) return null
    return counts.size > 0 ? counts : null
  }

  const parsed = parseGroup(null, 0)
  if (!parsed || index !== input.length) return null

  if (leadingCoeff === 1) return parsed
  const scaled = new Map<string, number>()
  if (!mergeCounts(scaled, parsed, leadingCoeff)) return null
  return scaled
}

function buildHillFormula(counts: Map<string, number>): string {
  const symbols = Array.from(counts.keys())
  const ordered: string[] = []
  if (counts.has('C')) {
    ordered.push('C')
    if (counts.has('H')) ordered.push('H')
    ordered.push(...symbols.filter((s) => s !== 'C' && s !== 'H').sort())
  } else {
    ordered.push(...symbols.sort())
  }
  return ordered
    .map((symbol) => {
      const count = counts.get(symbol) ?? 0
      return count === 1 ? symbol : `${symbol}${count}`
    })
    .join('')
}

const BARE_SINGLE_ELEMENT_MOLECULES = new Set([
  'H2',
  'N2',
  'O2',
  'O3',
  'F2',
  'Cl2',
  'Br2',
  'I2',
  'P4',
  'S8',
  'C60'
])

function isEligibleBareFormula(raw: string, counts: Map<string, number>): boolean {
  if (BARE_UNSUBSCRIPTED_COMPOUNDS.has(raw)) {
    return true
  }
  // Avoid matching plain words or developer identifiers (e.g. `No`, `He`, `GitHub`, `TypeScript`).
  if (raw.length > 48) return false
  const hasSubscriptDigit = /\d/.test(raw)
  const hasGroupOrHydrate = /[()[\]·•.]/.test(raw)
  if (!hasSubscriptDigit && !hasGroupOrHydrate) {
    return false
  }
  // Guard against code/cloud identifiers like `V8`, `S3`, `H1`, `C4`.
  if (counts.size === 1) {
    return BARE_SINGLE_ELEMENT_MOLECULES.has(raw)
  }
  return true
}

export function parseChemicalFormulaQuery(input: string): ParsedChemicalFormula | null {
  const trimmed = input.trim()
  if (!trimmed || trimmed.length > MAX_INPUT_LENGTH) return null

  const prefixMatch = EXPLICIT_PREFIX_PATTERN.exec(trimmed)
  const isExplicit = prefixMatch !== null
  const formulaRaw = (prefixMatch ? prefixMatch[1] : trimmed).trim()
  if (!formulaRaw || /\s/.test(formulaRaw)) return null

  const segments = formulaRaw.split(/[·•.]/).filter((part) => part.length > 0)
  if (segments.length === 0 || segments.length > 6) return null
  if (/[·•.]{2}|^[·•.]|[·•.]$/.test(formulaRaw)) return null

  const totalCounts = new Map<string, number>()
  for (const segment of segments) {
    const segmentCounts = parseFormulaSegment(segment)
    if (!segmentCounts) return null
    if (!mergeCounts(totalCounts, segmentCounts, 1)) return null
  }
  if (totalCounts.size === 0) return null

  if (!isExplicit && !isEligibleBareFormula(formulaRaw, totalCounts)) {
    return null
  }

  let molarMass = 0
  let totalAtoms = 0
  const composition: ParsedChemicalFormula['composition'] = []
  for (const [symbol, count] of totalCounts) {
    const element = ELEMENTS_BY_SYMBOL.get(symbol)
    if (!element) return null
    const subtotalMass = element.mass * count
    molarMass += subtotalMass
    totalAtoms += count
    composition.push({
      element,
      count,
      subtotalMass,
      massPercent: 0
    })
  }

  for (const entry of composition) {
    entry.massPercent = molarMass > 0 ? (entry.subtotalMass / molarMass) * 100 : 0
  }
  composition.sort((a, b) => b.subtotalMass - a.subtotalMass)

  return {
    formula: formulaRaw,
    counts: totalCounts,
    molarMass,
    totalAtoms,
    hillFormula: buildHillFormula(totalCounts),
    composition
  }
}

export class ChemistryMolarMassAbility extends BasePreviewAbility {
  readonly id = 'preview.chemistry.molar-mass'
  override readonly label = 'Chemistry Molar Mass'
  readonly priority = 23
  override readonly safety: PreviewAbilitySafetyPolicy = {
    input: {
      maxLength: MAX_INPUT_LENGTH,
      syntax: 'chemical formulas (H2O, C6H12O6, Ca(OH)2, CuSO4·5H2O) or "molar mass <formula>"',
      notes: 'Pure deterministic IUPAC periodic table lookup and recursive-descent formula parser.'
    },
    dependencies: ['parser'],
    usesDynamicExecution: false,
    usesNetwork: false,
    usesCache: false
  }

  override canHandle(query: { text?: string }): boolean {
    const text = query.text?.trim() ?? ''
    if (!text || text.length > MAX_INPUT_LENGTH) return false
    return parseChemicalFormulaQuery(text) !== null
  }

  override async execute(context: PreviewAbilityContext): Promise<PreviewAbilityResult | null> {
    const startedAt = Date.now()
    const text = this.getNormalizedQuery(context.query)
    if (!text || !this.isInputWithinLimit(context)) return null
    this.throwIfAborted(context.signal)

    const parsed = parseChemicalFormulaQuery(text)
    if (!parsed) return null

    const isZh = (context.locale ?? 'zh-CN').startsWith('zh')
    const massValue = parsed.molarMass.toFixed(3)

    const payload: PreviewCardPayload = {
      abilityId: this.id,
      title: parsed.formula,
      subtitle: isZh ? '摩尔质量 / 化学式' : 'Molar Mass',
      primaryLabel: isZh ? '摩尔质量' : 'Molar Mass',
      primaryValue: massValue,
      primaryUnit: 'g/mol',
      secondaryLabel: isZh ? 'Hill 分子式' : 'Formula',
      secondaryValue: `${parsed.hillFormula} (${parsed.totalAtoms} ${isZh ? '原子' : 'atoms'})`,
      badges: ['IUPAC', `${parsed.composition.length} ${isZh ? '种元素' : 'elements'}`],
      chips: parsed.composition.slice(0, 4).map((entry) => ({
        label: `${entry.element.symbol} (${isZh ? entry.element.nameZh : entry.element.nameEn})`,
        value: `${entry.massPercent.toFixed(2)}%`
      })),
      sections: [
        {
          title: isZh ? '元素组成' : 'Element Breakdown',
          rows: parsed.composition.slice(0, 4).map((entry) => ({
            label: `${entry.element.symbol} × ${entry.count}`,
            value: `${entry.subtotalMass.toFixed(3)} g/mol (${entry.massPercent.toFixed(1)}%)`
          }))
        }
      ]
    }

    return {
      abilityId: this.id,
      confidence: 0.87,
      payload,
      durationMs: Date.now() - startedAt
    }
  }
}

import type { TuffItem, TuffSection } from '@talex-touch/utils'
import {
  resolveDeclarativeGridSections,
  resolveVisibleBoxGridColumnCount
} from '~/components/render/box-grid-layout'

interface SectionRange {
  start: number
  end: number
  count: number
  columns: number
}

function buildSectionRanges(sections: TuffSection[], fallbackColumns: number): SectionRange[] {
  const ranges: SectionRange[] = []
  let start = 0
  for (const section of sections) {
    const count = section.itemIds.length
    if (count > 0) {
      ranges.push({
        start,
        end: start + count - 1,
        count,
        columns: resolveVisibleBoxGridColumnCount(section, count, fallbackColumns)
      })
      start += count
    }
  }
  return ranges
}

function findSectionIndex(index: number, ranges: SectionRange[]): number {
  for (let i = 0; i < ranges.length; i++) {
    if (index >= ranges[i].start && index <= ranges[i].end) {
      return i
    }
  }
  return ranges.length - 1
}

export function navigateGridDown(
  currentIndex: number,
  fallbackColumns: number,
  sections: TuffSection[],
  totalItems: number
): number {
  const ranges = buildSectionRanges(sections, fallbackColumns)
  if (ranges.length === 0) return currentIndex

  const sectionIdx = findSectionIndex(currentIndex, ranges)
  const section = ranges[sectionIdx]
  const localIndex = currentIndex - section.start
  const localCol = localIndex % section.columns
  const localRow = Math.floor(localIndex / section.columns)
  const sectionRows = Math.ceil(section.count / section.columns)

  const nextLocalRow = localRow + 1
  if (nextLocalRow < sectionRows) {
    const nextLocalIndex = nextLocalRow * section.columns + localCol
    if (nextLocalIndex < section.count) {
      return section.start + nextLocalIndex
    }
    return section.end
  }

  if (sectionIdx < ranges.length - 1) {
    const nextSection = ranges[sectionIdx + 1]
    const targetColumn = Math.min(localCol, nextSection.columns - 1)
    return nextSection.start + Math.min(targetColumn, nextSection.count - 1)
  }

  if (totalItems <= 20) {
    const firstSection = ranges[0]
    const targetColumn = Math.min(localCol, firstSection.columns - 1)
    return Math.min(targetColumn, firstSection.count - 1)
  }

  return currentIndex
}

export function navigateGridUp(
  currentIndex: number,
  fallbackColumns: number,
  sections: TuffSection[]
): number {
  const ranges = buildSectionRanges(sections, fallbackColumns)
  if (ranges.length === 0) return currentIndex

  const sectionIdx = findSectionIndex(currentIndex, ranges)
  const section = ranges[sectionIdx]
  const localIndex = currentIndex - section.start
  const localCol = localIndex % section.columns
  const localRow = Math.floor(localIndex / section.columns)

  if (localRow > 0) {
    return section.start + (localRow - 1) * section.columns + localCol
  }

  if (sectionIdx > 0) {
    const previousSection = ranges[sectionIdx - 1]
    const targetColumn = Math.min(localCol, previousSection.columns - 1)
    const lastRowStart =
      (Math.ceil(previousSection.count / previousSection.columns) - 1) * previousSection.columns
    const targetLocalIndex = lastRowStart + targetColumn
    return targetLocalIndex < previousSection.count
      ? previousSection.start + targetLocalIndex
      : previousSection.end
  }

  const totalItems = ranges.reduce((sum, range) => sum + range.count, 0)
  if (totalItems <= 20) {
    const lastSection = ranges[ranges.length - 1]
    const targetColumn = Math.min(localCol, lastSection.columns - 1)
    const lastRowStart =
      (Math.ceil(lastSection.count / lastSection.columns) - 1) * lastSection.columns
    const targetLocalIndex = lastRowStart + targetColumn
    return targetLocalIndex < lastSection.count
      ? lastSection.start + targetLocalIndex
      : lastSection.end
  }

  return currentIndex
}

export function resolveGridSections(
  explicitSections: TuffSection[] | undefined,
  items: TuffItem[]
): TuffSection[] | undefined {
  if (explicitSections && explicitSections.length > 0) return explicitSections
  return resolveDeclarativeGridSections(items)
}

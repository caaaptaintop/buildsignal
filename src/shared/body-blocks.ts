import type { BodyBlock } from '../contracts/index.js'

export const bodyLimits = { blocks: 600, rows: 400, cells: 64, colspan: 64, rowspan: 400, text: 80_000 } as const

function record(value: unknown, keys?: string): value is Record<string, unknown> {
  const allowed = keys?.split(' ')
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && (!allowed || Object.keys(value).every(key => allowed.includes(key)))
}

function list(value: unknown, max: number, member: (item: unknown) => boolean): boolean {
  return Array.isArray(value) && value.length > 0 && value.length <= max && Array.from(value).every(member)
}

export function isBodyBlocks(value: unknown): value is BodyBlock[] {
  if (!Array.isArray(value)) return false
  if (!value.length) return true
  let remaining: number = bodyLimits.text
  const text = (item: unknown, empty = false): boolean => {
    if (typeof item !== 'string' || (!empty && !item.trim()) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(item)) return false
    remaining -= item.length
    return remaining >= 0
  }
  const span = (item: unknown, max: number) => item === undefined || typeof item === 'number'
    && Number.isInteger(item) && item > 0 && item <= max
  return list(value, bodyLimits.blocks, block => {
    if (!record(block)) return false
    switch (block.type) {
      case 'heading':
        return record(block, 'type level text') && [2, 3, 4].some(level => level === block.level) && text(block.text)
      case 'paragraph':
        return record(block, 'type role text') && ['salutation','body','attachment_list','signature','date'].some(role => role === block.role)
          && text(block.text)
      case 'list':
        return record(block, 'type ordered items') && typeof block.ordered === 'boolean' && list(block.items, bodyLimits.blocks, item => text(item))
      case 'blockquote':
        return record(block, 'type paragraphs') && list(block.paragraphs, bodyLimits.blocks, item => text(item))
      case 'table':
        return record(block, 'type caption rows') && (block.caption === undefined || text(block.caption))
          && list(block.rows, bodyLimits.rows, row => record(row, 'cells') && list(row.cells, bodyLimits.cells, cell =>
            record(cell, 'text header colspan rowspan align') && text(cell.text, true)
            && (cell.header === undefined || typeof cell.header === 'boolean')
            && span(cell.colspan, bodyLimits.colspan) && span(cell.rowspan, bodyLimits.rowspan)
            && (cell.align === undefined || ['left','center','right'].some(align => align === cell.align))))
      default: return false
    }
  })
}

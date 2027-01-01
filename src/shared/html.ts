import { load } from 'cheerio'
import type { AnyNode, Element } from 'domhandler'
import type { BodyBlock, BodyTableCell } from '../contracts/index.js'
import { bodyLimits, isBodyBlocks } from './body-blocks.js'
import { hasAttachmentSuffix, isDownloadPath } from './url.js'

const footerControls = /^(?:扫一扫(?:在手机打开(?:当前[页頁](?:面)?)?)?|(?:关闭|打印)(?:当前页面|当前页|本页|页面|窗口)|(?:字号|字体)[:：]?大中小|分享到|返回顶部)$/u

export function trimArticleFooter<T>(parts: readonly T[], text: (part: T) => string = String): T[] {
  let end = parts.length
  while (end > 0 && footerControls.test(text(parts[end - 1]).normalize('NFKC').replace(/[\s【】\[\]（）()]/gu, ''))) end--
  return parts.slice(0, end)
}

export function trimArticleBlockFooter(blocks: readonly BodyBlock[]): BodyBlock[] {
  return trimArticleFooter(blocks, b => b.type === 'paragraph' || b.type === 'heading' ? b.text : '')
}

function clean(fragment: string) {
  const $ = load(fragment, null, false)
  $('script,style,nav,header,footer,form,iframe,noscript,template,[hidden],[aria-hidden="true"]').remove()
  return $
}

// fragment 是适配器已定位的正文容器，未知模板由调用方单独标记。
export function extractExcerptParagraphs(fragment: string, maxParagraphs = 6, maxChars = 700): string[] {
  const $ = clean(fragment)
  const parts: string[] = []
  let line = ''
  let remaining = maxChars
  const flush = () => {
    const value = [...line.replace(/\s+/gu, ' ').trim()].slice(0, remaining)
    if (parts.length < maxParagraphs && value.length) {
      parts.push(value.join(''))
      remaining -= value.length
    }
    line = ''
  }
  type Node = ReturnType<typeof $.root>[number]['children'][number]
  const visit = (node: Node) => {
    if (remaining <= 0 || parts.length >= maxParagraphs) return
    if (node.type === 'text') { line += node.data; return }
    if (!('children' in node)) return
    const tag = 'name' in node ? node.name.toLowerCase() : ''
    const block = /^(?:p|div|li|br|section|article|h[1-6]|tr|blockquote)$/.test(tag)
    if (block) flush()
    if (tag === 'tr') {
      const cells = $(node).find('td,th').filter((_, c) => $(c).closest('tr').get(0) === node).toArray()
      if (cells.length > 1) {
        const cellTexts = cells
          .map(cell => domText(cell).replace(/\s+/gu, ' ').trim())
          .filter(Boolean)
        if (cellTexts.length) {
          line += cellTexts.join(' | ')
          flush()
        }
        return
      }
    }
    for (const child of node.children) visit(child)
    if (block) flush()
  }
  for (const child of $.root()[0].children) visit(child)
  flush()
  return trimArticleFooter(parts)
}

export function extractBodyParagraphs(fragment: string, maxParagraphs = 400, maxChars = 40_000): string[] {
  return extractExcerptParagraphs(fragment, maxParagraphs, maxChars)
}

const sectionNumber = '[一二三四五六七八九十百零〇0-9]{1,8}'
const headingPatterns = [
  new RegExp(`^(?:${sectionNumber}、|第${sectionNumber}[章编篇])`),
  new RegExp(`^(?:[（(][一二三四五六七八九十百零〇]{1,8}[）)]|第${sectionNumber}节)`),
  /^(?:\d{1,3}[、.．](?!\d)|[（(]\d{1,3}[）)])/,
]
const dateLine = /^(?:[0-9０-９〇零一二三四五六七八九]{4}\s*年\s*[0-9０-９一二三四五六七八九十]{1,3}\s*月\s*[0-9０-９一二三四五六七八九十]{1,3}\s*[日号]|\d{4}[-/.]\d{1,2}[-/.]\d{1,2})$/u
const issuerLine = /^[\p{Script=Han}（）()·\s]{2,48}(?:政府|办公室|委员会|指挥部|领导小组|组委会|管理中心|协会|研究院|[厅局部委])$/u
const salutationLine = /^(?:各|有关|相关|省直|市直|区直|省级|市级|自治区|直辖市|致).+[：:]$/u
const attachmentLine = /^(?:附件|附表|附录)(?:\s*[0-9一二三四五六七八九十]+)?\s*(?:[:：]|$)/u
const shortTitle = (text: string) => [...text].length <= 54 && !/[。；！？!?;]/u.test(text.replace(/[。；！？!?;]$/u, ''))
const headingLevel = (text: string): 2 | 3 | 4 | undefined => {
  if (!shortTitle(text)) return
  if (headingPatterns[0].test(text)) return 2
  if (headingPatterns[1].test(text)) return 3
  if (headingPatterns[2].test(text)) return 4
}

function formatParagraphs(blocks: BodyBlock[]): BodyBlock[] {
  const signatures = new Set<number>(), dates = new Set<number>()
  for (const [i, block] of blocks.entries()) {
    if (block.type !== 'paragraph' || !dateLine.test(block.text)) continue
    // 转发通知可在附文之前另有一组发文机关和成文日期。
    let start = i
    while (start > 0 && i - start < 6) {
      const prior = blocks[start - 1]
      if (prior.type !== 'paragraph' || !issuerLine.test(prior.text)) break
      signatures.add(--start)
    }
    if (start < i || i === blocks.length - 1) dates.add(i)
  }
  let attachments = false
  return blocks.map((block, i) => {
    if (block.type !== 'paragraph') { attachments = false; return block }
    const { text } = block
    if (dates.has(i)) { attachments = false; return { ...block, role: 'date' } }
    if (signatures.has(i)) { attachments = false; return { ...block, role: 'signature' } }
    if (i < 2 && text.length <= 100 && salutationLine.test(text)) {
      return { ...block, role: 'salutation' }
    }
    if (i >= blocks.length - 12 && attachmentLine.test(text)
      || attachments && /^\s*(?:[（(]?\d{1,2}[）)、.．]|附件\s*\d)/u.test(text)) {
      attachments = true
      return { ...block, role: 'attachment_list' }
    }
    attachments = false
    const level = headingLevel(text)
    return level ? { type: 'heading', level, text } : block
  })
}

const paragraph = (text: string): BodyBlock => ({ type: 'paragraph', role: 'body', text })
const compact = (text: string) => text.replace(/\s+/gu, ' ').trim()

export function paragraphsToBlocks(paragraphs: readonly string[]): BodyBlock[] {
  return formatParagraphs(trimArticleFooter(paragraphs.map(compact).filter(Boolean)).map(paragraph))
}

const blockNode = /^(?:p|div|section|article|main|address|figure|figcaption|li|br|tr|td|th|h[1-6])$/i
const columnLabel = /^(?:序号|编号|项目|指标(?:名称)?|类别|名称|数值|单位|备注|计算式|信息内容|本年(?:制发|废止)件数|现行有效件数|行政复议|行政诉讼|自然人|法人或其他组织|总计)$/u
function domText(node: AnyNode, depth = 0, omitTables = false): string {
  if (depth > 80) return ''
  if (node.type === 'text') return node.data
  if (!('name' in node) || !('children' in node)) return ''
  if (omitTables && node.name === 'table') return ''
  const text = node.children.map(child => domText(child, depth + 1, omitTables)).join('')
  return blockNode.test(node.name) ? '\n' + text + '\n' : text
}
const lines = (node: AnyNode, omitTables = false) => domText(node, 0, omitTables).split('\n').map(compact).filter(Boolean)
const emphasized = (element: Element) => /^(?:b|strong)$/i.test(element.name)
  || /(?:^|;)\s*font-weight\s*:\s*(?:bold|[6-9]00)(?=\s*;|\s*$)/i.test(element.attribs.style ?? '')

export function extractBodyBlocks(fragment: string): BodyBlock[] {
  const $ = clean(fragment)
  $('object,embed,svg,math,canvas,audio,video,button,input,select,textarea').remove()
  // 只保留内容节点；Office 粘贴产生的隐藏占位与锚点不应混入正文。
  $('[style]').filter((_, el) => /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)(?=\s*!important|\s*;|\s*$)/i
    .test(el.attribs.style ?? '')).remove()
  const blocks: BodyBlock[] = []
  let line = ''
  function flush() {
    const text = compact(line)
    if (text) blocks.push(paragraph(text))
    line = ''
  }
  function table(node: Element, depth: number) {
    const element = $(node)
    const rows = element.find('tr').filter((_, row) => $(row).closest('table').get(0) === node).toArray()
    const cells = rows.map(row => $(row).children('td,th').toArray())
    const caption = element.children('caption').first().text().replace(/\s+/gu,' ').trim()
    const headers = cells.some(row => row.some(cell => cell.name === 'th' || $(cell).parent().parent().is('thead')))
    if (node.attribs.role === 'presentation' || node.attribs.role === 'none'
      || (!headers && !caption && cells.every(row => row.length <= 1))) {
      if (caption) blocks.push(paragraph(caption))
      for (const row of cells) for (const cell of row) { cell.children.forEach(n => visit(n, depth + 1)); flush() }
      return
    }
    const span = (s: string | undefined, max: number) => s && /^\d+$/.test(s) && Number(s) > 1
      ? Math.min(Number(s), max) : undefined
    const data = cells.map((row, i) => {
      const boldRow = i === 0 && row.length > 1 && row.every(c =>
        $(c).find('b,strong,[style]').toArray().some(child => emphasized(child) && compact(domText(child)) === compact(domText(c))))
      return { cells: row.map((cell): BodyTableCell => {
        const text = lines(cell).join('\n')
        const style = cell.attribs.style ?? ''
        const alignment = (cell.attribs.align ?? /(?:^|;)\s*text-align\s*:\s*([a-z]+)\b/i.exec(style)?.[1])?.toLowerCase()
        const colspan = span(cell.attribs.colspan, bodyLimits.colspan), rowspan = span(cell.attribs.rowspan, rows.length - i)
        return { text, ...(cell.name === 'th' || $(cell).parent().parent().is('thead') || boldRow ? { header: true } : {}),
          ...(colspan ? { colspan } : {}), ...(rowspan ? { rowspan } : {}),
          ...(alignment === 'left' || alignment === 'center' || alignment === 'right' ? { align: alignment } : {}) }
      }) }
    }).filter(row => row.cells.length)
    // Word 导出的政务报表常把列名写成普通 td。仅在短表头后紧跟数值行时补足语义。
    if (!data.some(row => row.cells.some(cell => cell.header))) {
      const firstData = data.findIndex(row => row.cells.some(cell => /^[+−\-<>≤≥]?\s*\d+(?:\.\d+)?\s*(?:%|％|左右)?$/u.test(cell.text)))
      const possibleHeaders = data.slice(0, Math.max(0, firstData))
      const columnNames = possibleHeaders.some(row => row.cells.filter(cell => columnLabel.test(cell.text)).length >= 2)
      if (firstData > 0 && firstData <= 4 && data[0].cells.some(cell => cell.text)
        && columnNames && possibleHeaders.every(row => row.cells.every(cell => cell.text.length <= 80))) {
        for (const row of possibleHeaders) for (const cell of row.cells) cell.header = true
      }
    }
    if (data.length) blocks.push({ type: 'table', ...(caption ? { caption } : {}), rows: data })
  }
  function visit(node: AnyNode, depth: number) {
    if (depth > 80 || blocks.length >= bodyLimits.blocks) return
    if (node.type === 'text') { line += node.data; return }
    if (!('name' in node) || !('children' in node)) return
    const tag = node.name
    if (blockNode.test(tag) || /^(?:table|ul|ol|blockquote)$/.test(tag)) flush()
    if (tag === 'table') return table(node, depth)
    if (tag === 'ol' || tag === 'ul' || tag === 'blockquote') {
      if (tag === 'blockquote') {
        const paragraphs = lines(node, true)
        if (paragraphs.length) blocks.push({ type: 'blockquote', paragraphs })
      } else {
        const items = $(node).children('li').toArray().map(item =>
          lines(item, true).join(' ') || ($(item).find('table').length ? '见下表' : '')).filter(Boolean)
        if (items.length) blocks.push({ type: 'list', ordered: tag === 'ol', items })
      }
      $(node).find('table').filter((_, nested) => !$(nested).parentsUntil(node, 'table').length)
        .each((_, nested) => visit(nested, depth + 1))
      return
    }
    if (/^h[1-6]$/.test(tag) || /^(?:p|div)$/.test(tag)) {
      const text = compact(domText(node))
      const heading = /^h[1-6]$/.test(tag)
      const bold = !heading && shortTitle(text) && ![salutationLine, dateLine, issuerLine, attachmentLine].some(pattern => pattern.test(text))
        && !$(node).find('p,div,h1,h2,h3,h4,h5,h6,ul,ol,table,blockquote').length && (emphasized(node) ||
        $(node).find('strong,b,[style]').toArray().some(child => emphasized(child) && compact(domText(child)) === text))
      if (text && (heading || bold)) {
        const level = headingLevel(text) ?? (heading ? Math.min(4, Math.max(2, Number(tag[1]))) as 2 | 3 | 4 : 2)
        blocks.push({ type: 'heading', level, text })
        return
      }
    }
    node.children.forEach(child => visit(child, depth + 1))
    if (blockNode.test(tag)) flush()
  }
  $.root()[0].children.forEach(node => visit(node, 0))
  flush()
  const formatted = formatParagraphs(trimArticleBlockFooter(blocks))
  return isBodyBlocks(formatted) ? formatted : []
}

const iconImage = /(?:^|[/_.-])(?:icons?\d*|pdf|docx?|xlsx?|pptx?|zip|rar|7z|wps|ofd)\.(?:gif|png|jpe?g|svg)$|\/icons?\d*\//i

function isIconImg($: ReturnType<typeof clean>, el: Element): boolean {
  const src = ($(el).attr('src') ?? '').split(/[?#]/, 1)[0]
  const w = Number($(el).attr('width')), h = Number($(el).attr('height'))
  if (w > 0 && w <= 48 && h > 0 && h <= 48) return true
  return Boolean(src && iconImage.test(src))
}

function isAttachmentAnchor($: ReturnType<typeof clean>, el: Element): boolean {
  const href = ($(el).attr('href') ?? '').trim()
  const label = $(el).text().replace(/\s+/g, ' ').trim()
  if ($(el).attr('download') !== undefined) return true
  if (hasAttachmentSuffix(href) || hasAttachmentSuffix(label)) return true
  const parsed = href ? URL.parse(href, 'https://placeholder.invalid/') : null
  if (parsed && isDownloadPath(parsed)) return true
  return /^(?:附件\s*\d*[:：]?|下载|附件下载|点击下载)(?:\s|$)/.test(label)
}

export function isMediaOnly(fragment: string): boolean {
  const $ = clean(fragment)
  const imgs=$('img,picture').toArray().filter(el=>el.name!=='img'||!isIconImg($,el))
  if(!imgs.length)return false
  $('a').filter((_,el)=>isAttachmentAnchor($,el)).remove()
  const text=$.root().text().replace(/\s/g,'')
  if(!text||/^(?:点击(?:图片)?查看(?:大图|原图|详情)|详见下图|正文见图|附件[:：]?|扫描件|图解)[。！]?$/.test(text))return true
  return text.length<120&&imgs.some(el=>{
    const w=Number($(el).attr('width')),h=Number($(el).attr('height'))
    return w>=300&&h>=w*2.5||/扫描件|政策长图|图解正文/.test($(el).attr('alt')??'')
  })
}

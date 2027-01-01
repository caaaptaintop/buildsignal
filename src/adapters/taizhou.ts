import type { SourceAdapter } from '../contracts/index.js'
import { extractLabeledDate, extractLabeledText, zjJpaasColumn } from './zj-jpaas.js'

const defaultPublisher = '台州市住房和城乡建设局'
const ownAgency = /^(?:本站|本网|市建设局|市住建局|台州市建设局|台州市住房和城乡建设局)$/

// 通知公告混排局属单位编外用工招聘流程公告（招聘公告/面试成绩/拟聘公示），按标题排除。
export const taizhouRecruitment = /招聘|编外|编制外|拟聘|用工|面试|聘用|招考/
const policyException = /政策|办法|实施意见|指导意见|规划|方案|规定|管理办法|改革|行动计划|工作指引|条例/

const inner = zjJpaasColumn({
  sourceId: 'official-taizhou',
  publisher: defaultPublisher,
  body: '#ContentPage_Content',
  parseList($) {
    return $('.page-content li.news-item, .page-content li').toArray().flatMap(el => {
      const li = $(el)
      const a = li.find('a[href]').first()
      const href = a.attr('href')?.trim()
      if (!href) return []
      const title = li.find('.news-title').first().text().replace(/\s+/g, ' ').trim()
        || a.attr('title')?.trim()
        || a.text().replace(/\s+/g, ' ').trim()
      const listDate = li.find('.news-date').first().text().replace(/\s+/g, ' ').trim() || undefined
      return [{ url: href, title, listDate }]
    })
  },
  detail($) {
    const timeText = $('#timeDIV').first().text()
    const source = extractLabeledText(timeText, /信息来源|来源/)
      || $('meta[name="ContentSource" i]').first().attr('content')?.trim()
    return {
      title: $('.ContentPage_title').first().text().replace(/\s+/g, ' ').trim()
        || $('h1').first().text().replace(/\s+/g, ' ').trim() || undefined,
      publisher: !source || ownAgency.test(source) ? defaultPublisher : source,
      bodyDate: extractLabeledDate(timeText, /发布时间|发布日期/),
    }
  },
})

const adapter: SourceAdapter = {
  sourceId: 'official-taizhou',
  async collectColumn(column, ctx) {
    const result = await inner.collectColumn(column, ctx)
    result.articles = result.articles.filter(a => !(taizhouRecruitment.test(a.title) && (!policyException.test(a.title) || /公告|公示|流标|中标|招标|招聘|面试|招考/.test(a.title))))
    return result
  },
}

export default adapter

import { cleanDateText, htmlColumn } from './shanghai.js'

const defaultPublisher = '福建省住房和城乡建设厅'
const ownAgency = /^(?:本站|本网|(?:福建)?省住(?:房和城乡建设|房城乡建设|建)厅)$/

export default htmlColumn({
  sourceId: 'official-fujian',
  publisher: defaultPublisher,
  // 静态区只渲染 ms-visible="showStatic" 的列表；动态模板 li 只有 ms-attr-href，没有 href，自然跳过。
  rows: '.gl_list1 ul > li',
  link: 'a[href]',
  date: '> span',
  // 通知公告等栏目会链到人事信息 .xl_con1 模板（附件在 .myzj_xl_list）。
  body: ['#detailCont .article_content', '#detailCont', '.rules_con1 .rules_text', '.xl_con1 .TRS_Editor'],
  upgradeSameHostHttps: true,
  stopOnPage404: true,
  preferBodyDate: true,
  // shortcut: 入口页静态输出前 5 页（约 75 条）；更早条目走 /fjdzapp/search 加密接口，不接。单页已覆盖数月更新。
  nextPage: () => undefined,
  detail($) {
    const timeText = $('.article_extend .article_time').first().text().replace(/\s+/g, ' ').trim()
    const source = $('meta[name="ContentSource" i]').first().attr('content')?.trim()
      || $('.article_extend .article_source').first().text().replace(/^\s*来源\s*[:：]\s*/, '').trim()
    return {
      title: $('meta[name="ArticleTitle" i]').first().attr('content')?.trim()
        || $('.article_title').first().text().trim()
        || $('.rules_con1 .rules_tit').first().text().trim(),
      publisher: !source || ownAgency.test(source) ? defaultPublisher : source,
      // 用"时间"（上网发布）而非信息公开表里的"生成日期"（成文日）。
      bodyDate: cleanDateText(timeText.replace(/^时间\s*[:：]\s*/, '')),
      extraAttachments: [$('.article_attachment').first().html(), $('#fjxz').first().html(), $('.myzj_xl_list').first().html()].filter(Boolean).join('\n'),
    }
  },
})

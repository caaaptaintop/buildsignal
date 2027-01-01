import type {CheerioAPI} from 'cheerio'
export const selectors = {
  'official-changsha':['.pages_content #zoom','.pages_content'],
  'official-yunnan':['#contentFix .TRS_UEDITOR','#contentFix'],
  'official-harbin':['#detailContent'],
}
// 哈尔滨原站的 PubDate 可能是编辑修改时间。适配器和复验共用同一可见日期来源。
export function harbinInfo($:CheerioAPI) {
  const line=$('span, p, div').filter((_,el)=>{
    if($(el).children().length>4)return false
    const text=$(el).text().replace(/\s+/g,' ').trim()
    return text.length<120 && /^日期\s*[:：]\s*\d{4}-\d{1,2}-\d{1,2}/.test(text)
  }).first().text().replace(/\s+/g,' ').trim()
  const visible=line.match(/^日期\s*[:：]\s*(\d{4}[-年/.]\d{1,2}[-月/.]\d{1,2}日?(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?)/)?.[1]
  return {date:visible||$('.meta_main .fwrq').first().text().replace(/\s+/g,' ').trim(),
    source:line.match(/来源\s*[:：]\s*([^\s|｜]+)/)?.[1]}
}


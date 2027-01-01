import type { DecisionArticle } from '../../src/ai/decision.js'

export const day = '2026-12-10'
export const article: DecisionArticle = {
  id: 1, sourceId: 'official-suzhou', publisher: '市住建局', title: '城市更新征求意见', publishedAt: day,
  bodyParagraphs: ['主管部门发布城市更新征求意见稿。', '请反馈修改建议。'],
  attachments: [{ name: '意见稿.pdf', url: 'https://zfcjj.suzhou.gov.cn/files/opinion.pdf' }],
  allowedAttachmentHosts: ['zfcjj.suzhou.gov.cn'], contentHash: 'fixture',
}
export const writing = { summary: '主管部门征求意见。', keyPoints: ['公布意见稿。', '可反馈修改建议。'], eventTopicKey: null }

export function decisionReply(questions: Record<string, { type: string }> | { name: string; type: string }[],
  settings: { docType?: string; docStage?: string; score?: number; noise?: number; noiseConfidence?: number; core?: boolean } = {}) {
  const openai = Array.isArray(questions)
  const entries = openai ? questions.map(({ name, type }) => [name, type] as const)
    : Object.entries(questions).map(([name, { type }]) => [name, type] as const)
  const answers = entries.map(([name, type]) => {
    if (type === 'choice') {
      const choice = name === 'doc_type' ? settings.docType ?? '项目与试点' : settings.docStage ?? '征求意见'
      return { name, type, choice, confidence: 0.92,
        probabilities: openai ? [{ value: choice, probability: 0.92 }] : { [choice]: 0.92 } }
    }
    if (type === 'score') return { name, type, score: settings.score ?? 2.5, confidence: 0.82,
      probabilities: openai ? [{ value: 2, label: '2', probability: 0.5 }, { value: 3, label: '3', probability: 0.5 }]
        : { '2': 0.5, '3': 0.5 } }
    const p = name === 'is_routine_noise' ? settings.noise ?? 0.04
      : name === 'smart_construction' && settings.core !== false ? 0.84 : 0.08
    return openai ? { name, type, probability: p } : { name, type, noul: p,
      confidence: name === 'is_routine_noise' ? settings.noiseConfidence ?? 0.96 : Math.max(p, 1 - p) }
  })
  return Response.json(openai ? { answers, usage: { input_tokens: 11 } } : {
    answers: Object.fromEntries(answers.map(({ name, ...answer }) => [name, answer])),
    usage: { total_input_tokens: 11, total_output_tokens: 0 },
  })
}

export function writingReply(value: unknown, gemini = true) {
  const content = JSON.stringify(value)
  return Response.json(gemini ? {
    candidates: [{ content: { parts: [{ thought: true, text: '思考占位' }, { text: content }] } }],
    usageMetadata: { promptTokenCount: 13, candidatesTokenCount: 5, thoughtsTokenCount: 2 },
  } : { choices: [{ message: { content } }], usage: { prompt_tokens: 13, completion_tokens: 7 } })
}

// 构造带真实页树与交叉引用的本地 fixture，无字体文件或外部图片。
export function minimalPdf(withText: boolean, pages = 1) {
  const pageIds = Array.from({ length: pages }, (_, n) => n + 5)
  const stream = withText ? 'BT /F1 12 Tf 20 100 Td (Public policy attachment) Tj ET' : '10 10 80 80 re S'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [' + pageIds.map(n => n + ' 0 R').join(' ') + '] /Count ' + pages + ' >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream',
    ...pageIds.map(() => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 120] /Resources << /Font << /F1 3 0 R >> >> /Contents 4 0 R >>'),
  ]
  let pdf = '%PDF-1.4\n'
  const offsets = objects.map((obj, n) => {
    const offset = pdf.length
    pdf += (n + 1) + ' 0 obj\n' + obj + '\nendobj\n'
    return offset
  })
  const xref = pdf.length
  pdf += 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n'
  for (const offset of offsets) pdf += String(offset).padStart(10, '0') + ' 00000 n \n'
  pdf += 'trailer\n<< /Size ' + (objects.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n'
  return new Uint8Array(Buffer.from(pdf))
}

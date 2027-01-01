export const classificationOnly='仅依据官网公开信息分类，暂无法对附件进行 AI 分析'
export const scannedAttachmentOnly='扫描件附件未精读，请查看官网原件'
export const attachmentPendingRetry='附件暂不可读取，已保留公开信息分类'
export class TransientAttachmentError extends Error { constructor() { super('attachment_transient') } }
const cleanNotes=(notes?:string|null)=>(notes??'').replace(/附件《[^。]*》/g,'附件')
export function isScannedAttachmentNote(notes?:string|null){return /扫描件|暂无可提取/.test(cleanNotes(notes))}
export function isTransientAttachmentNote(notes?:string|null){return /下载失败（超时）|http_5xx|连接超时|ETIMEDOUT|timeout|ECONNRESET|tls_error/.test(cleanNotes(notes))}
export function unavailable(notes?:string|null){
  return /压缩包|扫描件|未解析|未读取|未读出|下载[^。]*失败|解析失败|白名单|无法读取|无法解析|不支持|未能提取|暂无可提取/.test(notes?.replace(/附件《[^。]*》/g,'附件')??'')
}

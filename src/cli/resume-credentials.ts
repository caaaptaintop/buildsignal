import { fileURLToPath } from 'node:url'
import { resumeCredentials } from '../scheduler/tick.js'

try {
  const backup = resumeCredentials(fileURLToPath(new URL('../../', import.meta.url)))
  console.log(backup ? '已恢复自动重试，原状态备份在 ' + backup : '未发现凭据阻断，状态未改动')
} catch {
  console.error('恢复失败，请检查发布锁、调度状态、1Password 授权与文件权限')
  process.exitCode = 1
}

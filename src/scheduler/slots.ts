export const hours = [7, 12, 20] as const
const dayMs = 86_400_000
const localDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
})
export const slotTime = (key: string) => Date.parse(key.replace('@', 'T') + ':00+08:00')

export function dueSlots(start: Date, last: string | null, firstPending: string | null = null) {
  const today = localDay.format(start)
  // 首次启动可能早于 07:00，此时最近一班是昨日 20:00。
  const first = (last ?? firstPending)?.slice(0, 10) ?? localDay.format(+start - dayMs)
  const slots: string[] = []
  for (let day = Date.parse(first); day <= Date.parse(today); day += dayMs) {
    for (const h of hours) {
      const key = new Date(day).toISOString().slice(0, 10) + '@' + String(h).padStart(2, '0') + ':00'
      if ((!last || key > last) && (!firstPending || key >= firstPending) && slotTime(key) <= +start) slots.push(key)
    }
  }
  return last || firstPending ? slots : slots.slice(-1)
}

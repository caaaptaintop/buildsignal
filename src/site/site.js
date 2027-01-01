// 直接打开本地导出的文件时，浏览器不会把目录地址补成 index.html。
if (location.protocol === 'file:') {
  for (const a of document.querySelectorAll('a[href]')) {
    if (a.protocol === 'file:' && a.pathname.endsWith('/')) a.pathname += 'index.html'
  }
}
const directoryIndex = location.protocol === 'file:' ? 'index.html' : ''

const root = document.documentElement
const systemDark = matchMedia('(prefers-color-scheme: dark)')
const themeToggle = document.getElementById('theme-toggle')
// 固定可访问名称（aria-label="暗色模式"），只用 aria-pressed 表达当前状态，避免读屏歧义。
function syncTheme() {
  const dark = (root.dataset.theme ?? (systemDark.matches ? 'dark' : 'light')) === 'dark'
  themeToggle.setAttribute('aria-pressed', String(dark))
  themeToggle.title = dark ? '已开启暗色模式，点击切换为亮色' : '点击切换为暗色模式'
}
syncTheme()
systemDark.addEventListener?.('change', syncTheme)
themeToggle.addEventListener('click', () => {
  const system = systemDark.matches ? 'dark' : 'light'
  const next = (root.dataset.theme ?? system) === 'dark' ? 'light' : 'dark'
  // 切回与系统一致时清掉记录，之后继续跟随系统。
  if (next === system) delete root.dataset.theme
  else root.dataset.theme = next
  try {
    if (next === system) localStorage.removeItem('theme')
    else localStorage.setItem('theme', next)
  } catch { /* 禁用存储时只在本页生效 */ }
  syncTheme()
})
// 浏览器后退会恢复旧页面，按最新选择重设。
addEventListener('pageshow', event => {
  if (!event.persisted) return
  try {
    const saved = localStorage.getItem('theme')
    if (saved === 'dark' || saved === 'light') root.dataset.theme = saved
    else delete root.dataset.theme
  } catch { /* 同上 */ }
  syncTheme()
})

const sourceNav = document.querySelector('.source-nav')
const sourceToggle = document.getElementById('source-toggle')
const sourcePanel = document.getElementById('source-panel')
const searchForm = document.getElementById('site-search')
const searchToggle = document.getElementById('search-toggle')
const globalQuery = searchForm.elements.q
const sponsor = document.getElementById('sponsor-dialog')

if (typeof sponsor?.showModal === 'function') {
  for (const trigger of document.querySelectorAll('[data-sponsor-open]')) {
    trigger.addEventListener('click', () => {
      if (sponsor.open) return
      sponsor.showModal()
      for (const img of sponsor.querySelectorAll('img[data-src]')) {
        img.src = img.dataset.src
        delete img.dataset.src
      }
    })
  }
}
const rssDialog = document.getElementById('rss-dialog')
if (typeof rssDialog?.showModal === 'function') {
  for (const trigger of document.querySelectorAll('[data-rss-open]')) {
    trigger.addEventListener('click', event => {
      // 带修饰键的点击仍按普通链接打开 feed.xml。
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      event.preventDefault()
      rssDialog.showModal()
      rssDialog.querySelector('input').select()
    })
  }
}
for (const dialog of document.querySelectorAll('dialog')) {
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return
    const { left, right, top, bottom } = dialog.getBoundingClientRect()
    if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) dialog.close()
  })
}

function showSources(open) {
  sourcePanel.hidden = !open
  sourceToggle.setAttribute('aria-expanded', String(open))
}

function showSearch(open) {
  searchForm.classList.toggle('open', open)
  searchToggle.setAttribute('aria-expanded', String(open))
  if (open) globalQuery.focus()
}

let closeSources
let openedByHover = false
for (const element of [sourceNav, sourcePanel]) {
  element.addEventListener('pointerenter', event => {
    if (event.pointerType !== 'mouse' || !matchMedia('(min-width: 761px) and (hover: hover)').matches) return
    clearTimeout(closeSources)
    if (sourcePanel.hidden) {
      openedByHover = true
      showSources(true)
    }
  })
  element.addEventListener('pointerleave', () => {
    if (!openedByHover) return
    closeSources = setTimeout(() => {
      if (!sourcePanel.contains(document.activeElement)) showSources(false)
    }, 120)
  })
}
sourceToggle.addEventListener('click', event => {
  clearTimeout(closeSources)
  const open = sourcePanel.hidden || openedByHover
  openedByHover = false
  showSources(open)
  if (open && event.detail === 0) sourcePanel.querySelector('a')?.focus()
})

searchToggle.addEventListener('click', () => showSearch(!searchForm.classList.contains('open')))
searchForm.querySelector('.mast-search-close')?.addEventListener('click', () => {
  showSearch(false)
  if (searchToggle.offsetWidth) searchToggle.focus()
})
searchForm.addEventListener('focusout', event => {
  if (!searchForm.classList.contains('open')) return
  const next = event.relatedTarget
  if (next && !searchForm.contains(next) && next !== searchToggle) showSearch(false)
})
searchForm.addEventListener('submit', event => {
  event.preventDefault()
  location.href = document.body.dataset.root + 'search/' + directoryIndex + '?' + new URLSearchParams({ q: globalQuery.value.trim() })
})
document.addEventListener('pointerdown', event => {
  if (!sourceNav.contains(event.target) && !sourcePanel.contains(event.target)) showSources(false)
  if (!searchForm.contains(event.target) && !searchToggle.contains(event.target)) showSearch(false)
})
document.addEventListener('keydown', event => {
  if (document.querySelector('dialog[open]')) return
  if (event.key === 'Escape') {
    if (!sourcePanel.hidden) {
      showSources(false)
      sourceToggle.focus()
    } else if (searchForm.classList.contains('open')) {
      showSearch(false)
      if (searchToggle.offsetWidth) searchToggle.focus()
    }
  }
  if (event.key === '/' && !event.altKey && !event.ctrlKey && !event.metaKey
    && !event.target.closest('input, select, textarea, [contenteditable]')) {
    event.preventDefault()
    // 列表与检索页优先聚焦本页筛选框。
    const local = document.getElementById('query')
    if (local) { local.focus(); local.select() } else showSearch(true)
  }
})

// Keep the active module visible within the mobile navigation strip.
const nav = document.querySelector('.main-nav')
const active = nav.querySelector('.active')
if (active && nav.scrollWidth > nav.clientWidth) {
  nav.scrollLeft = active.offsetLeft - nav.offsetLeft - (nav.clientWidth - active.offsetWidth) / 2
}

function calendarDays(month, { current, dates }) {
  const offset = (month.getUTCDay() + 6) % 7
  const end = new Date(month)
  end.setUTCMonth(end.getUTCMonth() + 1, 0)
  const last = end.getUTCDate()
  const prefix = month.toISOString().slice(0, 7)
  return Array.from({ length: Math.ceil((offset + last) / 7) * 7 }, (_, i) => {
    const day = i - offset + 1
    if (day < 1 || day > last) return null
    const date = prefix + '-' + String(day).padStart(2, '0')
    return { day, date, href: dates[date], current: date === current }
  })
}

const calendarToggle = document.getElementById('daily-calendar-toggle')
if (calendarToggle) {
  const panel = document.getElementById('daily-calendar')
  const data = JSON.parse(document.getElementById('daily-calendar-data').textContent)
  const month = new Date(data.current.slice(0, 7) + '-01T00:00:00Z')
  const heading = document.getElementById('daily-calendar-month')
  const days = panel.querySelector('tbody')
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone:'Asia/Shanghai' }).format(new Date())
  const monthKeys = [...new Set([data.current, ...Object.keys(data.dates || {})].map(date => date.slice(0, 7)))].sort().reverse()
  const chooser = document.createElement('select')
  if (monthKeys.length > 1) {
    chooser.setAttribute('aria-label', '选择日报月份')
    for (const key of monthKeys) {
      const [y, m] = key.split('-')
      const option = document.createElement('option')
      option.value = key
      option.textContent = y + ' 年 ' + Number(m) + ' 月'
      chooser.append(option)
    }
    chooser.addEventListener('change', () => {
      month.setTime(Date.parse(chooser.value + '-01T00:00:00Z'))
      renderMonth()
    })
    panel.querySelector('.calendar-header').append(chooser)
  }
  function renderMonth() {
    heading.textContent = month.getUTCFullYear() + ' 年 ' + (month.getUTCMonth() + 1) + ' 月'
    const key = month.toISOString().slice(0, 7)
    if (monthKeys.length > 1) {
      chooser.querySelector('[data-browsing]')?.remove()
      if (!monthKeys.includes(key)) {
        const option = document.createElement('option')
        option.dataset.browsing = ''
        option.value = key
        option.textContent = heading.textContent
        chooser.prepend(option)
      }
      chooser.value = key
    }
    days.replaceChildren()
    calendarDays(month, data).forEach((cell, i) => {
      const week = i % 7 === 0 ? days.insertRow() : days.rows[days.rows.length - 1]
      const td = week.insertCell()
      if (!cell) return
      const date = document.createElement(cell.href ? 'a' : 'span')
      date.className = 'calendar-day'
      date.textContent = cell.day
      if (cell.date === today) date.dataset.today = ''
      date.setAttribute('aria-label', cell.href ? cell.date + ' 日报' : cell.date + ' 无日报')
      if (cell.href) date.setAttribute('href', cell.href + directoryIndex)
      if (cell.current) date.setAttribute('aria-current', 'date')
      if (cell.date === today) date.setAttribute('aria-label', date.getAttribute('aria-label') + '，今天')
      td.append(date)
    })
  }
  function showCalendar(open) {
    panel.hidden = !open
    calendarToggle.setAttribute('aria-expanded', String(open))
  }
  renderMonth()
  calendarToggle.hidden = false
  calendarToggle.addEventListener('click', event => {
    const open = panel.hidden
    showCalendar(open)
    if (open && event.detail === 0) panel.querySelector('button').focus()
  })
  for (const button of panel.querySelectorAll('[data-calendar-step]')) {
    button.addEventListener('click', () => {
      month.setUTCMonth(month.getUTCMonth() + Number(button.dataset.calendarStep))
      renderMonth()
    })
  }
  document.addEventListener('pointerdown', event => {
    if (!panel.hidden && !panel.contains(event.target) && !calendarToggle.contains(event.target)) showCalendar(false)
  })
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.key !== 'Escape' || panel.hidden || document.querySelector('dialog[open]')) return
    showCalendar(false)
    calendarToggle.focus()
  })
}

document.querySelector('[data-back]')?.addEventListener('click', event => {
  if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  const referrer = URL.parse(document.referrer)
  const root = new URL(document.body.dataset.root || './', location.href)
  if (!referrer || referrer.origin !== root.origin || !referrer.pathname.startsWith(root.pathname)
    || referrer.pathname === location.pathname || history.length < 2) return
  event.preventDefault()
  history.back()
})

const quickFilter = document.querySelector('[data-quick-filter]')
if (quickFilter) {
  const input = quickFilter.querySelector('input')
  const items = [...quickFilter.querySelectorAll('[data-quick-item]')]
  const sections = [...quickFilter.querySelectorAll('[data-quick-section]')]
  const text = items.map(item => (item.textContent + ' ' + (item.dataset.keywords ?? '')).toLowerCase())
  input.addEventListener('input', () => {
    const words = input.value.trim().toLowerCase().split(/\s+/)
    items.forEach((item, i) => { item.hidden = !words.every(word => text[i].includes(word)) })
    sections.forEach(section => { section.hidden = !section.querySelector('[data-quick-item]:not([hidden])') })
    quickFilter.querySelector('[data-quick-empty]').hidden = items.some(item => !item.hidden)
  })
}

function beijingDates(now = new Date()) {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(now)
  return { today, yesterday: new Date(Date.parse(today + 'T00:00:00Z') - 864e5).toISOString().slice(0, 10) }
}
function labelDateGroups(root = document, now = new Date()) {
  const { today, yesterday } = beijingDates(now)
  for (const g of root.querySelectorAll('.date-group[data-date]')) {
    const h = g.querySelector('.date-heading'), d = g.dataset.date
    if (!h || h.querySelector('.date-rel') || (d !== today && d !== yesterday)) continue
    const el = Object.assign(document.createElement('span'), { className: d === today ? 'date-rel is-today' : 'date-rel', textContent: d === today ? '今天' : '昨天' })
    h.append(el)
  }
}
window.__bsLabelDates = labelDateGroups
labelDateGroups(document)

const ft = document.getElementById('filter-toggle')
if (ft) {
  const bar = document.getElementById('search-controls')
  const set = o => { bar.classList.toggle('drawer-open', o); ft.setAttribute('aria-expanded', String(o)) }
  ft.addEventListener('click', () => set(!bar.classList.contains('drawer-open')))
  bar?.addEventListener('keydown', e => { if (e.key === 'Escape' && bar.classList.contains('drawer-open')) { set(false); ft.focus() } })
}
const toc = document.querySelector('.toc-box')
if (toc && matchMedia('(max-width: 1059px)').matches) toc.open = false

for (const cw of document.querySelectorAll('.copy-wrap')) {
  cw.hidden = false
  const btn = cw.querySelector('.copy-btn'), st = cw.querySelector('.copy-status')
  let t = 0
  btn.addEventListener('click', async () => {
    const { copyTitle, copyUrl } = btn.dataset
    const text = copyTitle ? copyTitle + '\n' + copyUrl : copyUrl
    let ok = false
    try { if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); ok = true } } catch {}
    if (!ok) {
      const ta = Object.assign(document.createElement('textarea'), { value: text, readOnly: true })
      ta.style.cssText = 'position:fixed;opacity:0'
      // 弹窗打开时页面其余部分不可选中，临时文本框须放在按钮旁。
      cw.append(ta); ta.select()
      try { ok = document.execCommand('copy') } catch {}
      ta.remove(); btn.focus()
    }
    st.textContent = ok ? '已复制' : '复制失败，请手动复制'
    clearTimeout(t); t = setTimeout(() => { st.textContent = '' }, 2400)
  })
}
const bt = document.getElementById('back-to-top')
if (bt) {
  let raf = 0
  const sync = () => { raf = 0; bt.hidden = scrollY <= innerHeight * 2 }
  addEventListener('scroll', () => { if (!raf) raf = requestAnimationFrame(sync) }, { passive: true })
  sync()
  bt.addEventListener('click', () => scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }))
}

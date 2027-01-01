function unpackSearchData(payload) {
  if (!payload || payload.v !== 1 || !Array.isArray(payload.r)) return []
  const { s, p, t, dt, ds, o, l, r } = payload
  return r.map(tuple => {
    const [id, title, pi, si, publishedAt, flags, dti, dsi, ci, ti, attachmentCount, oi, rel, aiSummary = '', , li = -1, sameDocument, attachmentNames] = tuple
    const [sourceId, sourceShortName, sourceName] = s[si]
    const row = {
      id, title, publisher: p[pi], sourceId, sourceShortName, sourceName, publishedAt,
      bodyStatus: (flags & 1) ? 'media_only' : 'ok',
      docType: dti >= 0 ? dt[dti] : null,
      docStage: dsi >= 0 ? ds[dsi] : null,
      coreTracks: ci.map(i => t[i]),
      domainTags: ti.map(i => t[i]),
      tier: (flags & 12) === 4 ? 'L0' : (flags & 12) === 8 ? 'L1' : (flags & 12) === 12 ? 'L2' : null,
      hasAiSummary: Boolean(aiSummary),
      attachmentCount,
      originalUrl: oi >= 0 ? o[oi] + rel : rel,
      url: 'articles/' + id + '/',
      isPriority: Boolean(flags & 2),
    }
    if (flags & 32) row.isScannedAttachment = true
    if (flags & 64) row.isIllustrated = true
    if (aiSummary) row.aiSummary = aiSummary
    if (flags & 16) row.omitRecommendation = true
    if (sameDocument && sameDocument.length) row.sameDocument = sameDocument
    if (attachmentNames && attachmentNames.length) row.attachmentNames = attachmentNames
    if (li >= 0) row.readingLimit = l[li]
    return row
  })
}

// 重要度：重点 > 分层 > 有摘要，同分按日期。
const weight = row => (row.isPriority ? 8 : 0) + ({ L2: 4, L1: 2, L0: 1 }[row.tier] || 0) + (row.hasAiSummary ? 1 : 0)

function prepareSearch(rows) {
  const text = rows.map(row => [row.title, row.publisher, row.sourceName, row.sourceShortName,
    row.docType, row.docStage, row.publishedAt, row.aiSummary,
    ...(row.attachmentNames || []), ...row.coreTracks, ...row.domainTags].join(' ').toLowerCase())
  return (words, filters, scope) => {
    const matches = rows.filter((row, i) => (!scope.source || row.sourceId === scope.source)
    && (!filters.source || row.sourceId === filters.source)
    && (!scope.tag || row.domainTags.includes(scope.tag))
    && (!filters.tag || row.domainTags.includes(filters.tag))
    && (!filters.docType || row.docType === filters.docType)
    && (!filters.date || row.publishedAt === filters.date)
    && (!filters.since || row.publishedAt >= filters.since)
    && (!filters.consultation || row.docStage === '征求意见')
    && (!filters.att || row.attachmentCount > 0)
    && (!filters.priority || row.isPriority)
    && (!(scope.featured || filters.featured) || (row.tier === 'L2' && !row.omitRecommendation))
    && words.every(word => text[i].includes(word)))
    if (filters.sort === 'importance') matches.sort((a, b) => weight(b) - weight(a))
    const ids = new Set(matches.map(r => r.id))
    return matches.filter(r => !r.sameDocument || r.sameDocument.find(id => ids.has(id)) === r.id)
  }
}

const checkDefs = [['consultation','consultation','征求意见'],['featured','featured','仅看精选'],['priority-only','priority','仅看重点'],['att','att','仅含附件']]
const searchKeys = ['q', 'source', 'docType', 'tag', 'date', 'range', 'sort', ...checkDefs.map(c => c[1])]
const isDay = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '')
const dayShift = (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * 864e5).toISOString().slice(0, 10)
const attHtml = '<svg class="ico-att" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 4.5 6 9.5a1.6 1.6 0 0 0 2.3 2.3l5-5a2.8 2.8 0 0 0-4-4L4.1 8a4 4 0 0 0 5.7 5.7l4.2-4.2"/></svg>'
function dateMark(date, year, node) {
  const [y, m, d] = date.split('-').map(Number), time = Object.assign(node('time', 'date-mark'), { dateTime: date }), day = node('b', '', String(d))
  day.append(node('i', '', '日'))
  time.append(node('span', '', (y !== year ? y + '年' : '') + m + '月'), day, node('span', '', '周' + '日一二三四五六'[new Date(date + 'T00:00:00Z').getUTCDay()]))
  return time
}

function startSearch(rows, initialPage = 1, restoreScroll = false) {
  const $ = id => document.getElementById(id)
  const controls = $('search-controls'), query = $('query'), source = $('source'), docType = $('doc-type'), tag = $('tag')
  const range = $('date-range'), day = $('date'), sort = $('sort')
  const checks = checkDefs.map(([id, key, label]) => [$(id), key, label])
  const [consultation, featured, priorityOnly, att] = checks.map(c => c[0])
  const activeChips = $('active-filters'), badge = $('filter-badge'), results = $('search-results'), count = $('result-count')
  const groupsHost = results.querySelector('.date-groups'), pager = results.querySelector('.pager'), [prev, next] = pager.querySelectorAll('button')
  const staticList = $('static-list'), root = document.body.dataset.root
  const tagPaths = new Map(Array.from(tag?.options ?? [], o => [o.value, o.dataset.path]))
  const scope = { source: results.dataset.scopeSource, tag: results.dataset.scopeTag, featured: results.dataset.scopeFeatured === 'true' }
  const size = Number(results.dataset.pageSize), staticCount = count.textContent
  const year = Number(new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date()).slice(0, 4))
  let search, matches = [], highlight, page = 1, composing = false, timer = 0, first = true

  function node(type, cls, text, mark = false) {
    const el = document.createElement(type)
    if (cls) el.className = cls
    if (!text) return el
    if (!mark || !highlight) { el.textContent = text; return el }
    let i = 0
    for (const m of text.matchAll(highlight)) { el.append(text.slice(i, m.index), node('mark', '', m[0])); i = m.index + m[0].length }
    el.append(text.slice(i))
    return el
  }

  const byId = new Map(rows.map(r => [r.id, r]))
  const ext = (href, cls, text) => Object.assign(node('a', cls, text), { href, target: '_blank', rel: 'noopener noreferrer' })
  function renderRow(row) {
    const li = node('li', 'row'), hd = node('div', 'row-title')
    if (row.isPriority) hd.append(node('span', 'priority', '重点'), ' ')
    hd.append(Object.assign(node('a', 'headline', row.title, true), { href: root + row.url + directoryIndex }))
    li.append(hd)
    if (row.hasAiSummary) li.append(node('p', 'row-summary', row.aiSummary, true))
    const others = (row.sameDocument || []).map(id => id !== row.id && byId.get(id)).filter(Boolean)
    if (others.length) {
      const g = node('div', 'group-links', '同文出处')
      for (const other of others) g.append(' · ', Object.assign(node('a', '', other.sourceShortName + ' ' + other.publishedAt), { href: root + other.url + directoryIndex }), ' · ', ext(other.originalUrl, '', '官网原文 ↗'))
      li.append(g)
    }
    const meta = node('div', 'row-meta'), cls = node('span', '', row.sourceShortName, true)
    if (row.docType) cls.append(node('span', 'sep', ' · '), node('span', 'doc-type', row.docType, true))
    meta.append(cls)
    if (row.docStage === '征求意见') meta.append(node('span', 'doc-stage consultation', row.docStage, true))
    if (row.docStage === '官方解读') meta.append(node('span', 'doc-stage interpretation', row.docStage, true))
    for (const name of row.domainTags) {
      const path = tagPaths.get(name), chip = node(path ? 'a' : 'span', row.coreTracks.includes(name) ? 'tag core-track' : 'tag', name, true)
      if (path) chip.href = root + path + directoryIndex; meta.append(chip)
    }
    if (row.attachmentCount) { const f = node('span', 'row-flag has-att', String(row.attachmentCount)); f.insertAdjacentHTML('afterbegin', attHtml); f.append(node('span', 'sr-only', ' 个附件')); meta.append(f) }
    if (row.isIllustrated || row.bodyStatus === 'media_only') meta.append(node('span', 'row-flag', row.isIllustrated ? '图解' : '图片正文'))
    if (row.isScannedAttachment) meta.append(node('span', 'row-flag is-warn', '扫描件附件'))
    meta.append(Object.assign(node('time', 'sr-only', row.publishedAt), { dateTime: row.publishedAt }), ext(row.originalUrl, 'official-link', '原文 ↗'))
    li.append(meta)
    return li
  }

  function buildParams(p) {
    const ps = new URLSearchParams(), q = query.value.trim()
    if (q) ps.set('q', q)
    if (source?.value) ps.set('source', source.value)
    if (docType?.value) ps.set('docType', docType.value)
    if (!scope.tag && tag?.value) ps.set('tag', tag.value)
    if (range?.value === 'day' && isDay(day.value)) ps.set('date', day.value)
    else if (range?.value && range.value !== 'day') ps.set('range', range.value)
    if (sort?.value) ps.set('sort', sort.value)
    for (const [el, k] of checks) if (el?.checked) ps.set(k, '1')
    if (ps.size && p > 1) ps.set('p', String(p))
    return ps
  }

  function syncUrl(active) {
    const ps = active ? buildParams(page) : new URLSearchParams()
    const next = location.pathname + (ps.size ? '?' + ps : '') + location.hash
    if (next !== location.pathname + location.search + location.hash) try { history.replaceState(history.state, '', next) } catch {}
  }

  function renderChips() {
    const chips = [], q = query.value.trim()
    if (q) chips.push(['关键词：' + q, () => { query.value = '' }])
    if (source?.value) chips.push([source.selectedOptions[0]?.textContent || source.value, () => { source.value = '' }])
    if (docType?.value) chips.push([docType.value, () => { docType.value = '' }])
    if (!scope.tag && tag?.value) chips.push([tag.value, () => { tag.value = '' }])
    if (range?.value && (range.value !== 'day' || isDay(day.value))) chips.push([range.value === 'day' ? '日期：' + day.value : range.selectedOptions[0].textContent, () => { range.value = ''; day.hidden = true }])
    if (sort?.value) chips.push([sort.selectedOptions[0].textContent, () => { sort.value = '' }])
    for (const [el, , lbl] of checks) if (el?.checked) chips.push([lbl, () => { el.checked = false }])
    const n = chips.length - (q ? 1 : 0)
    if (badge) { badge.textContent = String(n); badge.hidden = !n }
    controls.querySelector('[type="reset"]').hidden = !chips.length
    if (!activeChips) return
    activeChips.replaceChildren(...chips.map(([lbl, clear]) => {
      const b = Object.assign(node('button', 'filter-chip'), { type: 'button' }), x = node('span', '', '×')
      b.setAttribute('aria-label', '移除筛选：' + lbl); x.setAttribute('aria-hidden', 'true')
      b.append(lbl, x); b.addEventListener('click', () => { clear(); render(1) })
      return b
    }))
    activeChips.hidden = !chips.length
  }

  function renderPage() {
    const pages = Math.max(1, Math.ceil(matches.length / size))
    page = Math.min(Math.max(1, page), pages)
    const groups = []
    for (const row of matches.slice((page - 1) * size, page * size)) {
      const last = groups[groups.length - 1]
      if (last && last[0] === row.publishedAt) last[1].push(row)
      else groups.push([row.publishedAt, [row]])
    }
    groupsHost.replaceChildren(...groups.map(([date, items]) => {
      const sec = node('section', 'date-group'), h2 = node('h2', 'date-heading'), ol = node('ol', 'rows')
      sec.dataset.date = date
      h2.append(dateMark(date, year, node))
      ol.append(...items.map(renderRow)); sec.append(h2, ol)
      return sec
    }))
    window.__bsLabelDates?.(groupsHost)
    results.querySelector('.empty').hidden = matches.length > 0
    pager.hidden = pages < 2; prev.disabled = page === 1; next.disabled = page >= pages
    pager.querySelector('span').textContent = '第 ' + page + ' / ' + pages + ' 页'
  }

  function render(targetPage = 1) {
    const words = [...new Set(query.value.trim().toLowerCase().split(/\s+/).filter(Boolean))]
    if (day) day.hidden = range?.value !== 'day'
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date())
    const filters = { source: source?.value, docType: docType?.value, tag: scope.tag ? undefined : tag?.value,
      date: range?.value === 'day' && isDay(day.value) ? day.value : undefined,
      since: /^\d+$/.test(range?.value || '') ? dayShift(today, 1 - Number(range.value)) : undefined, sort: sort?.value,
      consultation: consultation?.checked, att: att.checked, featured: featured?.checked, priority: priorityOnly?.checked }
    const active = Boolean(words.length || Object.values(filters).some(Boolean))
    renderChips()
    staticList.hidden = active; results.hidden = !active
    if (!active) { count.textContent = staticCount; syncUrl(false); return }
    search ??= prepareSearch(rows)
    matches = search(words, filters, scope)
    count.textContent = matches.length + ' 篇'
    highlight = words.length ? new RegExp([...words].sort((a, b) => b.length - a.length).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'giu') : undefined
    page = targetPage; renderPage(); syncUrl(true)
    if (first && restoreScroll) {
      const k = 'bs-scroll:' + location.pathname + location.search
      try { const y = Number(sessionStorage.getItem(k)); sessionStorage.removeItem(k); if (y > 0) requestAnimationFrame(() => scrollTo(0, y)) } catch {}
    }
    first = false
  }

  const schedule = () => { clearTimeout(timer); timer = setTimeout(() => render(1), 150) }
  const saveScroll = () => { if (!results.hidden) try { sessionStorage.setItem('bs-scroll:' + location.pathname + location.search, String(Math.round(scrollY))) } catch {} }
  const turn = (btn, step) => btn.addEventListener('click', () => { page += step; renderPage(); syncUrl(true); controls.scrollIntoView({ block: 'start' }) })

  results.addEventListener('click', e => { if (e.target.closest('a[href]')) saveScroll() })
  addEventListener('pagehide', saveScroll)
  controls.addEventListener('submit', e => { e.preventDefault(); clearTimeout(timer); render(1) })
  query.addEventListener('compositionstart', () => { composing = true; clearTimeout(timer) })
  query.addEventListener('compositionend', () => { composing = false; schedule() })
  query.addEventListener('input', () => { if (!composing) schedule() })
  controls.addEventListener('change', e => {
    if (e.target === query) return
    if (e.target === tag && scope.tag && tag.value !== scope.tag) {
      const ps = buildParams(1); ps.delete('tag')
      location.href = root + (tagPaths.get(tag.value) ?? 'search/') + directoryIndex + (ps.size ? '?' + ps : '')
      return
    }
    clearTimeout(timer); render(1)
  })
  controls.addEventListener('reset', () => { clearTimeout(timer); setTimeout(() => render(1)) })
  turn(prev, -1); turn(next, 1)
  if (location.search || query.value.trim() || [source, docType, tag, range, sort].some(el => el?.value && (el !== tag || !scope.tag))
    || checks.some(([el]) => el?.checked)) render(initialPage)
}

function bootSearch() {
  const $ = id => document.getElementById(id)
  const controls = $('search-controls'), results = $('search-results'), dataUrl = document.querySelector('script[data-search-data]')?.dataset.searchData
  if (!controls || !results || !dataUrl) return
  const count = $('result-count'), staticCount = count?.textContent ?? '', scopeTag = results.dataset.scopeTag
  const ps = new URLSearchParams(location.search), fromUrl = searchKeys.some(k => ps.get(k))
  let initialPage = 1, started = false, loading = null, pendingRender = false, bootComp = false
  if (fromUrl) {
    if ($('query') && ps.has('q')) $('query').value = ps.get('q') ?? ''
    for (const [id, k] of [['source','source'],['doc-type','docType'],['sort','sort'], ...(!scopeTag ? [['tag','tag']] : [])]) {
      const el = $(id), v = ps.get(k); if (el && v && [...el.options].some(o => o.value === v)) el.value = v
    }
    const range = $('date-range'), day = $('date')
    if (range && isDay(ps.get('date'))) { range.value = 'day'; day.value = ps.get('date'); day.hidden = false }
    else if (range && ['7', '30'].includes(ps.get('range'))) range.value = ps.get('range')
    for (const [id, k] of checkDefs) { const el = $(id); if (el) el.checked = ['1', 'true'].includes(ps.get(k)) }
    initialPage = Math.max(1, parseInt(ps.get('p') || '1', 10) || 1)
  }

  function loadIndex() {
    if (started) return Promise.resolve()
    return loading ??= new Promise((resolve, reject) => {
      const done = payload => {
        if (started) { resolve(); return }
        started = true
        if (count && pendingRender) count.textContent = staticCount
        startSearch(unpackSearchData(payload), initialPage, fromUrl)
        resolve()
      }
      if (window.__bsSearchPending) { const p = window.__bsSearchPending; delete window.__bsSearchPending; done(p); return }
      window.__bsSearchLoad = done
      const s = Object.assign(document.createElement('script'), { src: dataUrl, async: true })
      s.onerror = () => { s.remove(); loading = null; if (count && pendingRender) count.textContent = '索引加载失败，请重试'; reject(new Error('search_data_load_failed')) }
      document.head.append(s)
    })
  }
  function trigger(activate) {
    if (started) return
    if (activate) { pendingRender = true; if (count) count.textContent = '加载检索索引…' }
    loadIndex().catch(() => {})
  }

  for (const [el, ev] of [[controls,'pointerenter'],[controls,'focusin'],[document.querySelector('#site-search input'),'focus']]) el?.addEventListener(ev, () => trigger(false), { once: true })
  $('query')?.addEventListener('compositionstart', () => { bootComp = true })
  $('query')?.addEventListener('compositionend', () => { bootComp = false; trigger(true) })
  controls.addEventListener('input', () => { if (!bootComp) trigger(true) })
  controls.addEventListener('change', e => {
    const tagEl = $('tag')
    if (e.target === tagEl && scopeTag && tagEl.value !== scopeTag) {
      // 索引还没加载完就切换专题，也要带上已选条件。
      const next = new URLSearchParams()
      if ($('query')?.value.trim()) next.set('q', $('query').value.trim())
      for (const [id, k] of [['source', 'source'], ['doc-type', 'docType'], ['sort', 'sort']]) if ($(id)?.value) next.set(k, $(id).value)
      const range = $('date-range')?.value
      if (range === 'day' && isDay($('date').value)) next.set('date', $('date').value)
      else if (range && range !== 'day') next.set('range', range)
      for (const [id, k] of checkDefs) if ($(id)?.checked) next.set(k, '1')
      location.href = document.body.dataset.root + ([...tagEl.options].find(o => o.value === tagEl.value)?.dataset.path ?? 'search/')
        + directoryIndex + (next.size ? '?' + next : '')
      return
    }
    trigger(true)
  })
  controls.addEventListener('submit', e => { if (!started) { e.preventDefault(); trigger(true) } })
  $('date-range')?.addEventListener('change', e => { $('date').hidden = e.target.value !== 'day'; if (!$('date').hidden) $('date').focus() })
  if (fromUrl) trigger(true)
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') bootSearch()

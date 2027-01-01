import { writeFile } from 'node:fs/promises'
import { topicDirectory } from '../site/topic-directory.js'
import {createPool} from '../db/pool.js'
import {exportPublicSiteSnapshot} from '../db/snapshot.js'
const pool = createPool()
const snapshot = await exportPublicSiteSnapshot(pool,{includeSavedAi:true}).finally(()=>pool.end())
const {body,topics,byArticle:seen}=await topicDirectory(snapshot.articles,'https://buildsignal.capx-ai.com/')
await writeFile('热点追踪.html',`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>热点追踪 · BuildSignal</title>
<style>body{margin:0}h1{position:absolute;clip-path:inset(50%)}header{background:#102f30;color:#f9faf8}header>div{max-width:1440px;margin:auto;display:flex;align-items:center;padding:0 4vw;gap:24px}
header>div{height:65px}header strong{font:700 21px/1 Arial;letter-spacing:-.5px;display:flex;align-items:center;gap:10px}header span{font-size:16px;border-left:1px solid #526d6a;padding-left:24px}
header a{margin-left:auto;color:#d0e3de;font-size:13px}.shell{max-width:1440px;margin:auto;padding:0 4vw}@media(max-width:820px){header>div{padding:0 10px;gap:8px}header span{padding-left:8px;font-size:13px}.shell{padding:0}}</style><body><header><div><strong><svg viewBox="0 0 32 32" width="29" height="30" fill="none" stroke="#e8f4ef" stroke-width="2"><path d="M2 28h28M6 28V13l10-7 10 7v15M12 28V17h8v11"/><path d="M11 5l5-3 5 3" stroke="#fa9877"/></svg>BuildSignal</strong><span>热点追踪</span><a href="https://buildsignal.capx-ai.com/" target="_blank" rel="noopener noreferrer">全部动态 ↗</a></div></header>
<h1>热点归组</h1>${body}</body></html>`)
console.log({articles:snapshot.articles.length, topics:topics.length, docs:seen.size, shared:[...seen.values()].filter(l=>l.length>1).length,
  branches:topics.reduce((n,t)=>n+t.sections.length,0), changed:topics.filter(t=>!t.verified).map(t=>t.id)})

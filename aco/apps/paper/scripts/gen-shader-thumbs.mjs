// 用官方组件逐个渲染着色器预设，生成图库缩略图 public/shaders/<着色器>-<序号>.webp。
// 用法：PLAYWRIGHT_CORE=<playwright-core 目录> CHROME=<Chrome 路径> node scripts/gen-shader-thumbs.mjs
import { createRequire } from 'node:module'
import { readFileSync, writeFileSync } from 'node:fs'
import { build } from 'esbuild'

const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT_CORE ?? 'playwright-core')
const root = new URL('../', import.meta.url).pathname
const sample = `data:image/webp;base64,${readFileSync(`${root}public/shaders/sample.webp`).toString('base64')}`
const entry = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import * as shaders from '@paper-design/shaders-react'
import { PAPER_SHADERS } from './server/shared/paperShaders.mjs'
import { shaderFill, shaderProps } from './server/shared/shaderFill.mjs'
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
window.count = PAPER_SHADERS.map((s) => [s.id.slice(6), s.presets.length])
window.shot = async (n, i, image) => {
  const shader = PAPER_SHADERS[n]
  const props = shaderProps(shaderFill(shader, {}, shader.presets[i]))
  const host = document.createElement('div')
  host.style.cssText = 'width:640px;height:440px'
  document.body.replaceChildren(host)
  const app = createRoot(host)
  app.render(React.createElement(shaders[shader.component], { ...props, ...(shader.image === 'required' ? { image } : {}), speed: 0, frame: (props.frame ?? 0) + 6000 * (props.speed ?? 1), minPixelRatio: 1, webGlContextAttributes: { preserveDrawingBuffer: true }, style: { width: '100%', height: '100%' } }))
  for (let t = 0; t < 100 && !host.querySelector('canvas'); t += 1) await wait(20)
  await wait(shader.image ? 450 : 160)
  const out = document.createElement('canvas')
  out.width = 320; out.height = 220
  const c = out.getContext('2d')
  c.imageSmoothingQuality = 'high'
  c.drawImage(host.querySelector('canvas'), 0, 0, 320, 220)
  app.unmount()
  return out.toDataURL('image/webp', 0.8)
}`
const { outputFiles } = await build({ stdin: { contents: entry, resolveDir: root, loader: 'js' }, bundle: true, write: false, format: 'iife', define: { 'process.env.NODE_ENV': '"production"' } })
const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] })
const open = async () => { const page = await browser.newPage({ viewport: { width: 700, height: 500 } }); await page.setContent('<body>'); await page.addScriptTag({ content: outputFiles[0].text }); return page }
const pages = await Promise.all([open(), open(), open()])
const jobs = (await pages[0].evaluate('window.count')).flatMap(([id, presets], n) => Array.from({ length: presets }, (_, i) => [id, n, i]))
const total = jobs.length
await Promise.all(pages.map(async (page) => {
  for (let job = jobs.shift(); job; job = jobs.shift()) {
    const [id, n, i] = job
    const url = await page.evaluate(([a, b, image]) => window.shot(a, b, image), [n, i, sample])
    writeFileSync(`${root}public/shaders/${id}-${i}.webp`, Buffer.from(url.split(',')[1], 'base64'))
  }
}))
await browser.close()
console.log(`${total} thumbnails`)

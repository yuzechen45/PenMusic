#!/usr/bin/env node
/**
 * 本地构建驱动脚本（不依赖 pnpm / aiot-cli 全局命令）。
 *
 * 直接调用 vendored 的 aiot-vue-cli 的 rollup 构建步骤，
 * 完成「页面打包 + 样式校验」，这正是排查编译报错所需要的一步。
 * （qjsc 字节码编译与 .amr 打包需要设备工具链，见 tools/build.sh）
 *
 * 用法：
 *   node tools/build-ui.js                     # 构建 ui/ 到 ui/.falcon_
 *   node tools/build-ui.js --minify            # 压缩输出
 *   node tools/build-ui.js --pack              # 额外生成 manifest.json 并打包成 .amr
 */

const path = require('path')
const fs = require('fs')

const repoRoot = path.resolve(__dirname, '..')
const cliRoot = path.join(repoRoot, 'aiot-vue-cli')
const appRoot = path.join(repoRoot, 'ui')

const appInfo = require(path.join(cliRoot, 'src/libs/appinfo.js'))
const build = require(path.join(cliRoot, 'src/steps/build.js'))
const manifest = require(path.join(cliRoot, 'src/steps/manifest.js'))
const pack = require(path.join(cliRoot, 'src/steps/pack.js'))

async function main() {
  const minify = process.argv.indexOf('--minify') >= 0
  const doPack = process.argv.indexOf('--pack') >= 0

  if (!fs.existsSync(path.join(cliRoot, 'node_modules'))) {
    console.error('[build-ui] 缺少依赖，请先在 aiot-vue-cli/ 内执行 npm install --legacy-peer-deps')
    process.exit(2)
  }

  const ok = await appInfo.init(appRoot)
  if (!ok) {
    console.error('[build-ui] 无效的应用目录：' + appRoot)
    process.exit(2)
  }

  console.log('[build-ui] appRoot = ' + appRoot)
  console.log('[build-ui] minify  = ' + minify + '   pack = ' + doPack)

  // .falcon_ 目录需要先清空，避免旧产物混入 manifest
  const outDir = appInfo.getFalconBuildDir()
  if (fs.existsSync(outDir)) fs.rmSync(outDir, { recursive: true, force: true })
  fs.mkdirSync(outDir, { recursive: true })

  await build({ minify: minify, mock: false, env: [] })

  const files = fs.readdirSync(outDir)
  console.log('[build-ui] 输出目录 ' + outDir + '，共 ' + files.length + ' 个条目')
  for (const f of files.sort()) {
    const full = path.join(outDir, f)
    const stat = fs.statSync(full)
    console.log('           ' + (stat.isDirectory() ? '[dir]  ' : String(stat.size).padStart(8) + '  ') + f)
  }

  if (doPack) {
    await manifest.generate()
    await pack.pack()
    const amr = appInfo.getAmrPath()
    const size = fs.existsSync(amr) ? fs.statSync(amr).size : 0
    console.log('[build-ui] .amr 产物：' + amr + '（' + size + ' 字节）')
  }
}

main().catch((err) => {
  console.error('[build-ui] 构建失败：')
  console.error(err && err.stack ? err.stack : err)
  process.exit(1)
})

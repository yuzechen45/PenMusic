#!/usr/bin/env node
/**
 * 下载交叉编译工具链与 versionInfo（SDK）。
 *
 * 与 .github/workflows/build.yml 使用相同的下载地址，
 * 便于在本地复现 CI 的原生模块编译。
 *
 * 用法：
 *   node tools/fetch-toolchain.js aarch64     # 下载 aarch64 + P5 versionInfo
 *   node tools/fetch-toolchain.js armv7       # 下载 armv7-glibc + X5 versionInfo
 *   node tools/fetch-toolchain.js armv7-uclibc# 下载 armv7-uclibc + A6P versionInfo
 */

const fs = require('fs')
const path = require('path')
const os = require('os')

const repoRoot = path.resolve(__dirname, '..')

const PRESETS = {
  aarch64: {
    toolchain: 'https://github.com/penosext/Cloudpan/releases/download/toolchains/aarch64--glibc--stable-2018.11-1.tar.bz2',
    toolchainFile: 'aarch64--glibc--stable-2018.11-1.tar.bz2',
    versionInfo: 'https://github.com/penosext/Cloudpan/releases/download/PenP5/versionInfo_p5.tar.gz',
    versionInfoFile: 'versionInfo_p5.tar.gz'
  },
  armv7: {
    toolchain: 'https://github.com/penosext/Cloudpan/releases/download/toolchains/armv7-eabihf--glibc--stable-2018.11-1.tar.bz2',
    toolchainFile: 'armv7-eabihf--glibc--stable-2018.11-1.tar.bz2',
    versionInfo: 'https://github.com/penosext/Cloudpan/releases/download/PenX5/X5versionInfo.tar.gz',
    versionInfoFile: 'X5versionInfo.tar.gz'
  },
  'armv7-uclibc': {
    toolchain: 'https://github.com/penosext/Cloudpan/releases/download/toolchains/armv7-eabihf--uclibc--bleeding-edge-2018.11-1.tar.bz2',
    toolchainFile: 'armv7-eabihf--uclibc--bleeding-edge-2018.11-1.tar.bz2',
    versionInfo: 'https://github.com/penosext/Cloudpan/releases/download/PenA6Pro/A6PversionInfo.tar.gz',
    versionInfoFile: 'A6PversionInfo.tar.gz'
  }
}

async function download(url, target) {
  if (fs.existsSync(target) && fs.statSync(target).size > 0) {
    console.log('[fetch] 已存在，跳过: ' + target + '（' + fs.statSync(target).size + ' 字节）')
    return
  }
  console.log('[fetch] 下载 ' + url)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 30 * 60 * 1000)
  try {
    const res = await fetch(url, { redirect: 'follow', signal: controller.signal })
    if (!res.ok) throw new Error('HTTP ' + res.status)
    const buffer = Buffer.from(await res.arrayBuffer())
    fs.writeFileSync(target, buffer)
    console.log('[fetch] 完成 ' + target + '（' + buffer.length + ' 字节）')
  } finally {
    clearTimeout(timer)
  }
}

async function main() {
  const key = process.argv[2] || 'aarch64'
  const preset = PRESETS[key]
  if (!preset) {
    console.error('[fetch] 未知预设: ' + key + '，可选：' + Object.keys(PRESETS).join(' / '))
    process.exit(2)
  }

  const toolchainDir = path.join(repoRoot, 'jsapi', 'toolchains')
  fs.mkdirSync(toolchainDir, { recursive: true })

  await download(preset.toolchain, path.join(toolchainDir, preset.toolchainFile))
  await download(preset.versionInfo, path.join(repoRoot, 'jsapi', preset.versionInfoFile))

  console.log('\n[fetch] 下一步：')
  console.log('  1) tar -xjf jsapi/toolchains/' + preset.toolchainFile + ' -C jsapi/toolchains')
  console.log('  2) tar -xf jsapi/' + preset.versionInfoFile + ' -C jsapi')
  console.log('  3) node tools/build-native.js')
  console.log('\n可用解压命令（Git Bash）：')
  console.log('  bash tools/extract-toolchain.sh ' + key)
  console.log('\n临时目录: ' + os.tmpdir())
}

main().catch((err) => {
  console.error('[fetch] 失败:', err && err.message ? err.message : err)
  process.exit(1)
})

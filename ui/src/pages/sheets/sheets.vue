<template>
  <div class="home">
    <!-- 左：悬浮导航（与首页同一套；按「是否有打开的歌单」换语义） -->
    <nav-rail :items="navItems" @action="onNavAction"></nav-rail>

    <div class="main">
      <div class="well">
        <scroller class="list" scroll-direction="vertical" :show-scrollbar="true">
          <div class="head">
            <text class="head-note">≡</text>
            <text class="head-title">{{ headTitle }}</text>
            <div class="filler"></div>
            <text class="head-count">{{ headCount }}</text>
          </div>

          <!-- 提示条：正在导入 / 正在批量下载（带第几首、百分比） -->
          <div v-if="note" class="sh-note">
            <text class="sh-note-text">{{ noteText }}</text>
          </div>

          <!-- ============ 一、歌单列表 ============ -->
          <!--
            这里用 `v-if` / `v-else-if` 串成一条链（而不是 `<template v-if>`）：
            全项目的模板里只有普通的 div/text/image 在用条件渲染，
            `<template>` 能不能被这个平台的编译器正确处理没验证过，不冒这个险。
          -->
          <div v-if="!opened">
            <div v-if="busy && !sheets.length" class="empty">
              <div class="empty-disc"></div>
              <text class="empty-title">正在读取歌单…</text>
              <text class="empty-sub">歌单存在数据目录的 musicfree-sheets.json 里</text>
            </div>

            <div v-else-if="sheets.length === 0" class="empty">
              <div class="empty-disc"></div>
              <text class="empty-title">还没有导入歌单</text>
              <text class="empty-sub">
                点下面的按钮粘贴一条歌单链接（音乐 App 的分享链接），
                支持导入的音源插件会自己认领它
              </text>
              <div class="sh-btn" @click="importSheet">
                <text class="sh-btn-text">导入歌单</text>
              </div>
              <text v-if="!mfOn" class="empty-sub sh-gap">
                注意：歌单属于在线音源功能，需要先在设置里打开「实验室 → MusicFree 在线音源」
              </text>
            </div>

            <div v-else class="list-inner">
              <!--
                整张卡片不做成可点的：卡片里还有「删除」按钮，
                嵌套点击要靠 .stop 修饰符去拦截冒泡，而全项目没用过它
                （这个平台的事件修饰符支持到什么程度没验证过）。
                所以只有头部那两行文字是「打开歌单」的入口。
              -->
              <div class="sh-card" v-for="sheet in sheets" :key="sheet.id">
                <div class="sh-card-head" @click="openSheet(sheet)">
                  <text class="sh-title">{{ sheet.title }}</text>
                  <text class="sh-state">{{ sheetState(sheet) }}</text>
                </div>
                <text class="sh-sub" @click="openSheet(sheet)">{{ sheetSub(sheet) }}</text>
                <div class="sh-actions">
                  <div class="sh-mini" @click="openSheet(sheet)">
                    <text class="sh-mini-text">打开</text>
                  </div>
                  <div class="sh-mini" @click="removeSheet(sheet)">
                    <text class="sh-mini-text">删除</text>
                  </div>
                </div>
              </div>

              <div class="more-row" @click="importSheet">
                <text class="more-text">导入歌单</text>
                <text class="more-sub">粘贴分享链接，插件自己认领</text>
              </div>

              <div class="more-row" @click="reloadSheets">
                <text class="more-text">重新读取歌单存储</text>
                <text class="more-sub">手动改过 musicfree-sheets.json 时用</text>
              </div>
            </div>
          </div>

          <!-- ============ 二、歌单详情 ============ -->
          <div v-else>
            <div class="more-row" @click="closeSheet">
              <text class="more-text">← 返回歌单列表</text>
              <text class="more-sub">{{ opened.title }} · {{ opened.platform }}</text>
            </div>

            <!-- 批量选择模式下的提示条（第一步之后才出现） -->
            <div v-if="selectMode" class="sh-selbar">
              <text class="sh-selbar-text">已选 {{ selectedCount }} 首 —— 再点一次下载按钮开始批量下载</text>
            </div>

            <div v-if="!rows.length && busy" class="empty">
              <div class="empty-disc"></div>
              <text class="empty-title">正在取歌单里的歌曲…</text>
              <text class="empty-sub">{{ opened.title }}</text>
            </div>

            <div v-else-if="!rows.length" class="empty">
              <div class="empty-disc"></div>
              <text class="empty-title">这个歌单里没有取到歌曲</text>
              <text class="empty-sub">{{ emptySub }}</text>
            </div>

            <div v-else class="list-inner">
              <song-row
                v-for="(row, i) in rows"
                :key="row.key"
                :track="row"
                :order="i"
                :active="row.key === activeKey"
                :playing="playerState.isPlaying === true"
                :selectable="selectMode"
                :selected="isSelected(row)"
                @select="onRowTap(row, i)"
              ></song-row>

              <div v-if="!isEnd" class="more-row" @click="loadMore">
                <text class="more-text">{{ busy ? '正在加载…' : '加载更多' }}</text>
                <text class="more-sub">已显示 {{ rows.length }} 首 · 第 {{ page }} 页</text>
              </div>

              <div v-else class="more-row" @click="closeSheet">
                <text class="more-text">已经到底了</text>
                <text class="more-sub">共 {{ rows.length }} 首 · 点一下返回歌单列表</text>
              </div>
            </div>
          </div>

          <div class="sh-pad"></div>
        </scroller>
      </div>

      <!-- 悬浮播放条（与首页同一个组件：在线音源播起来之后这里也是同一份状态） -->
      <now-playing-bar
        :title="playerState.title"
        :artist="playerState.artist"
        :cover="playerState.cover"
        :is-playing="playerState.isPlaying === true"
        :position="playerState.position || 0"
        :duration="playerState.duration || 0"
        :progress="playerState.progress || 0"
        :loading="playerState.loading === true"
        :collapsed="barCollapsed"
        :highlight="!barGlowOff"
        @open="openPlayer"
        @toggle="onToggle"
        @next="onNext"
      ></now-playing-bar>
    </div>

    <div v-if="toast" class="page-toast">
      <div class="toast-inner">
        <text class="toast-text">{{ toast }}</text>
      </div>
    </div>

    <!-- 「是否切换到蓝牙播放」确认框（手动蓝牙模式下才会出现） -->
    <bluetooth-prompt></bluetooth-prompt>

    <builtin-keyboard
      v-if="builtinKeyboard"
      :title="builtinKeyboard.title"
      :value="builtinKeyboard.value"
      :placeholder="builtinKeyboard.placeholder"
      :max-length="200"
      @confirm="onBuiltinConfirm"
      @cancel="onBuiltinCancel"
    ></builtin-keyboard>
  </div>
</template>

<script>
/**
 * 歌单页。
 *
 * ## 这一页负责什么
 *
 *  1. **导入歌单**：用户手上只有一条分享链接，这里把它依次交给每个实现了
 *     `importMusicSheet` 的插件（谁认领算谁的），成功之后**只存「怎么再取回来」**：
 *     来源插件 + 链接 + 标题 + 曲数。曲目不落盘 —— 一个歌单几百首，
 *     每首都带封面地址与插件私有字段，写进 JSON 会把这台设备的存储撑爆。
 *  2. **看歌单**：点开某个歌单才去插件那里分页取详情（`getMusicSheetInfo`）。
 *  3. **批量下载**：侧边那个下载按钮点一次进选择模式、选完再点一次开始下载。
 *     单首下载复用 `services/musicfree.js` 的 `downloadView`，批量是它的串行循环
 *     （`downloadRows`）—— 串行是刻意的，见那个函数的注释。
 *
 * ## 两条与首页一致的老规矩
 *
 *  - `services/musicfree.js` **动态引入**：本地模式下这一页什么都不加载；
 *  - 播放完全交给现有播放器：这里只把「插件条目」变成「一个能播的路径」，
 *    再把整份歌单交给它，于是上一首/下一首/倍速/拖动/蓝牙原样可用。
 */
import SongRow from '../../components/SongRow.vue'
import NowPlayingBar from '../../components/NowPlayingBar.vue'
import BuiltinKeyboard from '../../components/BuiltinKeyboard.vue'
import NavRail from '../../components/NavRail.vue'
import BluetoothPrompt from '../../components/BluetoothPrompt.vue'
import player from '../../services/player.js'
import { loadSettings, isMusicfreeOn } from '../../services/library.js'
import { openKeyboard } from '../../services/keyboard.js'

const ICONS = {
  download: require('../../assets/download.png'),
  refresh: require('../../assets/refresh_active.png'),
  back: require('../../assets/back.png'),
  folder: require('../../assets/folder.png'),
  settings: require('../../assets/settings_active.png')
}

export default {
  name: 'sheets',
  components: { SongRow, NowPlayingBar, BuiltinKeyboard, NavRail, BluetoothPrompt },
  data() {
    return {
      /** MusicFree 模式是否开着（关着时只提示、不报错） */
      mfOn: false,
      /** 「取消悬浮栏高亮」：开时播放条不再描绿边 */
      barGlowOff: false,
      /** services/musicfree.js 模块（动态引入后缓存在这里） */
      mfMod: null,
      /** 已导入的歌单 */
      sheets: [],
      /** 当前打开的歌单（null = 正在看歌单列表） */
      opened: null,
      /** 打开的那个歌单的曲目 */
      rows: [],
      page: 1,
      isEnd: false,
      emptySub: '',
      /** 忙碌标记 + 秒表（与首页同一套：卡住时能分清「慢」和「死了」） */
      busy: false,
      busyAt: 0,
      elapsed: 0,
      timer: null,
      note: '',
      /** 批量选择模式（第一次点下载按钮进，第二次点开始下载） */
      selectMode: false,
      /** 选中的行：{ key: row } —— 用对象当集合，平台里没有可靠的 Set */
      picked: {},
      /** 正在下载（期间禁止再次触发，避免重复入队） */
      downloading: false,
      toast: '',
      toastTimer: null,
      playerState: {},
      unbindPlayer: null,
      barCollapsed: false,
      builtinKeyboard: null,
      builtinResolve: null
    }
  },
  computed: {
    /** 导航条：语义随「是否打开了某个歌单」切换（与首页同一个套路） */
    navItems() {
      const items = []
      if (this.opened) {
        /* 打开歌单时：返回列表 → 批量下载 → 重新读取 → 设置 */
        items.push({ key: 'back', icon: ICONS.back })
        items.push({ key: 'download', icon: ICONS.download, on: this.selectMode })
        items.push({ key: 'refresh', icon: ICONS.refresh, on: this.busy })
        items.push({ key: 'settings', icon: ICONS.settings })
        return items
      }
      /* 歌单列表时：导入 → 下载（先打开一个歌单）→ 重新读取 → 设置 */
      items.push({ key: 'import', icon: ICONS.folder })
      items.push({ key: 'download', icon: ICONS.download })
      items.push({ key: 'refresh', icon: ICONS.refresh, on: this.busy })
      items.push({ key: 'settings', icon: ICONS.settings })
      return items
    },
    headTitle() {
      return this.opened ? this.opened.title : '我的歌单'
    },
    headCount() {
      if (this.busy && !this.sheets.length) return '读取中…'
      if (!this.opened) return this.sheets.length + ' 个歌单'
      if (!this.rows.length) return '空歌单'
      return this.rows.length + ' 首' + (this.isEnd ? '' : '（还有更多）')
    },
    noteText() {
      if (!this.note) return ''
      if (!this.busy || this.elapsed < 3) return this.note
      return this.note + '（已 ' + this.elapsed + ' 秒）'
    },
    selectedCount() {
      let count = 0
      for (const key in this.picked) {
        if (this.picked[key]) count++
      }
      return count
    },
    /** 当前正在播的那首的 key（与 toRow 拼法一致，用来高亮） */
    activeKey() {
      const track = this.playerState.track
      if (!track || track.__mf !== true || !track.pluginItem) return ''
      const item = track.pluginItem
      const id = item.id === undefined || item.id === null ? '' : String(item.id)
      return String(track.platform || '') + '::' + (id || String(item.title || ''))
    }
  },
  async mounted() {
    this.playerState = player.getState()
    this.unbindPlayer = player.on('stateChanged', (state) => {
      this.playerState = state
    })
    await this.init()
  },
  beforeDestroy() {
    if (this.unbindPlayer) {
      this.unbindPlayer()
      this.unbindPlayer = null
    }
    if (this.toastTimer) {
      clearTimeout(this.toastTimer)
      this.toastTimer = null
    }
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  },
  methods: {
    /**
     * 从设置页/其它页返回时重读模式开关。
     * 模式被关掉时**不清空已打开的歌单**：用户可能只是去设置里看一眼，
     * 回来还得重新点一遍太烦；真正的操作（取详情/下载）那时会自己报错。
     */
    async onShow() {
      this.playerState = player.getState()
      const settings = await loadSettings()
      this.mfOn = isMusicfreeOn(settings)
      this.barGlowOff = settings.barGlowOff === true
    },

    async init() {
      const settings = await loadSettings()
      this.mfOn = isMusicfreeOn(settings)
      this.barGlowOff = settings.barGlowOff === true
      await this.reloadSheets()
    },

    /* ---------------- 模块与忙碌状态 ---------------- */

    /** 动态取 services/musicfree.js（默认的本地模式下不加载它） */
    async mfModule() {
      if (this.mfMod) return this.mfMod
      const mod = await import('../../services/musicfree.js')
      this.mfMod = mod
      return mod
    },

    beginBusy(text) {
      this.busy = true
      this.note = text || ''
      this.busyAt = new Date().getTime()
      this.elapsed = 0
      if (this.timer) clearInterval(this.timer)
      this.timer = setInterval(() => {
        if (!this.busy) return
        this.elapsed = Math.round((new Date().getTime() - this.busyAt) / 1000)
      }, 1000)
    },

    endBusy() {
      this.busy = false
      this.note = ''
      this.elapsed = 0
      if (this.timer) {
        clearInterval(this.timer)
        this.timer = null
      }
    },

    /* ---------------- 歌单列表 ---------------- */

    async reloadSheets() {
      this.beginBusy('正在读取歌单…')
      try {
        const mf = await this.mfModule()
        /* 先把插件挂上（幂等）：歌单记录里要标「这个插件还在不在」，
         * 而这件事只有 pluginManager 知道 */
        try {
          await mf.init()
        } catch (err) {
          console.log('[sheets] 插件初始化失败（不影响看歌单）:', err)
        }
        this.sheets = await mf.sheets()
      } catch (err) {
        console.log('[sheets] 读歌单失败:', err)
        this.showToast('读取歌单失败：' + msgOf(err))
      } finally {
        this.endBusy()
      }
    },

    sheetState(sheet) {
      if (!sheet.pluginReady) return '音源不在了'
      return sheet.size ? sheet.size + ' 首' : '未取详情'
    },

    sheetSub(sheet) {
      const parts = []
      if (sheet.platform) parts.push(sheet.platform)
      if (sheet.url) parts.push(shorten(sheet.url, 46))
      else parts.push('（没有链接：榜单/手动添加的歌单）')
      return parts.join(' · ')
    },

    /**
     * 导入歌单：输入一条链接。
     * 成功之后**不自动打开** —— 导入的是「哪条链接归谁」这件事，
     * 用户下一步想看什么由他自己点（而且导入时插件已经顺手吐回来一批曲目，
     * 再自动请求一次详情纯属浪费流量）。
     */
    async importSheet() {
      if (this.busy) return
      const text = await this.requestText({
        title: '导入歌单（粘贴分享链接）',
        text: '',
        placeholder: 'https://… 音乐 App 的歌单分享链接'
      })
      if (text === null || !text.trim()) return

      this.beginBusy('正在导入歌单…')
      try {
        const mf = await this.mfModule()
        const result = await mf.importSheet(text.trim())
        if (!result.ok) {
          this.showToast('导入失败：' + (result.error || '未知原因'))
          /* 每个插件的原话都打出来：多数情况是「插件没实现导入」或「链接不对」，
           * 这两种要能分得清，否则用户只会以为整个功能坏了 */
          if (result.attempts && result.attempts.length) {
            console.log('[sheets] 导入尝试记录:\n' + result.attempts.join('\n'))
          }
          return
        }
        this.sheets = await mf.sheets()
        this.showToast((result.replaced ? '已更新歌单：' : '已导入歌单：') + result.sheet.title +
          (result.size ? '（' + result.size + ' 首）' : ''))
      } catch (err) {
        console.log('[sheets] 导入歌单失败:', err)
        this.showToast('导入失败：' + msgOf(err))
      } finally {
        this.endBusy()
      }
    },

    async removeSheet(sheet) {
      const hit = await this.confirmText('删除歌单「' + sheet.title + '」？\n只删这条记录，已经下载到音乐目录的文件不动。')
      if (!hit) return
      try {
        const mf = await this.mfModule()
        const result = await mf.removeSheet(sheet.id)
        if (!result.ok) {
          this.showToast('删除失败：' + (result.error || '未知原因'))
          return
        }
        if (this.opened && this.opened.id === sheet.id) this.closeSheet()
        this.sheets = await mf.sheets()
        this.showToast('已删除：' + sheet.title)
      } catch (err) {
        this.showToast('删除失败：' + msgOf(err))
      }
    },

    /* ---------------- 歌单详情 ---------------- */

    async openSheet(sheet) {
      if (this.busy) return
      this.opened = sheet
      this.rows = []
      this.page = 1
      this.isEnd = false
      this.selectMode = false
      this.picked = {}
      this.emptySub = ''
      await this.fetchPage(1)
    },

    closeSheet() {
      this.opened = null
      this.rows = []
      this.page = 1
      this.isEnd = false
      this.selectMode = false
      this.picked = {}
    },

    async fetchPage(page) {
      if (!this.opened) return
      this.beginBusy('正在取歌曲列表…')
      try {
        const mf = await this.mfModule()
        const result = await mf.sheetTracks(this.opened, page)
        if (!result.ok) {
          this.emptySub = result.error || '取歌单详情失败'
          this.isEnd = true
          this.showToast('取歌单失败：' + this.emptySub)
          return
        }
        this.page = page
        this.rows = page <= 1 ? result.rows : this.rows.concat(result.rows)
        this.isEnd = result.isEnd === true
        this.emptySub = this.isEnd ? '插件说这个歌单里没有歌（或者已经取完了）' : '点下面「加载更多」试试'
        /*
         * 曲数变了就把记录里的 size 更新掉：列表页显示的「N 首」是导入时
         * 顺手数出来的，常常只是一页的数量，不刷新的话那两个数字永远对不上。
         */
        if (this.rows.length !== this.opened.size) {
          this.opened.size = this.rows.length
        }
      } catch (err) {
        console.log('[sheets] 取歌单详情失败:', err)
        this.emptySub = msgOf(err)
        this.showToast('取歌单失败：' + this.emptySub)
      } finally {
        this.endBusy()
      }
    },

    loadMore() {
      if (this.busy || this.isEnd) return
      this.fetchPage((Number(this.page) || 1) + 1)
    },

    /* ---------------- 选择 + 批量下载 ---------------- */

    isSelected(row) {
      return !!this.picked[row.key]
    },

    /**
     * 行点击：选择模式下是「勾选/取消」，否则是「播这一首」。
     */
    onRowTap(row, index) {
      if (this.selectMode) {
        if (this.picked[row.key]) delete this.picked[row.key]
        else this.picked[row.key] = row
        /* Vue2 的响应式对 delete 不敏感，用一次整体替换把计数刷出来 */
        const next = {}
        for (const key in this.picked) next[key] = this.picked[key]
        this.picked = next
        return
      }
      this.playRow(row, index)
    },

    /**
     * 导航条上的下载按钮。
     * **第一次点进选择模式，第二次点开始下载**（成功/失败之后都退出选择模式，
     * 免得用户以为「还在选」而反复点）。
     */
    async onDownloadAction() {
      if (!this.opened) {
        this.showToast('先打开一个歌单，再选要下载的歌')
        return
      }
      if (this.downloading) return

      if (!this.selectMode) {
        if (!this.rows.length) {
          this.showToast('这个歌单里还没有歌曲')
          return
        }
        this.selectMode = true
        this.picked = {}
        this.showToast('选择模式：点歌曲勾选，选完再点一次下载按钮')
        return
      }

      const list = []
      for (let i = 0; i < this.rows.length; i++) {
        if (this.picked[this.rows[i].key]) list.push(this.rows[i])
      }
      if (!list.length) {
        this.selectMode = false
        this.showToast('没有选中任何歌曲，已退出选择模式')
        return
      }
      await this.downloadPicked(list)
    },

    /**
     * 批量下载选中的那几首。
     * 进度写进顶上那条提示（第 i/n 首 + 当前百分比），全部结束后弹一条汇总。
     */
    async downloadPicked(list) {
      this.downloading = true
      this.beginBusy('正在准备下载 ' + list.length + ' 首…')
      try {
        const mf = await this.mfModule()
        const total = list.length
        const result = await mf.downloadRows(list, {
          onStart: (index, count, row) => {
            this.note = '正在下载第 ' + (index + 1) + '/' + count + ' 首：' + (row.title || '')
          },
          onProgress: (received, bytes, index) => {
            const prefix = '第 ' + (index + 1) + '/' + total + ' 首：'
            this.note = bytes > 0
              ? prefix + Math.round((received / bytes) * 100) + '%'
              : prefix + '正在下载…'
          },
          onNote: (text) => { this.note = text }
        })
        this.showToast(result.note || '批量下载结束')
        if (result.errors && result.errors.length) {
          console.log('[sheets] 批量下载失败明细:\n' + result.errors.join('\n'))
        }
      } catch (err) {
        console.log('[sheets] 批量下载失败:', err)
        this.showToast('批量下载失败：' + msgOf(err))
      } finally {
        this.downloading = false
        this.selectMode = false
        this.picked = {}
        this.endBusy()
      }
    },

    /* ---------------- 播放（与首页同一套） ---------------- */

    async playRow(row, index) {
      if (this.busy) return
      this.beginBusy('正在取播放地址…')
      try {
        const mf = await this.mfModule()
        const ok = await mf.playRows(this.rows, index, {
          onNote: (message) => { this.note = message },
          onProgress: (received, total) => {
            this.note = total > 0
              ? '正在下载 ' + Math.round((received / total) * 100) + '%'
              : '正在下载…'
          }
        })
        if (!ok) {
          this.showToast('这首放不了，换一首试试')
          return
        }
        this.openPlayer()
      } catch (err) {
        console.log('[sheets] 在线播放失败:', err)
        this.showToast('播放失败：' + msgOf(err))
      } finally {
        this.endBusy()
      }
    },

    openPlayer() {
      if (!this.playerState.hasTrack) {
        this.showToast('还没有选择歌曲')
        return
      }
      $falcon.navTo('player', {})
    },

    async onToggle() {
      const ok = await player.toggle()
      if (!ok && !this.playerState.hasTrack) this.showToast('还没有选择歌曲')
    },

    async onNext() {
      const ok = await player.next()
      if (!ok) this.showToast('没有下一首')
    },

    /* ---------------- 导航条 ---------------- */

    onNavAction(key) {
      if (key === 'settings') return $falcon.navTo('settings', {})
      if (key === 'download') return this.onDownloadAction()
      if (key === 'refresh') return this.reloadSheets()
      if (key === 'import') return this.importSheet()
      if (key === 'back') {
        /* 打开歌单时「返回」= 回列表；已经在列表上就回首页 */
        if (this.opened) return this.closeSheet()
        return this.goHome()
      }
      if (key === 'home') return this.goHome()
    },

    goHome() {
      try {
        if (this.$page && this.$page.finish) {
          this.$page.finish()
          return
        }
      } catch (err) { /* 兜底 */ }
      $falcon.navTo('index', {})
    },

    /* ---------------- 输入与提示 ---------------- */

    /**
     * 取一次文本输入：优先系统输入法，固件没有时才退回内置键盘浮层。
     * （与首页/设置页同一套写法，不新造轮子。）
     */
    async requestText(options) {
      const result = await openKeyboard(options)
      if (!result.unsupported) {
        return result.confirmed ? result.text : null
      }
      return new Promise((resolve) => {
        this.builtinResolve = resolve
        this.builtinKeyboard = {
          title: (options && options.title) || '输入',
          value: (options && options.text) || '',
          placeholder: (options && options.placeholder) || ''
        }
      })
    },

    onBuiltinConfirm(text) {
      const resolve = this.builtinResolve
      this.builtinKeyboard = null
      this.builtinResolve = null
      if (resolve) resolve(text)
    },

    onBuiltinCancel() {
      const resolve = this.builtinResolve
      this.builtinKeyboard = null
      this.builtinResolve = null
      if (resolve) resolve(null)
    },

    /**
     * 二次确认。
     * 本平台没有原生 confirm（内置输入法都可能没有），所以用一次文本输入代替：
     * 提示里说清「点确定就是执行」，留空点确定算取消 —— 比误点一下直接删安全。
     */
    async confirmText(message) {
      const text = await this.requestText({
        title: message,
        text: '',
        placeholder: '输入 1 并确定 = 执行，留空 = 取消'
      })
      if (text === null) return false
      const value = String(text).trim()
      return value === '1' || value === 'y' || value === 'yes' || value === '是'
    },

    showToast(message) {
      if (this.toastTimer) clearTimeout(this.toastTimer)
      this.toast = message
      this.toastTimer = setTimeout(() => {
        this.toast = ''
        this.toastTimer = null
      }, 2000)
    }
  }
}

/** 错误对象 → 一行文字（各处的 catch 都复用这一个） */
function msgOf(err) {
  return (err && err.message) ? err.message : String(err)
}

/** 长链接截断显示（完整链接在导入时已经存下来了） */
function shorten(text, max) {
  const value = String(text || '')
  if (value.length <= max) return value
  return value.slice(0, Math.max(0, max - 1)) + '…'
}
</script>

<style lang="less" scoped>
@import "base.less";
@import "layout.less";

/*
 * 页面骨架（.home / .main / .well / .list / .head / .head-title / .head-count）
 * 全部复用 styles/layout.less，这里只写歌单页自己的东西。
 *
 * 类名统一 `sh-` 前缀：本平台的样式是**单类名全局注册**的，
 * 两个页面用同一个类名就是赌谁最后加载（about 页的 `.row` 当初就踩过这个坑，
 * 工具：tools/check-classes.js）。
 */

/* ---------- 顶上的提示条（导入中 / 第 i/n 首） ---------- */

.sh-note {
  box-sizing: border-box;
  margin: 0 1.6vw 1.6vh 1.6vw;
  padding: 1.8vh 3vw;
  border-radius: 3vh;
  background-color: @surface-2;
  display: flex;
  flex-direction: row;
  align-items: center;
}

.sh-note-text {
  font-size: @fs-sm;
  color: @text-dim;
  lines: 2;
}

/* ---------- 歌单卡片 ---------- */

.sh-card {
  box-sizing: border-box;
  margin-bottom: 3.5vh;
  padding: 2.6vh 3.4vw;
  border-radius: 5vh;
  background-color: @surface;
}

.sh-card:active {
  background-color: @surface-2;
}

.sh-card-head {
  box-sizing: border-box;
  display: flex;
  flex-direction: row;
  align-items: center;
}

.sh-title {
  flex: 1;
  box-sizing: border-box;
  font-size: @fs-md;
  color: @text;
  font-weight: bold;
  lines: 1;
  text-overflow: ellipsis;
}

.sh-state {
  box-sizing: border-box;
  margin-left: 1.6vw;
  font-size: @fs-xs;
  color: @accent;
  lines: 1;
}

.sh-sub {
  margin-top: 1.2vh;
  font-size: @fs-xs;
  color: @text-mute;
  lines: 2;
  text-overflow: ellipsis;
}

.sh-actions {
  box-sizing: border-box;
  display: flex;
  flex-direction: row;
  align-items: center;
  margin-top: 1.8vh;
}

.sh-mini {
  box-sizing: border-box;
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: center;
  height: 8vh;
  padding: 0 3vh;
  margin-right: 2vh;
  border-radius: @r-pill;
  background-color: @surface-2;
}

.sh-mini:active {
  background-color: @surface-3;
}

.sh-mini-text {
  font-size: @fs-xs;
  color: @text;
}

/* ---------- 空状态里的主按钮 ---------- */

.sh-btn {
  box-sizing: border-box;
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: center;
  height: 12.5vh;
  padding: 0 4.6vh;
  margin-top: 2.4vh;
  border-radius: @r-pill;
  background-color: @accent;
}

.sh-btn:active {
  background-color: @accent-dim;
}

.sh-btn-text {
  font-size: @fs-md;
  color: @text-ink;
  font-weight: bold;
}

.sh-gap {
  margin-top: 2.4vh;
}

/* ---------- 选择模式提示条 ---------- */

.sh-selbar {
  box-sizing: border-box;
  margin: 0 1.6vw 1.6vh 1.6vw;
  padding: 1.8vh 3vw;
  border-radius: 3vh;
  background-color: @accent-soft;
  border-width: 1px;
  border-style: solid;
  border-color: @accent;
  display: flex;
  flex-direction: row;
  align-items: center;
}

.sh-selbar-text {
  font-size: @fs-sm;
  color: @accent;
  font-weight: bold;
  lines: 2;
}

.sh-pad {
  height: 6vh;
}
</style>

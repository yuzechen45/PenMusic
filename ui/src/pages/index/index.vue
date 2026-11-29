<template>
  <div class="home">
    <!-- 左：悬浮导航（可上下滑动，露出更多按钮） -->
    <nav-rail :items="navItems" @action="onNavAction"></nav-rail>

    <!-- 右：主内容 -->
    <div class="main">
      <!-- 列表（黑色井底 + 卡片）；Header 放在 scroller 里面，跟着列表一起滚 -->
      <div class="well">
        <scroller class="list" scroll-direction="vertical" :show-scrollbar="true" over-scroll="50px" over-fling="50px">
          <!-- ============ 本地模式（主模式，一切照旧） ============ -->
          <div v-if="!mfOn" class="head">
            <text class="head-title">{{ videoMode ? '本地视频' : '本地音乐' }}</text>
            <div class="filler"></div>
            <text class="head-count">{{ countText }}</text>
          </div>

          <div v-if="!mfOn && scanning" class="empty">
            <div class="empty-disc"></div>
            <text class="empty-title">正在扫描曲库…</text>
            <text class="empty-sub">目录：{{ currentDir }}</text>
          </div>

          <div v-else-if="!mfOn && visibleTracks.length === 0" class="empty">
            <div class="empty-disc"></div>
            <text class="empty-title">{{ emptyHint }}</text>
            <text class="empty-sub">{{ emptySub }}</text>
          </div>

          <div v-else-if="!mfOn" class="list-inner">
            <song-row
              v-for="(track, i) in shownTracks"
              :key="track.path"
              :track="track"
              :order="i"
              :active="track.path === currentPath"
              :playing="playerState.isPlaying === true"
              @select="onSelectTrack"
            ></song-row>

            <!--
              单次加载数目限制了渲染条数（默认 15），这里给「加载更多」。
              **只影响渲染**：点第 3 首播的仍是全部歌曲里的第 3 首，
              播放列表始终是 visibleTracks（全部），不是这里的 shownTracks。
            -->
            <div v-if="restCount > 0" class="more-row" @click="onLoadMore">
              <text class="more-text">加载更多</text>
              <text class="more-sub">还有 {{ restCount }} 首 · 点一下再显示 {{ pageSize }} 首</text>
            </div>
          </div>

          <!-- MusicFree 在线模式 -->
          <div v-if="mfOn" class="head">
            <text class="head-title">在线音源</text>
            <div class="filler"></div>
            <text class="head-count">{{ mfCountText }}</text>
          </div>

          <!--
            音源按钮组（标题栏正下方，参考图的版式）。
            第一个永远是「全部」＝不指定音源、并发搜所有已启用插件；
            后面每个音源一个按钮，点谁只搜谁。
            按钮顺序＝插件顺序，**页面不重排**（每次进来位置都变的话，
            肌肉记忆就废了）；装了很多插件时这一条横向滑动。
          -->
          <div v-if="mfOn && mfPlugins.length > 0" class="mf-srcbar">
            <scroller class="mf-srcscroll" scroll-direction="horizontal" :show-scrollbar="false">
              <div class="mf-srcrow">
                <div
                  v-for="btn in mfSourceButtons"
                  :key="btn.value || '__all__'"
                  class="mf-srcbtn"
                  :style="mfSourceStyle(btn.value)"
                  @click="mfPickSource(btn.value)"
                >
                  <text class="mf-srcbtn-text">{{ btn.label }}</text>
                </div>
              </div>
            </scroller>
          </div>

          <!-- 提示条：正在做的事（搜索 / 下载 / 加载插件），带已用秒数 -->
          <div v-if="mfOn && mfNoteText" class="mf-note">
            <text class="mf-note-text">{{ mfNoteText }}</text>
          </div>

          <!-- 正在准备插件（读清单 / 挂载插件）-->
          <div v-if="mfOn && mfBusy && !mfSearched" class="empty">
            <div class="empty-disc"></div>
            <text class="empty-title">正在加载音源插件…</text>
            <text class="empty-sub">插件目录：{{ mfPluginDir || PLUGIN_DIR_HINT }}</text>
          </div>

          <!-- 一个插件都没有：先把人引到「导入插件」 -->
          <div v-else-if="mfOn && mfPlugins.length === 0" class="empty">
            <div class="empty-disc"></div>
            <text class="empty-title">还没有音源插件</text>
            <text class="empty-sub">
              导入一个 MusicFree 音源插件（插件地址或源码），就能搜在线歌曲了
            </text>
            <div class="mf-btn" @click="mfImport">
              <text class="mf-btn-text">导入音源插件</text>
            </div>
            <!--
              联网不通时的兜底：插件目录是看得见的公共路径，
              把 .js 拷进去再点「重新扫描插件目录」就能用 —— 完全不联网。
            -->
            <text class="empty-sub mf-gap">
              联网不通时：把插件 .js 放进 {{ mfPluginDir || PLUGIN_DIR_HINT }}，
              再点下面的「重新扫描插件目录」
            </text>
          </div>

          <!-- 有插件、还没搜：列出音源 + 几个操作入口 -->
          <div v-else-if="mfOn && !mfSearched" class="list-inner">
            <div class="mf-card" v-for="p in mfPlugins" :key="p.platform">
              <div class="mf-card-head">
                <text class="mf-name">{{ p.platform }}</text>
                <text class="mf-state">{{ mfPluginState(p) }}</text>
              </div>
              <text class="mf-sub">{{ mfPluginSub(p) }}</text>
              <div class="mf-actions">
                <div class="mf-mini" @click="mfTogglePlugin(p)">
                  <text class="mf-mini-text">{{ p.enabled ? '停用' : '启用' }}</text>
                </div>
                <!--
                  导入歌单：**只在这个音源真的支持导入时才出现**
                  （插件实现了 importMusicSheet）。不支持的音源上摆一个点了必失败的
                  按钮，比不摆更糟 —— 用户会以为整个功能坏了。
                -->
                <div v-if="p.enabled !== false && mfCanImport(p)" class="mf-mini" @click="mfImportSheetFor(p)">
                  <text class="mf-mini-text">导入歌单</text>
                </div>
                <div class="mf-mini" @click="mfRemovePlugin(p)">
                  <text class="mf-mini-text">删除</text>
                </div>
              </div>
            </div>

            <div class="more-row" @click="mfImport">
              <text class="more-text">导入音源插件</text>
              <text class="more-sub">填插件地址（http/https），或改成粘贴源码</text>
            </div>

            <div class="more-row" @click="mfShowDir">
              <text class="more-text">插件目录：{{ mfPluginDir || PLUGIN_DIR_HINT }}</text>
              <text class="more-sub">把 .js 拷进这里，再点「重新扫描插件目录」</text>
            </div>

            <div class="more-row" @click="mfReloadPlugins">
              <text class="more-text">重新扫描插件目录</text>
              <text class="more-sub">手动往 plugins/ 目录里放过文件时用</text>
            </div>
          </div>

          <!-- 搜过了：结果列表（空结果也给一条说明） -->
          <div v-else-if="mfOn" class="list-inner">
            <!-- 选择模式的提示条：点行变成勾选之后这条必须显眼，
                 否则用户会以为「点了没反应」 -->
            <div v-if="mfSelect" class="mf-selbar">
              <text class="mf-selbar-text">{{ mfSelectText }}</text>
            </div>

            <song-row
              v-for="(row, i) in mfResults"
              :key="row.key"
              :track="row"
              :order="i"
              :active="row.key === mfActiveKey"
              :playing="playerState.isPlaying === true"
              :selectable="mfSelect"
              :selected="!!mfPicked[row.key]"
              @select="mfRowTap(row, i)"
            ></song-row>

            <div v-if="mfResults.length === 0 && !mfBusy" class="empty">
              <div class="empty-disc"></div>
              <text class="empty-title">没有搜到结果</text>
              <text class="empty-sub">{{ mfEmptySub }}</text>
            </div>

            <div v-if="mfResults.length > 0" class="more-row" @click="mfMore">
              <text class="more-text">{{ mfBusy ? '正在搜索…' : '搜索下一页' }}</text>
              <text class="more-sub">已显示 {{ mfResults.length }} 条 · 第 {{ mfPage }} 页</text>
            </div>
          </div>
        </scroller>
      </div>

      <!-- 悬浮播放条 -->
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

    <!-- 提示条：page-toast 自带整套样式并把它抬到悬浮播放条上方（定义在 styles/layout.less） -->
    <div v-if="toast" class="page-toast">
      <div class="toast-inner">
        <text class="toast-text">{{ toast }}</text>
      </div>
    </div>

    <!-- 内置键盘：仅当固件没有系统输入法时出现 -->
    <builtin-keyboard
      v-if="builtinKeyboard"
      :title="builtinKeyboard.title"
      :value="builtinKeyboard.value"
      :placeholder="builtinKeyboard.placeholder"
      :max-length="200"
      @confirm="onBuiltinConfirm"
      @cancel="onBuiltinCancel"
    ></builtin-keyboard>

    <!-- 「是否切换到蓝牙播放」确认框（手动蓝牙模式下才会出现） -->
    <bluetooth-prompt></bluetooth-prompt>

    <!-- 选择面板 -->
    <option-sheet
      v-if="sheet === 'sort'"
      title="排序方式"
      :columns="3"
      :options="sortOptions"
      :value="sortMode"
      @select="onSortPicked"
      @close="closeSheet"
    ></option-sheet>

    <option-sheet
      v-if="sheet === 'dir'"
      title="扫描目录"
      :columns="2"
      :options="dirOptions"
      :value="currentDir"
      @select="onDirPicked"
      @close="closeSheet"
    ></option-sheet>

    <!-- MusicFree 模式的「音质」面板（复用同一个选择面板组件，不新增样式） -->
    <option-sheet
      v-if="sheet === 'quality'"
      title="在线音质"
      :columns="3"
      :options="qualityOptions"
      :value="mfQuality"
      @select="onQualityPicked"
      @close="closeSheet"
    ></option-sheet>
  </div>
</template>

<script>
/**
 * 首页（参考图版式）。
 *
 * 版式：左侧定宽悬浮导航条 + 右侧「Header + 黑色列表井 + 悬浮播放条」。
 * 导航条与列表各自是独立的 scroller，所以列表滚动时导航条不动。
 *
 * **两种模式**（同一套骨架，只换列表内容）：
 *   - 本地模式（主模式，默认）：本地曲库 / 视频文件，一切照旧；
 *   - MusicFree 模式（实验室开启后才有）：装音源插件、搜在线歌曲、在线播放。
 *   判断只在 `services/library.js` 的 `isMusicfreeOn()` 一处，页面只读结果。
 *   MusicFree 那一套运行时代码走**动态引入**：默认的本地模式下，
 *   它连同 qs/he/插件沙箱都不会被加载。
 *
 * 图标全部来自项目根的 `icon/` 目录（已复制到 `src/assets/`），走平台的
 * **「应用图片」**方式：源码里用 require 引入 `../../assets/xxx.png` 这样的路径，
 * 构建器把图片拷进包内的 `images/` 目录，这个模块导出的是 `images/<md5>.png`
 * 这个包内相对路径（原先用 `?base64` 内联成 data URI，JS 里要塞几十 KB 的
 * base64 字符串；已按需求改成文件方式，两种形态渲染器的 src 都支持）：
 *
 * 注意：**上面这句不能写成「require 加括号加引号」的样子** —— 构建器的依赖扫描
 * 只看文本、不看上下文，注释里的示例会被当成真依赖去解析（本次就因此构建失败过一次，
 * 报的是 `copyfile '../../assets/x.png'` ENOENT）。
 *   search_active 放大镜 → 搜索          sort 双向箭头 → 排序方式
 *   back 箭头（转 90°）→ 折叠/展开播放条   refresh_active → 重新扫描曲库
 *   folder 文件夹 → 扫描目录             settings_active 齿轮 → 设置
 *   download 下载图标 → MusicFree 模式的「批量下载」（点一次选歌、再点一次下）
 * 排序与目录这两个图标取自 `icon/新建文件夹`（原来用网格和「搜索关闭」凑，
 * 语义不对）；齿轮原本被我当成网格用在排序上，放大看过其实是齿轮，正好归位给设置。
 *
 * ## MusicFree 模式下的三块新东西
 *
 *  1. **音源按钮组**（`.mf-srcbar`，标题栏下面那一条）：第一个是「全部」，
 *     后面每个已启用的音源一个按钮，点谁就只搜谁。按钮顺序照插件顺序来，
 *     **页面不重排** —— 每次进页面按钮位置都变的话，肌肉记忆就废了。
 *  2. **批量下载**（侧边那个下载图标）：点一次进选择模式（每行左边出现勾选框），
 *     选完再点一次开始下载。下载是串行的，见 `services/musicfree.js` 的 `downloadRows`。
 *  3. 选择模式下**点行不再播放**（点一下是勾选）—— 这两件事共用一个手势，
 *     所以选择模式的提示条必须显眼，否则用户会以为「点了没反应」。
 */
import SongRow from '../../components/SongRow.vue'
import NowPlayingBar from '../../components/NowPlayingBar.vue'
import OptionSheet from '../../components/OptionSheet.vue'
import BuiltinKeyboard from '../../components/BuiltinKeyboard.vue'
import NavRail from '../../components/NavRail.vue'
import BluetoothPrompt from '../../components/BluetoothPrompt.vue'
import player from '../../services/player.js'
import { getPlatform } from '../../services/platform.js'
import {
  scanLibrary, loadSettings, saveSettings, sortTracks, filterTracks,
  sortModeLabel, SORT_MODES, CANDIDATE_DIRS, loadDurationCache, loadTagCache,
  normalizePageSize, isVideoModeOn, isMusicfreeOn, setSelectedVideo
} from '../../services/library.js'
import { openKeyboard } from '../../services/keyboard.js'

const ICONS = {
  search: require('../../assets/search_active.png'),
  sort: require('../../assets/sort.png'),
  fold: require('../../assets/back.png'),
  refresh: require('../../assets/refresh_active.png'),
  dir: require('../../assets/folder.png'),
  settings: require('../../assets/settings_active.png'),
  // 下载图标（取自 `icon/新建文件夹/73bb82c65fd582cad099ff8b0bbdcec1.png`）：
  // 只在 MusicFree 模式下有用，本地模式点它没有意义 —— 见 downloadHint()
  download: require('../../assets/download.png')
}

/**
 * 在线音质选项。
 * 这里**不 import services/musicfree.js**（那会把整个插件运行时静态拉进首页包），
 * 取值与它内部校验的一致即可；真的改音质时由那个模块自己校验。
 */
const QUALITY_ITEMS = [
  { value: 'standard', label: '标准' },
  { value: 'high', label: '高' },
  { value: 'super', label: '无损' }
]

/** 插件目录的兜底显示值（真正的路径由 core/pluginManager 决定并回读） */
const PLUGIN_DIR_HINT = '/userdisk/musicfree'

export default {
  name: 'index',
  components: { SongRow, NowPlayingBar, OptionSheet, BuiltinKeyboard, NavRail, BluetoothPrompt },
  data() {
    return {
      /** 插件目录兜底文案（模板里用；真值来自 mfPluginDir） */
      PLUGIN_DIR_HINT: PLUGIN_DIR_HINT,
      tracks: [],
      keyword: '',
      sortMode: 'name_asc',
      /** 单次加载数目（设置里可改，默认 15）：> 0 时首页只渲染这么多，0 = 全部 */
      pageSize: 15,
      /** 当前已渲染到多少首（点「加载更多」按 pageSize 递增） */
      loadLimit: 15,
      /** 实验室 → 视频模式：首页只列视频文件（判断见 library.js 的 isVideoModeOn） */
      videoMode: false,
      currentDir: '',
      scanning: true,
      sheet: '',
      /** 底部悬浮播放条是否折叠（导航条第三个按钮切换） */
      barCollapsed: false,
      /** 「取消悬浮栏高亮」：开时播放条不再描绿边 */
      barGlowOff: false,
      toast: '',
      toastTimer: null,
      playerState: {},
      unbindPlayer: null,
      unbindInterrupted: null,
      platform: { hasFile: false, hasFs: false, fileSource: 'none', hasAudio: false, hasRate: false, hasNativeKeyboard: false },
      scanNote: '',
      /* ---------------- MusicFree 模式（在线音源） ---------------- */
      /** 模式开关（来自设置：实验室 + MusicFree 都开着才算） */
      mfOn: false,
      /** 已安装的音源插件（来自 core/pluginManager 的清单） */
      mfPlugins: [],
      /** 忙碌标记：搜索 / 装插件 / 取播放地址 */
      mfBusy: false,
      /** 忙碌开始时间 + 已用秒数（卡住时一眼看出是「慢」还是「死了」） */
      mfBusyAt: 0,
      mfElapsed: 0,
      mfTimer: null,
      /** 头上那条提示（正在搜索 / 正在下载 xx%） */
      mfNote: '',
      /** 插件目录（看得见、能手动放文件的那个路径） */
      mfPluginDir: '',
      mfDirInfo: null,
      mfKeyword: '',
      mfResults: [],
      mfPage: 1,
      /** 是否已经搜过一次（决定首页显示「音源列表」还是「搜索结果」） */
      mfSearched: false,
      mfEmptySub: '',
      mfQuality: 'standard',
      /**
       * 音源筛选。
       * `mfSources` 是「有哪些音源」的静态清单（顺序＝插件顺序，页面不重排），
       * `mfSource` 是当前选中的 platform，空串代表「全部」。
       * 换音源要**用同一个关键词重搜**，因为搜索结果本身是按音源来的 ——
       * 插件接口只给「某音源的第 N 页」，没有跨音源的服务端过滤。
       */
      mfSources: [],
      mfSource: '',
      /** 批量下载的选择模式：false=点行播放，true=点行勾选 */
      mfSelect: false,
      /** 已勾选的条目（键＝row.key，值＝row 本身，下载时直接拿来用） */
      mfPicked: {},
      /** 批量下载进度（选择模式下显示在提示条里） */
      mfDlNote: '',
      /** services/musicfree.js 模块（动态引入后缓存在这里） */
      mfMod: null,
      /** 封面补图轮次：换关键词 / 换音源 / 退出模式后，上一轮凭它自然作废 */
      mfCoverToken: 0,
      /** 内置键盘（仅在固件没有系统输入法时出现） */
      builtinKeyboard: null,
      builtinResolve: null
    }
  },
  computed: {
    /**
     * 全部歌曲（排序 + 关键词过滤后）。
     *
     * **这是「播放列表」的来源**，不是渲染列表 ——
     * 点某一首时 `onSelectTrack` 用它建播放列表，所以上一首/下一首
     * 走的是整库，不会被「单次加载数目」截断。
     */
    visibleTracks() {
      return sortTracks(filterTracks(this.tracks, this.keyword), this.sortMode)
    },
    /**
     * 实际渲染的歌曲：从 visibleTracks 里取前 loadLimit 首。
     * pageSize = 0（全部）时不截断。
     */
    shownTracks() {
      const list = this.visibleTracks
      if (this.loadLimit <= 0) return list
      return list.length > this.loadLimit ? list.slice(0, this.loadLimit) : list
    },
    /** 还有多少首没渲染（0 = 已全部显示 / 不限量） */
    restCount() {
      return Math.max(0, this.visibleTracks.length - this.shownTracks.length)
    },
    currentPath() {
      return this.playerState.track ? this.playerState.track.path : ''
    },
    /**
     * 右上角计数。
     * 只渲染了一部分时写成「15/25 首音频」，让人知道下面还有 ——
     * 与搜索态的「N / M 首音频」是同一种写法。
     * 视频模式用「个视频」（视频论「个」不论「首」）。
     */
    countText() {
      const unit = this.videoMode ? '个视频' : '首音频'
      const total = this.tracks.length
      const shown = this.visibleTracks.length
      if (this.keyword) return shown + ' / ' + total + ' ' + unit
      if (this.restCount > 0) return this.shownTracks.length + '/' + total + ' ' + unit
      return total + unit
    },
    /** 导航条：前三个与参考图一致（搜索 / 排序 / 折叠），后面几个滑出来 */
    navItems() {
      const items = [
        { key: 'search', icon: ICONS.search, on: this.mfOn ? !!this.mfKeyword : !!this.keyword },
        { key: 'sort', icon: ICONS.sort, on: this.mfOn && this.mfQuality !== 'standard' },
        { key: 'fold', icon: ICONS.fold, rotate: 90, on: this.barCollapsed },
        { key: 'rescan', icon: ICONS.refresh, on: this.scanning || this.mfBusy },
        { key: 'dir', icon: ICONS.dir },
        { key: 'download', icon: ICONS.download, on: this.mfSelect },
        { key: 'settings', icon: ICONS.settings }
      ]
      // 下载按钮只属于在线音源：本地曲库本来就在设备上，没有「下载」这回事。
      // 放在排序之后，是因为它跟着列表内容走（和排序一样），
      // 而不是像扫描/目录/设置那样跟着整个页面走。
      if (!this.mfOn) return items.filter(it => it.key !== 'download')
      return items
    },
    emptyHint() {
      if (!this.platform.hasFile) {
        return '没有可用的文件接口，无法扫描曲库'
      }
      if (this.scanNote === 'empty') {
        return this.videoMode ? '扫描完成，但没有找到视频文件' : '扫描完成，但没有找到音频文件'
      }
      return this.videoMode ? '没有视频' : '曲库为空'
    },
    emptySub() {
      if (!this.platform.hasFile) {
        return '本应用自带 FileShell 模块；若显示不可用，说明 .so 没有加载成功'
      }
      if (this.videoMode) {
        return '目录：' + (this.currentDir || '/userdisk/Music') +
          ' —— 视频模式只列 .mp4/.mkv 等视频文件'
      }
      return '目录：' + (this.currentDir || '/userdisk/Music') + '，可在左侧导航条里切换'
    },
    sortOptions() {
      return SORT_MODES
    },
    qualityOptions() {
      return QUALITY_ITEMS
    },
    /** 提示条文字：带上已用秒数（超过 3 秒才显示，免得一闪一闪） */
    mfNoteText() {
      if (!this.mfNote) return ''
      if (!this.mfBusy || this.mfElapsed < 3) return this.mfNote
      return this.mfNote + '（已 ' + this.mfElapsed + ' 秒）'
    },
    /**
     * MusicFree 模式右上角的计数：没插件说音源数，搜过了说结果数。
     * 两种模式共用同一个位置，所以文案要能自己说清现在是哪一种。
     */
    mfCountText() {
      if (this.mfBusy && !this.mfSearched) return '加载中…'
      if (this.mfPlugins.length === 0) return '无音源'
      if (!this.mfSearched) return this.mfPlugins.length + ' 个音源'
      return this.mfResults.length + ' 条结果 · 第 ' + this.mfPage + ' 页'
    },
    /** 当前正在播的在线条目的 key（与 toRow 的 key 同一套拼法，用来高亮那一行） */
    mfActiveKey() {
      const track = this.playerState.track
      if (!track || track.__mf !== true || !track.pluginItem) return ''
      const item = track.pluginItem
      const id = item.id === undefined || item.id === null ? '' : String(item.id)
      return String(track.platform || '') + '::' + (id || String(item.title || ''))
    },
    /**
     * 音源按钮组的按钮列表：第一个固定是「全部」，后面每个音源一个。
     *
     * `value` 空串 = 全部（`mf.search` 不传 platform 就是并发所有音源）。
     * 名字优先用插件自己声明的 name（有的插件 platform 是 'qq'，显示名是「QQ音乐」）。
     */
    mfSourceButtons() {
      const list = [{ value: '', label: '全部' }]
      const sources = this.mfSources || []
      for (let i = 0; i < sources.length; i++) {
        const s = sources[i]
        list.push({ value: s.platform, label: s.name || s.platform })
      }
      return list
    },
    /** 已勾选的条目数组（下载顺序＝用户勾选顺序，Object 保序） */
    mfPickedList() {
      const picked = this.mfPicked || {}
      const keys = Object.keys(picked)
      const list = []
      for (let i = 0; i < keys.length; i++) list.push(picked[keys[i]])
      return list
    },
    mfPickedCount() {
      return Object.keys(this.mfPicked || {}).length
    },
    /** 选择模式提示条：选之前教怎么用，选了之后报进度 */
    mfSelectText() {
      if (this.mfDlNote) return this.mfDlNote
      if (this.mfPickedCount === 0) {
        return '已进入选择模式 —— 点歌曲勾选，选完再点一次侧边的下载按钮'
      }
      return '已选 ' + this.mfPickedCount + ' 首 —— 再点一次下载按钮开始下载'
    },
    dirOptions() {
      const dirs = []
      for (let i = 0; i < CANDIDATE_DIRS.length; i++) {
        dirs.push({ value: CANDIDATE_DIRS[i], label: shortDir(CANDIDATE_DIRS[i]) })
      }
      if (this.currentDir && CANDIDATE_DIRS.indexOf(this.currentDir) < 0) {
        dirs.push({ value: this.currentDir, label: shortDir(this.currentDir) })
      }
      dirs.push({ value: '__custom__', label: '手动输入' })
      return dirs
    }
  },
  async mounted() {
    this.playerState = player.getState()
    this.unbindPlayer = player.on('stateChanged', (state) => {
      this.playerState = state
    })
    // 蓝牙断导致的「本首暂停」：弹一条提示，否则只是没声音，容易被当成卡死
    this.unbindInterrupted = player.on('interrupted', () => {
      this.showToast('蓝牙已断开，已在本首暂停')
    })
    await this.init()
  },
  beforeDestroy() {
    if (this.unbindPlayer) {
      this.unbindPlayer()
      this.unbindPlayer = null
    }
    if (this.unbindInterrupted) {
      this.unbindInterrupted()
      this.unbindInterrupted = null
    }
    if (this.toastTimer) {
      clearTimeout(this.toastTimer)
      this.toastTimer = null
    }
    if (this.mfTimer) {
      clearInterval(this.mfTimer)
      this.mfTimer = null
    }
  },
  methods: {
    onShow() {
      this.playerState = player.getState()
      // 设置页可能改过排序 / 目录，回到首页必须重读一遍，
      // 否则列表还是旧的 —— 看起来就像「自动保存没生效」。
      this.syncSettings()
    },
    async syncSettings() {
      const settings = await loadSettings()
      const sort = settings.sortMode || 'name_asc'
      const dir = (settings.dirs && settings.dirs[0]) || '/userdisk/Music'
      const pageSize = normalizePageSize(settings.pageSize)
      /* 视频模式：只有「实验室 + 视频模式」都开着才算生效（判断只有一处） */
      const videoMode = isVideoModeOn(settings)
      /* MusicFree 模式：规矩同上（判断也只有一处） */
      const mfOn = isMusicfreeOn(settings)
      this.barGlowOff = settings.barGlowOff === true

      if (sort !== this.sortMode) this.sortMode = sort

      /*
       * 单次加载数目被改过：**重置已加载数量**（不是叠加）。
       * 只有值真的变了才重置 —— 否则每次从播放页返回首页，
       * 之前点过的「加载更多」就被抹掉了。
       */
      if (pageSize !== this.pageSize) {
        this.pageSize = pageSize
        this.loadLimit = pageSize
      }

      /*
       * 模式被改过：整库的含义变了，必须换一套内容。
       * MusicFree ↔ 本地/视频 之间还多了「要不要扫本地曲库」的区别，
       * 所以这里先各自处理完再 return，不和下面的「目录没变就返回」混在一起。
       */
      if (mfOn !== this.mfOn) {
        this.mfOn = mfOn
        this.loadLimit = pageSize
        if (mfOn) {
          /* 进在线模式：本地曲库不用扫了，直接去装/读插件 */
          this.scanning = false
          await this.mfInit()
          return
        }
        /* 回本地模式：把在线状态清干净，再按本地规矩重扫 */
        this.mfKeyword = ''
        this.mfResults = []
        this.mfSearched = false
        this.mfNote = ''
        await this.rescan(false)
        return
      }

      /*
       * 视频模式被改过：整库含义变了，必须重扫（音乐 ↔ 视频）。
       * 注意在线模式下 videoMode 一定是关的（设置页互斥），所以这里不会被误触发。
       */
      if (!mfOn && videoMode !== this.videoMode) {
        this.videoMode = videoMode
        this.loadLimit = pageSize
        await this.rescan(false)
        return
      }

      if (dir === this.currentDir || mfOn) return

      // 扫描目录被改过：曲库得跟着重扫，不然列表还是旧目录的内容
      this.currentDir = dir
      await this.rescan(false)
    },
    async init() {
      const settings = await loadSettings()
      this.sortMode = settings.sortMode || 'name_asc'
      this.currentDir = (settings.dirs && settings.dirs[0]) || '/userdisk/Music'
      this.pageSize = normalizePageSize(settings.pageSize)
      this.loadLimit = this.pageSize
      this.videoMode = isVideoModeOn(settings)
      this.mfOn = isMusicfreeOn(settings)

      this.platform = await getPlatform()
      await this.checkEngineBuild()
      await loadDurationCache()
      await loadTagCache()
      await player.restore()
      this.playerState = player.getState()

      /*
       * MusicFree 模式：**不扫本地曲库**（省一次全盘扫描），直接把插件准备好。
       * 本地曲库那一套（扫描/时长缓存/标签缓存）完全不受影响，
       * 关掉这个模式后回到本地模式会照常重扫。
       */
      if (this.mfOn) {
        this.scanning = false
        await this.mfInit()
      } else {
        await this.rescan(false)
      }

      if (!this.platform.hasAudio) {
        this.showToast('未找到音频播放能力，只能浏览曲库')
      }
    },
    /**
     * 确认机器上跑的 .so 是**能认出「中断前是不是蓝牙」的那一版**。
     *
     * 为什么值得专门查一次：这个包里 JS 和原生是一起装的，但只要装的是旧包，
     * 症状和「代码写错了」长得一模一样 —— 蓝牙断开既不暂停、还跳下一首。
     * 上一轮就是在这里来回怀疑了半天。
     *
     * 判据不用版本号比对（版本号得 C++ / JS 两边手工同步，迟早会漂），
     * 直接问这个能力在不在：引擎会把中断快照放进 getState()，
     * 旧引擎里**压根没这两个字段**，读取就是 undefined。
     * 两个字段认一个就算有（Bson 布尔万一不是标准 boolean 也不会误报）。
     */
    async checkEngineBuild() {
      const audio = this.platform && this.platform.audio
      const raw = audio && audio.raw
      if (!raw || typeof raw.getState !== 'function') return

      let state = null
      try {
        state = await raw.getState()
      } catch (err) {
        return
      }
      if (!state) return

      const hasSnapshot = state.endWasBluetooth !== undefined || state.endOutput !== undefined
      if (!hasSnapshot) {
        this.showToast('播放引擎是旧版（缺中断快照），请重装新包')
      }
    },
    /** 左侧导航条的唯一入口（两种模式共用这几个按钮，语义按模式切换） */
    onNavAction(key) {
      if (key === 'fold') return this.toggleBar()
      if (key === 'settings') return this.openSettings()

      /* ---------- MusicFree 模式 ---------- */
      if (this.mfOn) {
        if (key === 'search') return this.mfSearch()
        if (key === 'sort') return this.openQualitySheet()
        if (key === 'rescan') return this.mfReloadPlugins()
        if (key === 'dir') return this.mfImport()
        if (key === 'download') return this.mfDownloadAction()
        return
      }

      /* ---------- 本地模式（原样） ---------- */
      if (key === 'search') return this.onSearch()
      if (key === 'sort') return this.openSortSheet()
      if (key === 'rescan') return this.onRescan()
      if (key === 'dir') return this.openDirSheet()
    },
    toggleBar() {
      this.barCollapsed = !this.barCollapsed
      this.showToast(this.barCollapsed ? '播放条已折叠' : '播放条已展开')
    },
    async rescan(showMessage) {
      this.scanning = true
      try {
        /*
         * kind：实验室 → 视频模式开着时扫视频，否则扫音频。
         * 扫描流程完全一样，只是「哪些扩展名算条目」不同。
         */
        const result = await scanLibrary({
          dirs: [this.currentDir],
          kind: this.videoMode ? 'video' : 'audio'
        })
        this.tracks = result.tracks || []
        this.scanNote = result.ok ? result.reason : 'no-fs'
        /*
         * 音频曲库才交给播放器当播放列表。
         * 视频模式下不碰播放列表 —— 视频是交给视频页放的，
         * 塞进音频播放器只会让「下一首」跳到视频的音频轨上去。
         */
        if (!this.videoMode) player.attachLibrary(this.tracks)
        if (showMessage) {
          const unit = this.videoMode ? ' 个视频' : ' 首'
          this.showToast('扫描完成：' + this.tracks.length + unit)
        }
      } catch (err) {
        console.log('[index] scan failed:', err)
        this.scanNote = 'error'
        this.showToast('扫描失败：' + ((err && err.message) ? err.message : err))
      } finally {
        this.scanning = false
      }
    },
    onRescan() {
      if (this.scanning) return
      this.rescan(true)
    },
    /**
     * 「加载更多」：再渲染 pageSize 首。
     * 只改渲染数量，不动播放列表，也不重新扫描。
     */
    onLoadMore() {
      const step = this.pageSize > 0 ? this.pageSize : 15
      this.loadLimit += step
      const rest = this.restCount
      this.showToast(rest > 0 ? '再显示 ' + step + ' 首，还剩 ' + rest + ' 首' : '已全部显示')
    },
    onSelectTrack(track) {
      /*
       * 视频模式：交给视频页（那里会尝试用 <video> 放画面，
       * 放不出来还能退化成「只播声音」）。**不进音频播放列表**。
       *
       * 选中的条目先存进 library 的模块状态 —— 真机上 navTo 的参数没取到过
       * （见 setSelectedVideo 的注释），模块状态是同 JS 上下文的，一定通。
       * navTo 参数照旧带着，视频页会当成第二来源尝试。
       */
      if (this.videoMode) {
        setSelectedVideo(track)
        $falcon.navTo('video', { path: track.path, name: track.name || '' })
        return
      }
      /*
       * **播放列表用 visibleTracks（全部歌曲），不是 shownTracks（当前渲染的那些）** ——
       * 所以首页只显示 15 首时，点第 3 首播的仍是整库里的第 3 首，
       * 上一首/下一首也会走到第 16 首以后去。
       */
      const list = this.visibleTracks
      const index = list.findIndex((t) => t.path === track.path)
      player.setPlaylist(list, index < 0 ? 0 : index, true)
      this.openPlayer()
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
    /**
     * 取一次文本输入：优先系统输入法（页内调起），
     * 固件没有系统输入法时才退回内置键盘浮层。
     * @returns {Promise<string|null>} 取消返回 null
     */
    async requestText(options) {
      const result = await openKeyboard(options)
      if (!result.unsupported) {
        return result.confirmed ? result.text : null
      }
      // 退回内置键盘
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
    async onSearch() {
      const text = await this.requestText({
        title: '搜索歌曲',
        text: this.keyword,
        placeholder: '歌名 / 歌手 / 文件名'
      })
      if (text === null) return
      this.keyword = text
      this.showToast(text ? '筛选：' + text : '已清除搜索')
    },
    openSortSheet() { this.sheet = 'sort' },
    openDirSheet() { this.sheet = 'dir' },
    closeSheet() { this.sheet = '' },
    async onSortPicked(value) {
      this.sheet = ''
      this.sortMode = value
      await saveSettings({ sortMode: value })
      this.showToast('排序：' + sortModeLabel(value))
    },
    async onDirPicked(value) {
      this.sheet = ''
      if (value === '__custom__') {
        const text = await this.requestText({ title: '输入目录路径', text: this.currentDir })
        if (text === null || !text) return
        this.currentDir = text.replace(/\/+$/, '')
      } else {
        this.currentDir = value
      }
      await saveSettings({ dirs: [this.currentDir] })
      await this.rescan(true)
    },
    openDiag() {
      $falcon.navTo('page', { from: 'index' })
    },
    openSettings() {
      $falcon.navTo('settings', {})
    },

    /* ================================================================ */
    /* MusicFree 模式（在线音源）                                        */
    /* ================================================================ */

    /**
     * 取 MusicFree 服务模块。
     *
     * **动态引入**（与 services/player.js 引 library.js 同一写法）：
     * 默认的本地模式下首页不该把插件沙箱、qs/he、axios 外观这些一起加载进来。
     * 只有真进了 MusicFree 模式才会拉这一个 chunk。
     */
    async mfModule() {
      if (this.mfMod) return this.mfMod
      const mod = await import('../../services/musicfree.js')
      this.mfMod = mod
      return mod
    },

    /** 进 MusicFree 模式：准备插件（幂等），并把插件列表读出来 */
    async mfInit() {
      this.mfNote = '正在加载音源插件…'
      this.mfBeginBusy()
      try {
        const mf = await this.mfModule()
        await mf.init()
        this.mfQuality = mf.getQuality()
        this.mfPlugins = await mf.plugins()
        await this.mfLoadSources()
        await this.mfLoadDir()
        if (this.mfPlugins.length === 0) {
          this.showToast('还没有音源插件，先导入一个')
        }
      } catch (err) {
        console.log('[index] MusicFree 初始化失败:', err)
        this.showToast('音源插件加载失败：' + ((err && err.message) ? err.message : err))
      } finally {
        this.mfEndBusy()
      }
    },

    /**
     * 读「有哪些音源可搜」（音源按钮组的数据源）。
     *
     * 与 `mfPlugins`（清单，含已停用/加载失败的）**不是一回事**：
     * 这里只要**启用了、挂载好、且实现了 search** 的那些 ——
     * 拿一个搜不了的音源做按钮，点下去只会得到一句报错。
     * 顺序由 services/musicfree.js 的 sources() 决定，页面不重排。
     */
    async mfLoadSources() {
      try {
        const mf = await this.mfModule()
        this.mfSources = await mf.sources()
      } catch (err) {
        console.log('[index] 读音源列表失败:', err)
        this.mfSources = []
      }
      /* 选中的音源没了（被删/被停用）：退回「全部」，否则按钮组会没有一个是亮的 */
      if (this.mfSource) {
        const exists = (this.mfSources || []).filter((s) => s.platform === this.mfSource).length > 0
        if (!exists) this.mfSource = ''
      }
    },

    /** 读插件目录信息（放哪、里面有什么），失败不影响主流程 */
    async mfLoadDir() {
      try {
        const mf = await this.mfModule()
        const info = await mf.pluginDir()
        this.mfPluginDir = (info && info.dir) || ''
        this.mfDirInfo = info || null
      } catch (err) {
        console.log('[index] 读插件目录信息失败:', err)
      }
    },

    /* ---------------- 忙碌状态（带秒表） ---------------- */

    /**
     * 进入忙碌：起一个 1 秒的表，把已用时间显示在提示条上。
     *
     * 为什么要显示秒数：之前「一直显示下载中」这种卡死，用户和我都分不清
     * 是「慢」还是「死了」。有了秒表 + 每层硬超时，超时之后一定会变成
     * 具体错误（哪一步、什么原因），不会再无限期地转下去。
     */
    mfBeginBusy() {
      this.mfBusy = true
      this.mfBusyAt = new Date().getTime()
      this.mfElapsed = 0
      if (this.mfTimer) clearInterval(this.mfTimer)
      this.mfTimer = setInterval(() => {
        if (!this.mfBusy) return
        this.mfElapsed = Math.round((new Date().getTime() - this.mfBusyAt) / 1000)
      }, 1000)
    },

    mfEndBusy() {
      this.mfBusy = false
      this.mfElapsed = 0
      this.mfNote = ''
      if (this.mfTimer) {
        clearInterval(this.mfTimer)
        this.mfTimer = null
      }
    },

    /** 打开插件目录说明（目录本身没法在应用里浏览，给一条文字提示） */
    async mfShowDir() {
      await this.mfLoadDir()
      const info = this.mfDirInfo || {}
      const files = (info.files || []).map((f) => f.name).join(', ')
      this.showToast('插件目录：' + (info.dir || PLUGIN_DIR_HINT) +
        (files ? '（现有：' + files + '）' : '（暂时是空的）'))
    },

    /** 把插件清单重新读一遍（装/删/启用停用之后都要走一次） */
    async mfRefreshPlugins() {
      try {
        const mf = await this.mfModule()
        this.mfPlugins = await mf.plugins()
      } catch (err) {
        console.log('[index] 读插件列表失败:', err)
      }
    },

    mfPluginState(p) {
      if (p.missing) return '文件缺失'
      if (p.state === 'Error') return '加载失败'
      return p.enabled === false ? '已停用' : '已启用'
    },

    mfPluginSub(p) {
      const parts = []
      if (p.version) parts.push('v' + p.version)
      if (p.author) parts.push(p.author)
      if (p.description) parts.push(p.description)
      if (p.error) parts.push('错误：' + p.error)
      else if (p.methods && p.methods.length) parts.push(p.methods.length + ' 个接口')
      return parts.join(' · ') || '（插件没有提供说明）'
    },

    /**
     * 导入插件：一个输入框同时收「插件地址」和「插件源码」。
     * 地址以 http/https 开头就当 URL 拉取，否则按源码处理（贴代码这条路
     * 在没有网络的机器上也用得上）。
     */
    /**
     * 这个音源支不支持导入歌单？
     *
     * 判据是插件实现了 `importMusicSheet`（MusicFree 协议里的可选方法），
     * 从 getManagerInfo() 给的 `methods` 列表里找 —— 插件没挂载成功时
     * methods 是空数组，自然就不显示按钮。
     *
     * 用 indexOf 而不是 includes：这台设备上的 JS 引擎版本不好赌。
     */
    mfCanImport(p) {
      const methods = (p && p.methods) || []
      return methods.indexOf('importMusicSheet') >= 0
    },

    /**
     * 给**某一个音源**导入歌单（音源卡片上的按钮走这里）。
     *
     * 与歌单页那个「导入歌单」的区别：那个不指定音源，挨个问谁认领；
     * 这个是用户已经点明了音源，就只问它一个 —— 否则可能被别的音源
     * 半路把链接认领走，用户看到歌单挂在另一个音源下会莫名其妙。
     */
    async mfImportSheetFor(p) {
      if (this.mfBusy) return
      const platform = String((p && p.platform) || '')
      if (!platform) return
      const text = await this.requestText({
        title: '导入歌单到「' + platform + '」（粘贴分享链接）',
        text: '',
        placeholder: 'https://… 音乐 App 的歌单分享链接'
      })
      if (text === null || !text.trim()) return

      this.mfNote = '正在导入歌单…'
      this.mfBeginBusy()
      try {
        const mf = await this.mfModule()
        const result = await mf.importSheet(text.trim(), platform)
        if (!result.ok) {
          this.showToast('导入失败：' + (result.error || '未知原因'))
          /* 插件的原话要打出来：「链接格式不对」和「插件不支持」得分得清 */
          if (result.attempts && result.attempts.length) {
            console.log('[index] 导入歌单尝试记录:\n' + result.attempts.join('\n'))
          }
          return
        }
        this.showToast((result.replaced ? '已更新歌单：' : '已导入歌单：') + result.sheet.title +
          (result.size ? '（' + result.size + ' 首）' : ''))
      } catch (err) {
        console.log('[index] 导入歌单失败:', err)
        this.showToast('导入失败：' + ((err && err.message) ? err.message : err))
      } finally {
        this.mfEndBusy()
      }
    },

    async mfImport() {
      if (this.mfBusy) return
      const text = await this.requestText({
        title: '导入音源插件（地址或源码）',
        text: '',
        placeholder: 'http(s)://…/xxx.js 或直接粘贴插件代码'
      })
      if (text === null || !text.trim()) return

      const value = text.trim()
      const isUrl = /^https?:\/\//i.test(value)
      this.mfNote = isUrl ? '正在下载插件…' : '正在安装插件…'
      this.mfBeginBusy()
      try {
        const mf = await this.mfModule()
        const result = await mf.install(isUrl ? { url: value } : { code: value }, {
          /* 每一步都报一下：卡住时能看出卡在哪一步，而不是只有「下载中」 */
          onStage: (message) => { this.mfNote = message },
          onProgress: (received, total) => {
            this.mfNote = total > 0
              ? '正在下载插件 ' + Math.round((received / total) * 100) + '%'
              : '正在下载插件…'
          }
        })
        await this.mfRefreshPlugins()
        await this.mfLoadDir()
        this.showToast(result.duplicated
          ? '这个插件已经装过了（' + result.platform + '）'
          : '插件已装好：' + result.platform)
      } catch (err) {
        console.log('[index] 安装插件失败:', err)
        const message = (err && err.message) ? err.message : String(err)
        this.showToast('插件安装失败：' + message)
        /* 失败也把目录信息刷一下：用户可以直接看到文件到底有没有落进去 */
        await this.mfLoadDir()
      } finally {
        this.mfEndBusy()
      }
    },

    async mfReloadPlugins() {
      if (this.mfBusy) return
      this.mfNote = '正在重新扫描插件目录…'
      this.mfBeginBusy()
      try {
        const mf = await this.mfModule()
        this.mfPlugins = await mf.reload()
        await this.mfLoadDir()
        this.showToast('插件目录已重扫：' + this.mfPlugins.length + ' 个')
      } catch (err) {
        this.showToast('重扫失败：' + ((err && err.message) ? err.message : err))
      } finally {
        this.mfEndBusy()
      }
    },

    async mfTogglePlugin(p) {
      const mf = await this.mfModule()
      await mf.setEnabled(p.platform, p.enabled === false)
      await this.mfRefreshPlugins()
      this.showToast(p.platform + (p.enabled === false ? ' 已启用' : ' 已停用'))
    },

    async mfRemovePlugin(p) {
      const mf = await this.mfModule()
      const result = await mf.remove(p.platform)
      await this.mfRefreshPlugins()
      if (this.mfPlugins.length === 0) {
        this.mfSearched = false
        this.mfResults = []
      }
      this.showToast(result.ok ? '已删除：' + p.platform : '删除失败：' + (result.error || ''))
    },

    /** 搜索框（用同一套输入：系统键盘优先，没有就内置键盘） */
    async mfSearch() {
      const text = await this.requestText({
        title: '搜索在线歌曲',
        text: this.mfKeyword,
        placeholder: '歌名 / 歌手'
      })
      if (text === null) return
      this.mfKeyword = text
      if (!text.trim()) {
        this.mfSearched = false
        this.mfResults = []
        this.showToast('已清空搜索结果')
        return
      }
      await this.mfDoSearch(1)
    },

    async mfDoSearch(page) {
      if (this.mfBusy) return
      if (this.mfPlugins.length === 0) {
        this.showToast('先导入一个音源插件')
        return
      }
      /* 第 1 页＝换了一批结果，之前勾选的歌已经不在列表里了，必须清掉；
         否则「看不见的选中项」会在下一次批量下载时被一起下走 */
      if (page <= 1) this.mfClearPick()
      this.mfNote = '正在搜索「' + this.mfKeyword + '」' +
        (this.mfSource ? '（音源：' + this.mfSource + '）' : '') + '…'
      this.mfBeginBusy()
      try {
        const mf = await this.mfModule()
        /* 带上当前音源（空串＝全部并发）：换音源后重搜走的就是这里 */
        const result = await mf.search(this.mfKeyword, page, { platform: this.mfSource })
        this.mfPage = page
        this.mfResults = page <= 1 ? result.rows : this.mfResults.concat(result.rows)
        this.mfSearched = true
        this.mfEmptySub = result.errors && result.errors.length
          ? '音源报错：' + result.errors.join('；')
          : '换个关键词试试，或者多装一个音源'
        if (result.errors && result.errors.length) {
          this.showToast('有音源报错：' + result.errors[0])
        }
        /* 结果先上屏，封面随后一张张补（不 await：搜索不能被下封面拖住） */
        this.mfLoadCovers()
      } catch (err) {
        console.log('[index] 搜索失败:', err)
        this.mfSearched = true
        this.mfResults = []
        this.mfEmptySub = (err && err.message) ? err.message : String(err)
        this.showToast('搜索失败：' + this.mfEmptySub)
      } finally {
        this.mfEndBusy()
      }
    },

    mfMore() {
      this.mfDoSearch((Number(this.mfPage) || 1) + 1)
    },

    /**
     * 给搜索结果补封面（后台、串行、可中断，实现在 `services/musicfree.js` 的
     * `loadRowCovers`）。
     *
     * 为什么必须**下到本地再显示**：`<image>` 直接吃 `http` 地址在这台渲染器上
     * 没验证过，而 `file://` 是播放页一直在用的形态（`toLocalUrl`）。下好一张
     * 就填一行，列表陆续亮起来，不用等整批下完。
     *
     * 「这一轮还算不算数」的判据是**结果列表还是我这一批**（外加模式还开着），
     * 所以换关键词、换音源、退出 MusicFree 模式都会让上一轮自然停下 ——
     * 不会把上一批的封面写进新列表。
     */
    mfLoadCovers() {
      if (!this.mfOn) return
      const token = ++this.mfCoverToken
      const rows = this.mfResults
      if (!rows || !rows.length) return
      const alive = () => token === this.mfCoverToken && this.mfResults === rows && this.mfOn
      this.mfModule().then((mf) => {
        if (!alive() || typeof mf.loadRowCovers !== 'function') return null
        return mf.loadRowCovers(rows, { shouldContinue: alive }).then((info) => {
          /*
           * `row.cover` 在 `toRow` 里就是有值的键（初值空串），赋值本身就是响应式的；
           * 这里只在整批下完后整表再刷一次，作为「渲染器没跟着变」的保险。
           */
          if (alive() && info && info.done > 0) this.mfResults = this.mfResults.slice()
          return info
        })
      }).catch((err) => {
        console.log('[index] 封面下载失败:', err)
      })
    },

    /* ---------------- 音源筛选 ---------------- */

    /** 音源按钮：选中和未选中都用白字，靠背景色区分状态（内联样式） */
    mfSourceStyle(value) {
      const on = (value || '') === (this.mfSource || '')
      if (on) return { backgroundColor: '#4fe0c4', color: '#ffffff' }
      return { backgroundColor: '#232428', color: '#ffffff' }
    },

    /**
     * 换音源。
     *
     * 已经搜过就用**同一个关键词重搜**：结果本身是按音源来的，
     * 「已搜到的那批结果里筛出某个音源」和「只问那个音源」不是一回事
     * （后者能拿到该音源自己的第 1 页，前者受别的音源返回量影响）。
     * 还没搜过就只记下来，等搜索时带上。
     */
    async mfPickSource(value) {
      const next = value || ''
      if (next === this.mfSource) return
      this.mfSource = next
      this.mfClearPick()
      const label = next
        ? (this.mfSources.filter((s) => s.platform === next)[0] || {}).name || next
        : '全部'
      if (!this.mfSearched || !this.mfKeyword) {
        this.showToast('音源：' + label)
        return
      }
      await this.mfDoSearch(1)
    },

    /* ---------------- 批量下载 ---------------- */

    /** 点行的分派：选择模式下是勾选，否则是播放 */
    mfRowTap(row, index) {
      if (this.mfSelect) return this.mfTogglePick(row)
      return this.mfPlay(row, index)
    },

    mfTogglePick(row) {
      const key = row && row.key
      if (!key) return
      const picked = Object.assign({}, this.mfPicked)
      if (picked[key]) delete picked[key]
      else picked[key] = row
      this.mfPicked = picked
    },

    mfClearPick() {
      this.mfPicked = {}
      this.mfDlNote = ''
    },

    /**
     * 侧边下载按钮：**一个按钮两种状态**。
     *
     *   第一次点 → 进选择模式（每行左边出现勾选框，点行变成勾选）
     *   第二次点 → 把勾上的那些批量下载，然后退出选择模式
     *
     * 一次都没选就再点一次 = 直接退出（什么都不下），这比「报错说没选歌」
     * 更符合直觉：用户点两下就是想反悔。
     */
    async mfDownloadAction() {
      if (this.mfBusy) {
        this.showToast('正在忙，稍等一下')
        return
      }
      /* 结果都没有，选择模式没有意义 */
      if (!this.mfSearched || this.mfResults.length === 0) {
        this.showToast('先搜索出一些歌，再挑要下载的')
        return
      }
      if (!this.mfSelect) {
        this.mfSelect = true
        this.mfDlNote = ''
        this.showToast('已进入选择模式：点歌曲勾选')
        return
      }
      const list = this.mfPickedList
      if (list.length === 0) {
        this.mfSelect = false
        this.mfDlNote = ''
        this.showToast('没有选中的歌，已退出选择模式')
        return
      }
      await this.mfDownloadPicked(list)
    },

    /**
     * 批量下载（串行）。
     *
     * 串行是刻意的：这台设备带宽和插件限流都扛不住并发，
     * 五路同时下只会互相拖死、还更容易触发限流（详见 services/musicfree.js
     * 的 downloadRows）。进度只更新这一条提示，不弹窗、不打断。
     */
    async mfDownloadPicked(list) {
      const total = list.length
      this.mfBeginBusy()
      this.mfDlNote = '准备下载 ' + total + ' 首…'
      /* 当前下到哪一首：下载是串行的，所以「当前曲目」是唯一的一个，
         用不着往回调里塞字符串再回头抠出来 */
      let at = 0
      let current = ''
      const compose = (tail) => {
        const head = '（' + at + '/' + total + '）' + (current || '')
        return tail ? head + ' ' + tail : head
      }
      try {
        const mf = await this.mfModule()
        mf.setQuality(this.mfQuality)
        const result = await mf.downloadRows(list, {
          onStart: (index, all, row) => {
            at = index + 1
            current = row.title || ''
            this.mfDlNote = compose('正在取地址…')
          },
          onNote: (message) => { this.mfDlNote = compose(message) },
          onProgress: (received, all) => {
            const percent = all > 0 ? Math.round((received / all) * 100) : 0
            this.mfDlNote = compose(percent + '%')
          }
        })
        if (result.errors && result.errors.length) {
          console.log('[index] 批量下载有失败项:', result.errors)
        }
        this.showToast(result.note || ('下载完成：' + result.saved + ' 首'))
      } catch (err) {
        console.log('[index] 批量下载失败:', err)
        this.showToast('批量下载失败：' + ((err && err.message) ? err.message : err))
      } finally {
        this.mfEndBusy()
        /* 不管成没成，退出选择模式并把勾选清掉：
           留在选择模式里、勾选还在，用户很容易顺手再点一次下载，
           结果整批又下一遍（同名的会被 downloadRows 判成 already existed）。 */
        this.mfSelect = false
        this.mfClearPick()
      }
    },

    /**
     * 播一首在线歌曲。
     *
     * 播放**完全交给现有播放器**（services/player.js）：这里只负责把
     * 「插件条目」换成「一个能播的路径」（直链或下到本地的文件），
     * 再连同整份结果列表一起交给它 —— 于是上一首/下一首/随机/单曲、
     * 倍速、拖动、蓝牙那一整套能力原样可用。
     */
    async mfPlay(row, index) {
      if (this.mfBusy) return
      this.mfNote = '正在取播放地址…'
      this.mfBeginBusy()
      try {
        const mf = await this.mfModule()
        mf.setQuality(this.mfQuality)
        const ok = await mf.playRows(this.mfResults, index, {
          onNote: (message) => { this.mfNote = message },
          onProgress: (received, total) => {
            this.mfNote = total > 0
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
        console.log('[index] 在线播放失败:', err)
        this.showToast('播放失败：' + ((err && err.message) ? err.message : err))
      } finally {
        this.mfEndBusy()
      }
    },

    openQualitySheet() { this.sheet = 'quality' },

    async onQualityPicked(value) {
      this.sheet = ''
      this.mfQuality = value
      try {
        const mf = await this.mfModule()
        mf.setQuality(value)
      } catch (err) { /* 模块加载失败时下次播放会再试 */ }
      const hit = QUALITY_ITEMS.filter((item) => item.value === value)[0]
      this.showToast('在线音质：' + (hit ? hit.label : value))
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

function shortDir(dir) {
  const text = String(dir || '')
  const parts = text.split('/').filter(Boolean)
  if (parts.length <= 2) return text
  return '…/' + parts.slice(-2).join('/')
}
</script>

<style lang="less" scoped>
@import "base.less";
@import "layout.less";

/*
 * 首页骨架（.home / .main / .well / .list / .head / .head-title / .head-count）
 * 已经搬到 styles/layout.less，与设置页、关于页**共用同一份定义**。
 *
 * 原先每个页面各抄一份，内容一样但迟早会漂；而且本平台按类名全局注册、
 * 谁最后加载谁生效，重复定义本身就是在赌加载顺序（详见 layout.less 的注释）。
 * 这里只留首页自己的东西。
 */

/* 标题前面那个音符，首页独有 */
.head-note {
  font-size: @fs-h1;
  color: @text;
  margin-right: 1vh;
}

/* 底部留出悬浮播放条的位置（条高 21vh + 底边距 2.5vh），否则最后一首会被盖住 */
.list-inner {
  display: flex;
  flex-direction: column;
  padding: 2vh 0 28vh 0;
}

/* ---------- 「加载更多」 ---------- */

/*
 * 单次加载数目限制了渲染条数，列表末尾放一个加载更多。
 * 做成和歌曲卡片同一套语言（同底色 / 同圆角 / 同间距），只是矮一点，
 * 免得看起来像另一种东西。
 */
.more-row {
  box-sizing: border-box;
  min-height: 20vh;
  padding: 3vh 5vh;
  margin-bottom: @card-gap;
  border-radius: 6vh;
  background-color: @surface;
  border-width: 1px;
  border-style: solid;
  border-color: @line;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
}

.more-row:active {
  opacity: 0.6;
}

.more-text {
  font-size: @fs-md;
  color: @text;
  font-weight: bold;
}

.more-sub {
  margin-top: 0.8vh;
  font-size: @fs-xs;
  color: @text-mute;
}

/* ---------- 空状态 ---------- */

.empty {
  box-sizing: border-box;
  margin: 2vh 0 28vh 0;
  padding: 6vh;
  border-radius: 8vh;
  background-color: @surface;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
}

.empty-disc {
  width: 11vh;
  height: 11vh;
  border-radius: @r-pill;
  border-width: 3.8vh;
  border-style: solid;
  border-color: @accent-deep;
  background-color: @accent;
  margin-bottom: 3vh;
}

.empty-title {
  font-size: 7vh;
  color: @text;
  margin-bottom: 1.4vh;
}

.empty-sub {
  font-size: @fs-sm;
  color: @text-mute;
  text-align: center;
}

/* ================================================================== */
/* MusicFree 模式（在线音源）—— 类名统一 mf- 前缀，避免与别的页面重名     */
/* （本平台按类名全局注册样式，重名就是赌加载顺序，见 styles/layout.less）  */
/* ================================================================== */

/* 提示条：正在搜索 / 正在下载 xx% */
.mf-note {
  box-sizing: border-box;
  margin: 0 1.6vw 2vh 1.6vw;
  padding: 1.6vh 3vw;
  border-radius: 3vh;
  background-color: @surface-2;
  border-width: 1px;
  border-style: solid;
  border-color: @line;
}

.mf-note-text {
  font-size: @fs-sm;
  color: @accent;
}

/* 空状态里追加的说明（插件目录那条）与上一条拉开一点 */
.mf-gap {
  margin-top: 2.4vh;
}

/* ---------- 音源按钮组（标题栏正下方） ---------- */

/*
 * 高度留 10vh：按钮本身 8vh，上下各 1vh 呼吸。
 * 这一条**横向滑动**（scroller horizontal），所以内部那一行不能换行 ——
 * 装十几个插件时按钮会一路排到屏幕外，滑动才能看到，而不是挤成两行
 * 把标题栏下面的空间吃掉。
 */
.mf-srcbar {
  box-sizing: border-box;
  height: 10vh;
  margin: 0 1.6vw 1.6vh 1.6vw;
}

.mf-srcscroll {
  height: 10vh;
}

.mf-srcrow {
  display: flex;
  flex-direction: row;
  align-items: center;
  padding: 1vh 0 1vh 0;
}

/* 按钮：胶囊形，选中态由内联样式给（见 mfSourceStyle 的注释） */
.mf-srcbtn {
  box-sizing: border-box;
  height: 8vh;
  padding: 0 4vw;
  margin-right: 2vw;
  border-radius: @r-pill;
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: center;
}

.mf-srcbtn-text {
  color: #ffffff;
  font-size: @fs-sm;
}

.mf-srcbtn:active {
  opacity: 0.6;
}

/* ---------- 批量下载：选择模式 ---------- */

/*
 * 提示条。选择模式下「点行＝勾选」而不是播放，
 * 这条提示是用户唯一能看出「现在不是播放模式」的地方，所以用强调色描边。
 */
.mf-selbar {
  box-sizing: border-box;
  margin: 0 1.6vw 2vh 1.6vw;
  padding: 1.6vh 3vw;
  border-radius: 3vh;
  background-color: @surface-2;
  border-width: 1px;
  border-style: solid;
  border-color: @accent;
}

.mf-selbar-text {
  font-size: @fs-sm;
  color: @accent;
}

/* 音源卡片：名字 + 状态 + 两个小按钮 */
.mf-card {
  box-sizing: border-box;
  padding: 4vh 6vh;
  margin-bottom: @card-gap;
  border-radius: 6vh;
  background-color: @surface;
  display: flex;
  flex-direction: column;
}

.mf-card-head {
  display: flex;
  flex-direction: row;
  align-items: center;
}

.mf-name {
  flex: 1;
  font-size: @fs-song;
  color: @text;
  font-weight: bold;
  lines: 1;
  text-overflow: ellipsis;
}

.mf-state {
  margin-left: 1.6vw;
  font-size: @fs-xs;
  color: @accent;
}

.mf-sub {
  margin-top: 1vh;
  font-size: @fs-xs;
  color: @text-mute;
  lines: 2;
  text-overflow: ellipsis;
}

.mf-actions {
  margin-top: 1.6vh;
  display: flex;
  flex-direction: row;
}

/* 卡片里的小按钮（停用 / 导入歌单 / 删除）。三个按钮在窄屏上差不多占满一行，
   不换行（flex-wrap 默认 nowrap）——导入歌单那个只有支持的音源才有，实际更常见是三个。 */
.mf-mini {
  box-sizing: border-box;
  height: 12vh;
  padding: 0 3.4vw;
  margin-right: 2vw;
  border-radius: @r-pill;
  background-color: @surface-2;
  border-width: 1px;
  border-style: solid;
  border-color: @line-strong;
  display: flex;
  align-items: center;
  justify-content: center;
}

.mf-mini:active {
  opacity: 0.6;
}

.mf-mini-text {
  font-size: @fs-sm;
  color: @text-dim;
}

/* 空状态里的主按钮（导入插件） */
.mf-btn {
  box-sizing: border-box;
  margin-top: 3vh;
  height: 14vh;
  padding: 0 6vw;
  border-radius: @r-pill;
  background-color: @accent;
  display: flex;
  align-items: center;
  justify-content: center;
}

.mf-btn:active {
  opacity: 0.6;
}

.mf-btn-text {
  font-size: @fs-md;
  color: #0b1f1c;
  font-weight: bold;
}
</style>

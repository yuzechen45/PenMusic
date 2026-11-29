<template>
  <div class="card-row" @touchstart="pressIn" @touchend="pressOut" @touchcancel="pressOut" @click="onSelect">
    <div class="press-bg" :style="pressStyle" :class="active || selected ? 'song-fill-current' : 'song-fill'"></div>
    <cover-art variant="card" :src="track.cover"></cover-art>
    <div class="song-copy">
      <text class="card-title">{{ displayTitle }}</text>
      <div class="song-meta">
        <text class="card-artist">{{ artistText }}</text>
        <text v-if="ext" class="song-format">{{ ext }}</text>
      </div>
    </div>
    <div class="card-lead">
      <div v-if="selectable" class="card-tick" :class="selected ? 'song-tick-on' : ''">
        <text v-if="selected" class="card-tick-text">✓</text>
      </div>
      <text v-else class="card-order" :class="active ? 'song-current-order' : ''">{{ active && playing ? '♪' : label }}</text>
    </div>
  </div>
</template>

<script>
import CoverArt from './CoverArt.vue'

export default {
  name: 'SongRow',
  components: { CoverArt },
  props: {
    track: { type: Object, required: true },
    order: { type: Number, default: 0 },
    active: { type: Boolean, default: false },
    playing: { type: Boolean, default: false },
    /** 是否处于批量选择模式（显示勾选框、点一下切换选中） */
    selectable: { type: Boolean, default: false },
    /** 这一首是否已选中（只在 selectable 时有意义） */
    selected: { type: Boolean, default: false }
  },
  computed: {
    label() {
      return String(this.order + 1)
    },
    displayTitle() {
      return this.track.title || this.track.name || '未知曲目'
    },
    artistText() {
      return this.track.artist || '未知歌手'
    },
    ext() { return String(this.track.ext || '').replace('.', '').toUpperCase() },
    pressStyle() {
      return this.pressed ? { top: '1.2vh', bottom: '1.2vh', left: '1.2vh', right: '1.2vh' } : {}
    }
  },
  data() {
    return { pressed: false }
  },
  methods: {
    pressIn() {
      this.pressed = true
    },
    pressOut() {
      this.pressed = false
    },
    onSelect() {
      this.$emit('select', this.track)
    }
  }
}
</script>

<style lang="less" scoped>
@import "base.less";
@import "settings-theme.less";

.card-row {
  position: relative;
  box-sizing: border-box;
  height: 24vh;
  margin-bottom: 2vh;
  padding: 0 5vh;
  flex-direction: row;
  align-items: center;
  border-radius: @settings-tile-radius;
  overflow: hidden;
}
.card-row:active {
  opacity: 0.6;
}
.song-fill {
  background-color: @surface;
  border-radius: @settings-tile-radius;
}
.song-fill-current {
  background-color: @accent-deep;
  border-radius: @settings-tile-radius;
}
.song-copy {
  flex: 1;
  min-width: 0;
  margin: 0 4vh;
}
.card-title {
  color: @text;
  font-size: @fs-song;
  font-weight: bold;
  lines: 1;
  text-overflow: ellipsis;
}
.song-meta {
  flex-direction: row;
  align-items: center;
  margin-top: 1vh;
}
.card-artist {
  flex: 1;
  color: @text-dim;
  font-size: 5.6vh;
  lines: 1;
  text-overflow: ellipsis;
}
.song-format {
  margin-left: 2vh;
  color: @text-mute;
  font-size: 4.5vh;
  lines: 1;
}
.card-lead {
  width: 12vh;
  align-items: center;
  justify-content: center;
}
.card-order {
  color: @text-mute;
  font-size: 6vh;
  lines: 1;
}
.song-current-order {
  color: @accent;
}
.card-tick {
  width: 8vh;
  height: 8vh;
  border-radius: @r-pill;
  border-width: 0.6vh;
  border-style: solid;
  border-color: @text-mute;
  align-items: center;
  justify-content: center;
}
.song-tick-on {
  border-color: @accent;
  background-color: @accent;
}
.card-tick-text {
  color: @text-ink;
  font-size: 5vh;
  font-weight: bold;
}
</style>

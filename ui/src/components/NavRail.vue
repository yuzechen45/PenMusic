<template>
  <button-column>
    <scroller class="rail-scroll" scroll-direction="vertical" :show-scrollbar="false" over-scroll="50px" over-fling="50px">
      <div class="rail-inner">
        <div v-for="item in items" :key="item.key" class="rail-slot">
          <icon-button
            doge
            :icon="item.icon"
            :rotate="item.rotate || 0"
            :on="item.on === true"
            @click="$emit('action', item.key)"
          ></icon-button>
        </div>
      </div>
    </scroller>
  </button-column>
</template>

<script>
import IconButton from './IconButton.vue'
import ButtonColumn from './ButtonColumn.vue'

/**
 * 左侧悬浮导航条。
 *
 * 版式来自参考图：竖排圆角方形按钮，左边距 1.5vw、上边距 6.5vh，
 * 按钮 22vh 见方、间距 7vh。前 3 个按钮正好占满一屏高度
 * （6.5 + 22 + 7 + 22 + 7 + 22 = 86.5vh），第 4 个只露出一点，
 * 所以「上下滑动可以看到更多按钮」是看得出来的。
 *
 * 它是**定高 100vh 的 scroller**，与右侧列表各自独立滚动：
 * 列表滑动时导航条不动（这就是「固定悬浮」的含义）。
 */
export default {
  name: 'NavRail',
  components: { IconButton, ButtonColumn },
  props: {
    /** [{ key, icon, rotate?, on? }]；icon 传应用图片的包内路径（`images/<md5>.png`） */
    items: { type: Array, default: () => [] }
  }
}
</script>

<style lang="less" scoped>
@import "base.less";

.rail-scroll {
  width: @rail-btn;
  flex: 1;
}

.rail-inner {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding-bottom: @rail-gap;
}

.rail-slot {
  margin-bottom: @rail-gap;
}
</style>

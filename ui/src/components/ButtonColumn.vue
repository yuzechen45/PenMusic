<template>
  <div class="doge-button-column">
    <slot></slot>
  </div>
</template>

<script>
export default {
  name: 'ButtonColumn'
}
</script>

<style lang="less" scoped>
.doge-button-column {
  box-sizing: border-box;
  width: 33vh;
  min-width: 33vh;
  height: 100vh;
  /* 33vh 内留下完整的 22vh 按钮宽度，不挤压右侧双列。 */
  padding: 7vh 6vh 7vh 5vh;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: space-between;
}
</style>

import { ref, computed, watch, onBeforeUnmount } from 'vue'

// 固定操作列只能在整张表放得下时启用；测量目录本身，兼容侧栏和浏览器分栏。
export function useResponsiveList(isCompact, minTableWidth) {
  const listElement = ref(null), availableWidth = ref(Infinity)
  let observer
  watch(listElement, element => {
    observer?.disconnect()
    if (!element) return
    // 使用外框宽度，避免卡片滚动条的出现反过来影响布局切换。
    const update = () => { availableWidth.value = element.getBoundingClientRect().width }
    update()
    observer = new ResizeObserver(update)
    observer.observe(element)
  }, { flush: 'post' })
  onBeforeUnmount(() => observer?.disconnect())
  const useCards = computed(() => isCompact() || availableWidth.value < minTableWidth + 16)
  return { listElement, useCards }
}

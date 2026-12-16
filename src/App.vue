<script setup lang="ts">
import { onShow, onHide } from '@dcloudio/uni-app'
import { appVisible } from './state/app-visibility'
import { refreshAll } from './state/watchlist'
import { initializeBook } from './state/book'
import { appUpdater } from './state/app-update'
import { activeTrial, refreshTrial } from './state/strategy-trial'

let trialTimer: ReturnType<typeof setInterval> | undefined

/** 仅在应用可见时检查行情，未导入时不增加请求。 */
function checkTrial(): void {
  if (activeTrial.value) void refreshTrial()
}
/** 启动与返回前台统一刷新；同标的请求合并，来源失败不清空缓存。 */
onShow(() => {
  appVisible.value = true
  void appUpdater.check()
  void initializeBook()
    .then(refreshAll)
    .catch(() => undefined)
  void initializeBook()
    .then(checkTrial)
    .catch(() => undefined)
  clearInterval(trialTimer)
  trialTimer = setInterval(checkTrial, 180000)
})
// 切后台时先停详情采样，已发出的请求仍由行情层安全归档。
onHide(() => {
  appVisible.value = false
  clearInterval(trialTimer)
  trialTimer = undefined
})
</script>
<style lang="scss">
@import './styles.scss';
</style>

<script setup>
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { ElAlert, ElDrawer } from './workspaceElements'
import { shallowRef, computed, onMounted, onBeforeUnmount } from 'vue'
import { request } from './api'
import { bookingError, statusLabel, refundStates, money, orderDates, orderQuantity, orderInformation, orderRefundInformation, canReviewRefund } from './booking'
const props = defineProps({ orderNo: { type: String, required: true }, actionsOnly: Boolean })
const emit = defineEmits(['close', 'changed'])
const order = shallowRef(null), loading = shallowRef(false), busyAction = shallowRef(''), error = shallowRef(''), feedback = shallowRef('')
const busy = computed(() => Boolean(busyAction.value))
const info = computed(() => orderInformation(order.value))
const hotel = computed(() => order.value?.orderType === 'HOTEL')
const refundInfo = computed(() => orderRefundInformation(order.value))
const operationList = computed(() => [
  { action: 'check-in', permission: 'checkIn', label: '办理入住', success: '已办理入住', tone: 'primary' },
  { action: 'complete', permission: 'complete', label: hotel.value ? '完成住宿' : '确认核销', success: hotel.value ? '住宿已完成' : '演示门票已核销', tone: 'primary',
    prompt: hotel.value ? undefined : '核对订单编号和票数后，请填写核销说明。' },
  { action: 'no-show', permission: 'noShow', label: '标记未入住', success: '已标记未入住结束' },
  { action: 'cancel', permission: 'cancel', label: '取消演示订单', success: '订单已取消' },
  { action: 'refund', permission: 'refund', label: '同意退款', success: '已全额模拟退款', tone: 'primary', review: true,
    prompt: '同意后将全额完成模拟退款。请填写审核说明。' },
  { action: 'reject-refund', permission: 'rejectRefund', label: '拒绝退款', success: '已拒绝退款申请', tone: 'danger', review: true,
    prompt: '请填写拒绝原因。游客可查看原因并重新申请。' }
].filter(operation => order.value?.allowedActions?.[operation.permission] && (!operation.review || canReviewRefund(order.value))))
const nextAction = computed(() => {
  if (!order.value) return ''
  const { status, checkIn, checkOut, useDate, allowedActions, refundStatus } = order.value
  if (refundStatus === 'NOT_REQUESTED') return '等待游客提交退款申请。'
  if (refundStatus === 'REJECTED') return '游客可补充说明后重新申请退款。'
  if (!hotel.value) return status === 'CONFIRMED' && !allowedActions?.complete ? `仅可在 ${useDate} 当天核销，逾期由系统标记为未使用。` : ''
  if (status === 'CONFIRMED' && !allowedActions?.checkIn && !allowedActions?.noShow)
    return `${checkIn} 起可办理入住，${checkOut} 12:00 起可标记未入住结束。`
  if (status === 'CHECKED_IN' && !allowedActions?.complete)
    return `${checkOut} 12:00 起可完成住宿。`
  return ''
})
const eventLabels = { CREATE: '创建预订', DEMO_PAY: '模拟支付', CANCEL: '取消', EXPIRE: '到期释放', CHECK_IN: '办理入住', COMPLETE: '完成住宿', NO_SHOW: '未入住结束', MARK_UNUSED: '自动标记未使用', REFUND_REQUEST: '游客申请退款', REFUND_REJECT: '拒绝退款', DEMO_REFUND: '同意退款（模拟）' }
const inventoryLabels = { HELD: '待支付占用', SOLD: '已售', RELEASED: '已释放' }
let alive = true, sequence = 0
let phoneTimer
function conceal() {
  clearTimeout(phoneTimer)
  if (order.value?.contactPhone) {
    const { contactPhone, ...masked } = order.value
    order.value = masked
  }
}
onBeforeUnmount(conceal)
async function load(reveal = false) {
  conceal()
  const current = ++sequence
  loading.value = true
  error.value = ''
  feedback.value = ''
  try {
    const data = await request(`/admin/orders/${props.orderNo}${reveal === true ? '?revealPhone=true' : ''}`)
    if (alive && current === sequence) {
      order.value = data
      if (data.contactPhone) phoneTimer = setTimeout(conceal, 30000)
    }
  } catch (cause) {
    if (alive && current === sequence) error.value = bookingError(cause)
  } finally {
    if (current === sequence) loading.value = false
  }
}

async function act(operation) {
  if (busy.value || loading.value || !operationList.value.includes(operation)) return
  const row = order.value
  const attempt = operation.review ? row.refundAttempt : undefined
  busyAction.value = operation.action
  error.value = ''
  feedback.value = ''
  try {
    let reason
    try {
      const amount = money(row.amountCents)
      const prompt = operation.prompt || '请填写操作原因，原因将记入订单记录。'
      const orderNumber = operation.action === 'complete' && row.orderType === 'TICKET' ? `订单 ${row.orderNo}。` : ''
      const summary = `${orderNumber}${row.resourceName} · ${orderDates(row)} · ${orderQuantity(row)} · 演示金额 ${amount}。${prompt}`
      const answer = await ElMessageBox.prompt(summary, operation.label, {
        inputType: 'textarea',
        confirmButtonText: '确认',
        cancelButtonText: '返回',
        inputValidator: text => Boolean(text?.trim()) && text.trim().length <= 255 && !/[\u0000-\u001f\u007f-\u009f]/.test(text) || '请填写1至255个字符的原因'
      })
      reason = answer.value.trim()
    } catch { return }
    if (!alive) return
    const body = operation.review ? { reason, attempt } : { reason }
    const data = await request(`/admin/orders/${row.orderNo}/${operation.action}`, { method: 'POST', body })
    if (alive) {
      order.value = data
      feedback.value = operation.success
      emit('changed')
    }
  } catch (cause) {
    if (!alive) return
    const message = bookingError(cause)
    await load()
    if (alive) { error.value = message; emit('changed') }
  } finally { busyAction.value = '' }
}
function eventName(event) {
  if (event.action === 'CHECK_IN' && event.actorType === 'USER') return '游客确认入住'
  if (event.action === 'COMPLETE' && !hotel.value) return '确认使用'
  if (event.action === 'DEMO_REFUND' && !event.refundAttempt) return '模拟退款'
  return eventLabels[event.action] || event.action
}

function eventState(event) {
  if (event.action === 'REFUND_REQUEST') {
    const priorState = event.refundAttempt > 1 ? refundStates.REJECTED : refundStates.NOT_REQUESTED
    return `${priorState} → ${refundStates.PENDING}`
  }
  if (event.action === 'REFUND_REJECT') return `${refundStates.PENDING} → ${refundStates.REJECTED}`
  if (event.action === 'DEMO_REFUND') {
    return event.refundAttempt ? `${refundStates.PENDING} → ${refundStates.REFUNDED}` : refundStates.REFUNDED
  }
  const target = statusLabel(order.value.orderType, event.toStatus)
  return event.fromStatus ? `${statusLabel(order.value.orderType, event.fromStatus)} → ${target}` : target
}
onMounted(load); onBeforeUnmount(() => { alive = false; ++sequence })
</script>

<template>
  <el-drawer :model-value="true" :title="actionsOnly ? '修改订单状态' : '演示订单详情'" size="min(700px, 96vw)"
    :close-on-click-modal="!busy" :close-on-press-escape="!busy" :show-close="!busy" @close="emit('close')">
    <div v-loading="loading" class="order-detail">
      <el-alert v-if="error" :title="error" type="error" :closable="false"/>
      <el-alert v-else-if="feedback" :title="feedback" type="success" :closable="false"/>
      <el-button :disabled="busy || loading" @click="load">刷新订单</el-button>
      <template v-if="order">
        <p class="demo-notice">门票、住宿、支付和退款记录均供演示。</p>
        <h2 data-order-status>{{ statusLabel(order.orderType, order.status) }}</h2>
        <p class="order-number">{{ order.orderNo }}</p>
        <p v-if="actionsOnly" class="operation-summary">{{ order.resourceName }} · {{ orderDates(order) }} · {{ money(order.amountCents) }}</p>
        <section v-if="hotel || refundStates[order.refundStatus]" class="refund-review" aria-label="退款审核">
          <h3>退款审核</h3>
          <dl class="order-info" data-refund-info>
            <template v-for="(value, label) in refundInfo" :key="label"><dt>{{ label }}</dt><dd>{{ value }}</dd></template>
          </dl>
        </section>
        <div v-if="operationList.length" class="order-operations">
          <el-button v-for="operation in operationList" :key="operation.action" :data-order-action="operation.action"
            :type="operation.tone" :loading="busyAction === operation.action"
            :disabled="busy || loading" @click="act(operation)">{{ operation.label }}</el-button>
        </div>
        <p v-if="nextAction" class="operation-note">{{ nextAction }}</p>
        <p v-else-if="actionsOnly && !operationList.length" class="operation-note">当前订单没有可执行的状态操作。</p>
        <template v-if="!actionsOnly">
          <el-button size="small" :disabled="busy || loading" @click="order.contactPhone ? conceal() : load(true)">
            {{ order.contactPhone ? '隐藏联系电话' : '查看联系电话（记录操作，30 秒后隐藏）' }}
          </el-button>
          <dl class="order-info">
            <template v-for="(value, label) in info" :key="label"><dt>{{ label }}</dt><dd>{{ value ?? '—' }}</dd></template>
          </dl>
          <h3>预订快照</h3>
          <p class="snapshot">{{ order.productSnapshot.address }}<template v-if="!hotel"><br>{{ order.productSnapshot.cancelPolicyText }}</template></p>
          <h3>日期明细</h3>
          <article v-for="line in order.inventoryLines" :key="line.date" class="inventory-line">
            {{ line.date }} · {{ money(line.unitPriceCents) }} × {{ line.quantity }} = {{ money(line.subtotalCents) }}
            <span>{{ inventoryLabels[line.state] }}</span>
          </article>
        </template>
        <template v-if="!actionsOnly || order.refundRequestedAt">
          <h3>状态记录</h3>
          <ol class="order-events">
            <li v-for="event in order.events" :key="`${event.action}-${event.refundAttempt || 0}`">
              <strong>{{ eventName(event) }}</strong>
              <span>{{ event.createdAt }} · {{ event.actorType }} {{ event.actorId || '' }}<template v-if="event.refundAttempt > 0"> · 第 {{ event.refundAttempt }} 次申请</template></span>
              <span>{{ eventState(event) }}</span>
              <p v-if="event.reason">{{ event.reason }}</p>
            </li>
          </ol>
        </template>
      </template>
    </div>
  </el-drawer>
</template>

<style scoped>
.order-detail{min-width:0}.order-detail :deep(.el-alert){margin-bottom:12px}.demo-notice{padding:14px;background:#eef3e7;color:#5b6d4a;font-size:12px;line-height:1.8}.order-number{overflow-wrap:anywhere;color:#637661}.order-info{display:grid;grid-template-columns:minmax(78px,100px) minmax(0,1fr);gap:14px;font-size:13px;line-height:1.8}.order-info dt{color:#61735c}.order-info dd{margin:0;overflow-wrap:anywhere}.snapshot{font-size:13px;line-height:1.9;white-space:pre-wrap;overflow-wrap:anywhere}.inventory-line{padding:14px 0;border-bottom:1px solid #e8eee5;font-size:13px}.inventory-line span{display:block;color:#61735c;margin-top:6px}.order-events{padding-left:22px}.order-events li{padding:10px 0;font-size:13px}.order-events span{display:block;font-size:12px;color:#61735c;margin-top:8px;overflow-wrap:anywhere}.order-events p{white-space:pre-wrap;overflow-wrap:anywhere}.order-operations{display:flex;flex-wrap:wrap;gap:10px;margin:12px 0 18px}.order-operations :deep(.el-button){min-height:40px;margin-left:0}.operation-note{margin:8px 0 16px;color:#526653;font-size:13px;line-height:1.6}
.operation-summary{overflow-wrap:anywhere;line-height:1.6;color:#42604e}
.refund-review{padding:12px 16px;border:1px solid #e2eadf;border-radius:8px;margin:12px 0}
.refund-review h3{margin:0 0 8px;font-size:15px}
.refund-review .order-info{margin:0;gap:8px 14px}
</style>

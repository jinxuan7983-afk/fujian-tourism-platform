<script setup>
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import { ElMessageBox } from 'element-plus'
import { request } from './api'
import { bookingError, orderStates, money, orderDates, orderInformation } from './booking'
const props = defineProps({ orderNo: { type: String, required: true } })
const emit = defineEmits(['close', 'changed'])
const order = ref(null), loading = ref(false), busy = ref(false), error = ref('')
const info = computed(() => orderInformation(order.value))
let alive = true, sequence = 0
async function load() { const current = ++sequence; loading.value = true; error.value = ''; try { const data = await request(`/admin/orders/${props.orderNo}`); if (alive && current === sequence) order.value = data } catch (e) { if (alive && current === sequence) error.value = bookingError(e) } finally { if (current === sequence) loading.value = false } }
async function act(action) {
  if (busy.value || !order.value) return
  const label = action === 'cancel' ? '取消演示订单' : '完成演示订单'
  let value
  try { const answer = await ElMessageBox.prompt(`${order.value.resourceName} · ${orderDates(order.value)} · ${money(order.value.amountCents)}。请输入${label}的原因；此操作不涉及真实支付或退款。`, label, { inputType: 'textarea', inputValidator: text => Boolean(text?.trim()) && text.trim().length <= 255 && !/[\u0000-\u001f\u007f]/.test(text) || '请填写1至255个字符的原因' }); value = answer.value.trim() } catch { return }
  busy.value = true; error.value = ''
  try { const data = await request(`/admin/orders/${props.orderNo}/${action}`, { method: 'POST', body: { reason: value } }); if (alive) { order.value = data; emit('changed') } }
  catch (e) { if (alive) { const message = bookingError(e); await load(); error.value = message } }
  finally { busy.value = false }
}
onMounted(load); onBeforeUnmount(() => { alive = false; ++sequence })
</script>

<template>
  <el-drawer :model-value="true" title="演示订单详情" size="min(700px, 96vw)" :close-on-click-modal="!busy" :close-on-press-escape="!busy" :show-close="!busy" @close="emit('close')"><div v-loading="loading" class="order-detail"><el-alert v-if="error" :title="error" type="error" :closable="false"/><el-button :disabled="busy || loading" @click="load">刷新订单</el-button><template v-if="order"><p class="demo-notice">DEMO · 平台演示预订，不代表真实门票、入住凭证或扣款</p><h2>{{ orderStates[order.status] }}</h2><p class="order-number">{{ order.orderNo }}</p><dl class="order-info"><template v-for="(value, label) in info" :key="label"><dt>{{ label }}</dt><dd>{{ value ?? '—' }}</dd></template></dl><h3>预订快照</h3><p class="snapshot">{{ order.productSnapshot.address }}<br>{{ order.productSnapshot.cancelPolicyText }}</p><h3>日期明细</h3><article v-for="line in order.inventoryLines" :key="line.date" class="inventory-line">{{ line.date }} · {{ money(line.unitPriceCents) }} × {{ line.quantity }} = {{ money(line.subtotalCents) }}<span>{{ {HELD:'待支付占用', SOLD:'已售', RELEASED:'已释放'}[line.state] }}</span></article><h3>状态事件</h3><ol class="order-events"><li v-for="event in order.events" :key="event.toStatus"><strong>{{ {CREATE:'创建预订', DEMO_PAY:'模拟支付', CANCEL:'取消', EXPIRE:'到期释放', COMPLETE:'完成'}[event.action] }}</strong><span>{{ event.createdAt }} · {{ event.actorType }} {{ event.actorId || '' }}</span><span>{{ event.fromStatus ? orderStates[event.fromStatus] + ' → ' : '' }}{{ orderStates[event.toStatus] }}</span><p v-if="event.reason">{{ event.reason }}</p></li></ol><div class="order-operations"><el-button v-if="order.allowedActions.cancel" :disabled="busy" @click="act('cancel')">取消演示订单</el-button><el-button v-if="order.allowedActions.complete" type="primary" :disabled="busy" @click="act('complete')">标记完成</el-button></div></template></div></el-drawer>
</template>

<style scoped>
.order-detail{min-width:0}.demo-notice{padding:14px;background:#eef3e7;color:#76885b;font-size:12px;line-height:1.8}.order-number{overflow-wrap:anywhere;color:#7a8d7b}.order-info{display:grid;grid-template-columns:100px minmax(0,1fr);gap:14px;font-size:13px;line-height:1.8}.order-info dt{color:#8a9b85}.order-info dd{margin:0;overflow-wrap:anywhere}.snapshot{font-size:13px;line-height:1.9;white-space:pre-wrap;overflow-wrap:anywhere}.inventory-line{padding:14px 0;border-bottom:1px solid #e8eee5;font-size:13px}.inventory-line span{display:block;color:#8b9b80;margin-top:6px}.order-events{padding-left:22px}.order-events li{padding:10px 0;font-size:13px}.order-events span{display:block;font-size:12px;color:#8a9984;margin-top:8px;overflow-wrap:anywhere}.order-events p{white-space:pre-wrap;overflow-wrap:anywhere}.order-operations{display:flex;flex-wrap:wrap;gap:12px;margin-top:22px}.order-operations :deep(.el-button){margin-left:0}
</style>

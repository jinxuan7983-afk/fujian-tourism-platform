<script setup>
import { ref, reactive, onMounted, onBeforeUnmount } from 'vue'
import { request } from './api'
import { bookingError, orderStates, money, orderDates, orderQuantity } from './booking'
import { useResponsiveList } from './useResponsiveList'
import OrderDetail from './OrderDetail.vue'
const props = defineProps({ compact: Boolean })
const { listElement, useCards } = useResponsiveList(() => props.compact, 230 + 180 + 250 + 110 + 100 + 125 + 90)
const rows = ref([]), page = ref(1), total = ref(0), loading = ref(false), error = ref(''), selected = ref('')
const filters = reactive({ orderNo: '', userId: '', type: '', status: '', startDate: '', endDate: '' })
let alive = true, sequence = 0
async function load() { const current = ++sequence; loading.value = true; error.value = ''; const params = new URLSearchParams({ page: page.value, size: 10 }); for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value); try { const data = await request(`/admin/orders?${params}`); if (alive && current === sequence) { rows.value = data.items; total.value = data.total } } catch (e) { if (alive && current === sequence) error.value = bookingError(e) } finally { if (current === sequence) loading.value = false } }
function search() { page.value = 1; load() }
function reset() { for (const key of Object.keys(filters)) filters[key] = ''; search() }
onMounted(load); onBeforeUnmount(() => { alive = false; ++sequence })
</script>

<template>
  <section class="resource-panel"><div class="panel-heading"><div><h2>预订订单</h2><p>演示金额与模拟支付 · 按快照查询订单和状态记录</p></div><el-button :loading="loading" @click="load">刷新</el-button></div><div class="order-filters"><el-input v-model="filters.orderNo" placeholder="完整订单编号" maxlength="40" clearable aria-label="订单编号"/><el-input v-model="filters.userId" placeholder="用户编号" clearable aria-label="用户编号"/><el-select v-model="filters.status" placeholder="全部状态" clearable aria-label="订单状态"><el-option v-for="(label, value) in orderStates" :key="value" :label="label" :value="value"/></el-select><el-select v-model="filters.type" placeholder="全部类型" clearable aria-label="订单类型"><el-option label="门票" value="TICKET"/><el-option label="酒店住宿" value="HOTEL"/></el-select><el-date-picker v-model="filters.startDate" type="date" value-format="YYYY-MM-DD" placeholder="创建开始日期" aria-label="创建开始日期"/><el-date-picker v-model="filters.endDate" type="date" value-format="YYYY-MM-DD" placeholder="创建结束日期" aria-label="创建结束日期"/><el-button @click="search">查询</el-button><el-button @click="reset">重置</el-button></div><el-alert v-if="error" :title="error" type="error" :closable="false"/>
    <div ref="listElement" :class="['catalog-list', {'catalog-list--cards': useCards}]" v-loading="loading"><el-table v-if="!useCards" :data="rows" row-key="orderNo" height="100%"><el-table-column prop="orderNo" label="订单编号" min-width="230"/><el-table-column label="预订产品" min-width="180"><template #default="{ row }">{{ row.resourceName }}<p class="product-note">{{ row.productName }}</p></template></el-table-column><el-table-column label="预订日期" width="250"><template #default="{row}">{{ orderDates(row) }}</template></el-table-column><el-table-column label="演示金额" width="110"><template #default="{ row }">{{ money(row.amountCents) }}</template></el-table-column><el-table-column label="状态" width="100"><template #default="{ row }">{{ orderStates[row.status] }}</template></el-table-column><el-table-column prop="contactPhoneMasked" label="联系电话" width="125" class-name="phone-cell"/><el-table-column label="操作" width="90"><template #default="{ row }"><el-button link type="primary" @click="selected = row.orderNo">详情</el-button></template></el-table-column></el-table>
      <div v-else class="spot-cards"><article v-for="row in rows" :key="row.orderNo" class="spot-card"><div class="spot-card-heading"><strong>{{ row.resourceName }} · {{ row.productName }}</strong><span>{{ orderStates[row.status] }}</span></div><p class="order-no">{{ row.orderNo }}</p><dl class="spot-card-meta"><div><dt>预订日期 / 数量</dt><dd>{{ orderDates(row) }} / {{ orderQuantity(row) }}</dd></div><div><dt>演示金额</dt><dd>{{ money(row.amountCents) }}</dd></div><div><dt>联系电话</dt><dd>{{ row.contactPhoneMasked }}</dd></div><div><dt>用户编号</dt><dd>{{ row.userId }}</dd></div></dl><div class="row-actions"><el-button @click="selected = row.orderNo">查看详情</el-button></div></article><div v-if="!rows.length && !loading" class="catalog-empty">暂无符合条件的演示订单</div></div>
    </div><div class="pagination"><span>共 {{ total }} 张订单</span><el-pagination v-model:current-page="page" :page-size="10" :total="total" layout="prev, pager, next" :pager-count="5" @current-change="load"/></div><OrderDetail v-if="selected" :order-no="selected" @close="selected = ''" @changed="load"/>
  </section>
</template>

<style scoped>
.order-filters{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;padding:0 24px 20px;flex:none}.order-filters>*{min-width:0;width:100%}.order-filters :deep(.el-date-editor){width:100%}.order-filters :deep(.el-button){margin-left:0}:deep(.phone-cell .cell){white-space:nowrap}.order-no{font-size:12px;color:#8a9b85;overflow-wrap:anywhere}.product-note{font-size:12px;color:#879982;margin:4px 0}.el-alert{flex:none;margin-bottom:12px}@media(max-width:700px){.order-filters{grid-template-columns:repeat(2,minmax(0,1fr));padding:0 16px 18px}.order-filters>.el-input:first-child{grid-column:1/-1}}
</style>

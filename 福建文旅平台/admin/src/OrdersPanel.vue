<script setup>
import { computed, ref, shallowRef, reactive, onMounted, onBeforeUnmount } from 'vue'
import { request } from './api'
import { bookingError, businessDay, statusLabel, orderStatusFilters, refundStates, money, orderDates, orderQuantity, refundLabel } from './booking'
import { useResponsiveList } from './useResponsiveList'
import OrderDetail from './OrderDetail.vue'
const props = defineProps({ compact: Boolean })
const actionColumnWidth = 150
const { listElement, useCards } = useResponsiveList(() => props.compact, 230 + 180 + 250 + 110 + 124 + 125 + actionColumnWidth)
const rows = ref([]), page = ref(1), total = ref(0), loading = ref(false), error = ref(''), selected = shallowRef(null)
const filters = reactive({ orderNo: '', userId: '', type: '', status: '', refundStatus: '', startDate: '', endDate: '', serviceDate: '', dateKind: '' })
const statusOptions = computed(() => orderStatusFilters(filters.type))
let alive = true, sequence = 0
async function load() {
  const current = ++sequence
  loading.value = true
  error.value = ''
  const size = 10
  const params = new URLSearchParams({ page: page.value, size })
  for (const [key, value] of Object.entries(filters)) {
    if (value) params.set(key, value)
  }
  try {
    const data = await request(`/admin/orders?${params}`)
    if (!alive || current !== sequence) return
    const last = Math.max(1, Math.ceil(data.total / size))
    if (page.value > last) {
      page.value = last
      return load()
    }
    rows.value = data.items
    total.value = data.total
  } catch (e) {
    if (alive && current === sequence) error.value = bookingError(e)
  } finally {
    if (current === sequence) loading.value = false
  }
}
function search() {
  if (filters.orderNo) filters.orderNo = filters.orderNo.trim().replace(/[ -]/g, '')
  page.value = 1
  load()
}
function task(type, status, checkOut = false) {
  for (const key of Object.keys(filters)) filters[key] = ''
  if (!type) filters.refundStatus = 'PENDING'
  else Object.assign(filters, { type, status, serviceDate: businessDay(), dateKind: checkOut ? 'CHECK_OUT' : '' })
  search()
}
function reset() { for (const key of Object.keys(filters)) filters[key] = ''; search() }
function changeType(type) { filters.dateKind = ''; if (!orderStatusFilters(type)[filters.status]) filters.status = '' }
function openOrder(row, actionsOnly = false) {
  selected.value = { orderNo: row.orderNo, actionsOnly }
}
onMounted(load); onBeforeUnmount(() => { alive = false; ++sequence })
</script>

<template>
  <section class="resource-panel">
    <div class="panel-heading">
      <div><h2>预订订单</h2><p>管理演示订单状态，审核游客退款申请</p></div>
      <el-button :loading="loading" @click="load">刷新</el-button>
    </div>
    <div class="order-queue" aria-label="订单待办">
      <button @click="task('TICKET', 'CONFIRMED')">今日待核销</button>
      <button @click="task('HOTEL', 'CONFIRMED')">今日待入住</button>
      <button @click="task('HOTEL', 'CHECKED_IN', true)">今日待退房</button>
      <button @click="task()">退款待审核</button>
    </div>
    <div class="order-filters">
      <el-input v-model="filters.orderNo" placeholder="订单编号或10位核销码" @keyup.enter="search" maxlength="40" clearable aria-label="订单编号"/>
      <el-input v-model="filters.userId" placeholder="用户编号" clearable aria-label="用户编号"/>
      <el-select v-model="filters.status" placeholder="全部订单状态" clearable aria-label="订单状态">
        <el-option v-for="(label, value) in statusOptions" :key="value" :label="label" :value="value"/>
      </el-select>
      <el-select v-model="filters.type" placeholder="全部类型" clearable aria-label="订单类型" @change="changeType">
        <el-option label="门票" value="TICKET"/><el-option label="酒店住宿" value="HOTEL"/>
      </el-select>
      <el-select v-model="filters.refundStatus" placeholder="筛选退款状态" clearable aria-label="退款状态">
        <el-option v-for="(label, value) in refundStates" :key="value" :label="label" :value="value"/>
      </el-select>
      <el-date-picker v-model="filters.startDate" type="date" value-format="YYYY-MM-DD" placeholder="创建开始日期" aria-label="创建开始日期"/>
      <el-date-picker v-model="filters.endDate" type="date" value-format="YYYY-MM-DD" placeholder="创建结束日期" aria-label="创建结束日期"/>
      <el-select v-model="filters.dateKind" placeholder="使用 / 入住日" aria-label="预订日期类型">
        <el-option label="使用 / 入住日" value=""/>
        <el-option v-if="filters.type !== 'TICKET'" label="离店日" value="CHECK_OUT"/>
      </el-select>
      <el-date-picker v-model="filters.serviceDate" type="date" value-format="YYYY-MM-DD" :placeholder="filters.dateKind === 'CHECK_OUT' ? '离店日期' : '使用或入住日期'" aria-label="预订日期"/>
      <div class="filter-actions"><el-button @click="search">查询</el-button><el-button @click="reset">重置</el-button></div>
    </div>
    <el-alert v-if="error" :title="error" type="error" :closable="false"/>
    <div ref="listElement" :class="['catalog-list', {'catalog-list--cards': useCards}]" v-loading="loading">
      <el-table v-if="!useCards" :data="rows" row-key="orderNo" height="100%">
        <el-table-column prop="orderNo" label="订单编号" min-width="230"/>
        <el-table-column label="预订产品" min-width="180">
          <template #default="{ row }">{{ row.resourceName }}<p class="product-note">{{ row.productName }}</p></template>
        </el-table-column>
        <el-table-column label="预订日期" width="250"><template #default="{ row }">{{ orderDates(row) }}</template></el-table-column>
        <el-table-column label="演示金额" width="110"><template #default="{ row }">{{ money(row.amountCents) }}</template></el-table-column>
        <el-table-column label="订单状态" width="124">
          <template #default="{ row }">
            <span>{{ statusLabel(row.orderType, row.status) }}</span>
            <p v-if="row.orderType === 'HOTEL' || refundStates[row.refundStatus]" class="refund-note">{{ refundLabel(row) }}</p>
          </template>
        </el-table-column>
        <el-table-column prop="contactPhoneMasked" label="联系电话" width="125" class-name="phone-cell"/>
        <el-table-column label="操作" :width="actionColumnWidth">
          <template #default="{ row }">
            <div class="order-row-actions">
              <el-button link @click="openOrder(row)">详情</el-button>
              <el-button link type="primary" @click="openOrder(row, true)">修改状态</el-button>
            </div>
          </template>
        </el-table-column>
      </el-table>
      <div v-else class="spot-cards">
        <article v-for="row in rows" :key="row.orderNo" class="spot-card">
          <div class="spot-card-heading"><strong>{{ row.resourceName }} · {{ row.productName }}</strong><span>{{ statusLabel(row.orderType, row.status) }}</span></div>
          <p class="order-no">{{ row.orderNo }}</p>
          <dl class="spot-card-meta">
            <div><dt>预订日期 / 数量</dt><dd>{{ orderDates(row) }} / {{ orderQuantity(row) }}</dd></div>
            <div><dt>演示金额</dt><dd>{{ money(row.amountCents) }}</dd></div>
            <div v-if="row.orderType === 'HOTEL' || refundStates[row.refundStatus]"><dt>退款状态</dt><dd>{{ refundLabel(row) }}</dd></div>
            <div><dt>联系电话</dt><dd>{{ row.contactPhoneMasked }}</dd></div>
            <div><dt>用户编号</dt><dd>{{ row.userId }}</dd></div>
          </dl>
          <div class="order-row-actions">
            <el-button @click="openOrder(row)">查看详情</el-button>
            <el-button type="primary" plain @click="openOrder(row, true)">修改状态</el-button>
          </div>
        </article>
        <div v-if="!rows.length && !loading" class="catalog-empty">暂无符合条件的演示订单</div>
      </div>
    </div>
    <div class="pagination"><span>共 {{ total }} 张订单</span><el-pagination v-model:current-page="page" :page-size="10" :total="total" layout="prev, pager, next" :pager-count="5" @current-change="load"/></div>
    <OrderDetail v-if="selected" :key="selected.orderNo" :order-no="selected.orderNo" :actions-only="selected.actionsOnly"
      @close="selected = null" @changed="load"/>
  </section>
</template>

<style scoped>
.order-queue{display:flex;gap:8px;flex-wrap:wrap;padding:0 24px 12px}
.order-queue button{border:1px solid #d4e5dc;background:#f4f9f6;padding:7px 12px;border-radius:8px;color:#26634d;font-size:13px;cursor:pointer}
.order-queue button:hover,.order-queue button:focus-visible{background:#e2f2e9}
@media(max-width:700px){.order-queue{padding:0 14px 10px}.order-queue button{flex:1 0 40%}}
.order-filters{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;padding:0 24px 20px;flex:none}.order-filters>*{min-width:0;width:100%}.order-filters :deep(.el-date-editor){width:100%}:deep(.phone-cell .cell){white-space:nowrap}.order-no{font-size:12px;color:#8a9b85;overflow-wrap:anywhere}.product-note,.refund-note{font-size:12px;color:#637661;margin:4px 0}.el-alert{flex:none;margin-bottom:12px}
.filter-actions,.order-row-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.filter-actions :deep(.el-button),.order-row-actions :deep(.el-button){margin-left:0}
@media(max-width:700px){.order-filters{grid-template-columns:repeat(2,minmax(0,1fr));padding:0 16px 18px}.order-filters>.el-input:first-child{grid-column:1/-1}}
</style>

<script setup>
import { computed } from 'vue'
import { dailyRows, money } from './analytics'
const props = defineProps({ orders: { type: Array, default: () => [] }, users: { type: Array, default: () => [] } })
const rows = computed(() => dailyRows(props.orders, props.users))
const amount = value => value == null ? '—' : money(value)
</script>

<template>
  <section class="daily-stats" aria-label="逐日统计">
    <h3>逐日记录</h3><p>按北京时间自然日统计。活跃用户指有计数浏览记录的登录用户。「—」代表该项数据暂未返回。</p>
    <div class="table-scroll" tabindex="0" aria-label="逐日统计表，可横向滚动">
      <table><thead><tr><th>日期</th><th>新增用户</th><th>活跃用户</th><th>创建订单</th><th>曾确认订单</th><th>曾确认演示金额</th><th>当前有效演示金额</th></tr></thead>
        <tbody>
          <tr v-for="row in rows" :key="row.date">
            <th scope="row">{{ row.date }}</th>
            <td>{{ row.newUserCount ?? '—' }}</td><td>{{ row.activeUserCount ?? '—' }}</td>
            <td>{{ row.createdCount ?? '—' }}</td><td>{{ row.confirmedCount ?? '—' }}</td>
            <td>{{ amount(row.confirmedAmountCents) }}</td><td>{{ amount(row.currentValidAmountCents) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.daily-stats{min-width:0}.daily-stats h3{font-size:16px;margin:0 0 10px}.daily-stats p{font-size:12px;color:#7f9088;line-height:1.8;margin:0 0 14px}.table-scroll{overflow:auto;max-height:440px;border:1px solid #e3eae6;border-radius:9px}table{border-collapse:collapse;width:100%;font-size:12px;white-space:nowrap}th,td{padding:13px 16px;text-align:right;border-bottom:1px solid #edf1ee}th:first-child{text-align:left}thead th{background:#f3f7f4;position:sticky;top:0;color:#58746a;z-index:1}tbody th{font-weight:400}tbody tr:last-child>*{border-bottom:0}
</style>

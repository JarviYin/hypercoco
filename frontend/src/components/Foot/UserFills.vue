<template>
  <div class="user-fills">
    <div v-if="isMobile && userFills.length > 0" class="show-filter-button" @click="showFilter = !showFilter">
      <span>{{ t('filter') }}</span>
      <el-icon><Filter /></el-icon>
    </div>

    <div v-if="showFilter && userFills.length > 0" class="filter-container">
      <div class="filter-item">
        <span class="filter-label">{{ t('coin') }}</span>
        <el-input
          v-model="filterCoin"
          :placeholder="isZh ? '筛选币种' : 'Filter coin'"
          size="small"
          style="width: 140px"
        />
      </div>
      <div class="filter-item">
        <span class="filter-label">{{ t('direction') }}</span>
        <el-select
          v-model="filterDirection"
          :placeholder="isZh ? '筛选方向' : 'Direction'"
          size="small"
          style="width: 100px"
        >
          <el-option :label="t('all')" value="All" />
          <el-option :label="t('long')" value="B" />
          <el-option :label="t('short')" value="A" />
        </el-select>
      </div>
      <div class="filter-item">
        <span class="filter-label">{{ t('startTime') }}</span>
        <el-date-picker
          v-model="filterStartTime"
          type="datetime"
          :placeholder="isZh ? '开始时间' : 'Start time'"
          size="small"
          style="width: 172px"
        />
      </div>
      <div class="filter-item">
        <span class="filter-label">{{ t('endTime') }}</span>
        <el-date-picker
          v-model="filterEndTime"
          type="datetime"
          :placeholder="isZh ? '结束时间' : 'End time'"
          size="small"
          style="width: 172px"
        />
      </div>
    </div>

    <div v-if="userFillsLoading && userFills.length === 0" class="fills-loading">
      <el-skeleton :rows="4" animated />
    </div>
    <div v-else-if="userFillsLoadFailed && userFills.length === 0" class="desk-empty">
      <span class="desk-empty__text">{{ t('dataLoadFailed') }}</span>
      <el-button size="small" @click="() => getUserFills({ force: true })">{{ t('commonRetry') }}</el-button>
    </div>
    <div v-else-if="filteredUserFills.length === 0" class="desk-empty">
      <span class="desk-empty__text">{{ t('emptyHistory') }}</span>
    </div>
    <UserFillsUiPc v-else-if="!isMobile" :paginatedUserFills="paginatedUserFills" />
    <UserFillsUiMobile v-else :paginatedUserFills="paginatedUserFills" />

    <div v-if="filteredUserFills.length > 0" class="pagination-container">
      <el-pagination
        layout="prev, pager, next"
        :total="filteredUserFills.length"
        :page-size="pageSize"
        :current-page="currentPage"
        @current-change="currentPageChange"
      />
    </div>
  </div>
</template>

<script lang="ts" setup>
import { ref, computed, onMounted } from 'vue'
import { useUserFills } from '@/hooks/useUserFills'
import useWallet from '@/hooks/useWallet'
import { ElPagination, ElInput, ElSelect, ElOption, ElDatePicker } from 'element-plus'
import { useMobile } from '@/hooks'
import useI18n from '@/hooks/useI18n'
import UserFillsUiPc from './UserFillsUiPc.vue'
import UserFillsUiMobile from './UserFillsUiMobile.vue'
import { Filter } from '@element-plus/icons-vue'

const { t, locale } = useI18n()
const isZh = computed(() => String(locale.value || '').toLowerCase().startsWith('zh'))
const { userFills, userFillsLoading, userFillsLoadFailed, getUserFills } = useUserFills()
const { walletAddress } = useWallet()
const { isMobile } = useMobile()

onMounted(() => {
  if (walletAddress.value && userFills.value.length === 0) {
    void getUserFills()
  }
})

const showFilter = ref(!isMobile.value)

const filterCoin = ref('')
const filterDirection = ref('All')
const filterStartTime = ref('')
const filterEndTime = ref('')

const pageSize = ref(10)
const currentPage = ref(1)

const filteredUserFills = computed(() => {
  return userFills.value.filter((fill) => {
    if (filterCoin.value && !fill.coin.toLowerCase().includes(filterCoin.value.toLowerCase())) {
      return false
    }
    if (filterDirection.value !== 'All' && !(fill.side === filterDirection.value)) {
      return false
    }
    if (filterStartTime.value && fill.time < new Date(filterStartTime.value).getTime()) {
      return false
    }
    if (filterEndTime.value && fill.time > new Date(filterEndTime.value).getTime()) {
      return false
    }
    return true
  })
})

const paginatedUserFills = computed(() => {
  return filteredUserFills.value.slice(
    (currentPage.value - 1) * pageSize.value,
    currentPage.value * pageSize.value,
  )
})

const currentPageChange = (page: number) => {
  currentPage.value = page
}
</script>

<style lang="scss" scoped>
.user-fills {
  font-family: var(--hc-font-ui);
  font-size: 12px;

  :deep(thead th) {
    font-size: 12px;
  }

  :deep(.cell) {
    font-size: 12px;
  }
}

.pagination-container {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  margin-top: 14px;
}

.filter-container {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 12px;
  margin-bottom: 12px;
  flex-wrap: wrap;

  @include mobile {
    flex-direction: column;
    align-items: flex-start;
    gap: 8px;
  }

  .filter-item {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .filter-label {
    color: var(--hc-muted);
    font-size: 12px;
  }
}

.show-filter-button {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
  margin-bottom: 10px;
  color: var(--hc-muted);
}

.desk-empty {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 16px;
  border: 1px solid var(--hc-line);
  border-radius: var(--hc-radius, 3px);
  background: var(--hc-surface-2);
}

.desk-empty__text {
  color: var(--hc-muted);
  font-size: 12.5px;
}

.fills-loading {
  padding: 14px 0;
}
</style>

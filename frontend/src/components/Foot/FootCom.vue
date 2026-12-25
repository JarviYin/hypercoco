<template>
  <div class="foot-com">
    <el-tabs v-model="activeTab">
      <el-tab-pane :label="`${t('positions')} (${assetPositions.length})`" name="positions">
        <AssetPositions @viewTpLsOrders="activeTab = 'orders'" v-if="activeTab === 'positions'" />
      </el-tab-pane>
      <el-tab-pane :label="`${t('openOrders')} (${openOrders.length})`" name="orders">
        <OpenOrders v-if="activeTab === 'orders'" />
      </el-tab-pane>
      <el-tab-pane :label="`${t('tradesHistory')}`" name="user-fills">
        <UserFills v-if="activeTab === 'user-fills'" />
      </el-tab-pane>
    </el-tabs> 
  </div>
</template>

<script lang="ts" setup>
import { ref } from 'vue';
import { ElTabs, ElTabPane } from 'element-plus';
import OpenOrders from './OpenOrders.vue';
import AssetPositions from './AssetPositions.vue';
import { useOrder, useAccount } from '@/hooks';
import UserFills from './UserFills.vue';
import useI18n from '@/hooks/useI18n';

const { t } = useI18n();

const { assetPositions } = useAccount()
const { openOrders } = useOrder()

const activeTab = ref('positions')
</script>

<style lang="scss" scoped></style>

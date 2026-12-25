<template>
  <div class="switch-language">
    <el-select v-model="currentLocale" class="language-select" :aria-label="t('switchLanguage')">
      <template #label>
        <div class="globe-contain">
          <Globe class="globe-icon" size="13px" />
          <span>{{ currentLocale.toUpperCase() }}</span>
        </div>
      </template>
      <el-option v-for="loc in availableLocales" :key="loc" :label="localeNames[loc]" :value="loc" />
    </el-select>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import useI18n from '../hooks/useI18n'
import Globe from '../assets/SvgCom.vue/Globe.vue'

const { t, locale, setLocale, availableLocales, localeNames } = useI18n()
const currentLocale = computed({
  get: () => locale.value,
  set: (value) => setLocale(value as 'en' | 'zh'),
})
</script>

<style scoped lang="scss">
.switch-language { display: flex; align-items: center; }
.language-select { width: 74px; }
.language-select :deep(.el-select__wrapper) { padding: 0 7px !important; gap: 3px !important; min-height: 30px !important; height: 30px !important; border-radius: var(--hc-radius) !important; }
.globe-contain { display: flex; align-items: center; gap: 4px; font-family: var(--hc-font-mono); font-size: 11px; font-weight: 500; white-space: nowrap; }
.globe-icon { flex-shrink: 0; }
</style>

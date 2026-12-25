import { computed, watchEffect } from "vue";
import { createGlobalState, useLocalStorage } from "@vueuse/core";
import useI18n from "./useI18n";

export const ThemeEnum = {
  Dark: "dark",
  Light: "light",
} as const;

export type Theme = (typeof ThemeEnum)[keyof typeof ThemeEnum];

const LEGACY_LIGHT_THEME = "rice-light" as const;

export const useTheme = createGlobalState(() => {
  const { locale } = useI18n();
  const storedTheme = useLocalStorage<Theme | typeof LEGACY_LIGHT_THEME>(
    "theme",
    ThemeEnum.Dark,
  );

  // Preserve the visual mode of existing users while retiring the third theme.
  if (storedTheme.value === LEGACY_LIGHT_THEME) {
    storedTheme.value = ThemeEnum.Light;
  }

  const theme = computed<Theme>({
    get: () => storedTheme.value === ThemeEnum.Light ? ThemeEnum.Light : ThemeEnum.Dark,
    set: (value) => {
      storedTheme.value = value;
    },
  });

  // Element Plus teleports menus and dialogs to <body>. Theme the document
  // root so header controls and overlays use the same tokens as the app shell.
  watchEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    root.classList.toggle("dark", theme.value === ThemeEnum.Dark);
    root.style.colorScheme = theme.value === ThemeEnum.Dark ? "dark" : "light";
    root.dataset.theme = theme.value;
  });

  const themeList = computed(() => {
    const chinese = locale.value === "zh";
    return [
      {
        icon: "🌞",
        label: chinese ? "白天" : "Day",
        value: ThemeEnum.Light,
      },
      {
        icon: "🌛",
        label: chinese ? "夜晚" : "Night",
        value: ThemeEnum.Dark,
      },
    ];
  });

  const themeText = computed(() => {
    return themeList.value.find((item) => item.value === theme.value)?.label ?? "";
  });

  const themeIcon = computed(() => {
    return themeList.value.find((item) => item.value === theme.value)?.icon ?? "";
  });

  const setTheme = (value: Theme) => {
    theme.value = value;
  };

  const toggleTheme = () => {
    setTheme(theme.value === ThemeEnum.Light ? ThemeEnum.Dark : ThemeEnum.Light);
  };

  return {
    theme,
    themeText,
    themeIcon,
    setTheme,
    toggleTheme,
    themeList,
    ThemeEnum,
  };
});

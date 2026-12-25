import { ref, computed } from "vue";
import { createGlobalState } from "@vueuse/core";

export const useMobile = createGlobalState(() => {
    const isMobile = ref(false);
    const checkMobile = () => {
        // Keep the runtime branch aligned with the SCSS mobile breakpoint.
        // The old `< 768` check made exactly-768px layouts use mobile CSS with
        // desktop components, producing inconsistent tables and dialogs.
        isMobile.value = window.innerWidth <= 768;
    }

    checkMobile();
    window.addEventListener('resize', checkMobile);

    const dialogWidth = computed(() => {
        return isMobile.value ? '90vw' : '500px';
    })

    return { isMobile, dialogWidth };
})

<script setup lang="ts">
// Minimal stroke icon set (24x24 grid).
const PATHS: Record<string, string> = {
  check: "M5 12.5l4.5 4.5L19 7.5",
  x: "M6 6l12 12M18 6L6 18",
  tag: "M3.5 12.2V4.5a1 1 0 011-1h7.7l8.3 8.3a1.4 1.4 0 010 2l-6.2 6.2a1.4 1.4 0 01-2 0zM8 8h.01",
  train: "M12 3l9 4.5-9 4.5-9-4.5zM6.5 9.8v4.7c0 1.4 2.5 3 5.5 3s5.5-1.6 5.5-3V9.8M21 7.5V13",
  trash: "M4 7h16M10 11v6M14 11v6M5.5 7l1 12.5a1.5 1.5 0 001.5 1.5h8a1.5 1.5 0 001.5-1.5l1-12.5M9 7V4.5a1 1 0 011-1h4a1 1 0 011 1V7",
  left: "M14.5 6l-6 6 6 6",
  right: "M9.5 6l6 6-6 6",
  down: "M6 9.5l6 6 6-6",
  search: "M10.5 17a6.5 6.5 0 100-13 6.5 6.5 0 000 13zM20 20l-4.8-4.8",
  plus: "M12 5v14M5 12h14",
  history: "M3.5 12a8.5 8.5 0 102.5-6M3.5 4v4h4M12 7.5V12l3 2",
  bars: "M4 20h16M6 16V9M10 16V5M14 16v-6M18 16v-3",
  logout: "M14 4h4a1.5 1.5 0 011.5 1.5v13A1.5 1.5 0 0118 20h-4M9.5 16.5L5 12l4.5-4.5M5 12h10",
  keyboard: "M3.5 6.5h17a1 1 0 011 1v9a1 1 0 01-1 1h-17a1 1 0 01-1-1v-9a1 1 0 011-1zM7 10h.01M11 10h.01M15 10h.01M7 14h10",
  fit: "M4 9V5a1 1 0 011-1h4M15 4h4a1 1 0 011 1v4M20 15v4a1 1 0 01-1 1h-4M9 20H5a1 1 0 01-1-1v-4",
  focus: "M12 8.5a3.5 3.5 0 110 7 3.5 3.5 0 010-7zM12 3v3M12 18v3M3 12h3M18 12h3",
  copy: "M8.5 8.5h10a1 1 0 011 1v10a1 1 0 01-1 1h-10a1 1 0 01-1-1v-10a1 1 0 011-1zM4.5 15.5v-10a1 1 0 011-1h10",
  panelLeft: "M4.5 4h15a1 1 0 011 1v14a1 1 0 01-1 1h-15a1 1 0 01-1-1V5a1 1 0 011-1zM9.5 4v16",
  panelRight: "M4.5 4h15a1 1 0 011 1v14a1 1 0 01-1 1h-15a1 1 0 01-1-1V5a1 1 0 011-1zM14.5 4v16",
  sliders: "M4 7h10M18 7h2M4 17h4M12 17h8M16 5v4M10 15v4",
  image: "M4.5 4.5h15a1 1 0 011 1v13a1 1 0 01-1 1h-15a1 1 0 01-1-1v-13a1 1 0 011-1zM3.5 16l5-5 4 4 2.5-2.5 5 5M15.5 9h.01",
  video: "M3.5 6.5h11a1 1 0 011 1v9a1 1 0 01-1 1h-11a1 1 0 01-1-1v-9a1 1 0 011-1zM15.5 10.5l5-3v9l-5-3",
  play: "M8 5.5v13l10.5-6.5z",
  sort: "M7 4v16M3.5 16.5L7 20l3.5-3.5M17 20V4M13.5 7.5L17 4l3.5 3.5",
  undo: "M9 14L4.5 9.5 9 5M4.5 9.5h10a5 5 0 010 10H11",
  grid: "M4.5 4.5h6v6h-6zM13.5 4.5h6v6h-6zM4.5 13.5h6v6h-6zM13.5 13.5h6v6h-6z",
  draw: "M4.5 9V5.5a1 1 0 011-1H9M15 4.5h3.5a1 1 0 011 1V9M19.5 15v3.5a1 1 0 01-1 1H15M9 19.5H5.5a1 1 0 01-1-1V15M12 9v6M9 12h6",
    sun: "M12 8a4 4 0 100 8 4 4 0 000-8zM12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4",
  map: "M4 18.5V6l5-2 6 2 5-2v12.5l-5 2-6-2zM9 4v12.5M15 6v12.5",
  sparkle: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM18.5 15.5l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z",
    redo: "M15 14l4.5-4.5L15 5M19.5 9.5h-10a5 5 0 000 10H13",
  user: "M12 12a4 4 0 100-8 4 4 0 000 8zM4.5 20.5c.8-3.6 3.8-6 7.5-6s6.7 2.4 7.5 6",
  alert: "M12 4l9 16H3zM12 10v4.5M12 17.5h.01",
  info: "M12 21a9 9 0 100-18 9 9 0 000 18zM12 11v5.5M12 7.5h.01",
  spinner: "M12 3a9 9 0 019 9",
  bookmark: "M7 3.5h10a1 1 0 011 1V20l-6-4-6 4V4.5a1 1 0 011-1z",
  upload: "M12 15V4M7.5 8.5L12 4l4.5 4.5M4.5 15v3.5a1.5 1.5 0 001.5 1.5h12a1.5 1.5 0 001.5-1.5V15",
  download: "M12 4v11M7.5 10.5L12 15l4.5-4.5M4.5 15v3.5a1.5 1.5 0 001.5 1.5h12a1.5 1.5 0 001.5-1.5V15",
  link: "M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1",
  more: "M6 12h.01M12 12h.01M18 12h.01",
  grip: "M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01",
  signed: "M12 3l7.5 3v5.5c0 4.4-3.2 8.2-7.5 9.5-4.3-1.3-7.5-5.1-7.5-9.5V6zM8.5 12l2.5 2.5 4.5-5",
  pencil: "M4 20l1-4.5L15.5 5a2 2 0 012.8 0l.7.7a2 2 0 010 2.8L8.5 19zM13.5 7l3.5 3.5",
};

defineProps<{ name: string; size?: number }>();
</script>

<template>
  <svg
    class="icon"
    :class="{ spin: name === 'spinner' }"
    :width="size ?? 16"
    :height="size ?? 16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.8"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path :d="PATHS[name]" :fill="name === 'play' ? 'currentColor' : 'none'" />
  </svg>
</template>

<style scoped>
.icon {
  flex: none;
}
.spin {
  animation: spin 0.8s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
</style>

<script lang="ts">
  const paths = {
    arrow: 'M4 12h16m-7-7 7 7-7 7',
    back: 'M20 12H4m7 7-7-7 7-7',
    external: 'M6 18 18 6M6 6h12v12',
    book: 'M12 6C9 4 5 4 2 5v14c3-1 7-1 10 1 3-2 7-2 10-1V5c-3-1-7-1-10 1v14',
    telegram: 'M3 10.5 20.5 4q1.5-.6 1.1 1L18.5 20q-.3 1.3-1.6.4L11 16l-3 3-1.1-5.8L3 12q-2-.7 0-1.5ZM7 13l10-6-6 9',
    mic: 'M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0zM5 10v2a7 7 0 0 0 14 0v-2m-7 9v3',
    pencil: 'm4 16 13-13q1-1 2 0l2 2q1 1 0 2L8 20l-5 1zM14 6l4 4',
    task: 'M19 11v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h10M8 11l4 4L22 4',
    reset: 'M3 10a9 9 0 1 1 2 8M3 4v6h6',
    send: 'M12 21V4m-7 7 7-7 7 7',
    close: 'M6 6l12 12M6 18 18 6',
    check: 'm4 12 5 5L20 6',
    chat: 'M21 11.5a9 8.5 0 0 1-9 8.5q-2 0-4-.9L3 21l1.5-5A9 8.5 0 1 1 21 11.5Z',
    lock: 'M7 10V7a5 5 0 0 1 10 0v3M5 10h14v11H5zM12 14v3',
  };

  let { name, size = 18 }: { name: keyof typeof paths; size?: number } = $props();
</script>

<svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none"
  stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
  <path d={paths[name]} />
</svg>

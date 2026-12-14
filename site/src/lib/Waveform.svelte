<svg width="114" height="32" viewBox="0 0 114 32" fill="none" stroke="currentColor"
  stroke-width="2.8" stroke-linecap="round" aria-hidden="true">
  {#each [4,8,14,9,20,28,12,17,10,5,9,19,23,13,16,6,9,12,22,28,18,8,13,6,10,16,8,4] as height, i (i)}
    <path d={`M${3 + i * 4} ${16 - height / 2}v${height}`} />
  {/each}
</svg>

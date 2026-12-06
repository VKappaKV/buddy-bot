<script lang="ts">
  import '@fontsource-variable/geist';
  import JournalDemo from '../lib/JournalDemo.svelte';
  import brandIcon from '../lib/assets/buddy-brand.png';

  const pageTitle = 'Buddy Bot · Il tuo diario in chat';
</script>

<svelte:head>
  <link rel="icon" type="image/png" href={brandIcon} />
  <link rel="apple-touch-icon" href={brandIcon} />
  <meta name="theme-color" content="#faf6f2" />
  <title>{pageTitle}</title>
  <meta
    name="description"
    content="Prova Buddy Bot: manda appunti o vocali in chat e rileggili nella tua nota del giorno."
  />
  <meta property="og:title" content={pageTitle} />
  <meta property="og:site_name" content="Buddy Bot" />
  <meta
    property="og:description"
    content="Appunti e vocali dalla chat alla tua nota del giorno."
  />
  <meta property="og:type" content="website" />
</svelte:head>

<JournalDemo />

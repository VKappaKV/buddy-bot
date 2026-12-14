<script lang="ts">
  import '@fontsource-variable/geist';
  import JournalDemo from '../lib/JournalDemo.svelte';
  import brandIcon from '../lib/assets/buddy-brand.png';

  const pageTitle = 'Buddy Bot · Il tuo diario su Telegram';
  const description = 'Racconta la giornata a Buddy su Telegram, per iscritto o a voce. Chiedigli di rileggere gli appunti o di mostrarti cosa resta da fare.';
</script>

<svelte:head>
  <link rel="icon" type="image/png" href={brandIcon} />
  <link rel="apple-touch-icon" href={brandIcon} />
  <meta name="theme-color" content="#faf6f2" />
  <title>{pageTitle}</title>
  <meta name="description" content={description} />
  <meta property="og:title" content={pageTitle} />
  <meta property="og:site_name" content="Buddy Bot" />
  <meta property="og:description" content={description} />
  <meta property="og:type" content="website" />
</svelte:head>

<JournalDemo />

<script lang="ts">
  import { onDestroy, tick } from 'svelte';
  import { VOICE_TRANSCRIPT } from '../buddyData';
  import Icon from '../Icon.svelte';
  import Waveform from '../Waveform.svelte';
  import rabbit from '../assets/buddy-brand.png';
  import listen from './assets/buddy-listen.webp';
  import write from './assets/buddy-save.webp';
  import read from './assets/buddy-today.webp';
  import { completeTask, submit, type Journal, type Mode, type Turn } from './model';
  import './chat.css';

  const example = 'Ho finito quel libro sul treno. Che finale!';
  const clock = new Intl.DateTimeFormat('it-IT', { hour: '2-digit', minute: '2-digit' });
  let journal = $state<Journal>({ notes: [], tasks: [] });
  let turns = $state<Turn[]>([]);
  let mode = $state<Mode>('text');
  let draft = $state('');
  let savedDraft = '';
  let editIndex = -1;
  let diaryOpen = $state(false);
  let typing = $state(false);
  let timer: ReturnType<typeof setTimeout>;
  let conversation: HTMLDivElement;
  let page: HTMLDivElement;
  let input: HTMLTextAreaElement;
  let confirmReset: HTMLDialogElement;
  let following = true;
  const count = $derived(journal.notes.length + journal.tasks.length);
  const label = $derived(mode === 'edit' ? 'Correggi appunto' : mode === 'voice' ? 'Vocale di esempio' : 'Il tuo messaggio');
  const last = $derived(turns.at(-1)?.reply.kind);
  const suggestion = $derived(
    last === 'offer' || last === 'clarify' ? '' :
    last === 'today' || !count ? 'Devo restituire il libro.' :
    last === 'message' && journal.tasks.length ? 'Cosa mi resta da fare?' :
    'Cosa ho scritto oggi?'
  );

  onDestroy(() => clearTimeout(timer));

  function trackScroll() {
    following = conversation.scrollHeight - conversation.scrollTop - conversation.clientHeight < 28;
  }

  async function scrollChat() {
    await tick();
    if (following) conversation.scrollTop = conversation.scrollHeight;
  }

  function showDiary(open: boolean) {
    diaryOpen = open;
    if (open) void revealEntry();
    else void scrollChat();
  }

  let latest: 'note' | 'task' | undefined;
  async function revealEntry() {
    await tick();
    if (!latest || !page.clientHeight) return;
    const selector = latest === 'note' ? 'article:last-of-type' : '.task:last-child';
    const entry = page.querySelector(selector);
    if (entry) {
      const bounds = entry.getBoundingClientRect();
      const viewport = page.getBoundingClientRect();
      if (bounds.bottom > viewport.bottom || bounds.top < viewport.top) {
        page.scrollTop += bounds.top - viewport.top;
      }
    }
    latest = undefined;
  }

  function compose(next: Mode, text: string, index = -1) {
    if (mode === 'text' && next !== 'text') savedDraft = draft;
    mode = next;
    draft = text;
    editIndex = index;
    showDiary(false);
    void tick().then(() => input.focus());
  }

  function send(text: string, kind: Mode = 'text') {
    const taskCount = journal.tasks.length;
    const turn = submit(journal, kind, text, editIndex, clock.format(new Date()), turns.at(-1));
    turns.push(turn);
    following = true;
    clearTimeout(timer);
    typing = true;
    timer = setTimeout(() => {
      typing = false;
      void scrollChat();
    }, kind === 'voice' ? 850 : 420);
    void scrollChat();
    if (turn.reply.kind === 'saved') latest = 'note';
    if (journal.tasks.length > taskCount) latest = 'task';
    void revealEntry();
  }

  function sendDraft(event: SubmitEvent) {
    event.preventDefault();
    if (!draft.trim()) return;
    send(draft.trim(), mode);
    draft = mode === 'text' ? '' : savedDraft;
    mode = 'text';
    editIndex = -1;
    input.focus();
  }

  function onKey(event: KeyboardEvent) {
    if (event.key === 'Escape' && mode !== 'text') compose('text', savedDraft);
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229 &&
        !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      input.form?.requestSubmit();
    }
  }

  function reset() {
    clearTimeout(timer);
    typing = false;
    journal = { notes: [], tasks: [] };
    turns = [];
    latest = undefined;
    savedDraft = '';
    confirmReset.close();
    compose('text', '');
  }
</script>

<div class="demo-wrap">
  <div class="switcher" role="group" aria-label="Vista della demo">
    <button aria-pressed={!diaryOpen} onclick={() => showDiary(false)}><Icon name="chat" /> Chat</button>
    <button aria-pressed={diaryOpen} onclick={() => showDiary(true)}>
      <Icon name="book" /> Oggi
      {#if count}<span>{count}</span>{/if}
    </button>
  </div>

  <div class="spread" class:diary-open={diaryOpen}>
    <section class="thread" aria-label="Conversazione di prova con Buddy">
      <header>
        <img src={rabbit} width="40" height="40" alt="" />
        <div><strong>Buddy</strong><small>Chat di prova</small></div>
        {#if turns.length || draft || mode !== 'text'}
          <button class="reset" onclick={() => confirmReset.showModal()}>
            <Icon name="reset" size={16} /> Ricomincia
          </button>
        {/if}
      </header>

      <!-- svelte-ignore a11y_no_noninteractive_tabindex (Scrollable message history for keyboard users.) -->
      <div class="history" role="region" aria-label="Messaggi" tabindex="0" bind:this={conversation} onscroll={trackScroll}>
        {#if !turns.length}
          <div class="welcome">
            <img src={mode === 'voice' ? listen : write} width="112" height="112" alt="" />
            {#if mode === 'voice'}
              <h2>Un pensiero <em>a voce</em></h2>
              <p>Puoi anche fare una domanda a voce.</p>
            {:else}
              <h2>Cosa vuoi ricordare <em>di oggi?</em></h2>
              <p>Puoi anche farmi una domanda.</p>
            {/if}
            {#if mode === 'text' && !draft}
              <button class="suggestion" onclick={() => compose('text', example)}>
                {example} <Icon name="arrow" size={17} />
              </button>
            {/if}
          </div>
        {/if}
        <div role="log" aria-label="Conversazione" aria-relevant="additions">
          {#each turns as turn, i (i)}
            {@const reply = turn.reply}
            <div class="out bubble">
              {#if turn.voice}
                <span class="voice-msg"><Icon name="mic" /><Waveform /> 0:05</span>
                <blockquote>{turn.sent}</blockquote>
              {:else if turn.correction}
                <strong>Correzione</strong><br />{turn.sent}
              {:else}{turn.sent}{/if}
              <small>{turn.time}</small>
            </div>
            {#if typing && i === turns.length - 1}
              <p class="typing" role="status">{turn.voice ? 'Buddy sta trascrivendo' : 'Buddy sta scrivendo'}…</p>
            {:else}
              <div class="incoming">
                <div class="bubble">
                  {#if reply.kind === 'clarify' || reply.kind === 'offer'}
                    <p>{reply.kind === 'offer'
                      ? 'Vuoi aggiungere «' + reply.title + '» alle cose da fare?'
                      : 'Vuoi rileggere gli appunti di oggi o salvare questo messaggio?'}</p>
                    {#if i === turns.length - 1}
                      {#if reply.kind === 'offer'}
                        <button class="choice" onclick={() => send('Sì, aggiungila')}>Sì, aggiungila</button>
                      {:else}
                        <button class="choice" onclick={() => send('Mostra gli appunti')}>Mostra gli appunti</button>
                      {/if}
                      <button class="choice" onclick={() => send('Salva come appunto')}>Salva come appunto</button>
                    {/if}
                  {:else if reply.kind === 'saved'}
                    <p>{reply.note.voice ? 'Ho trascritto il vocale e l’ho aggiunto al diario.' : 'Segnato nella nota di oggi.'}</p>
                  {:else if reply.kind === 'today'}
                    <strong>Diario di oggi</strong>
                    {#each reply.notes as note, n (n)}
                      <p class="excerpt"><small>{note.time}</small> {note.text}</p>
                    {/each}
                  {:else if reply.kind === 'tasks'}
                    <strong>Le tue attività</strong>
                    {#each reply.tasks as task, n (n)}
                      <p class="excerpt">{task.done ? 'Completata' : 'Da fare'} · {task.title}</p>
                    {/each}
                  {:else}
                    {reply.text}
                  {/if}
                </div>
                {#if reply.kind === 'saved' || reply.kind === 'today'}
                  <img src={reply.kind === 'today' ? read : reply.note.voice ? listen : write} width="58" height="58" alt="" />
                {/if}
              </div>
            {/if}
          {/each}
        </div>
      </div>

      <form class="composer" onsubmit={sendDraft}>
        {#if mode === 'text'}
          <div class="tools">
            <button type="button" onclick={() => compose('voice', VOICE_TRANSCRIPT)}><Icon name="mic" size={16} /> Vocale di prova</button>
            {#if suggestion && !draft && !typing}
              <button type="button" onclick={() => compose('text', suggestion)}>{suggestion}</button>
            {/if}
          </div>
        {:else}
          <div class="mode">
            <Icon name={mode === 'voice' ? 'mic' : 'pencil'} size={16} />
            {label}{mode === 'voice' ? ' · Microfono spento' : ''}
            <button type="button" aria-label="Annulla" onclick={() => compose('text', savedDraft)}><Icon name="close" /></button>
          </div>
        {/if}
        <div class="field">
          <textarea rows={mode === 'text' ? 1 : 2} maxlength="500" aria-label={label}
            placeholder="Scrivi a Buddy…"
            bind:this={input} bind:value={draft} onkeydown={onKey}></textarea>
          <button class="send" disabled={!draft.trim()} aria-label={mode === 'edit' ? 'Salva correzione' : mode === 'voice' ? 'Invia vocale di prova' : 'Invia messaggio'}>
            <Icon name={mode === 'edit' ? 'check' : 'send'} size={21} />
          </button>
        </div>
      </form>
    </section>

    <section class="sheet" aria-label="Nota di oggi">
      <header><h2>Oggi</h2><Icon name="book" size={24} /></header>
      <!-- svelte-ignore a11y_no_noninteractive_tabindex (Keyboard access to long notes.) -->
      <div class="entries" tabindex="0" role="region" aria-label="Appunti e attività" bind:this={page}>
        {#if !count}
          <div class="empty">
            <img src={read} width="100" height="100" alt="" />
            <h3>La tua prima pagina</h3>
            <p>Qui ritrovi i pensieri che racconti a Buddy. Per rileggerli in chat, chiedi «Cosa ho scritto oggi?»</p>
            <button onclick={() => { showDiary(false); void tick().then(() => input.focus()); }}>Scrivi il primo appunto <Icon name="arrow" /></button>
          </div>
        {/if}
        {#each journal.notes as note, i (i)}
          <article>
            <div class="stamp">
              <Icon name={note.voice ? 'mic' : 'chat'} size={15} />
              {note.time} · {note.voice ? 'Vocale' : 'Messaggio'}{note.corrected ? ' · Corretto' : ''}
              <button aria-label={`Correggi appunto ${i + 1}`} title="Correggi appunto" onclick={() => compose('edit', note.text, i)}><Icon name="pencil" size={16} /></button>
            </div>
            <p>{note.text}</p>
          </article>
        {/each}
        {#if journal.tasks.length}
          <h3 class="tasks-title">Attività</h3>
          {#each journal.tasks as task, i (i)}
            <button class="task" disabled={task.done} aria-label={task.done ? `Completata, ${task.title}` : `Completa ${task.title}`}
              onclick={() => completeTask(journal, i)}>
              <span>{#if task.done}<Icon name="check" size={15} />{/if}</span>
              {task.title}
            </button>
          {/each}
        {/if}
      </div>
    </section>
  </div>

  <p class="privacy"><Icon name="lock" size={14} /> Se ricarichi la pagina, la demo si azzera.</p>
</div>

<dialog class="reset-dialog" aria-labelledby="reset-title" bind:this={confirmReset}>
  <h2 id="reset-title">Ricominciare da zero?</h2>
  <p>Cancellerai la chat di prova, gli appunti e le attività di questa demo.</p>
  <form method="dialog">
    <button>Annulla</button>
    <button type="button" class="action" onclick={reset}>Ricomincia</button>
  </form>
</dialog>
